/**
 * Pure 2-D geometry for the infinite canvas: the screen↔world viewport
 * transform, rect math/hit-testing, edge anchor + bezier/arrow geometry, content
 * bounds + fit-to-view, and grid snapping. React-free, unit-tested
 * (`plugins/canvas/tests/geometry.test.ts`).
 *
 * The world layer is a single CSS-`transform`ed element: a world point `(wx,wy)`
 * maps to the screen as `wx*zoom + x`, so edges/arrows are drawn directly in
 * world units inside that element (they pan/zoom with the nodes for free).
 */
import type { CanvasNode, EdgeSide } from './canvasModel'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** `x`/`y` = screen-space translation of the world origin; `zoom` = scale. */
export interface Viewport {
  x: number
  y: number
  zoom: number
}

/**
 * Zoom is stored as a scale but reasoned about in **log2**: the zoom exponent is
 * clamped to `[-4, 1]` and `scale = 2 ** zoom`. Matching the bounds matters as
 * much as matching the curve — a board that zooms to 4× when other JSON Canvas
 * editors stop at 2× feels wrong long before you notice the number.
 */
export const MIN_ZOOM_LOG2 = -4
export const MAX_ZOOM_LOG2 = 1
export const MIN_ZOOM = 2 ** MIN_ZOOM_LOG2 // 0.0625
export const MAX_ZOOM = 2 ** MAX_ZOOM_LOG2 // 2

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

/**
 * World units between background dots, stepped so the **screen** density stays
 * roughly constant instead of collapsing into a haze as you zoom out. The
 * thresholds switch on the log2 zoom:
 *
 * ```
 * zoom < -3.3 → 160   zoom < -2.16 → 80   zoom < -0.91 → 40   else → 20
 * ```
 *
 * A fixed spacing (what this canvas had) multiplies straight through by the
 * scale, so at 0.1× a 24-unit grid lands dots 2.4px apart — solid grey — and at
 * 4× it strands them 96px apart. Stepping is the whole trick.
 */
export function gridSpacing(zoom: number): number {
  const log2 = Math.log2(zoom)
  if (log2 < -3.3) return 160
  if (log2 < -2.16) return 80
  if (log2 < -0.91) return 40
  return 20
}

/**
 * The chrome multiplier for things that must not shrink with the board — resize
 * handles, ports, edge labels. `sqrt(1 / zoom)` rather than `1 / zoom`, so
 * chrome shrinks *some* of the way with the content instead of staying pinned
 * at a fixed screen size.
 */
export function zoomMultiplier(zoom: number): number {
  return Math.sqrt(1 / zoom)
}

/**
 * The multiplier shown while the view moves: it keeps `shown` until the exact
 * value is an eighth of an octave away (a quarter octave of zoom). Every change
 * restyles each card and connection on the board, so a zoom gesture restyles
 * them a few times instead of every frame (G-22); the view settles on `exact`.
 */
export function steppedZoomMultiplier(shown: number, exact: number): number {
  return Math.abs(Math.log2(exact / shown)) < 1 / 8 ? shown : exact
}

export function worldToScreen(v: Viewport, wx: number, wy: number): Point {
  return { x: wx * v.zoom + v.x, y: wy * v.zoom + v.y }
}

export function screenToWorld(v: Viewport, sx: number, sy: number): Point {
  return { x: (sx - v.x) / v.zoom, y: (sy - v.y) / v.zoom }
}

/** Pan by a screen-space delta. */
export function panBy(v: Viewport, dx: number, dy: number): Viewport {
  return { ...v, x: v.x + dx, y: v.y + dy }
}

/** Zoom by `factor` keeping the world point under the screen pivot fixed. */
export function zoomAt(v: Viewport, pivotX: number, pivotY: number, factor: number): Viewport {
  const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM)
  const world = screenToWorld(v, pivotX, pivotY)
  return { zoom, x: pivotX - world.x * zoom, y: pivotY - world.y * zoom }
}

/**
 * Zoom by `steps` **log2 octaves** about a screen pivot — `+1` doubles, `-1`
 * halves, and the same input always travels the same visual distance whether you
 * are at 0.1× or at 2×. That evenness is what a multiply-by-1.2 stepper cannot
 * give you near the ends of the range.
 */
export function zoomBy(v: Viewport, pivotX: number, pivotY: number, steps: number): Viewport {
  return zoomAt(v, pivotX, pivotY, 2 ** steps)
}

export function nodeRect(node: { x: number; y: number; width: number; height: number }): Rect {
  return { x: node.x, y: node.y, width: node.width, height: node.height }
}

export function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

/** True when `inner` is entirely inside `outer`. */
export function rectContains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  )
}

/** A normalized rect from two corner points (any order). */
export function rectFromPoints(a: Point, b: Point): Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

/**
 * World-space midpoint of a rect's side.
 *
 * Total on purpose: an exhaustive switch returns `undefined` for a side outside
 * the enum, and the caller then reads `.x` off it and takes the whole canvas
 * down. A `.canvas` written by another tool is untrusted input, so this falls
 * back to `right` instead of trusting the type.
 */
export function sideAnchor(r: Rect, side: EdgeSide): Point {
  switch (side) {
    case 'top':
      return { x: r.x + r.width / 2, y: r.y }
    case 'bottom':
      return { x: r.x + r.width / 2, y: r.y + r.height }
    case 'left':
      return { x: r.x, y: r.y + r.height / 2 }
    case 'right':
    default:
      return { x: r.x + r.width, y: r.y + r.height / 2 }
  }
}

/** Outward unit normal of a side (the direction an edge leaves the node). */
export function sideNormal(side: EdgeSide): Point {
  switch (side) {
    case 'top':
      return { x: 0, y: -1 }
    case 'bottom':
      return { x: 0, y: 1 }
    case 'left':
      return { x: -1, y: 0 }
    case 'right':
    default:
      return { x: 1, y: 0 }
  }
}

/**
 * The side of `from` that the line from its centre to the centre of `to`
 * leaves through (a line through a corner counts as left or right): the side
 * an edge stored without sides is drawn and saved with.
 */
export function chooseSide(from: Rect, to: Rect): EdgeSide {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2)
  const dy = to.y + to.height / 2 - (from.y + from.height / 2)
  if (Math.abs(dx) * from.height >= Math.abs(dy) * from.width) return dx >= 0 ? 'right' : 'left'
  return dy >= 0 ? 'bottom' : 'top'
}

/** Cubic-bezier path string between two anchors, bowing out along side normals. */
export function bezierPath(from: Point, fromSide: EdgeSide, to: Point, toSide: EdgeSide): string {
  const [c1, c2] = bezierControls(from, fromSide, to, toSide)
  return `M ${from.x} ${from.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${to.x} ${to.y}`
}

/**
 * How far a connector's control points sit out along the side normals:
 * `clamp(distance · factor, min, max)` world units, the distance taken between
 * the two lead points (measured live on 36 connections).
 */
export const EDGE_CONTROL_FACTOR = 0.5
export const EDGE_CONTROL_MIN = 70
export const EDGE_CONTROL_MAX = 150
/** World units a connector runs straight out of each card before it bends. */
export const EDGE_LEAD = 7

/** The two cubic control points {@link bezierPath} bows through. */
function bezierControls(from: Point, fromSide: EdgeSide, to: Point, toSide: EdgeSide): [Point, Point] {
  const dist = Math.hypot(to.x - from.x, to.y - from.y)
  const d = clamp(dist * EDGE_CONTROL_FACTOR, EDGE_CONTROL_MIN, EDGE_CONTROL_MAX)
  const n1 = sideNormal(fromSide)
  const n2 = sideNormal(toSide)
  return [
    { x: from.x + n1.x * d, y: from.y + n1.y * d },
    { x: to.x + n2.x * d, y: to.y + n2.y * d }
  ]
}

/**
 * The point at t=0.5 on the same curve {@link bezierPath} draws — where an edge
 * label belongs. The straight-line midpoint drifts off a bowed connector, so the
 * label is anchored to the curve instead.
 *
 * Closed form for a cubic at t=0.5: `(P0 + 3·P1 + 3·P2 + P3) / 8`.
 */
export function bezierMidpoint(from: Point, fromSide: EdgeSide, to: Point, toSide: EdgeSide): Point {
  const [c1, c2] = bezierControls(from, fromSide, to, toSide)
  return {
    x: (from.x + 3 * c1.x + 3 * c2.x + to.x) / 8,
    y: (from.y + 3 * c1.y + 3 * c2.y + to.y) / 8
  }
}

/**
 * Three points of the arrowhead triangle at `tip`, opening away from the node
 * along the side's outward normal (so the tip sits on the node border).
 */
export function arrowPoints(tip: Point, side: EdgeSide, size: number): string {
  const n = sideNormal(side)
  // Base center is `size` back from the tip, along the inward direction.
  const baseX = tip.x + n.x * size
  const baseY = tip.y + n.y * size
  // Perpendicular spread.
  const px = -n.y
  const py = n.x
  const half = size * 0.6
  const a = { x: baseX + px * half, y: baseY + py * half }
  const b = { x: baseX - px * half, y: baseY - py * half }
  return `${tip.x},${tip.y} ${a.x},${a.y} ${b.x},${b.y}`
}

/** Log2 zoom at or below which the board is "zoomed out": labels hide, cards show placeholders. */
export const ZOOMED_OUT_LOG2 = -1.7
/** Length and half-width of the arrowhead, in screen pixels at 100% (scaled by the zoom multiplier). */
export const ARROW_LENGTH = 10.4
export const ARROW_HALF_WIDTH = 6.5

/**
 * A connector as drawn on the board: the curve runs between two lead points
 * `lead` world units out of each card, so an arrowhead stays aligned with its
 * side however the curve bends. An end with an arrowhead starts the stroke at
 * the lead point (the arrowhead covers the rest); an end without one draws the
 * straight anchor→lead segment, so the line still meets the card.
 */
export function edgePath(
  from: Point,
  fromSide: EdgeSide,
  to: Point,
  toSide: EdgeSide,
  lead: number,
  arrows: { from: boolean; to: boolean } = { from: false, to: true }
): { path: string; mid: Point; start: Point; end: Point; box: Rect } {
  const n1 = sideNormal(fromSide)
  const n2 = sideNormal(toSide)
  const start = { x: from.x + n1.x * lead, y: from.y + n1.y * lead }
  const end = { x: to.x + n2.x * lead, y: to.y + n2.y * lead }
  const [c1, c2] = bezierControls(start, fromSide, end, toSide)
  const head = arrows.from ? `M ${start.x} ${start.y}` : `M ${from.x} ${from.y} L ${start.x} ${start.y}`
  const tail = arrows.to ? '' : ` L ${to.x} ${to.y}`
  return {
    path: `${head} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end.x} ${end.y}${tail}`,
    mid: bezierMidpoint(start, fromSide, end, toSide),
    start,
    end,
    // A cubic stays inside its control polygon, so this box holds the whole line.
    box: boundsOfPoints([from, start, c1, c2, end, to])
  }
}

function boundsOfPoints(points: readonly Point[]): Rect {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** The arrowhead triangle with its tip on `tip`, opening outward along `side`, scaled by `zm`. */
export function arrowHead(tip: Point, side: EdgeSide, zm: number): string {
  const n = sideNormal(side)
  const baseX = tip.x + n.x * ARROW_LENGTH * zm
  const baseY = tip.y + n.y * ARROW_LENGTH * zm
  const half = ARROW_HALF_WIDTH * zm
  return `${tip.x},${tip.y} ${baseX - n.y * half},${baseY + n.x * half} ${baseX + n.y * half},${baseY - n.x * half}`
}

/** Bounding rect of every node, or null when there are none. */
export function boundsOf(nodes: readonly CanvasNode[]): Rect | null {
  if (nodes.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of nodes) {
    minX = Math.min(minX, n.x)
    minY = Math.min(minY, n.y)
    maxX = Math.max(maxX, n.x + n.width)
    maxY = Math.max(maxY, n.y + n.height)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/**
 * Fit margin: the bounds take up 1/1.1 of the pane, so the margin is 10% of
 * the board on screen — it scales with what is shown instead of a fixed pixel
 * border that is a lot on a phone-sized pane and nothing on a wall display.
 */
export const FIT_MARGIN = 1.1

/** A viewport that fits `bounds` into a `width`×`height` pane with {@link FIT_MARGIN}, never above 100%. */
export function fitView(bounds: Rect, width: number, height: number): Viewport {
  const zx = bounds.width > 0 ? width / (FIT_MARGIN * bounds.width) : Infinity
  const zy = bounds.height > 0 ? height / (FIT_MARGIN * bounds.height) : Infinity
  const zoom = clamp(Math.min(zx, zy, 1), MIN_ZOOM, 1)
  const cx = bounds.x + bounds.width / 2
  const cy = bounds.y + bounds.height / 2
  return { zoom, x: width / 2 - cx * zoom, y: height / 2 - cy * zoom }
}

export function snap(value: number, grid: number): number {
  return grid > 0 ? Math.round(value / grid) * grid : value
}

/**
 * How close, in screen pixels, an edge must come to snap — object snap and
 * resize snap use it. In world units it is {@link snapDistance}.
 */
export const SNAP_SCREEN_PX = 15
/** How close a dragged connection must come to a card to snap to it, in world units on each axis, whatever the zoom. */
export const CONNECT_SNAP_DISTANCE = 15

/** {@link SNAP_SCREEN_PX} in world units at `zoom`, rounded up. */
export function snapDistance(zoom: number): number {
  return Math.ceil(SNAP_SCREEN_PX / zoom)
}

/**
 * An alignment guide drawn while snapping: the two matched points (the moving
 * rect's and the target's, both on the snapped line), marked with dots and
 * joined by a thin line.
 */
export interface SnapGuide {
  orientation: 'v' | 'h'
  x1: number
  y1: number
  x2: number
  y2: number
}

/** Result of {@link snapToObjects}: a position nudge plus the guides to draw. */
export interface ObjectSnap {
  dx: number
  dy: number
  guides: SnapGuide[]
}

/** The lines a rect offers to snapping on one axis: its start, centre and end. */
function axisLines(r: Rect, axis: 'x' | 'y'): number[] {
  return axis === 'x' ? [r.x, r.x + r.width / 2, r.x + r.width] : [r.y, r.y + r.height / 2, r.y + r.height]
}

/**
 * The guide joining a moving rect to the target it snapped to along `line`:
 * between their facing edges when they are apart, between their centres when
 * they overlap on the other axis.
 */
function guideBetween(orientation: 'v' | 'h', line: number, moving: Rect, target: Rect): SnapGuide {
  const lo = (r: Rect): number => orientation === 'v' ? r.y : r.x
  const size = (r: Rect): number => orientation === 'v' ? r.height : r.width
  const a0 = lo(moving)
  const a1 = a0 + size(moving)
  const b0 = lo(target)
  const b1 = b0 + size(target)
  const [p, q] = b0 >= a1 ? [a1, b0] : b1 <= a0 ? [a0, b1] : [a0 + size(moving) / 2, b0 + size(target) / 2]
  return orientation === 'v' ? { orientation, x1: line, y1: p, x2: line, y2: q } : { orientation, x1: p, y1: line, x2: q, y2: line }
}

/**
 * "Snap to objects": nudge the moving set so that one start/centre/end line of
 * any moving rect lands on the matching line of a target, within `threshold`
 * world units. The smallest nudge per axis wins (0 when nothing is close);
 * every source/target pair that ends up aligned on the snapped line gets a
 * guide. Pure — unit-tested.
 */
export function snapToObjects(moving: Rect | readonly Rect[], targets: readonly Rect[], threshold: number): ObjectSnap {
  const sources = Array.isArray(moving) ? moving as readonly Rect[] : [moving as Rect]
  const best = { x: null as { delta: number; line: number } | null, y: null as { delta: number; line: number } | null }
  for (const axis of ['x', 'y'] as const) {
    for (const source of sources) {
      const anchors = axisLines(source, axis)
      for (const target of targets) {
        for (const line of axisLines(target, axis)) {
          for (const a of anchors) {
            const delta = line - a
            const current = best[axis]
            if (Math.abs(delta) <= threshold && (!current || Math.abs(delta) < Math.abs(current.delta))) best[axis] = { delta, line }
          }
        }
      }
    }
  }
  const dx = best.x ? best.x.delta : 0
  const dy = best.y ? best.y.delta : 0
  const guides: SnapGuide[] = []
  const moved = sources.map((r) => ({ x: r.x + dx, y: r.y + dy, width: r.width, height: r.height }))
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6
  for (const axis of ['x', 'y'] as const) {
    const hit = best[axis]
    if (!hit) continue
    const lineAt = hit.line
    let added: SnapGuide | null = null
    for (const target of targets) {
      if (!axisLines(target, axis).some((l) => near(l, lineAt))) continue
      for (const source of moved) {
        if (!axisLines(source, axis).some((l) => near(l, lineAt))) continue
        const guide = guideBetween(axis === 'x' ? 'v' : 'h', lineAt, source, target)
        const length = Math.abs(guide.x2 - guide.x1) + Math.abs(guide.y2 - guide.y1)
        if (!added || length < Math.abs(added.x2 - added.x1) + Math.abs(added.y2 - added.y1)) added = guide
      }
    }
    if (added) guides.push(added)
  }
  return { dx, dy, guides }
}

/**
 * Grid snap for a moving set: shift the whole set so its bounding box's
 * top-left lands on the grid, on each axis that moved and that object snap did
 * not already take. Rounding every card separately would collapse the
 * selection's own off-grid offsets.
 */
export function gridSnapSet(start: Rect, dx: number, dy: number, grid: number, axes: { x: boolean; y: boolean } = { x: true, y: true }): { dx: number; dy: number } {
  return {
    dx: axes.x && dx !== 0 && grid > 0 ? snap(start.x + dx, grid) - start.x : dx,
    dy: axes.y && dy !== 0 && grid > 0 ? snap(start.y + dy, grid) - start.y : dy
  }
}

/**
 * Half the width of a card's resize band, in world units at zoom multiplier 1:
 * the band straddles the border, so a press up to this far inside the card
 * resizes instead of moving it.
 */
export const RESIZE_BAND = 10

/**
 * The resize handle a press at `p` inside `rect` lands on, or null when it is
 * farther than `band` from every edge. Near two edges it is the corner; a card
 * narrower than two bands gives the press to its nearer edge.
 */
export function resizeHandleAt(rect: Rect, p: Point, band: number): ResizeHandle | null {
  const left = p.x - rect.x, right = rect.x + rect.width - p.x
  const top = p.y - rect.y, bottom = rect.y + rect.height - p.y
  if (Math.min(left, right, top, bottom) < 0) return null
  const h = Math.min(left, right) <= band ? (left <= right ? 'w' : 'e') : ''
  const v = Math.min(top, bottom) <= band ? (top <= bottom ? 'n' : 's') : ''
  return (v + h || null) as ResizeHandle | null
}

/**
 * The largest whole-number size of `ratio` (width/height) that fits inside
 * `box`, top-left corner kept: a media card settling to its file's shape.
 */
export function fitRatio(box: { width: number; height: number }, ratio: number): { width: number; height: number } {
  return box.width / box.height > ratio
    ? { width: Math.round(box.height * ratio), height: box.height }
    : { width: box.width, height: Math.round(box.width / ratio) }
}

/** All 8 resize-handle directions (corners + edge midpoints). */
export const RESIZE_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type ResizeHandle = (typeof RESIZE_HANDLES)[number]

/**
 * Apply a resize-handle drag (`dx`/`dy` in world units) to a starting rect.
 * `keepAspectRatio` is `true` to hold the start rect's ratio or a number to
 * hold that width/height ratio (a picture's natural shape); a side handle then
 * grows the other axis about its centre. The opposite edge never moves.
 */
export function resizeRect(start: Rect, handle: ResizeHandle, dx: number, dy: number, min: number, keepAspectRatio: boolean | number = false): Rect {
  let { x, y, width, height } = start
  if (handle.includes('e')) width = start.width + dx
  if (handle.includes('s')) height = start.height + dy
  if (handle.includes('w')) {
    width = start.width - dx
    x = start.x + dx
  }
  if (handle.includes('n')) {
    height = start.height - dy
    y = start.y + dy
  }
  const ratio = typeof keepAspectRatio === 'number' ? keepAspectRatio : keepAspectRatio && start.width > 0 && start.height > 0 ? start.width / start.height : 0
  if (ratio > 0 && Number.isFinite(ratio)) {
    const horizontal = handle.includes('e') || handle.includes('w')
    const vertical = handle.includes('n') || handle.includes('s')
    const byWidth = horizontal && (!vertical || Math.abs(width / start.width - 1) >= Math.abs(height / start.height - 1))
    const w = Math.max(byWidth ? width : height * ratio, min, min * ratio)
    const h = w / ratio
    x = handle.includes('w') ? start.x + start.width - w : !horizontal ? start.x + (start.width - w) / 2 : start.x
    y = handle.includes('n') ? start.y + start.height - h : !vertical ? start.y + (start.height - h) / 2 : start.y
    return { x, y, width: w, height: h }
  }
  // Clamp to a minimum, holding the opposite edge fixed.
  if (width < min) {
    if (handle.includes('w')) x = start.x + (start.width - min)
    width = min
  }
  if (height < min) {
    if (handle.includes('n')) y = start.y + (start.height - min)
    height = min
  }
  return { x, y, width, height }
}

/**
 * A resize with snapping: each moving edge snaps to the nearest start/centre/end
 * line of a target within `threshold`, else (when `grid` > 0) to the grid; then
 * the minimum size and any aspect lock apply. Guides are returned for edges
 * that stay on a target line.
 */
export function snapResize(
  start: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  options: { min: number; targets: readonly Rect[]; threshold: number; grid: number; keepAspectRatio?: boolean | number }
): { rect: Rect; guides: SnapGuide[] } {
  const { targets, threshold, grid } = options
  const snapEdge = (value: number, axis: 'x' | 'y'): { value: number; target: Rect | null } => {
    let best: { value: number; target: Rect } | null = null
    for (const target of targets)
      for (const line of axisLines(target, axis))
        if (Math.abs(line - value) <= threshold && (!best || Math.abs(line - value) < Math.abs(best.value - value))) best = { value: line, target }
    if (best) return best
    return { value: grid > 0 ? snap(value, grid) : value, target: null }
  }
  let sdx = dx
  let sdy = dy
  const hits: { orientation: 'v' | 'h'; line: number; target: Rect }[] = []
  const edge = (raw: number, axis: 'x' | 'y'): number => {
    const res = snapEdge(raw, axis)
    if (res.target) hits.push({ orientation: axis === 'x' ? 'v' : 'h', line: res.value, target: res.target })
    return res.value - raw
  }
  if (handle.includes('e')) sdx += edge(start.x + start.width + dx, 'x')
  else if (handle.includes('w')) sdx += edge(start.x + dx, 'x')
  if (handle.includes('s')) sdy += edge(start.y + start.height + dy, 'y')
  else if (handle.includes('n')) sdy += edge(start.y + dy, 'y')
  const rect = resizeRect(start, handle, sdx, sdy, options.min, options.keepAspectRatio ?? false)
  const guides = hits
    .filter((hit) => axisLines(rect, hit.orientation === 'v' ? 'x' : 'y').some((l) => Math.abs(l - hit.line) < 1e-6))
    .map((hit) => guideBetween(hit.orientation, hit.line, rect, hit.target))
  return { rect, guides }
}

// ── Centre-space view ───────────────────────────────────────────────────────

/**
 * The viewport the way JSON Canvas editors usually keep it: the world point at
 * the centre of the pane plus the log2 zoom. Size-independent, so it is what
 * gets persisted and what animations ease in.
 */
export interface CenterView {
  x: number
  y: number
  zoom: number
}

export function toCenterView(v: Viewport, width: number, height: number): CenterView {
  return { x: (width / 2 - v.x) / v.zoom, y: (height / 2 - v.y) / v.zoom, zoom: Math.log2(v.zoom) }
}

export function fromCenterView(c: CenterView, width: number, height: number): Viewport {
  const zoom = 2 ** clamp(c.zoom, MIN_ZOOM_LOG2, MAX_ZOOM_LOG2)
  return { zoom, x: width / 2 - c.x * zoom, y: height / 2 - c.y * zoom }
}

// ── Viewport animation ──────────────────────────────────────────────────────

/** Share of the remaining gap an animated viewport keeps per millisecond (about 15% closes per 10 ms). */
export const VIEWPORT_EASE_KEEP = 0.984
/** Log2-zoom gap below which the next frame lands on the target, pan included. */
export const VIEWPORT_ZOOM_EPSILON = 0.01

/**
 * One frame of an eased viewport move, `dt` milliseconds long. Easing runs in
 * centre space and log2 zoom, so a zoom does not swing the board sideways and
 * every octave takes the same time. A frame that starts less than
 * {@link VIEWPORT_ZOOM_EPSILON} from the target zoom lands exactly on `target`
 * and is `done`, so a move that keeps the zoom lands at once.
 */
export function stepViewport(current: Viewport, target: Viewport, dt: number, width: number, height: number): { viewport: Viewport; done: boolean } {
  const c = toCenterView(current, width, height)
  const t = toCenterView(target, width, height)
  if (Math.abs(c.zoom - t.zoom) < VIEWPORT_ZOOM_EPSILON) return { viewport: target, done: true }
  const keep = VIEWPORT_EASE_KEEP ** Math.max(0, dt)
  const next = { x: t.x + (c.x - t.x) * keep, y: t.y + (c.y - t.y) * keep, zoom: t.zoom + (c.zoom - t.zoom) * keep }
  return { viewport: fromCenterView(next, width, height), done: false }
}

/**
 * A classic mouse wheel, as opposed to a trackpad: no horizontal delta and a
 * legacy `wheelDeltaY` that is a whole multiple of 120 and not the −3× of
 * `deltaY` that trackpads report. Only a mouse wheel animates its zoom.
 */
export function isMouseWheel(e: { deltaX: number; deltaY: number; wheelDeltaY?: number }): boolean {
  const legacy = e.wheelDeltaY
  if (e.deltaX !== 0 || typeof legacy !== 'number' || legacy === 0) return false
  return Number.isInteger(legacy) && legacy % 120 === 0 && legacy !== -3 * e.deltaY
}

// ── Pan into view, nudge, auto-pan ──────────────────────────────────────────

/**
 * The smallest pan that brings `bounds` plus `pad` world units fully into the
 * pane, or a fit when it is larger than the pane. Returns `v` itself when the
 * bounds are already visible.
 */
export function panIntoView(v: Viewport, bounds: Rect, width: number, height: number, pad: number): Viewport {
  const left = (bounds.x - pad) * v.zoom + v.x
  const top = (bounds.y - pad) * v.zoom + v.y
  const right = (bounds.x + bounds.width + pad) * v.zoom + v.x
  const bottom = (bounds.y + bounds.height + pad) * v.zoom + v.y
  if (right - left > width || bottom - top > height) return fitView(bounds, width, height)
  const dx = left < 0 ? -left : right > width ? width - right : 0
  const dy = top < 0 ? -top : bottom > height ? height - bottom : 0
  return dx === 0 && dy === 0 ? v : panBy(v, dx, dy)
}

export type NudgeDirection = 'left' | 'right' | 'up' | 'down'

/**
 * The world delta of one arrow-key nudge: a grid step (five with Shift). With
 * grid snap on and the selection off the grid, the first press aligns to the
 * grid instead — back to the line behind for left/up, on to the next line for
 * right/down.
 */
export function nudgeDelta(bounds: Rect, direction: NudgeDirection, grid: number, big: boolean, alignToGrid: boolean): Point {
  const horizontal = direction === 'left' || direction === 'right'
  const sign = direction === 'left' || direction === 'up' ? -1 : 1
  let d = sign * grid * (big ? 5 : 1)
  if (alignToGrid && grid > 0) {
    const pos = horizontal ? bounds.x : bounds.y
    const off = pos - Math.floor(pos / grid) * grid
    if (off > 1e-6 && grid - off > 1e-6) d = sign < 0 ? -off : grid - off
  }
  return horizontal ? { x: d, y: 0 } : { x: 0, y: d }
}

/** Auto-pan: the edge zone inset, the overshoot clamp (screen px) and the speed per tick. */
export const AUTO_PAN_INSET = 30
export const AUTO_PAN_MAX = 40
export const AUTO_PAN_FACTOR = 0.5
export const AUTO_PAN_INTERVAL_MS = 1000 / 60

/**
 * How far the board scrolls per auto-pan tick, in world units, while a gesture
 * holds the pointer within {@link AUTO_PAN_INSET} of the pane edge (or past
 * it): the overshoot, clamped to {@link AUTO_PAN_MAX}, times
 * `0.5 / sqrt(scale)`. Null when the pointer is inside the zone.
 */
export function autoPanDelta(px: number, py: number, pane: { width: number; height: number }, zoom: number): Point | null {
  const over = (value: number, size: number): number => {
    const lo = AUTO_PAN_INSET
    const hi = size - AUTO_PAN_INSET
    return clamp(value < lo ? value - lo : value > hi ? value - hi : 0, -AUTO_PAN_MAX, AUTO_PAN_MAX)
  }
  const ox = over(px, pane.width)
  const oy = over(py, pane.height)
  if (ox === 0 && oy === 0) return null
  const k = AUTO_PAN_FACTOR / Math.sqrt(zoom)
  return { x: ox * k, y: oy * k }
}

// ── Hit testing, marquee, connection target ─────────────────────────────────

/** Euclidean distance from a point to a rect (0 inside). */
export function distanceToRect(p: Point, r: Rect): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width))
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height))
  return Math.hypot(dx, dy)
}

/**
 * Stacking order as drawn: a group sits at `−round(width·height)`, so a larger
 * group is always behind a smaller one and every group is behind every card,
 * whatever the array order. Cards keep their array order.
 */
export function groupZIndex(node: { width: number; height: number }): number {
  return -Math.round(node.width * node.height)
}

/** Draw order key: cards by array index above every group, groups by area. */
function drawOrder(node: CanvasNode, index: number): number {
  return node.type === 'group' ? groupZIndex(node) : index
}

/** Screen-pixel slack {@link hitTestNode} allows around a card. */
export const HIT_TOLERANCE_PX = 8

/** The topmost node (as drawn) within `8 / zoom` world units of `p`, or null. */
export function hitTestNode(nodes: readonly CanvasNode[], p: Point, zoom: number): CanvasNode | null {
  const tolerance = HIT_TOLERANCE_PX / zoom
  let best: { node: CanvasNode; order: number } | null = null
  nodes.forEach((node, index) => {
    if (distanceToRect(p, node) > tolerance) return
    const order = drawOrder(node, index)
    if (!best || order >= best.order) best = { node, order }
  })
  return (best as { node: CanvasNode } | null)?.node ?? null
}

/** The smallest node containing `p` (cards before groups), or null — what smart zoom zooms to. */
export function smallestNodeAt(nodes: readonly CanvasNode[], p: Point): CanvasNode | null {
  let best: CanvasNode | null = null
  for (const node of nodes) {
    if (!pointInRect(p.x, p.y, node)) continue
    if (!best || node.width * node.height < best.width * best.height) best = node
  }
  return best
}

/** Marquee hits: cards it touches, groups only when they are fully inside it. */
export function marqueeHits(nodes: readonly CanvasNode[], rect: Rect): string[] {
  return nodes.filter((n) => n.type === 'group' ? rectContains(rect, n) : rectsIntersect(rect, n)).map((n) => n.id)
}

/** A Shift-marquee toggles: the starting selection XOR the hits. */
export function toggleSelection(start: ReadonlySet<string>, hits: readonly string[]): Set<string> {
  const out = new Set(start)
  for (const id of hits) if (start.has(id)) out.delete(id)
  else out.add(id)
  return out
}

/** Sides in the order a tie between their midpoints is decided: the later one wins. */
const SIDE_TIE_ORDER: readonly EdgeSide[] = ['top', 'left', 'right', 'bottom']

/** The side of `r` whose midpoint is nearest to `p` (ties: bottom, right, left, top). */
export function nearestSide(r: Rect, p: Point): EdgeSide {
  return nearestSideOf(r, p).side
}

function nearestSideOf(r: Rect, p: Point): { side: EdgeSide; d: number } {
  let best = { side: SIDE_TIE_ORDER[0], d: Infinity }
  for (const side of SIDE_TIE_ORDER) {
    const a = sideAnchor(r, side)
    const d = Math.hypot(p.x - a.x, p.y - a.y)
    if (d <= best.d) best = { side, d }
  }
  return best
}

/**
 * Where a dragged connection lands: of the cards and groups within `threshold`
 * world units of the pointer on each axis, the side whose midpoint is nearest
 * the pointer — so the edge snaps to a side before the pointer reaches the
 * card. Ties go to the topmost.
 */
export function connectTarget(
  nodes: readonly CanvasNode[],
  p: Point,
  threshold: number,
  exclude: (node: CanvasNode) => boolean = () => false
): { node: CanvasNode; side: EdgeSide } | null {
  let best: { node: CanvasNode; side: EdgeSide; d: number; order: number } | null = null
  nodes.forEach((node, index) => {
    if (exclude(node)) return
    if (Math.max(node.x - p.x, p.x - (node.x + node.width), node.y - p.y, p.y - (node.y + node.height)) > threshold) return
    const hit = nearestSideOf(node, p)
    const order = drawOrder(node, index)
    if (!best || hit.d < best.d || (hit.d === best.d && order >= best.order)) best = { node, ...hit, order }
  })
  const hit = best as { node: CanvasNode; side: EdgeSide } | null
  return hit ? { node: hit.node, side: hit.side } : null
}

/** The end of a connection nearer to `p`, by the distance to its two side anchors (ties: the start). */
export function nearerEnd(p: Point, from: Point, to: Point): 'from' | 'to' {
  return Math.hypot(p.x - from.x, p.y - from.y) > Math.hypot(p.x - to.x, p.y - to.y) ? 'to' : 'from'
}

/** Top-left of a card of `size` whose `side` midpoint sits on `p` — a card made from a dropped connection. */
export function rectWithSideAt(p: Point, side: EdgeSide, size: { width: number; height: number }): Rect {
  switch (side) {
    case 'top': return { x: p.x - size.width / 2, y: p.y, ...size }
    case 'bottom': return { x: p.x - size.width / 2, y: p.y - size.height, ...size }
    case 'left': return { x: p.x, y: p.y - size.height / 2, ...size }
    case 'right':
    default: return { x: p.x - size.width, y: p.y - size.height / 2, ...size }
  }
}

/** The side opposite `side`. */
export function oppositeSide(side: EdgeSide): EdgeSide {
  return side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : side === 'left' ? 'right' : 'left'
}

// ── Dropping files, fitting text ────────────────────────────────────────────

/** Several dropped files are laid out in rows of ten, one 400-unit card plus a 45-unit gap apart, the first with its top-left on the drop point. */
export const DROP_GRID_COLUMNS = 10
export const DROP_GRID_STEP = 445

/** Top-left of the `index`-th card when dropping several files at `origin`. */
export function dropGridPosition(index: number, origin: Point): Point {
  return { x: origin.x + (index % DROP_GRID_COLUMNS) * DROP_GRID_STEP, y: origin.y + Math.floor(index / DROP_GRID_COLUMNS) * DROP_GRID_STEP }
}

/** The smallest whole width in `[lo, hi]` for which `fits` holds (`hi` when none smaller does). */
export function smallestFittingWidth(lo: number, hi: number, fits: (width: number) => boolean): number {
  let a = Math.ceil(lo)
  let b = Math.floor(hi)
  if (b <= a) return Math.max(a, b)
  while (a < b) {
    const mid = Math.floor((a + b) / 2)
    if (fits(mid)) b = mid
    else a = mid + 1
  }
  return a
}
