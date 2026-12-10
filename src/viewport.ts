import type { RefObject } from 'react'
import { React } from './runtime'
import { MAX_ZOOM, MIN_ZOOM, clamp, isMouseWheel, panBy, screenToWorld, stepViewport, zoomAt, zoomBy, type Point, type Viewport } from './geometry'

const isMac = typeof navigator !== 'undefined' && navigator.platform.toUpperCase().includes('MAC')

/**
 * A wheel delta in pixels. A mouse that reports lines or pages would otherwise
 * zoom by a rounding error.
 */
function deltaPixels(e: WheelEvent): number {
  if (e.deltaMode === 1) return e.deltaY * 40 // DOM_DELTA_LINE
  if (e.deltaMode === 2) return e.deltaY * 800 // DOM_DELTA_PAGE
  return e.deltaY
}
/**
 * Whether the wheel belongs to a card's own scrollable content: over any card
 * whose content scrolls on the wheel's axis, the board leaves the wheel to the
 * card (Ctrl/Cmd still zooms the board).
 */
function scrollsInsideCard(e: WheelEvent): boolean {
  const target = e.target as Element | null
  // Only the focused card scrolls; over any other card the board pans.
  const content = target?.closest?.('.canvas-node.is-focused .canvas-node-content')
  if (!content) return false
  for (let node: Element | null = target; node && node !== content.parentElement; node = node.parentElement) {
    const element = node as HTMLElement
    const style = element.ownerDocument.defaultView?.getComputedStyle(element)
    if (!style) continue
    if (e.deltaY !== 0 && /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1) return true
    if (e.deltaX !== 0 && /(auto|scroll)/.test(style.overflowX) && element.scrollWidth > element.clientWidth + 1) return true
  }
  return false
}

/** Screen pixels a plain wheel pans per pixel of delta (measured live: 100 px of delta pans 93 px). */
export const WHEEL_PAN_FACTOR = 0.93

/** Two touch points closer together than this, in pixels, do not pinch yet. */
const PINCH_THRESHOLD = 5

interface PaneBox { left: number; top: number; rectWidth: number; rectHeight: number; width: number; height: number }

export interface ViewportOptions {
  /** A Ctrl-wheel with no delta: the macOS two-finger double tap. */
  onSmartZoom?(point: Point): void
  /** A second touch went down: whatever one-finger gesture was running must end. */
  onPinchStart?(): void
}

export function useCanvasViewport(rootRef: RefObject<HTMLDivElement>, options: ViewportOptions = {}) {
  const [viewport, publishViewport] = React.useState<Viewport>({ x: 0, y: 0, zoom: 1 })
  const viewportRef = React.useRef(viewport)
  const spaceRef = React.useRef(false)
  const optionsRef = React.useRef(options)
  optionsRef.current = options
  const [dimensions, setDimensions] = React.useState({ width: 0, height: 0 })
  viewportRef.current = viewport
  /** The viewport an animation is easing towards; null when none runs. */
  const targetRef = React.useRef<Viewport | null>(null)
  const frameRef = React.useRef<{ cancel(): void } | null>(null)
  const stopAnimation = React.useCallback((): void => {
    frameRef.current?.cancel()
    frameRef.current = null
    targetRef.current = null
  }, [])
  const publish = React.useCallback((value: Viewport): void => {
    viewportRef.current = value
    publishViewport(value)
  }, [])
  /** Instant: any running animation stops where it is and the board jumps to `next`. */
  const setViewport = React.useCallback((next: Viewport | ((current: Viewport) => Viewport)): void => {
    stopAnimation()
    publish(typeof next === 'function' ? next(viewportRef.current) : next)
  }, [publish, stopAnimation])
  const setAxis = (axis: 'x' | 'y', value: number): void => setViewport(current => ({ ...current, [axis]: value }))

  // The pane's box is read at most once per frame: reading layout on every
  // wheel event and render forced the browser to lay out freshly mounted cards
  // several times per frame during a zoom (G-22). A resize, scroll or window
  // resize forgets it at once; the next frame forgets it anyway, because a
  // transformed parent (a board embedded in a board) moves the pane without
  // resizing it.
  const boxRef = React.useRef<PaneBox | null>(null)
  const paneBox = React.useCallback((): PaneBox | null => {
    if (boxRef.current) return boxRef.current
    const root = rootRef.current
    if (!root) return null
    const rect = root.getBoundingClientRect()
    const box = { left: rect.left, top: rect.top, rectWidth: rect.width, rectHeight: rect.height, width: root.clientWidth || rect.width, height: root.clientHeight || rect.height }
    const win = root.ownerDocument.defaultView
    if (win?.requestAnimationFrame) {
      boxRef.current = box
      win.requestAnimationFrame(() => { if (boxRef.current === box) boxRef.current = null })
    }
    return box
  }, [rootRef])
  const viewportSize = React.useCallback((): { width: number; height: number } | null => {
    const box = paneBox()
    return box ? { width: box.width, height: box.height } : null
  }, [paneBox])

  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const win = root.ownerDocument.defaultView
    const forget = (): void => { boxRef.current = null }
    const update = (): void => {
      forget()
      const next = viewportSize()
      if (next) setDimensions(previous => previous.width === next.width && previous.height === next.height ? previous : next)
    }
    const Observer = win?.ResizeObserver
    const observer = Observer ? new Observer(update) : null
    observer?.observe(root)
    win?.addEventListener('resize', forget)
    root.ownerDocument.addEventListener('scroll', forget, true)
    update()
    return () => {
      observer?.disconnect()
      forget()
      win?.removeEventListener('resize', forget)
      root.ownerDocument.removeEventListener('scroll', forget, true)
    }
  }, [rootRef, viewportSize])

  /**
   * Eased: the board glides to `next` (a function receives the running target,
   * so repeated steps accumulate instead of restarting from wherever the
   * animation is). Zoom buttons, fit, zoom to selection and a mouse wheel
   * animate; everything else is instant.
   */
  const animateViewport = React.useCallback((next: Viewport | ((target: Viewport) => Viewport)): void => {
    const from = targetRef.current ?? viewportRef.current
    const target = typeof next === 'function' ? next(from) : next
    targetRef.current = target
    if (frameRef.current) return
    const win = rootRef.current?.ownerDocument.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
    const now = (): number => win?.performance?.now() ?? Date.now()
    let last = now()
    let cancelled = false
    let handle: number | ReturnType<typeof setTimeout> | undefined
    const schedule = (step: () => void): void => {
      handle = win?.requestAnimationFrame ? win.requestAnimationFrame(step) : setTimeout(step, 16)
    }
    const frame = (): void => {
      if (cancelled) return
      const goal = targetRef.current
      if (!goal) { frameRef.current = null; return }
      const t = now()
      const size = viewportSize() ?? { width: 0, height: 0 }
      const { viewport: value, done } = stepViewport(viewportRef.current, goal, Math.max(1, t - last), size.width, size.height)
      last = t
      publish(value)
      if (done) { targetRef.current = null; frameRef.current = null; return }
      schedule(frame)
    }
    frameRef.current = {
      cancel: () => {
        cancelled = true
        if (handle === undefined) return
        if (win?.cancelAnimationFrame && typeof handle === 'number') win.cancelAnimationFrame(handle)
        else clearTimeout(handle as ReturnType<typeof setTimeout>)
      }
    }
    schedule(frame)
  }, [publish, rootRef, viewportSize])
  /** Settle a running animation on its target at once. */
  const finishAnimation = React.useCallback((): void => {
    const goal = targetRef.current
    stopAnimation()
    if (goal) publish(goal)
  }, [publish, stopAnimation])
  /** Pan by a screen delta without disturbing a running animation: both the board and its target move. */
  const panViewport = React.useCallback((dx: number, dy: number): void => {
    if (targetRef.current) targetRef.current = panBy(targetRef.current, dx, dy)
    publish(panBy(viewportRef.current, dx, dy))
  }, [publish])
  React.useEffect(() => stopAnimation, [stopAnimation])

  // ── Viewport: wheel (pan / zoom) + space-to-pan tracking ─────────────────────
  const localPoint = React.useCallback((clientX: number, clientY: number): Point => {
    const box = paneBox()
    return {
      x: (clientX - (box?.left ?? 0)) * (box?.rectWidth ? box.width / box.rectWidth : 1),
      y: (clientY - (box?.top ?? 0)) * (box?.rectHeight ? box.height / box.rectHeight : 1)
    }
  }, [paneBox])
  const worldAt = (e: { clientX: number; clientY: number }): Point => {
    const p = localPoint(e.clientX, e.clientY)
    return screenToWorld(viewportRef.current, p.x, p.y)
  }

  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey && scrollsInsideCard(e)) return
      e.preventDefault()
      const p = localPoint(e.clientX, e.clientY)
      const animated = isMouseWheel(e as WheelEvent & { wheelDeltaY?: number })
      if (e.ctrlKey || e.metaKey || spaceRef.current) {
        if (e.ctrlKey && e.deltaX === 0 && e.deltaY === 0) { optionsRef.current.onSmartZoom?.(p); return }
        // The wheel moves the zoom by `-deltaY / 300` octaves, doubled for the
        // fractional deltas a macOS trackpad sends, so a pinch covers the same
        // ground as a wheel notch. A per-pixel multiply (1.0015^-deltaY) travels
        // a different distance at each end of the range.
        let octaves = -deltaPixels(e) / 300
        if (isMac && !Number.isInteger(e.deltaY)) octaves *= 2
        // Zooming in goes towards the pointer; zooming out backs away from the
        // middle of the pane, so the board does not drift off under the cursor.
        const size = viewportSize()
        const pivot = octaves > 0 || !size ? p : { x: size.width / 2, y: size.height / 2 }
        if (animated) animateViewport((v) => zoomBy(v, pivot.x, pivot.y, octaves))
        else setViewport((v) => zoomBy(v, pivot.x, pivot.y, octaves))
      } else {
        const dx = (e.shiftKey && !e.deltaX ? -deltaPixels(e) : -e.deltaX) * WHEEL_PAN_FACTOR
        const dy = (e.shiftKey && !e.deltaX ? 0 : -deltaPixels(e)) * WHEEL_PAN_FACTOR
        if (animated) animateViewport((v) => panBy(v, dx, dy))
        else panViewport(dx, dy)
      }
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [localPoint, rootRef, viewportSize, animateViewport, setViewport, panViewport])

  // ── Touch: two fingers pinch and pan the board ──────────────────────────────
  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const touches = new Map<number, Point>()
    let pinch: { distance: number; mid: Point; origin: Viewport; engaged: boolean } | null = null
    const geometry = (): { distance: number; mid: Point } => {
      const [a, b] = [...touches.values()]
      return { distance: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
    }
    const down = (e: PointerEvent): void => {
      if (e.pointerType !== 'touch') return
      touches.set(e.pointerId, localPoint(e.clientX, e.clientY))
      if (touches.size === 2) {
        optionsRef.current.onPinchStart?.()
        stopAnimation()
        const g = geometry()
        pinch = { ...g, origin: viewportRef.current, engaged: false }
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const move = (e: PointerEvent): void => {
      if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return
      touches.set(e.pointerId, localPoint(e.clientX, e.clientY))
      if (!pinch || touches.size !== 2) return
      e.preventDefault()
      e.stopPropagation()
      const g = geometry()
      if (!pinch.engaged && Math.abs(g.distance - pinch.distance) < PINCH_THRESHOLD && Math.hypot(g.mid.x - pinch.mid.x, g.mid.y - pinch.mid.y) < PINCH_THRESHOLD) return
      pinch.engaged = true
      const factor = pinch.distance > 0 ? g.distance / pinch.distance : 1
      const zoomed = zoomAt(pinch.origin, pinch.mid.x, pinch.mid.y, clamp(pinch.origin.zoom * factor, MIN_ZOOM, MAX_ZOOM) / pinch.origin.zoom)
      publish(panBy(zoomed, g.mid.x - pinch.mid.x, g.mid.y - pinch.mid.y))
    }
    const up = (e: PointerEvent): void => {
      if (e.pointerType !== 'touch') return
      touches.delete(e.pointerId)
      if (pinch && touches.size < 2) {
        pinch = null
        e.stopPropagation()
      }
    }
    root.addEventListener('pointerdown', down, true)
    root.addEventListener('pointermove', move, true)
    root.addEventListener('pointerup', up, true)
    root.addEventListener('pointercancel', up, true)
    return () => {
      root.removeEventListener('pointerdown', down, true)
      root.removeEventListener('pointermove', move, true)
      root.removeEventListener('pointerup', up, true)
      root.removeEventListener('pointercancel', up, true)
    }
  }, [localPoint, rootRef, publish, stopAnimation])

  React.useEffect(() => {
    const window = rootRef.current?.ownerDocument.defaultView
    if (!window) return
    const down = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      if (e.code === 'Space' && rootRef.current?.contains(target) && !(target?.nodeType === 1 && (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName)))) { spaceRef.current = true; rootRef.current?.classList.add('canvas-pan-ready'); e.preventDefault() }
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'Space') { spaceRef.current = false; rootRef.current?.classList.remove('canvas-pan-ready') }
    }
    const blur = (): void => { spaceRef.current = false; rootRef.current?.classList.remove('canvas-pan-ready') }
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [rootRef])

  return { viewport, setViewport, animateViewport, finishAnimation, panViewport, setAxis, viewportRef, targetRef, spaceRef, viewportSize, dimensions, localPoint, worldAt }
}
