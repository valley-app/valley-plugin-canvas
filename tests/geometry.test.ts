import { describe, expect, it } from 'vitest'
import {
  bezierMidpoint,
  EDGE_LEAD,
  resizeHandleAt,
  fitRatio,
  arrowPoints,
  bezierPath,
  boundsOf,
  chooseSide,
  clamp,
  fitView,
  gridSpacing,
  panBy,
  pointInRect,
  rectContains,
  rectFromPoints,
  rectsIntersect,
  resizeRect,
  screenToWorld,
  sideAnchor,
  snap,
  snapToObjects,
  worldToScreen,
  MAX_ZOOM,
  MAX_ZOOM_LOG2,
  MIN_ZOOM,
  MIN_ZOOM_LOG2,
  zoomBy,
  steppedZoomMultiplier,
  zoomMultiplier,
  zoomAt,
  autoPanDelta,
  connectTarget,
  CONNECT_SNAP_DISTANCE,
  nearerEnd,
  distanceToRect,
  dropGridPosition,
  edgePath,
  fromCenterView,
  gridSnapSet,
  groupZIndex,
  hitTestNode,
  isMouseWheel,
  marqueeHits,
  nearestSide,
  nudgeDelta,
  oppositeSide,
  panIntoView,
  rectWithSideAt,
  smallestFittingWidth,
  smallestNodeAt,
  snapDistance,
  snapResize,
  stepViewport,
  VIEWPORT_ZOOM_EPSILON,
  toCenterView,
  toggleSelection,
  AUTO_PAN_MAX,
  DROP_GRID_STEP,
  type Rect,
  type Viewport
} from '../src/geometry'
import type { CanvasNode } from '../src/canvasModel'

const v: Viewport = { x: 100, y: 50, zoom: 2 }

describe('viewport transforms', () => {
  it('preserves aspect ratio and the opposite anchor for every resize handle', () => {
    const start = { x: 20, y: 30, width: 240, height: 120 }
    for (const handle of ['n','ne','e','se','s','sw','w','nw'] as const) {
      for (const delta of [-500,-60,0,45,500]) {
        const result = resizeRect(start, handle, delta, delta / 2, 60, true)
        expect(result.width / result.height).toBeCloseTo(2)
        expect(result.width).toBeGreaterThanOrEqual(60)
        expect(result.height).toBeGreaterThanOrEqual(60)
        if (handle.includes('w')) expect(result.x + result.width).toBe(start.x + start.width)
        if (handle.includes('n')) expect(result.y + result.height).toBe(start.y + start.height)
      }
    }
  })
  it('worldToScreen and screenToWorld are inverses', () => {
    const screen = worldToScreen(v, 30, 40)
    expect(screen).toEqual({ x: 30 * 2 + 100, y: 40 * 2 + 50 })
    const world = screenToWorld(v, screen.x, screen.y)
    expect(world.x).toBeCloseTo(30)
    expect(world.y).toBeCloseTo(40)
  })

  it('panBy shifts the origin in screen space', () => {
    expect(panBy(v, 10, -5)).toEqual({ x: 110, y: 45, zoom: 2 })
  })

  it('zoomAt keeps the world point under the pivot fixed', () => {
    const pivot = { x: 300, y: 200 }
    // From 0.5×, so 1.5× lands inside the bounds rather than on the ceiling.
    const start = { ...v, zoom: 0.5 }
    const before = screenToWorld(start, pivot.x, pivot.y)
    const zoomed = zoomAt(start, pivot.x, pivot.y, 1.5)
    const after = screenToWorld(zoomed, pivot.x, pivot.y)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
    expect(zoomed.zoom).toBeCloseTo(0.75)
  })

  // The log2 zoom is clamped to [-4, 1]; these are those bounds as scales.
  it('zoomAt clamps to the zoom bounds', () => {
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 0, 0, 100).zoom).toBe(MAX_ZOOM)
    expect(MAX_ZOOM).toBe(2)
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 0, 0, 0.001).zoom).toBe(MIN_ZOOM)
    expect(MIN_ZOOM).toBe(0.0625)
  })

  it('zoomBy moves in octaves — the same input travels the same distance', () => {
    expect(zoomBy({ x: 0, y: 0, zoom: 0.5 }, 0, 0, 1).zoom).toBeCloseTo(1)
    expect(zoomBy({ x: 0, y: 0, zoom: 1 }, 0, 0, 1).zoom).toBeCloseTo(2)
    expect(zoomBy({ x: 0, y: 0, zoom: 1 }, 0, 0, -1).zoom).toBeCloseTo(0.5)
    // A pivot is still honoured: the world point under it does not move.
    const pivoted = zoomBy({ x: 100, y: 50, zoom: 1 }, 300, 200, -0.5)
    const at = screenToWorld(pivoted, 300, 200)
    expect(at.x).toBeCloseTo(screenToWorld({ x: 100, y: 50, zoom: 1 }, 300, 200).x)
  })

  // The thresholds, expressed in scale: 2^-3.3, 2^-2.16, 2^-0.91.
  it('gridSpacing steps with the zoom so screen density stays even', () => {
    expect(gridSpacing(1)).toBe(20)
    expect(gridSpacing(2)).toBe(20)
    expect(gridSpacing(0.5)).toBe(40) // log2 = -1, below -0.91
    expect(gridSpacing(0.2)).toBe(80) // log2 ≈ -2.32, below -2.16
    expect(gridSpacing(0.0625)).toBe(160) // log2 = -4, below -3.3
  })

  it('gridSpacing keeps the drawn dot pitch legible at every zoom', () => {
    // The whole point of stepping. Across the full range the pitch stays in
    // roughly 8–41px; the old fixed 24-unit grid put the dots 1.5px apart at
    // min zoom, which is not a grid, it is a grey wash.
    let min = Infinity
    let max = 0
    for (let log2 = MIN_ZOOM_LOG2; log2 <= MAX_ZOOM_LOG2; log2 += 0.01) {
      const zoom = 2 ** log2
      const pitch = gridSpacing(zoom) * zoom
      min = Math.min(min, pitch)
      max = Math.max(max, pitch)
    }
    expect(min).toBeGreaterThan(8)
    expect(max).toBeLessThan(42)
    // A fixed spacing, for contrast: unusable at the bottom of the range.
    expect(24 * MIN_ZOOM).toBeLessThan(2)
  })

  it('steppedZoomMultiplier keeps the shown multiplier until the exact one is an eighth of an octave away', () => {
    expect(steppedZoomMultiplier(2, 2)).toBe(2)
    expect(steppedZoomMultiplier(2, 2 * 2 ** 0.12)).toBe(2)
    expect(steppedZoomMultiplier(2, 2 / 2 ** 0.12)).toBe(2)
    expect(steppedZoomMultiplier(2, 2 * 2 ** 0.13)).toBe(2 * 2 ** 0.13)
    expect(steppedZoomMultiplier(2, 1)).toBe(1)
  })

  it('zoomMultiplier gives chrome back part of the scale, not all of it', () => {
    expect(zoomMultiplier(1)).toBe(1)
    expect(zoomMultiplier(0.25)).toBe(2) // sqrt(4), not 4
    expect(zoomMultiplier(4)).toBe(0.5)
  })

  it('clamp bounds a value', () => {
    expect(clamp(5, 0, 3)).toBe(3)
    expect(clamp(-1, 0, 3)).toBe(0)
    expect(clamp(2, 0, 3)).toBe(2)
  })
})

describe('rect math', () => {
  it('pointInRect', () => {
    const r = { x: 0, y: 0, width: 10, height: 10 }
    expect(pointInRect(5, 5, r)).toBe(true)
    expect(pointInRect(11, 5, r)).toBe(false)
  })
  it('rectsIntersect', () => {
    expect(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })).toBe(true)
    expect(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 5, height: 5 })).toBe(false)
  })
  it('rectContains', () => {
    expect(rectContains({ x: 0, y: 0, width: 100, height: 100 }, { x: 10, y: 10, width: 20, height: 20 })).toBe(true)
    expect(rectContains({ x: 0, y: 0, width: 100, height: 100 }, { x: 90, y: 90, width: 20, height: 20 })).toBe(false)
  })
  it('rectFromPoints normalizes corner order', () => {
    expect(rectFromPoints({ x: 30, y: 40 }, { x: 10, y: 5 })).toEqual({ x: 10, y: 5, width: 20, height: 35 })
  })
})

describe('edge geometry', () => {
  const r = { x: 0, y: 0, width: 100, height: 50 }
  it('sideAnchor returns the midpoint of each side', () => {
    expect(sideAnchor(r, 'top')).toEqual({ x: 50, y: 0 })
    expect(sideAnchor(r, 'bottom')).toEqual({ x: 50, y: 50 })
    expect(sideAnchor(r, 'left')).toEqual({ x: 0, y: 25 })
    expect(sideAnchor(r, 'right')).toEqual({ x: 100, y: 25 })
  })

  it('chooseSide points toward the other node', () => {
    const a = { x: 0, y: 0, width: 50, height: 50 }
    expect(chooseSide(a, { x: 200, y: 0, width: 50, height: 50 })).toBe('right')
    expect(chooseSide(a, { x: -200, y: 0, width: 50, height: 50 })).toBe('left')
    expect(chooseSide(a, { x: 0, y: 200, width: 50, height: 50 })).toBe('bottom')
    expect(chooseSide(a, { x: 0, y: -200, width: 50, height: 50 })).toBe('top')
  })
  it('chooseSide takes the side the centre line leaves through, a corner counting as left or right (measured live)', () => {
    const a = { x: 0, y: 0, width: 200, height: 100 }
    const at = (dx: number, dy: number): Rect => ({ x: dx, y: dy, width: 200, height: 100 })
    expect(chooseSide(a, at(600, 300))).toBe('right')
    expect(chooseSide(a, at(600, 390))).toBe('bottom')
    expect(chooseSide(a, at(180, 90))).toBe('right')
    expect(chooseSide(a, at(210, 110))).toBe('bottom')
    expect(chooseSide(a, at(-600, 400))).toBe('bottom')
    expect(chooseSide(a, at(0, -400))).toBe('top')
    const tall = { x: 0, y: 0, width: 100, height: 400 }
    const flat = (dx: number, dy: number): Rect => ({ x: dx, y: dy, width: 200, height: 100 })
    expect([chooseSide(tall, flat(300, 300)), chooseSide(flat(300, 300), tall)]).toEqual(['right', 'left'])
    expect([chooseSide(tall, flat(300, 500)), chooseSide(flat(300, 500), tall)]).toEqual(['right', 'top'])
    expect([chooseSide(tall, flat(50, 500)), chooseSide(flat(50, 500), tall)]).toEqual(['right', 'top'])
    expect([chooseSide(tall, flat(300, -300)), chooseSide(flat(300, -300), tall)]).toEqual(['right', 'bottom'])
  })

  it('bezierPath starts at the from-anchor with a cubic segment', () => {
    const d = bezierPath({ x: 0, y: 0 }, 'right', { x: 100, y: 0 }, 'left')
    expect(d.startsWith('M 0 0 C')).toBe(true)
  })

  it('arrowPoints returns three coordinate pairs', () => {
    const pts = arrowPoints({ x: 10, y: 0 }, 'left', 12).trim().split(/\s+/)
    expect(pts).toHaveLength(3)
    expect(pts[0]).toBe('10,0')
  })
})

describe('bounds + fit + snap + resize', () => {
  const nodes: CanvasNode[] = [
    { id: 'a', type: 'text', text: '', x: 0, y: 0, width: 100, height: 100 },
    { id: 'b', type: 'text', text: '', x: 200, y: 150, width: 100, height: 50 }
  ]

  it('boundsOf wraps every node', () => {
    expect(boundsOf(nodes)).toEqual({ x: 0, y: 0, width: 300, height: 200 })
    expect(boundsOf([])).toBeNull()
  })

  it('fitView centers content and never zooms past 1', () => {
    const fit = fitView({ x: 0, y: 0, width: 300, height: 200 }, 600, 400)
    expect(fit.zoom).toBeLessThanOrEqual(1)
    const center = worldToScreen(fit, 150, 100)
    expect(center.x).toBeCloseTo(300)
    expect(center.y).toBeCloseTo(200)
  })

  it('snap rounds to the grid', () => {
    expect(snap(23, 20)).toBe(20)
    expect(snap(31, 20)).toBe(40)
    expect(snap(31, 0)).toBe(31) // a zero grid is a no-op
  })

  it('resizeHandleAt finds the band just inside the border, corners where two bands meet', () => {
    const rect = { x: 0, y: 0, width: 200, height: 100 }
    expect(resizeHandleAt(rect, { x: 3, y: 50 }, 10)).toBe('w')
    expect(resizeHandleAt(rect, { x: 195, y: 50 }, 10)).toBe('e')
    expect(resizeHandleAt(rect, { x: 100, y: 0 }, 10)).toBe('n')
    expect(resizeHandleAt(rect, { x: 100, y: 92 }, 10)).toBe('s')
    expect(resizeHandleAt(rect, { x: 196, y: 96 }, 10)).toBe('se')
    expect(resizeHandleAt(rect, { x: 4, y: 4 }, 10)).toBe('nw')
    expect(resizeHandleAt(rect, { x: 100, y: 50 }, 10)).toBeNull()
    expect(resizeHandleAt(rect, { x: -1, y: 50 }, 10)).toBeNull()
    expect(resizeHandleAt({ x: 0, y: 0, width: 12, height: 100 }, { x: 8, y: 50 }, 10)).toBe('e')
  })
  it('fitRatio fits a ratio inside the box, keeping the side that limits it', () => {
    expect(fitRatio({ width: 470, height: 264 }, 16 / 9)).toEqual({ width: 469, height: 264 })
    expect(fitRatio({ width: 400, height: 400 }, 16 / 9)).toEqual({ width: 400, height: 225 })
    expect(fitRatio({ width: 400, height: 400 }, 1 / 2)).toEqual({ width: 200, height: 400 })
    expect(fitRatio({ width: 469, height: 264 }, 16 / 9)).toEqual({ width: 469, height: 264 })
  })
  it('resizeRect grows from the east handle', () => {
    expect(resizeRect({ x: 0, y: 0, width: 100, height: 100 }, 'e', 20, 0, 40)).toEqual({ x: 0, y: 0, width: 120, height: 100 })
  })

  it('resizeRect from the west handle moves the origin and clamps to the minimum', () => {
    // Drag the west edge far right past the minimum: width clamps, x holds the
    // opposite (east) edge fixed.
    const out = resizeRect({ x: 0, y: 0, width: 100, height: 100 }, 'w', 200, 0, 40)
    expect(out.width).toBe(40)
    expect(out.x).toBe(60)
  })
})

describe('snapToObjects', () => {
  const other = { x: 100, y: 50, width: 50, height: 50 }

  it('snaps to a near edge within the threshold and returns a guide', () => {
    // Dragged left/center/right are all 3px right of `other` → nudge dx = -3.
    const res = snapToObjects({ x: 103, y: 200, width: 50, height: 50 }, [other], 8)
    expect(res.dx).toBe(-3)
    expect(res.dy).toBe(0)
    expect(res.guides).toHaveLength(1)
    expect(res.guides[0].orientation).toBe('v')
    expect(res.guides[0].x1).toBe(100) // aligned to other's left edge
  })

  it('is a no-op when no edge is within the threshold', () => {
    const res = snapToObjects({ x: 200, y: 200, width: 50, height: 50 }, [other], 8)
    expect(res).toEqual({ dx: 0, dy: 0, guides: [] })
  })

  it('snaps both axes and returns a guide per snapped axis', () => {
    const res = snapToObjects({ x: 103, y: 47, width: 50, height: 50 }, [other], 8)
    expect(res.dx).toBe(-3)
    expect(res.dy).toBe(3)
    expect(res.guides).toHaveLength(2)
    expect(res.guides.map((g) => g.orientation).sort()).toEqual(['h', 'v'])
  })
})

describe('bezierMidpoint', () => {
  // The straight-line midpoint is not the curve midpoint once an edge bows, so
  // an edge label anchored to it drifts off the connector. Cubic at t=0.5 is
  // (P0 + 3·P1 + 3·P2 + P3) / 8.
  it('matches the closed form for a right→left connector', () => {
    const from = { x: 0, y: 0 }
    const to = { x: 200, y: 0 }
    // dist = 200 → d = clamp(100, 30, 400) = 100.
    // c1 = (100, 0) leaving `right`; c2 = (100, 0) leaving `left`.
    const mid = bezierMidpoint(from, 'right', to, 'left')
    expect(mid.x).toBeCloseTo((0 + 3 * 100 + 3 * 100 + 200) / 8, 6)
    expect(mid.y).toBeCloseTo(0, 6)
  })

  it('bows away from the straight line for same-side anchors', () => {
    const from = { x: 0, y: 0 }
    const to = { x: 200, y: 0 }
    // Both anchors leave downward, so the curve — and its midpoint — sits below
    // the straight line joining them.
    const mid = bezierMidpoint(from, 'bottom', to, 'bottom')
    expect(mid.y).toBeGreaterThan(0)
    expect(mid.x).toBeCloseTo(100, 6)
  })

  it('is symmetric when the endpoints are mirrored', () => {
    const a = bezierMidpoint({ x: 0, y: 0 }, 'right', { x: 200, y: 120 }, 'left')
    const b = bezierMidpoint({ x: 200, y: 120 }, 'left', { x: 0, y: 0 }, 'right')
    expect(a.x).toBeCloseTo(b.x, 6)
    expect(a.y).toBeCloseTo(b.y, 6)
  })

  it('stays on the path bezierPath draws', () => {
    // Same control points feed both, so the label can never anchor to a curve
    // the renderer is not drawing.
    const d = bezierPath({ x: 0, y: 0 }, 'right', { x: 200, y: 0 }, 'left')
    expect(d).toBe('M 0 0 C 100 0 100 0 200 0')
  })
})

describe('side geometry is total', () => {
  // A .canvas from another tool is untrusted input: an exhaustive switch returns
  // undefined for a side outside the enum and the caller then reads `.x` off it,
  // which is what crashed the whole view on the broken-board fixture.
  const bogus = 'sideways' as unknown as Parameters<typeof sideAnchor>[1]
  const rect = { x: 0, y: 0, width: 100, height: 50 }

  it('sideAnchor returns a real point for a side outside the enum', () => {
    const p = sideAnchor(rect, bogus)
    expect(Number.isFinite(p.x)).toBe(true)
    expect(Number.isFinite(p.y)).toBe(true)
  })

  it('bezierPath and arrowPoints stay finite with a bogus side', () => {
    expect(bezierPath(sideAnchor(rect, bogus), bogus, { x: 200, y: 0 }, 'left')).not.toContain('NaN')
    expect(arrowPoints({ x: 0, y: 0 }, bogus, 10)).not.toContain('NaN')
  })
})

const card = (id: string, x: number, y: number, width = 100, height = 100): CanvasNode => ({ id, type: 'text', text: '', x, y, width, height })
const group = (id: string, x: number, y: number, width: number, height: number): CanvasNode => ({ id, type: 'group', x, y, width, height })

describe('connection paths', () => {
  const from = { x: 0, y: 0 }
  const to = { x: 600, y: 0 }
  it('starts the stroke at the lead point under an arrowhead and draws the anchor→lead segment without one', () => {
    const oneWay = edgePath(from, 'right', to, 'left', 10, { from: false, to: true })
    expect(oneWay.path.startsWith('M 0 0 L 10 0 C')).toBe(true)
    expect(oneWay.path.endsWith('590 0')).toBe(true)
    const both = edgePath(from, 'right', to, 'left', 10, { from: true, to: true })
    expect(both.path.startsWith('M 10 0 C')).toBe(true)
    const none = edgePath(from, 'right', to, 'left', 10, { from: false, to: false })
    expect(none.path.endsWith('590 0 L 600 0')).toBe(true)
  })
  it('bows the controls out by half the distance, kept within 70–150 world units', () => {
    const controls = (path: string): number[] => path.split(' C ')[1].split(' ').map(Number)
    expect(controls(bezierPath(from, 'right', to, 'left'))).toEqual([150, 0, 450, 0, 600, 0])
    expect(controls(bezierPath(from, 'right', { x: 20, y: 0 }, 'left')).slice(0, 2)).toEqual([70, 0])
    expect(controls(bezierPath(from, 'right', { x: 231.6, y: 0 }, 'left')).slice(0, 2)).toEqual([115.8, 0])
    expect(controls(bezierPath(from, 'right', { x: 2000, y: 0 }, 'left')).slice(0, 2)).toEqual([150, 0])
  })
  it('leads 7 world units straight out of each card, measuring the bend between the lead points', () => {
    expect(EDGE_LEAD).toBe(7)
    const plain = edgePath(from, 'right', { x: 300, y: 0 }, 'left', EDGE_LEAD, { from: false, to: false })
    expect(plain.path).toBe('M 0 0 L 7 0 C 150 0 150 0 293 0 L 300 0')
    const arrow = edgePath(from, 'right', { x: 300, y: 0 }, 'left', EDGE_LEAD)
    expect(arrow.path).toBe('M 0 0 L 7 0 C 150 0 150 0 293 0')
    expect(arrow.end).toEqual({ x: 293, y: 0 })
  })
  it('reports a box holding the whole curve for culling', () => {
    const { box } = edgePath(from, 'bottom', to, 'bottom', 10)
    expect(box.y).toBe(0)
    expect(box.height).toBe(160)
    expect(box.x).toBe(0)
    expect(box.width).toBe(600)
  })
})

describe('fit, snap distance and centre view', () => {
  it('fits with a 10% margin that scales with the board, never above 100%', () => {
    expect(fitView({ x: 0, y: 0, width: 1000, height: 500 }, 550, 550)).toEqual({ zoom: 0.5, x: 25, y: 150 })
    expect(fitView({ x: 0, y: 0, width: 10, height: 10 }, 800, 600).zoom).toBe(1)
    expect(fitView({ x: 0, y: 0, width: 1e6, height: 10 }, 800, 600).zoom).toBe(MIN_ZOOM)
    expect(fitView({ x: 0, y: 0, width: 0, height: 0 }, 800, 600)).toEqual({ zoom: 1, x: 400, y: 300 })
  })
  it('converts 15 screen pixels to world units, rounded up', () => {
    expect(snapDistance(1)).toBe(15)
    expect(snapDistance(2)).toBe(8)
    expect(snapDistance(0.25)).toBe(60)
  })
  it('round-trips the viewport through centre space and clamps the zoom', () => {
    const view = { x: -120, y: 45, zoom: 0.5 }
    const center = toCenterView(view, 800, 600)
    expect(center).toEqual({ x: 1040, y: 510, zoom: -1 })
    expect(fromCenterView(center, 800, 600)).toEqual(view)
    expect(fromCenterView({ x: 0, y: 0, zoom: 9 }, 800, 600).zoom).toBe(MAX_ZOOM)
  })
})

describe('viewport animation', () => {
  it('closes about 15% of the gap per 10 ms frame, in log2 zoom and centre space', () => {
    const target = { x: 400, y: 300, zoom: 2 }
    const step = stepViewport({ x: 400, y: 300, zoom: 1 }, target, 10, 800, 600)
    expect(step.done).toBe(false)
    expect(Math.log2(step.viewport.zoom)).toBeCloseTo(1 - 0.984 ** 10, 6)
    expect(toCenterView(step.viewport, 800, 600).x).toBeCloseTo(0)
  })
  it('lands on the target in the frame that starts less than 0.01 log2 from its zoom, pan included (measured live)', () => {
    expect(VIEWPORT_ZOOM_EPSILON).toBe(0.01)
    const target = { x: 400, y: 300, zoom: 1 }
    const near = fromCenterView({ x: 0, y: 0, zoom: -0.0099 }, 800, 600)
    expect(stepViewport(near, target, 16, 800, 600)).toEqual({ viewport: target, done: true })
    const far = fromCenterView({ x: 0, y: 0, zoom: -0.0101 }, 800, 600)
    expect(stepViewport(far, target, 16, 800, 600).done).toBe(false)
    expect(stepViewport({ x: -100, y: 300, zoom: 1 }, target, 16, 800, 600)).toEqual({ viewport: target, done: true })
  })
  it('lands exactly on the target once the gap is below the epsilons', () => {
    let current: Viewport = { x: 0, y: 0, zoom: 1 }
    const target = { x: 333.3, y: -20, zoom: 0.25 }
    let frames = 0
    for (; frames < 2000; frames++) {
      const step = stepViewport(current, target, 16, 800, 600)
      current = step.viewport
      if (step.done) break
    }
    expect(current).toBe(target)
    expect(frames).toBeLessThan(60)
  })
  it('tells a mouse wheel from a trackpad', () => {
    expect(isMouseWheel({ deltaX: 0, deltaY: 100, wheelDeltaY: -120 })).toBe(true)
    expect(isMouseWheel({ deltaX: 0, deltaY: 40, wheelDeltaY: -120 })).toBe(false)
    expect(isMouseWheel({ deltaX: 2, deltaY: 100, wheelDeltaY: -120 })).toBe(false)
    expect(isMouseWheel({ deltaX: 0, deltaY: 4, wheelDeltaY: -12 })).toBe(false)
    expect(isMouseWheel({ deltaX: 0, deltaY: 100 })).toBe(false)
  })
})

describe('pan into view, nudge and auto-pan', () => {
  const view = { x: 0, y: 0, zoom: 1 }
  it('moves as little as possible, or fits what is larger than the pane', () => {
    expect(panIntoView(view, { x: 30, y: 30, width: 100, height: 100 }, 800, 600, 20)).toBe(view)
    expect(panIntoView(view, { x: 750, y: 30, width: 100, height: 100 }, 800, 600, 20)).toEqual({ x: -70, y: 0, zoom: 1 })
    expect(panIntoView(view, { x: -50, y: -40, width: 100, height: 100 }, 800, 600, 20)).toEqual({ x: 70, y: 60, zoom: 1 })
    expect(panIntoView(view, { x: 0, y: 0, width: 2000, height: 100 }, 800, 600, 20).zoom).toBeLessThan(1)
  })
  it('steps one grid line, five with Shift, and first aligns an off-grid selection to the grid', () => {
    const onGrid = { x: 40, y: 60, width: 100, height: 100 }
    expect(nudgeDelta(onGrid, 'right', 20, false, true)).toEqual({ x: 20, y: 0 })
    expect(nudgeDelta(onGrid, 'up', 20, true, true)).toEqual({ x: 0, y: -100 })
    const off = { x: 47, y: 63, width: 100, height: 100 }
    expect(nudgeDelta(off, 'left', 20, false, true)).toEqual({ x: -7, y: 0 })
    expect(nudgeDelta(off, 'right', 20, true, true)).toEqual({ x: 13, y: 0 })
    expect(nudgeDelta(off, 'down', 20, false, true)).toEqual({ x: 0, y: 17 })
    expect(nudgeDelta(off, 'down', 20, false, false)).toEqual({ x: 0, y: 20 })
  })
  it('scrolls only within 30 px of the edge, by the clamped overshoot times 0.5/sqrt(zoom)', () => {
    const pane = { width: 800, height: 600 }
    expect(autoPanDelta(400, 300, pane, 1)).toBeNull()
    expect(autoPanDelta(10, 300, pane, 1)).toEqual({ x: -10, y: 0 })
    expect(autoPanDelta(400, 1000, pane, 4)).toEqual({ x: 0, y: AUTO_PAN_MAX * 0.25 })
    expect(autoPanDelta(-500, -500, pane, 1)).toEqual({ x: -20, y: -20 })
  })
})

describe('whole-set grid snap and object snap', () => {
  it('shifts the set by its bounding box on axes that moved and were not object-snapped', () => {
    const box = { x: 3, y: 7, width: 100, height: 100 }
    expect(gridSnapSet(box, 25, 0, 20)).toEqual({ dx: 17, dy: 0 })
    expect(gridSnapSet(box, 25, 12, 20, { x: false, y: true })).toEqual({ dx: 25, dy: 13 })
    expect(gridSnapSet(box, 25, 12, 0)).toEqual({ dx: 25, dy: 12 })
  })
  it('snaps a moving set by its nearest source line and draws one shortest guide per axis', () => {
    const sources = [{ x: 0, y: 0, width: 100, height: 100 }, { x: 200, y: 0, width: 50, height: 50 }]
    const target = { x: 255, y: 300, width: 100, height: 100 }
    const res = snapToObjects(sources, [target], 10)
    expect(res.dx).toBe(5)
    expect(res.dy).toBe(0)
    expect(res.guides).toEqual([{ orientation: 'v', x1: 255, y1: 50, x2: 255, y2: 300 }])
  })
  it('snaps a resized edge to target lines, then to the grid, and reports the guide', () => {
    const start = { x: 0, y: 0, width: 100, height: 100 }
    const target = { x: 200, y: 0, width: 100, height: 300 }
    const snapped = snapResize(start, 'se', 95, 93, { min: 50, targets: [target], threshold: 8, grid: 20 })
    expect(snapped.rect).toEqual({ x: 0, y: 0, width: 200, height: 200 })
    expect(snapped.guides).toEqual([{ orientation: 'v', x1: 200, y1: 100, x2: 200, y2: 150 }])
    const ratio = snapResize(start, 'e', 50, 0, { min: 50, targets: [], threshold: 8, grid: 0, keepAspectRatio: 2 })
    expect(ratio.rect).toEqual({ x: 0, y: 12.5, width: 150, height: 75 })
  })
})

describe('hit testing, marquee and connection targets', () => {
  const nodes = [group('big', -100, -100, 800, 800), group('small', 0, 0, 300, 300), card('a', 10, 10), card('b', 400, 0)]
  it('stacks groups by area behind every card', () => {
    expect(groupZIndex({ width: 800, height: 800 })).toBeLessThan(groupZIndex({ width: 300, height: 300 }))
    expect(groupZIndex({ width: 1, height: 1 })).toBeLessThan(0)
  })
  it('hit-tests with an 8 px slack and the topmost node as drawn', () => {
    expect(hitTestNode(nodes, { x: 50, y: 50 }, 1)?.id).toBe('a')
    expect(hitTestNode(nodes, { x: 115, y: 50 }, 1)?.id).toBe('a')
    expect(hitTestNode(nodes, { x: 120, y: 50 }, 1)?.id).toBe('small')
    expect(hitTestNode(nodes, { x: 120, y: 50 }, 0.5)?.id).toBe('a')
    expect(smallestNodeAt(nodes, { x: 200, y: 200 })?.id).toBe('small')
    expect(distanceToRect({ x: 3, y: 4 }, { x: 6, y: 8, width: 1, height: 1 })).toBe(5)
  })
  it('selects groups with a marquee only when it holds them whole, and Shift toggles', () => {
    expect(marqueeHits(nodes, { x: 5, y: 5, width: 20, height: 20 })).toEqual(['a'])
    expect(marqueeHits(nodes, { x: -10, y: -10, width: 320, height: 320 })).toEqual(['small', 'a'])
    expect([...toggleSelection(new Set(['a', 'b']), ['b', 'small'])]).toEqual(['a', 'small'])
  })
  it('picks the nearest card side within the snap distance before the pointer reaches the card', () => {
    expect(connectTarget(nodes, { x: 390, y: 50 }, 15)).toEqual({ node: nodes[3], side: 'left' })
    expect(connectTarget(nodes, { x: 450, y: 112 }, 15)).toEqual({ node: nodes[3], side: 'bottom' })
    expect(connectTarget(nodes, { x: 720, y: 50 }, 15)).toBeNull()
    expect(connectTarget(nodes, { x: 200, y: 200 }, 15)?.node.id).toBe('small')
    expect(connectTarget(nodes, { x: 50, y: 50 }, 15, (n) => n.id === 'a')?.node.id).toBe('small')
    expect(nearestSide({ x: 0, y: 0, width: 100, height: 50 }, { x: 95, y: 25 })).toBe('right')
  })
  it('snaps a connection to the side whose midpoint is nearest, within 15 world units on each axis at any zoom (measured live)', () => {
    expect(CONNECT_SNAP_DISTANCE).toBe(15)
    const b = card('b', 600, 0, 200, 100)
    expect(connectTarget([b], { x: 585, y: 30 }, CONNECT_SNAP_DISTANCE)?.side).toBe('left')
    expect(connectTarget([b], { x: 584, y: 30 }, CONNECT_SNAP_DISTANCE)).toBeNull()
    expect(connectTarget([b], { x: 585, y: -15 }, CONNECT_SNAP_DISTANCE)?.side).toBe('left')
    expect(connectTarget([b], { x: 584, y: -16 }, CONNECT_SNAP_DISTANCE)).toBeNull()
    expect(nearestSide(b, { x: 610, y: 5 })).toBe('left')
    expect(nearestSide(b, { x: 660, y: 20 })).toBe('top')
    expect(nearestSide(b, { x: 700, y: 50 })).toBe('bottom')
    const square = { x: 600, y: 0, width: 200, height: 200 }
    expect(nearestSide(square, { x: 650, y: 50 })).toBe('left')
    expect(nearestSide(square, { x: 750, y: 50 })).toBe('right')
    expect(nearestSide(square, { x: 750, y: 150 })).toBe('bottom')
    expect(nearestSide(square, { x: 650, y: 150 })).toBe('bottom')
    expect(nearestSide({ x: 600, y: 0, width: 100, height: 400 }, { x: 650, y: 200 })).toBe('right')
    const flat = card('e', 600, 120, 200, 20)
    expect(connectTarget([b, flat], { x: 610, y: 108 }, CONNECT_SNAP_DISTANCE)).toEqual({ node: flat, side: 'left' })
    expect(connectTarget([b, flat], { x: 700, y: 108 }, CONNECT_SNAP_DISTANCE)).toEqual({ node: b, side: 'bottom' })
    const g = group('g', 1200, -100, 500, 500)
    const h = card('h', 1210, 140, 200, 60)
    expect(connectTarget([g, h], { x: 1212, y: 142 }, CONNECT_SNAP_DISTANCE)).toEqual({ node: g, side: 'left' })
    expect(connectTarget([g, h], { x: 1300, y: 190 }, CONNECT_SNAP_DISTANCE)).toEqual({ node: h, side: 'bottom' })
  })
  it('takes the nearer end of a connection by its side anchors, ties to the start', () => {
    expect(nearerEnd({ x: 700, y: 280 }, { x: 700, y: 100 }, { x: 700, y: 500 })).toBe('from')
    expect(nearerEnd({ x: 700, y: 330 }, { x: 700, y: 100 }, { x: 700, y: 500 })).toBe('to')
    expect(nearerEnd({ x: 700, y: 300 }, { x: 700, y: 100 }, { x: 700, y: 500 })).toBe('from')
  })
  it('places a card made from a dropped connection with its facing side on the pointer', () => {
    expect(oppositeSide('right')).toBe('left')
    expect(rectWithSideAt({ x: 800, y: 400 }, 'left', { width: 250, height: 60 })).toEqual({ x: 800, y: 370, width: 250, height: 60 })
    expect(rectWithSideAt({ x: 100, y: 100 }, 'bottom', { width: 200, height: 100 })).toEqual({ x: 0, y: 0, width: 200, height: 100 })
  })
})

describe('dropping files and fitting text', () => {
  it('lays dropped files out ten to a row, 445 apart', () => {
    expect(dropGridPosition(0, { x: 10, y: 20 })).toEqual({ x: 10, y: 20 })
    expect(dropGridPosition(9, { x: 0, y: 0 })).toEqual({ x: 9 * DROP_GRID_STEP, y: 0 })
    expect(dropGridPosition(10, { x: 0, y: 0 })).toEqual({ x: 0, y: DROP_GRID_STEP })
  })
  it('finds the narrowest width that still fits', () => {
    const calls: number[] = []
    expect(smallestFittingWidth(50, 400, (w) => { calls.push(w); return w >= 173 })).toBe(173)
    expect(calls.length).toBeLessThanOrEqual(10)
    expect(smallestFittingWidth(50, 400, () => false)).toBe(400)
  })
})
