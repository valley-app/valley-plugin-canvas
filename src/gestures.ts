import type { MutableRefObject, RefObject } from 'react'
import { React, api } from './runtime'
import { duplicateNodes, genId, nodeById, normalizeCanvas, reorderNodes, removeEdges, setNodePositions, setNodeRect, validSide, type CanvasData, type CanvasEdge, type CanvasNode, type EdgeSide } from './canvasModel'
import {
  autoPanDelta,
  boundsOf,
  chooseSide,
  connectTarget,
  nearerEnd,
  gridSnapSet,
  gridSpacing,
  marqueeHits,
  nodeRect,
  rectContains,
  resizeHandleAt,
  zoomMultiplier,
  RESIZE_BAND,
  rectFromPoints,
  rectsIntersect,
  pointInRect,
  screenToWorld,
  sideAnchor,
  snap as snapValue,
  snapDistance,
  snapResize,
  snapToObjects,
  toggleSelection,
  worldToScreen,
  AUTO_PAN_INTERVAL_MS,
  CONNECT_SNAP_DISTANCE,
  type Point,
  type Rect,
  type ResizeHandle,
  type SnapGuide,
  type Viewport
} from './geometry'
import type { ConnectPreview } from './edges'
import type { CreateKind } from './menus'
import type { useCanvasViewport } from './viewport'
import type { useCanvasSelection } from './selection'
import { uiText } from './localization'

const MIN_NODE = 50
/** Screen pixels a press must travel before it drags. */
const MOVE_THRESHOLD = 5
const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
/** Dragging with this key held clones the cards (⌥ on macOS, Ctrl elsewhere). */
const cloneKey = (e: { altKey: boolean; ctrlKey: boolean }): boolean => isMac ? e.altKey : e.ctrlKey
/** Holding this key suspends snapping (⌃ on macOS, Alt elsewhere). */
const noSnapKey = (e: { altKey: boolean; ctrlKey: boolean }): boolean => isMac ? e.ctrlKey : e.altKey
const modKey = (e: { metaKey: boolean; ctrlKey: boolean }): boolean => isMac ? e.metaKey : e.ctrlKey
/** The right button, or Ctrl+click on macOS: drags the board, a plain press opens the context menu. */
const contextButton = (e: { button: number; ctrlKey: boolean }): boolean => e.button === 2 || (isMac && e.button === 0 && e.ctrlKey)

/**
 * Pointer capture is a best-effort convenience — it keeps a drag alive when the
 * cursor leaves the element — never a correctness requirement, and jsdom does
 * not implement it at all. A bare call therefore threw and aborted the handler
 * mid-gesture, taking the selection update with it.
 */
function capturePointer(el: HTMLElement | null, pointerId: number): void {
  try {
    el?.setPointerCapture?.(pointerId)
  } catch {
    /* no active pointer (or no implementation) — the gesture works without it */
  }
}

/** Default size of a card dropped out of the create menu, per kind. */
export const GHOST_SIZE: Record<CreateKind, { width: number; height: number }> = {
  text: { width: 250, height: 60 },
  note: { width: 400, height: 400 },
  media: { width: 400, height: 400 },
  link: { width: 400, height: 400 },
  group: { width: 400, height: 400 }
}

/** The parts of a pointer event a move needs; auto-pan replays the last one after scrolling the board. */
interface PointerSample {
  clientX: number
  clientY: number
  buttons: number
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  pointerId: number
}

const sampleOf = (e: React.PointerEvent | PointerSample): PointerSample => ({
  clientX: e.clientX, clientY: e.clientY, buttons: e.buttons, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, pointerId: e.pointerId
})

type Interaction =
  /** `context`: started by the right button (or ⌃-click); a press without a drag still opens the menu. */
  | { type: 'pan'; startScreen: Point; origin: Viewport; context?: { client: Point; target: Element | null; moved: boolean; menu: boolean } }
  | { type: 'marquee'; startScreen: Point; toggle: boolean; start: Set<string> }
  | {
      type: 'drag'
      /** The cards the user selected (before group members join), originals. */
      selected: Set<string>
      /** Everything that moves with them, originals. */
      sources: Set<string>
      primary: string
      startWorld: Point
      startScreen: Point
      moved: boolean
      engaged: boolean
      /** Copies are dragged instead of the originals (clone key held, live). */
      cloned: boolean
      /** A Shift-press on a selected card: it leaves the selection if the press ends without moving. */
      toggleOff?: string
      /** Original id → copy id, so a copy toggled away and back keeps its id. */
      copyIds: Map<string, string>
    }
  | { type: 'resize'; id: string; handle: ResizeHandle; startRect: Rect; startWorld: Point; moved: boolean; ratio: number | null }
  | { type: 'connect'; fromNode: string; fromSide: EdgeSide; fromAnchor: Point; edgeId?: string; end?: 'from' | 'to' }
  /** Dragging a card out of the create menu. `engaged` gates pointer capture. */
  | { type: 'create'; kind: CreateKind; startScreen: Point; engaged: boolean; at?: Rect }
  /** Mod-drag on the board: draw the size of a card, then pick its kind. */
  | { type: 'create-rect'; startScreen: Point }
  /** Press on a connection: a click selects it (or edits its label when it was already selected), a drag moves its nearer end. */
  | { type: 'edge'; edge: CanvasEdge; startScreen: Point; wasSelected: boolean; before: { nodes: Set<string>; edge: string | null; extra: Set<string> } }

interface GestureOptions {
  rootRef: RefObject<HTMLDivElement>
  modelRef: MutableRefObject<CanvasData>
  readOnlyRef: MutableRefObject<boolean>
  viewport: ReturnType<typeof useCanvasViewport>
  selection: ReturnType<typeof useCanvasSelection>
  setModelBoth(next: CanvasData): void
  apply(next: CanvasData, label: string): void
  pushUndo(label: string, previous: CanvasData, next: CanvasData): void
  scheduleSave(next: CanvasData): void
  addOfKind(kind: CreateKind, at?: Point): void
  /** A Mod-drag finished: offer the card kinds for `rect` (world) at the pointer. */
  onCreateRect(rect: Rect, client: Point): void
  /** A new connection was dropped on empty board at `world`: offer what to connect it to; call `done` when the menu closes. */
  onConnectDrop(from: { node: string; side: EdgeSide }, world: Point, client: Point, done: () => void): void
  /** A right-press that did not drag the board: open the context menu it held back. */
  onContextMenuAt(target: Element | null, client: Point): void
  /** The width/height ratio a card's resize keeps (a picture's natural shape), or null. */
  aspectRatioOf(node: CanvasNode): number | null
  /** Whether a menu this editor opened is still showing. */
  menuOpen(): boolean
}

export function useCanvasGestures({ rootRef, modelRef, readOnlyRef, viewport, selection, setModelBoth, apply, pushUndo, scheduleSave, addOfKind, onCreateRect, onConnectDrop, onContextMenuAt, aspectRatioOf, menuOpen }: GestureOptions) {
  const { viewportRef, spaceRef, localPoint, worldAt, setViewport, panViewport, viewportSize } = viewport
  const { selectionRef, editingRef, selectedEdgeRef, extraEdgesRef, replaceSelection, expandWithGroups, setSelectedEdge, setExtraEdges, setEditingId, setEditingEdgeLabel } = selection
  const [marquee, setMarquee] = React.useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const [preview, setPreview] = React.useState<ConnectPreview | null>(null)
  // Each connection being drawn gets a number, so a closing drop menu clears only its own pending connection.
  const connectSeq = React.useRef(0)
  const [ghost, setGhost] = React.useState<{ kind: CreateKind; x: number; y: number } | null>(null)
  const [panning, setPanning] = React.useState(false)
  const [snapGuides, setSnapGuides] = React.useState<SnapGuide[]>([])
  const [draggingIds, setDraggingIds] = React.useState<Set<string>>(new Set())
  const interactionRef = React.useRef<Interaction | null>(null)
  const [interacting, setInteracting] = React.useState(false)
  const setInteraction = (value: Interaction | null): void => { interactionRef.current = value; setInteracting(value !== null) }
  const gestureStartRef = React.useRef<CanvasData>(modelRef.current)
  const lastSampleRef = React.useRef<PointerSample | null>(null)
  /** Set by a right-drag of the board so the context menu that follows the release stays closed. */
  const suppressMenuRef = React.useRef(false)

  /** The world rect the pane shows, or null while its size is unknown. */
  const visibleWorld = (): Rect | null => {
    const size = viewportSize()
    if (!size || size.width <= 0 || size.height <= 0) return null
    const a = screenToWorld(viewportRef.current, 0, 0)
    const b = screenToWorld(viewportRef.current, size.width, size.height)
    return rectFromPoints(a, b)
  }
  const inView = (node: CanvasNode, visible: Rect | null): boolean => !visible || rectsIntersect(visible, node)
  const settings = (): { snapToGrid: boolean; snapToObjects: boolean } => {
    const s = api.settings.get() as { snapToGrid?: unknown; snapToObjects?: unknown }
    return { snapToGrid: Boolean(s.snapToGrid), snapToObjects: s.snapToObjects !== false }
  }

  const startPan = (screen: Point, context?: { client: Point; target: Element | null }): void => {
    setInteraction({ type: 'pan', startScreen: screen, origin: viewportRef.current, ...(context ? { context: { ...context, moved: false, menu: false } } : {}) })
    if (!context) setPanning(true)
  }

  // ── Gesture: background pointer down ─────────────────────────────────────────
  const onRootPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return
    const screen = localPoint(e.clientX, e.clientY)
    if (contextButton(e)) {
      suppressMenuRef.current = false
      capturePointer(rootRef.current, e.pointerId)
      startPan(screen, { client: { x: e.clientX, y: e.clientY }, target: e.target as Element })
      return
    }
    setEditingId(null)
    setEditingEdgeLabel(null)
    rootRef.current?.focus()
    capturePointer(rootRef.current, e.pointerId)
    if (spaceRef.current || e.button === 1) {
      startPan(screen)
      return
    }
    if (!e.shiftKey) {
      setSelectedEdge(null)
      replaceSelection(new Set())
    }
    setInteraction(modKey(e) && !readOnlyRef.current
      ? { type: 'create-rect', startScreen: screen }
      : { type: 'marquee', startScreen: screen, toggle: e.shiftKey, start: new Set(selectionRef.current) })
  }

  /** Press on the box around a multi-card selection: drag the whole selection. */
  const onSelectionPointerDown = (e: React.PointerEvent): void => {
    const first = [...selectionRef.current].map((id) => nodeById(modelRef.current, id)).find(Boolean)
    if (!first) return
    if (e.shiftKey) { onRootPointerDown(e); return }
    onNodePointerDown(e, first)
  }

  /** Shift adds a connection to (or takes it out of) a mixed selection; a plain press selects only it. */
  const selectEdge = (edge: CanvasEdge, toggle: boolean): void => {
    if (!toggle) { replaceSelection(new Set()); setSelectedEdge(edge.id); return }
    const edges = new Set(extraEdgesRef.current)
    if (selectedEdgeRef.current) edges.add(selectedEdgeRef.current)
    if (edges.has(edge.id)) edges.delete(edge.id)
    else edges.add(edge.id)
    if (edges.size === 1 && selectionRef.current.size === 0) { setExtraEdges(new Set()); setSelectedEdge([...edges][0]); return }
    setSelectedEdge(null)
    setExtraEdges(edges)
  }

  const onEdgePointerDown = (e: React.PointerEvent, edge: CanvasEdge): void => {
    if (e.button === 2 || (isMac && e.button === 0 && e.ctrlKey)) { onRootPointerDown(e); return }
    if (e.button !== 0) return
    e.stopPropagation()
    rootRef.current?.focus()
    setEditingEdgeLabel(null)
    const wasSelected = !e.shiftKey && selectedEdgeRef.current === edge.id && selectionRef.current.size === 0 && extraEdgesRef.current.size === 0
    const before = { nodes: new Set(selectionRef.current), edge: selectedEdgeRef.current, extra: new Set(extraEdgesRef.current) }
    selectEdge(edge, e.shiftKey)
    if (!readOnlyRef.current && !e.shiftKey) setInteraction({ type: 'edge', edge, startScreen: localPoint(e.clientX, e.clientY), wasSelected, before })
  }

  /** The model while dragging: copies made (or not) from the gesture's start, moving cards brought to the front. */
  const dragBase = (it: Extract<Interaction, { type: 'drag' }>): { data: CanvasData; moving: Set<string>; selected: Set<string> } => {
    let data = gestureStartRef.current
    let moving = it.sources
    let selected = it.selected
    if (it.cloned) {
      const copy = duplicateNodes(data, it.sources, 0, it.copyIds)
      data = copy.data
      moving = copy.ids
      selected = new Set([...it.selected].map((id) => copy.mapping.get(id) ?? id))
    }
    const cards = new Set([...moving].filter((id) => nodeById(data, id)?.type !== 'group'))
    if (it.engaged && cards.size) data = reorderNodes(data, cards, 'front')
    return { data, moving, selected }
  }

  // ── Gesture: node pointer down (select + start drag) ─────────────────────────
  const onNodePointerDown = (e: React.PointerEvent, node: CanvasNode): void => {
    if (contextButton(e)) {
      e.stopPropagation()
      if (!selectionRef.current.has(node.id)) { replaceSelection(new Set([node.id])); setSelectedEdge(null) }
      onRootPointerDown(e)
      return
    }
    if (spaceRef.current || e.button === 1) {
      e.preventDefault(); e.stopPropagation(); capturePointer(rootRef.current, e.pointerId)
      startPan(localPoint(e.clientX, e.clientY))
      return
    }
    if (e.button !== 0) return
    if (editingRef.current === node.id) return
    e.stopPropagation()
    // Pressing another card ends the edit in progress (its editor commits on unmount).
    if (editingRef.current) setEditingId(null)
    setEditingEdgeLabel(null)
    rootRef.current?.focus()

    let ids = new Set(selectionRef.current)
    // A press in the band along the border resizes, as on the handles outside it.
    const alone = !ids.has(node.id) || ids.size === 1
    const band = RESIZE_BAND * zoomMultiplier(viewportRef.current.zoom)
    const handle = !readOnlyRef.current && !e.shiftKey && alone ? resizeHandleAt(nodeRect(node), worldAt(e), band) : null
    if (handle) { onResizeStart(e, node, handle); return }
    let toggleOff: string | undefined
    if (e.shiftKey) {
      if (selectedEdgeRef.current) { setExtraEdges(new Set([...extraEdgesRef.current, selectedEdgeRef.current])); setSelectedEdge(null) }
      // Shift on a selected card drags the selection along one axis; a Shift-click without movement deselects it.
      if (ids.has(node.id)) toggleOff = node.id
      else ids.add(node.id)
      replaceSelection(ids, { keepEdges: true })
    } else {
      setSelectedEdge(null)
      if (!ids.has(node.id)) ids = new Set([node.id])
      replaceSelection(ids)
    }
    // Read-only: selection is allowed, but never start a move.
    if (readOnlyRef.current || !ids.size) return

    gestureStartRef.current = modelRef.current
    const it: Extract<Interaction, { type: 'drag' }> = {
      type: 'drag',
      selected: ids,
      sources: expandWithGroups(ids),
      primary: ids.has(node.id) ? node.id : [...ids][0],
      startWorld: worldAt(e),
      startScreen: localPoint(e.clientX, e.clientY),
      moved: false,
      engaged: false,
      cloned: cloneKey(e),
      copyIds: new Map(),
      toggleOff
    }
    if (it.cloned) {
      const base = dragBase(it)
      setModelBoth(base.data)
      replaceSelection(base.selected)
      it.moved = true
    }
    setInteraction(it)
  }

  const onResizeStart = (e: React.PointerEvent, node: CanvasNode, handle: ResizeHandle): void => {
    e.stopPropagation()
    if (readOnlyRef.current || e.button !== 0) return
    e.preventDefault()
    capturePointer(rootRef.current, e.pointerId)
    // A menu still open closes on this press, as on any other press on the board; otherwise the card keeps its text focus.
    if (menuOpen()) rootRef.current?.focus()
    replaceSelection(new Set([node.id]))
    setSelectedEdge(null)
    gestureStartRef.current = modelRef.current
    setInteraction({ type: 'resize', id: node.id, handle, startRect: nodeRect(node), startWorld: worldAt(e), moved: false, ratio: aspectRatioOf(node) })
  }

  const onConnectStart = (e: React.PointerEvent, node: CanvasNode, side: EdgeSide): void => {
    e.stopPropagation()
    if (readOnlyRef.current || e.button !== 0) return
    e.preventDefault()
    capturePointer(rootRef.current, e.pointerId)
    // The board takes focus, so an open menu closes and the drop menu returns focus here.
    rootRef.current?.focus()
    const anchor = sideAnchor(nodeRect(node), side)
    // Drawing a connection clears the selection, as in the reference.
    replaceSelection(new Set())
    setSelectedEdge(null)
    connectSeq.current++
    setInteraction({ type: 'connect', fromNode: node.id, fromSide: side, fromAnchor: anchor })
    setPreview({ fromNode: node.id, from: anchor, fromSide: side, to: anchor })
  }

  const startReconnect = (sample: PointerSample, edge: CanvasEdge, end: 'from' | 'to'): void => {
    const fixed = nodeById(modelRef.current, end === 'from' ? edge.toNode : edge.fromNode)
    const moving = nodeById(modelRef.current, end === 'from' ? edge.fromNode : edge.toNode)
    if (!fixed || !moving) return
    const side = validSide(end === 'from' ? edge.toSide : edge.fromSide) ?? chooseSide(nodeRect(fixed), nodeRect(moving))
    const anchor = sideAnchor(nodeRect(fixed), side)
    capturePointer(rootRef.current, sample.pointerId)
    connectSeq.current++
    setInteraction({ type: 'connect', fromNode: fixed.id, fromSide: side, fromAnchor: anchor, edgeId: edge.id, end })
    setPreview({ fromNode: fixed.id, from: anchor, fromSide: side, to: worldAt(sample) })
  }

  const onReconnect = (e: React.PointerEvent, edge: CanvasEdge, end: 'from' | 'to'): void => {
    e.stopPropagation()
    if (readOnlyRef.current || (e.type === 'pointerdown' && e.button !== 0)) return
    e.preventDefault()
    startReconnect(sampleOf(e), edge, end)
  }

  /**
   * Press on a create-menu button. Capture is deliberately NOT taken here: it
   * retargets the compatibility mouse events too, so capturing on press would
   * swallow the button's own `click` and kill the click-to-create fallback
   * (AGENTS.md — the same bug the To-Do swipe row hit). It engages on move.
   */
  const onCreateStart = (e: React.PointerEvent, kind: CreateKind): void => {
    if (e.button !== 0 || readOnlyRef.current) return
    setInteraction({ type: 'create', kind, startScreen: localPoint(e.clientX, e.clientY), engaged: false })
  }

  // ── Gesture move ─────────────────────────────────────────────────────────────
  // Snap to the grid you can actually see: the spacing steps with zoom, so a
  // card dropped while zoomed out lands on the coarse dots under the cursor
  // rather than on a fine grid nothing is drawing — which is why the spacing
  // is not a setting: a number the user picks cannot track the zoom.
  const snapAllowed = (sample: PointerSample): boolean => !spaceRef.current && !noSnapKey(sample)
  const grid = (sample: PointerSample): number => settings().snapToGrid && snapAllowed(sample) ? gridSpacing(viewportRef.current.zoom) : 0

  /** Where a connection being dragged would land: the nearest card side within the snap distance. */
  const connectHit = (it: Extract<Interaction, { type: 'connect' }>, world: Point): { node: CanvasNode; side: EdgeSide } | null => {
    const data = modelRef.current
    const from = nodeById(data, it.fromNode)
    if (!from) return null
    const related = (n: CanvasNode): boolean => n.id === it.fromNode || (n.type === 'group' && (rectContains(n, from) || (from.type === 'group' && rectContains(from, n))))
    return connectTarget(data.nodes, world, CONNECT_SNAP_DISTANCE, related)
  }

  const handleMove = (sample: PointerSample): void => {
    const it = interactionRef.current
    if (!it) return
    if (it.type === 'drag' && !it.engaged && (sample.buttons & 1) === 0) {
      cancelInteraction()
      return
    }
    const screen = localPoint(sample.clientX, sample.clientY)
    if (it.type === 'edge') {
      if (Math.hypot(screen.x - it.startScreen.x, screen.y - it.startScreen.y) < MOVE_THRESHOLD) return
      const from = nodeById(modelRef.current, it.edge.fromNode)
      const to = nodeById(modelRef.current, it.edge.toNode)
      if (!from || !to) { setInteraction(null); return }
      const start = screenToWorld(viewportRef.current, it.startScreen.x, it.startScreen.y)
      const fromAnchor = sideAnchor(nodeRect(from), validSide(it.edge.fromSide) ?? chooseSide(nodeRect(from), nodeRect(to)))
      const toAnchor = sideAnchor(nodeRect(to), validSide(it.edge.toSide) ?? chooseSide(nodeRect(to), nodeRect(from)))
      const end = nearerEnd(start, fromAnchor, toAnchor)
      // The press selected the connection; dragging it into a reconnect gives back the selection from before the press.
      if (!it.wasSelected) { replaceSelection(it.before.nodes); setSelectedEdge(it.before.edge); setExtraEdges(it.before.extra) }
      startReconnect(sample, it.edge, end)
      return
    }
    if (it.type === 'create-rect') {
      setMarquee(rectFromPoints(it.startScreen, screen))
      return
    }
    if (it.type === 'pan') {
      if (it.context && !it.context.moved) {
        if (Math.hypot(screen.x - it.startScreen.x, screen.y - it.startScreen.y) < MOVE_THRESHOLD) return
        it.context.moved = true
        setPanning(true)
      }
      setViewport({ ...it.origin, x: it.origin.x + (screen.x - it.startScreen.x), y: it.origin.y + (screen.y - it.startScreen.y) })
      return
    }
    if (it.type === 'marquee') {
      setMarquee(rectFromPoints(it.startScreen, screen))
      return
    }
    const world = screenToWorld(viewportRef.current, screen.x, screen.y)
    if (it.type === 'create') {
      if (!it.engaged) {
        if (Math.hypot(screen.x - it.startScreen.x, screen.y - it.startScreen.y) < MOVE_THRESHOLD) return
        it.engaged = true
        capturePointer(rootRef.current, sample.pointerId)
      }
      const size = GHOST_SIZE[it.kind]
      const raw = { x: world.x - size.width / 2, y: world.y - size.height / 2, width: size.width, height: size.height }
      let dx = 0
      let dy = 0
      const guides: SnapGuide[] = []
      if (snapAllowed(sample) && settings().snapToObjects) {
        const visible = visibleWorld()
        const res = snapToObjects(raw, modelRef.current.nodes.filter((n) => n.type !== 'group' && inView(n, visible)), snapDistance(viewportRef.current.zoom))
        dx = res.dx
        dy = res.dy
        guides.push(...res.guides)
      }
      const g = grid(sample)
      if (g) {
        if (dx === 0) dx = snapValue(raw.x, g) - raw.x
        if (dy === 0) dy = snapValue(raw.y, g) - raw.y
      }
      it.at = { ...raw, x: raw.x + dx, y: raw.y + dy }
      const corner = worldToScreen(viewportRef.current, it.at.x, it.at.y)
      setSnapGuides(guides)
      setGhost({ kind: it.kind, x: corner.x, y: corner.y })
      return
    }
    if (it.type === 'connect') {
      const hit = connectHit(it, world)
      setPreview(hit
        ? { fromNode: it.fromNode, from: it.fromAnchor, fromSide: it.fromSide, to: sideAnchor(hit.node, hit.side), toSide: hit.side, target: hit.node.id }
        : { fromNode: it.fromNode, from: it.fromAnchor, fromSide: it.fromSide, to: world })
      return
    }
    if (it.type === 'drag') {
      if (!it.engaged && Math.hypot(screen.x - it.startScreen.x, screen.y - it.startScreen.y) >= MOVE_THRESHOLD) {
        it.engaged = true
        it.moved = true
        capturePointer(rootRef.current, sample.pointerId)
      }
      // The clone key works mid-drag too: press it to leave the originals and drag copies, release it to drag the originals again.
      const wantClone = cloneKey(sample)
      const toggled = it.engaged && wantClone !== it.cloned
      if (toggled) it.cloned = wantClone
      if (!it.moved) return
      const base = dragBase(it)
      if (toggled) replaceSelection(base.selected)
      setDraggingIds((current) => current.size === base.moving.size && [...base.moving].every((id) => current.has(id)) ? current : new Set(base.moving))
      let dx = world.x - it.startWorld.x
      let dy = world.y - it.startWorld.y
      // Shift holds the move on its dominant axis; the held axis snaps to nothing, as in the reference.
      const held = sample.shiftKey ? (Math.abs(dx) >= Math.abs(dy) ? 'y' : 'x') : null
      if (held === 'y') dy = 0
      else if (held === 'x') dx = 0
      const movingNodes = base.data.nodes.filter((n) => base.moving.has(n.id))
      const startBounds = boundsOf(movingNodes)
      let guides: SnapGuide[] = []
      let snappedX = false
      let snappedY = false
      if (snapAllowed(sample) && settings().snapToObjects && startBounds) {
        // The snap source is the moving set — only its outermost groups when
        // groups move — and the targets are what is on screen: other cards, or
        // other groups when groups move.
        const groups = movingNodes.filter((n) => n.type === 'group')
        const sources = groups.length ? groups.filter((g) => !groups.some((o) => o !== g && rectContains(o, g))) : movingNodes
        const visible = visibleWorld()
        const targets = base.data.nodes.filter((n) => !base.moving.has(n.id) && (groups.length ? n.type === 'group' : n.type !== 'group') && inView(n, visible))
        const res = snapToObjects(sources.map((n) => ({ x: n.x + dx, y: n.y + dy, width: n.width, height: n.height })), targets, snapDistance(viewportRef.current.zoom))
        if (held !== 'x' && (res.dx !== 0 || res.guides.some((g) => g.orientation === 'v'))) { dx += res.dx; snappedX = true }
        if (held !== 'y' && (res.dy !== 0 || res.guides.some((g) => g.orientation === 'h'))) { dy += res.dy; snappedY = true }
        guides = res.guides.filter((g) => (g.orientation === 'v' ? held !== 'x' : held !== 'y'))
      }
      if (startBounds) ({ dx, dy } = gridSnapSet(startBounds, dx, dy, grid(sample), { x: !snappedX, y: !snappedY }))
      const positions = new Map<string, Point>()
      for (const n of movingNodes) positions.set(n.id, { x: n.x + dx, y: n.y + dy })
      setSnapGuides(guides)
      setModelBoth(setNodePositions(base.data, positions))
      return
    }
    if (it.type === 'resize') {
      it.moved = true
      const visible = visibleWorld()
      const targets = snapAllowed(sample) && settings().snapToObjects
        ? gestureStartRef.current.nodes.filter((n) => n.id !== it.id && !selectionRef.current.has(n.id) && inView(n, visible))
        : []
      const { rect, guides } = snapResize(it.startRect, it.handle, world.x - it.startWorld.x, world.y - it.startWorld.y, {
        min: MIN_NODE,
        targets,
        threshold: snapDistance(viewportRef.current.zoom),
        grid: grid(sample),
        keepAspectRatio: it.ratio ?? false
      })
      setSnapGuides(guides)
      setModelBoth(setNodeRect(gestureStartRef.current, it.id, rect))
    }
  }

  const onRootPointerMove = (e: React.PointerEvent): void => {
    if (!interactionRef.current) return
    lastSampleRef.current = sampleOf(e)
    handleMove(lastSampleRef.current)
  }

  // ── Auto-pan: a gesture held near the pane edge scrolls the board ───────────
  React.useEffect(() => {
    if (!interacting) return
    const win = rootRef.current?.ownerDocument.defaultView
    if (!win) return
    const timer = win.setInterval(() => {
      const it = interactionRef.current
      const sample = lastSampleRef.current
      if (!it || !sample) return
      const active = (it.type === 'drag' && it.engaged) || it.type === 'resize' || it.type === 'connect' || (it.type === 'create' && it.engaged)
      if (!active) return
      const size = viewportSize()
      if (!size || size.width <= 0 || size.height <= 0) return
      const p = localPoint(sample.clientX, sample.clientY)
      const zoom = viewportRef.current.zoom
      const delta = autoPanDelta(p.x, p.y, size, zoom)
      if (!delta) return
      panViewport(-delta.x * zoom, -delta.y * zoom)
      handleMove(sample)
    }, AUTO_PAN_INTERVAL_MS)
    return () => win.clearInterval(timer)
  })

  // ── Gesture up ───────────────────────────────────────────────────────────────
  const onRootPointerUp = (e: React.PointerEvent): void => {
    const it = interactionRef.current
    setInteraction(null)
    lastSampleRef.current = null
    if (snapGuides.length) setSnapGuides([])
    if (draggingIds.size) setDraggingIds(new Set())
    setPanning(false)
    if (!it) return
    if (it.type === 'pan') {
      if (it.context?.moved) suppressMenuRef.current = true
      else if (it.context?.menu) onContextMenuAt(it.context.target, it.context.client)
      return
    }
    if (it.type === 'edge') {
      if (it.wasSelected && !readOnlyRef.current) setEditingEdgeLabel(it.edge.id)
      return
    }
    if (it.type === 'create-rect') {
      const screen = localPoint(e.clientX, e.clientY)
      setMarquee(null)
      const a = screenToWorld(viewportRef.current, it.startScreen.x, it.startScreen.y)
      const b = screenToWorld(viewportRef.current, screen.x, screen.y)
      const box = rectFromPoints(a, b)
      if (box.width >= MIN_NODE && box.height >= MIN_NODE) onCreateRect(box, { x: e.clientX, y: e.clientY })
      return
    }
    if (it.type === 'create') {
      setGhost(null)
      // Not engaged = a plain click; the button's own onClick creates it centered.
      // A drag creates only when dropped inside the pane.
      if (!it.engaged) return
      const screen = localPoint(e.clientX, e.clientY)
      const size = viewportSize()
      if (size && size.width > 0 && (screen.x < 0 || screen.y < 0 || screen.x > size.width || screen.y > size.height)) return
      addOfKind(it.kind, it.at ? { x: it.at.x + it.at.width / 2, y: it.at.y + it.at.height / 2 } : worldAt(e))
      return
    }
    if (it.type === 'marquee') {
      const screen = localPoint(e.clientX, e.clientY)
      const a = screenToWorld(viewportRef.current, it.startScreen.x, it.startScreen.y)
      const b = screenToWorld(viewportRef.current, screen.x, screen.y)
      const box = rectFromPoints(a, b)
      setMarquee(null)
      if (box.width < 2 && box.height < 2) return
      const hits = marqueeHits(modelRef.current.nodes, box)
      replaceSelection(it.toggle ? toggleSelection(it.start, hits) : new Set(hits), { keepEdges: it.toggle })
      return
    }
    if (it.type === 'connect') {
      const hit = connectHit(it, worldAt(e))
      if (hit) {
        setPreview(null)
        const data = modelRef.current
        if (it.edgeId) {
          apply({ ...data, edges: data.edges.map((existing) => existing.id !== it.edgeId ? existing : {
            ...existing,
            ...(it.end === 'from' ? { fromNode: hit.node.id, fromSide: hit.side } : { toNode: hit.node.id, toSide: hit.side })
          }) }, 'Reconnect cards')
        } else {
          apply({ ...data, edges: [...data.edges, { id: genId(), fromNode: it.fromNode, fromSide: it.fromSide, toNode: hit.node.id, toSide: hit.side }] }, 'Connect cards')
        }
      } else if (it.edgeId) {
        setPreview(null)
        apply(removeEdges(modelRef.current, new Set([it.edgeId])), 'Detach connection')
        setSelectedEdge(null)
      } else {
        const seq = connectSeq.current
        onConnectDrop({ node: it.fromNode, side: it.fromSide }, worldAt(e), { x: e.clientX, y: e.clientY }, () => { if (connectSeq.current === seq) setPreview(null) })
      }
      return
    }
    if (it.type === 'drag' && !it.moved && it.toggleOff) {
      const ids = new Set(selectionRef.current)
      ids.delete(it.toggleOff)
      replaceSelection(ids, { keepEdges: true })
      return
    }
    if ((it.type === 'drag' || it.type === 'resize') && it.moved) {
      setModelBoth(normalizeCanvas(modelRef.current))
      const label = it.type === 'resize' ? uiText('auto.fd41e3156204') : it.cloned ? 'Duplicate cards' : uiText('auto.7a727a73ce56')
      pushUndo(label, gestureStartRef.current, modelRef.current)
      scheduleSave(modelRef.current)
    }
    // The click that ends a resize over its card toggles that card with Shift, as a Shift-click does.
    if (it.type === 'resize' && e.shiftKey) {
      const node = nodeById(modelRef.current, it.id)
      const at = worldAt(e)
      if (node && pointInRect(at.x, at.y, nodeRect(node))) {
        const ids = new Set(selectionRef.current)
        ids.delete(it.id)
        replaceSelection(ids)
      }
    }
  }

  /**
   * The context menu event: held back while a right-press may still become a
   * board drag (macOS sends it on press), swallowed after one. True when the
   * caller must not open its menu now.
   */
  const deferContextMenu = (): boolean => {
    const it = interactionRef.current
    if (it?.type === 'pan' && it.context) {
      if (!it.context.moved) it.context.menu = true
      return true
    }
    if (suppressMenuRef.current) { suppressMenuRef.current = false; return true }
    return false
  }

  const cancelInteraction = (): void => {
    const interaction = interactionRef.current
    if (interaction?.type === 'drag' || interaction?.type === 'resize') setModelBoth(gestureStartRef.current)
    if (interaction?.type === 'drag' && interaction.cloned) replaceSelection(interaction.selected)
    setInteraction(null)
    lastSampleRef.current = null
    setPreview(null); setMarquee(null); setDraggingIds(new Set()); setSnapGuides([]); setGhost(null); setPanning(false)
  }

  // A card press that has neither moved nor duplicated has changed nothing; its release can land outside the Canvas
  // (a sidebar opening under the pointer), and a buttonless move already ends it.
  const isInteracting = (): boolean => { const it = interactionRef.current; return it !== null && !(it.type === 'drag' && !it.engaged && !it.cloned) }
  return { interacting, isInteracting, marquee, preview, setPreview, ghost, snapGuides, draggingIds, panning, onRootPointerDown, onRootPointerMove, onRootPointerUp, onNodePointerDown, onResizeStart, onConnectStart, onReconnect, onCreateStart, onEdgePointerDown, onSelectionPointerDown, cancelInteraction, deferContextMenu }
}
