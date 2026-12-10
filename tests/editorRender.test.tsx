import * as React from 'react'
import { registerCanvasSurfaces } from '../src/surfaces'
import { PLUGIN_SURFACE_V1 } from '@valley/plugin-sdk'
import { canvasSession, canvasDraft } from '../src/session'
import { editCanvasTarget } from '../src/commands'
import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest'
import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { withHostUi } from './support/hostUi'
import { createMockValleyApi, type MockValleyApi } from '@valley/plugin-testkit'
import { initRuntime } from '../src/runtime'
import CanvasEditor from '../src/CanvasEditor'

/** A workspace tab: the file view renders the editor, not the embedded minimap. */
const TAB = { id: 'tab-1', kind: 'file', path: 'Test.canvas' }
import { parseCanvas, serializeCanvas, type CanvasData } from '../src/canvasModel'
import { fitView } from '../src/geometry'

const oneCard: CanvasData = {
  nodes: [{ id: 'a', type: 'text', text: 'Hello canvas', x: 0, y: 0, width: 250, height: 120 }],
  edges: []
}

// Two cards wired by three edges exercising every arrowhead combination.
const wired: CanvasData = {
  nodes: [
    { id: 'a', type: 'text', text: 'Node A', x: 0, y: 0, width: 200, height: 100 },
    { id: 'b', type: 'text', text: 'Node B', x: 400, y: 0, width: 200, height: 100 }
  ],
  edges: [
    { id: 'e1', fromNode: 'a', toNode: 'b', fromSide: 'right', toSide: 'left' }, // default → 1 arrow (to)
    { id: 'e2', fromNode: 'a', toNode: 'b', fromSide: 'bottom', toSide: 'bottom', fromEnd: 'arrow', toEnd: 'arrow' }, // 2
    { id: 'e3', fromNode: 'a', toNode: 'b', fromSide: 'top', toSide: 'top', toEnd: 'none' } // 0
  ]
}

describe('CanvasEditor', () => {
  let mock: MockValleyApi

  function mountWith(files: Record<string, string>): ReturnType<typeof render> {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files }))
    initRuntime(mock.api)
    return render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
  }

  beforeEach(() => {
    // The editor mounts a non-passive wheel listener via addEventListener.
    // jsdom supports it; nothing else to stub.
  })

  it('keeps a command selection queued before the file editor first mounts', async () => {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas(oneCard) } }))
    initRuntime(mock.api)
    const off = registerCanvasSurfaces(mock.api)
    const command = mock.commands.find(entry => entry.id === 'open')!
    expect(command).toMatchObject({ sideEffect: 'write', agentVisibility: 'forbidden', recovery: 'non-replayable' })
    const input = command.input!.parse({ path: 'Test.canvas', nodeIds: ['a'] })
    expect(await command.run(input, { caller: 'palette' })).toEqual({ value: { path: 'Test.canvas', nodeIds: ['a'], v: 1 }, revert: null })
    render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await waitFor(() => expect(canvasSession('Test.canvas')?.get().nodeIds).toEqual(['a']))
    const provider = mock.api.interop.extensions.providers(PLUGIN_SURFACE_V1)[0].extension
    expect(provider.getSnapshot('Test.canvas').item).toMatchObject({ id: 'a', state: { path: 'Test.canvas', nodeIds: ['a'] } })
    off()
  })

  it('renders the cards from a .canvas file', async () => {
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    expect(await screen.findByText('Hello canvas')).toBeTruthy()
  })

  it('keeps compatibility double-clicks on the card until a drag actually starts', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = container.querySelector('.canvas-root') as HTMLElement
    const card = container.querySelector('[data-node-id="a"]') as HTMLElement
    let compatibilityTarget = card
    root.setPointerCapture = vi.fn(() => { compatibilityTarget = root })
    for (let detail = 1; detail <= 2; detail++) {
      fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 100, clientY: 60 })
      fireEvent.pointerMove(compatibilityTarget, { pointerId: 1, buttons: 1, clientX: 103, clientY: 60 })
      fireEvent.pointerUp(compatibilityTarget, { pointerId: 1, clientX: 103, clientY: 60 })
      fireEvent.click(compatibilityTarget, { detail })
    }
    fireEvent.doubleClick(compatibilityTarget)
    expect(root.setPointerCapture).not.toHaveBeenCalled()
    const input = await screen.findByDisplayValue('Hello canvas')
    fireEvent.change(input, { target: { value: 'Edited by double-click' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    await act(async () => { await mock.runBeforeUnload() })
    expect(parseCanvas(await mock.api.realm.readFile('Test.canvas')).nodes[0]).toMatchObject({ id: 'a', text: 'Edited by double-click', x: 0, y: 0 })
  })

  // jsdom reports no platform, so cloning uses the non-macOS key (Ctrl).
  it.each([false, true])('cancels a pending card drag released outside the canvas before later hover (duplicate=%s)', async (ctrlKey) => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = container.querySelector('.canvas-root') as HTMLElement
    const card = container.querySelector('[data-node-id="a"]') as HTMLElement
    root.setPointerCapture = vi.fn()
    fireEvent.pointerDown(card, { button: 0, pointerId: 6, clientX: 40, clientY: 30, ctrlKey })
    fireEvent.pointerUp(document.body, { pointerId: 6, clientX: 42, clientY: 30 })
    fireEvent.pointerMove(card, { pointerId: 6, buttons: 0, clientX: 120, clientY: 110 })
    fireEvent.pointerMove(card, { pointerId: 6, buttons: 0, clientX: 140, clientY: 130 })
    expect(root.setPointerCapture).not.toHaveBeenCalled()
    expect(canvasSession('Test.canvas')!.get().data).toEqual(oneCard)
    expect(container.querySelector('.canvas-node.is-dragging')).toBeNull()
    await act(async () => { await mock.runBeforeUnload() })
    expect(mock.api.realm.writeFileGuarded).not.toHaveBeenCalled()
    expect(parseCanvas(await mock.api.realm.readFile('Test.canvas'))).toEqual(oneCard)
  })

  it.each([false, true])('captures and saves a real card drag after the movement threshold (duplicate=%s)', async (ctrlKey) => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = container.querySelector('.canvas-root') as HTMLElement
    const card = container.querySelector('[data-node-id="a"]') as HTMLElement
    root.setPointerCapture = vi.fn()
    fireEvent.pointerDown(card, { button: 0, pointerId: 8, clientX: 40, clientY: 30, ctrlKey })
    expect(root.setPointerCapture).not.toHaveBeenCalled()
    const selected = canvasSession('Test.canvas')!.get().nodeIds
    expect(selected).toHaveLength(1)
    if (ctrlKey) expect(selected[0]).not.toBe('a')
    fireEvent.pointerMove(card, { pointerId: 8, buttons: 1, clientX: 43, clientY: 33, ctrlKey })
    expect(root.setPointerCapture).not.toHaveBeenCalled()
    fireEvent.pointerMove(card, { pointerId: 8, buttons: 1, clientX: 44, clientY: 33, ctrlKey })
    expect(root.setPointerCapture).toHaveBeenCalledTimes(1)
    expect(root.setPointerCapture).toHaveBeenCalledWith(8)
    fireEvent.pointerMove(root, { pointerId: 8, buttons: 1, clientX: 110, clientY: 70, ctrlKey })
    expect(root.setPointerCapture).toHaveBeenCalledTimes(1)
    expect(container.querySelector(`[data-node-id="${selected[0]}"]`)).toHaveClass('is-dragging')
    fireEvent.pointerUp(root, { pointerId: 8, clientX: 110, clientY: 70 })
    await act(async () => { await mock.runBeforeUnload() })
    const saved = parseCanvas(await mock.api.realm.readFile('Test.canvas'))
    expect(saved.nodes).toHaveLength(ctrlKey ? 2 : 1)
    expect(saved.nodes.find(node => node.id === selected[0])).toMatchObject({ x: 70, y: 40 })
    if (ctrlKey) expect(saved.nodes.find(node => node.id === 'a')).toEqual(oneCard.nodes[0])
    expect(container.querySelector('.canvas-node.is-dragging')).toBeNull()
  })

  it('rereads a file changed while its initial canvas load is pending', async () => {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas(oneCard) } }))
    const original = await mock.api.realm.readFileBaseline('Test.canvas')
    let complete!: (file: typeof original) => void
    const read = vi.spyOn(mock.api.realm, 'readFileBaseline')
    read.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
    const newest = { ...oneCard, nodes: [{ ...oneCard.nodes[0], text: 'Newest initial canvas' }] }
    read.mockResolvedValueOnce({ ...original!, content: serializeCanvas(newest) })
    initRuntime(mock.api)
    render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    act(() => mock.emitRealmChanged({ changes: [{ relPath: 'Test.canvas', kind: 'change' }] }))
    await act(async () => { complete(original) })
    await screen.findByText('Newest initial canvas')
    expect(read).toHaveBeenCalledTimes(2)
    expect(canvasSession('Test.canvas')?.get().data).toEqual(newest)
    expect(mock.api.realm.writeFileGuarded).not.toHaveBeenCalled()
  })

  it('scopes reloads to its file and merges an external change burst without publishing the stale canvas', async () => {
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const original = await mock.api.realm.readFileBaseline('Test.canvas')
    const read = vi.spyOn(mock.api.realm, 'readFileBaseline')
    act(() => mock.emitRealmChanged({ changes: [{ relPath: 'Other.canvas', kind: 'change' }] }))
    expect(read).not.toHaveBeenCalled()
    let complete!: (file: typeof original) => void
    read.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
    const newest = { ...oneCard, nodes: [{ ...oneCard.nodes[0], text: 'Newest canvas' }] }
    read.mockResolvedValueOnce({ ...original!, content: serializeCanvas(newest) })
    act(() => {
      for (let index = 0; index < 20; index++) mock.emitRealmChanged({ changes: [{ relPath: 'Test.canvas', kind: 'change' }] })
    })
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => { complete({ ...original!, content: serializeCanvas({ ...oneCard, nodes: [] }) }) })
    await screen.findByText('Newest canvas')
    expect(read).toHaveBeenCalledTimes(2)
    expect(canvasSession('Test.canvas')?.get().data).toEqual(newest)
    expect(mock.api.realm.writeFileGuarded).not.toHaveBeenCalled()
  })

  it('discards a pending external reload when its editor is unmounted', async () => {
    const mounted = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const original = await mock.api.realm.readFileBaseline('Test.canvas')
    let complete!: (file: typeof original) => void
    const read = vi.spyOn(mock.api.realm, 'readFileBaseline')
    read.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
    act(() => mock.emitRealmChanged({ full: true }))
    mounted.unmount()
    const runtime = vi.spyOn(mock.api.runtime, 'getOrCreate').mockImplementation(() => { throw new Error('Session revoked') })
    try {
      await act(async () => { complete({ ...original!, content: serializeCanvas({ nodes: [], edges: [] }) }) })
      expect(runtime).not.toHaveBeenCalled()
      expect(read).toHaveBeenCalledTimes(1)
    } finally { runtime.mockRestore() }
  })

  it('keeps a card edited during a pending external reload and its original guarded baseline', async () => {
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    const body = await screen.findByText('Hello canvas')
    const original = await mock.api.realm.readFileBaseline('Test.canvas')
    let complete!: (file: typeof original) => void
    vi.spyOn(mock.api.realm, 'readFileBaseline').mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
    act(() => mock.emitRealmChanged({ full: true }))
    fireEvent.doubleClick(body)
    const textarea = await screen.findByDisplayValue('Hello canvas')
    fireEvent.change(textarea, { target: { value: 'Retained edit' } })
    fireEvent.keyDown(textarea, { key: 'Escape' })
    await act(async () => { complete({ ...original!, content: serializeCanvas({ nodes: [], edges: [] }) }) })
    expect(canvasSession('Test.canvas')?.get().data.nodes[0]).toMatchObject({ text: 'Retained edit' })
    expect(canvasDraft('Test.canvas')?.baseline).toEqual(original?.baseline)
    await act(async () => { await mock.runBeforeUnload() })
    expect(mock.api.realm.writeFileGuarded).toHaveBeenCalledWith('Test.canvas', expect.stringContaining('Retained edit'), original?.baseline)
  })

  it('offers eight border resize targets before selection and cancels a gesture without writing', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const handles = container.querySelectorAll('.canvas-node-resizer')
    expect(handles).toHaveLength(8)
    const root = container.querySelector('.canvas-root')!
    fireEvent.pointerDown(handles[0], { button: 0, pointerId: 1, clientX: 20, clientY: 20 })
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 60, clientY: 60 })
    fireEvent.pointerCancel(root, { pointerId: 1 })
    expect(mock.api.realm.writeFileGuarded).not.toHaveBeenCalled()
    expect(canvasSession('Test.canvas')?.get().data).toEqual(oneCard)
  })

  it('pans with Space over a card without moving it and releases the cursor on blur', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = container.querySelector('.canvas-root')!
    const card = container.querySelector('[data-node-id="a"]')!
    fireEvent.keyDown(root, { code: 'Space', key: ' ' })
    expect(root.classList.contains('canvas-pan-ready')).toBe(true)
    fireEvent.pointerDown(card, { button: 0, pointerId: 2, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(root, { pointerId: 2, clientX: 80, clientY: 50 })
    fireEvent.pointerUp(root, { pointerId: 2, clientX: 80, clientY: 50 })
    expect(canvasSession('Test.canvas')?.get().data).toEqual(oneCard)
    expect(mock.api.realm.writeFileGuarded).not.toHaveBeenCalled()
    fireEvent.blur(window)
    expect(root.classList.contains('canvas-pan-ready')).toBe(false)
  })

  it('tracks pan keys and blur in the visible iframe and removes its listeners on unmount', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const owner = frame.contentWindow!
    const container = frame.contentDocument!.body.appendChild(frame.contentDocument!.createElement('div'))
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas(oneCard) } }))
    initRuntime(mock.api)
    const remove = vi.spyOn(owner, 'removeEventListener')
    const mounted = render(<CanvasEditor relPath="Test.canvas" tab={TAB} />, { container })
    try {
      await waitFor(() => expect(container.textContent).toContain('Hello canvas'))
      const root = container.querySelector('.canvas-root')!
      fireEvent.keyDown(root, { code: 'Space', key: ' ' })
      expect(root).toHaveClass('canvas-pan-ready')
      fireEvent.blur(window)
      expect(root).toHaveClass('canvas-pan-ready')
      fireEvent.blur(owner)
      expect(root).not.toHaveClass('canvas-pan-ready')
      fireEvent.keyDown(root, { code: 'Space', key: ' ' })
      fireEvent.keyUp(owner, { code: 'Space', key: ' ' })
      expect(root).not.toHaveClass('canvas-pan-ready')
      mounted.unmount()
      expect(remove.mock.calls.map(([type]) => type)).toEqual(expect.arrayContaining(['blur', 'keydown', 'keyup']))
    } finally { mounted.unmount(); remove.mockRestore(); frame.remove() }
  })

  it('uses local dimensions when panning inside a scaled parent Canvas', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = container.querySelector('.canvas-root') as HTMLElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 400 })
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, toJSON: () => ({}) })
    const before = canvasSession('Test.canvas')!.get().viewport
    fireEvent.keyDown(root, { code: 'Space', key: ' ' })
    fireEvent.pointerDown(root, { button: 0, pointerId: 7, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(root, { pointerId: 7, clientX: 30, clientY: 20 })
    fireEvent.pointerUp(root, { pointerId: 7, clientX: 30, clientY: 20 })
    expect(canvasSession('Test.canvas')!.get().viewport).toMatchObject({ x: before.x + 40, y: before.y + 20 })
    expect(canvasSession('Test.canvas')!.get().data).toEqual(oneCard)
  })

  it('keeps one wheel subscription across rerenders and reads current scaled geometry for zoom-in pivots', async () => {
    const { container, rerender, unmount } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = container.querySelector('.canvas-root') as HTMLElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 400 })
    let left = 10
    vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => ({ x: left, y: 20, left, top: 20, right: left + 400, bottom: 220, width: 400, height: 200, toJSON: () => ({}) }))
    const add = vi.spyOn(root, 'addEventListener')
    const remove = vi.spyOn(root, 'removeEventListener')
    for (const offset of [10, 100]) {
      left = offset
      rerender(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
      const before = canvasSession('Test.canvas')!.get().viewport
      fireEvent.wheel(root, { clientX: left + 50, clientY: 45, ctrlKey: true, deltaY: -30 })
      const after = canvasSession('Test.canvas')!.get().viewport
      expect(after.zoom).toBeGreaterThan(before.zoom)
      expect((100 - after.x) / after.zoom).toBeCloseTo((100 - before.x) / before.zoom)
      expect((50 - after.y) / after.zoom).toBeCloseTo((50 - before.y) / before.zoom)
    }
    expect(add.mock.calls.filter(([type]) => type === 'wheel')).toHaveLength(0)
    expect(remove.mock.calls.filter(([type]) => type === 'wheel')).toHaveLength(0)
    unmount()
    expect(remove.mock.calls.filter(([type]) => type === 'wheel')).toHaveLength(1)
  })

  it('zooms out about the pane centre, not the pointer', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = container.querySelector('.canvas-root') as HTMLElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 400 })
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 400, width: 800, height: 400, toJSON: () => ({}) })
    const before = canvasSession('Test.canvas')!.get().viewport
    fireEvent.wheel(root, { clientX: 30, clientY: 20, ctrlKey: true, deltaY: 30 })
    const after = canvasSession('Test.canvas')!.get().viewport
    expect(after.zoom).toBeLessThan(before.zoom)
    expect((400 - after.x) / after.zoom).toBeCloseTo((400 - before.x) / before.zoom)
    expect((200 - after.y) / after.zoom).toBeCloseTo((200 - before.y) / before.zoom)
  })

  it('passes the containing Canvas as the context of an embedded Base', async () => {
    const data: CanvasData = { nodes: [{ id: 'base', type: 'file', file: 'Context.base', subpath: '#Same date', x: 0, y: 0, width: 500, height: 300 }], edges: [] }
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas(data), 'Context.base': 'views: []\n' } }))
    const preview = vi.fn((_props: { relPath: string; sourcePath?: string; subpath?: string }) => React.createElement('div', null, 'Base preview'))
    mock.api.ui.FilePreview = preview
    initRuntime(mock.api)
    render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await screen.findByText('Base preview')
    expect(preview.mock.calls[0][0]).toMatchObject({ relPath: 'Context.base', sourcePath: 'Test.canvas', subpath: '#Same date' })
  })

  it.each(['from', 'to'] as const)('reconnects the %s endpoint, preserves edge attributes, and can detach and undo', async (end) => {
    const data: CanvasData = { ...wired, nodes: [...wired.nodes, { id: 'c', type: 'text', text: 'Node C', x: 800, y: 0, width: 200, height: 100 }] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(data) })
    await screen.findByText('Node C')
    const root = container.querySelector('.canvas-root')!
    const hit = vi.fn(() => container.querySelector('[data-node-id="c"]'))
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hit })
    const card = container.querySelector('[data-node-id="c"]') as HTMLElement
    fireEvent.pointerDown(card, { button: 0, pointerId: 2, clientX: 850, clientY: 50 })
    fireEvent.pointerUp(card, { pointerId: 2, clientX: 850, clientY: 50 })
    expect(canvasSession('Test.canvas')!.get().nodeIds).toEqual(['c'])
    // Dragging a connection moves its nearer end: press beside the end, then drag.
    const path = container.querySelector('[data-edge-id="e1"] .canvas-interaction-path')!
    const near = end === 'from' ? { clientX: 205, clientY: 50 } : { clientX: 395, clientY: 50 }
    fireEvent.pointerDown(path, { button: 0, pointerId: 3, ...near })
    fireEvent.pointerMove(root, { pointerId: 3, buttons: 1, clientX: 600, clientY: 30 })
    fireEvent.pointerUp(root, { pointerId: 3, clientX: 800, clientY: 20 })
    expect(canvasSession('Test.canvas')?.get().data.edges[0]).toMatchObject({ ...data.edges[0], [end + 'Node']: 'c', [end + 'Side']: 'left' })
    // A press that turns into a reconnect gives back the selection from before the press.
    expect(container.querySelector('.canvas-edge.is-focused')).toBeNull()
    expect(canvasSession('Test.canvas')!.get().nodeIds).toEqual(['c'])
    hit.mockReturnValue(null)
    const moved = canvasSession('Test.canvas')!.get().data.edges[0]
    const again = end === 'from' ? { clientX: 805, clientY: 50 } : { clientX: 395, clientY: 50 }
    fireEvent.pointerDown(container.querySelector(`[data-edge-id="${moved.id}"] .canvas-interaction-path`)!, { button: 0, pointerId: 4, ...again })
    fireEvent.pointerMove(root, { pointerId: 4, buttons: 1, clientX: 900, clientY: 900 })
    fireEvent.pointerUp(root, { pointerId: 4, clientX: 1000, clientY: 1000 })
    expect(canvasSession('Test.canvas')?.get().data.edges).toHaveLength(2)
    await act(async () => { expect(await mock.undoActions.at(-1)!.undo()).toMatchObject({ ok: true }) })
    expect(canvasSession('Test.canvas')?.get().data.edges).toHaveLength(3)
  })

  it('resolves a connection target by board geometry when the editor is mounted in a frame', async () => {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas({ nodes: wired.nodes, edges: [] }) } }))
    initRuntime(mock.api)
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const frameDocument = frame.contentDocument!
    Object.defineProperty(frame.contentWindow!, 'PointerEvent', { configurable: true, value: window.PointerEvent })
    const container = frameDocument.createElement('div')
    frameDocument.body.append(container)
    const mounted = render(<CanvasEditor relPath="Test.canvas" tab={TAB} />, { container, baseElement: frameDocument.body })
    const parentDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    const parentHit = vi.fn(() => null)
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: parentHit })
    try {
      await mounted.findByText('Node A')
      fireEvent.pointerDown(container.querySelector('[data-node-id="a"] .canvas-node-connection-point[data-side="right"]')!, { button: 0, pointerId: 9 })
      fireEvent.pointerUp(container.querySelector('.canvas-root')!, { pointerId: 9, clientX: 420, clientY: 20 })
      expect(canvasSession('Test.canvas')?.get().data.nodes).toHaveLength(2)
      expect(canvasSession('Test.canvas')?.get().data.edges).toEqual([expect.objectContaining({ fromNode: 'a', toNode: 'b' })])
      expect(parentHit).not.toHaveBeenCalled()
      await act(async () => { await mock.runBeforeUnload() })
    } finally {
      mounted.unmount()
      frame.remove()
      if (parentDescriptor) Object.defineProperty(document, 'elementFromPoint', parentDescriptor)
      else Reflect.deleteProperty(document, 'elementFromPoint')
    }
  })

  it('clears the selection when a connection starts and holds it as a connection with its arrow while the drop menu is open', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    let close: (value: null) => void = () => {}
    vi.spyOn(mock.api.ui, 'openMenu').mockImplementation(() => new Promise((resolve) => { close = resolve }))
    const root = container.querySelector('.canvas-root')!
    fireEvent.pointerDown(container.querySelector('[data-node-id="a"]')!, { button: 0, pointerId: 4, clientX: 100, clientY: 50 })
    fireEvent.pointerUp(root, { pointerId: 4, clientX: 100, clientY: 50 })
    expect(canvasSession('Test.canvas')!.get().nodeIds).toEqual(['a'])
    fireEvent.pointerDown(container.querySelector('.canvas-node-connection-point[data-side="right"]')!, { button: 0, pointerId: 5 })
    expect(canvasSession('Test.canvas')!.get().nodeIds).toEqual([])
    await act(async () => {
      fireEvent.pointerMove(root, { pointerId: 5, buttons: 1, clientX: 800, clientY: 400 })
      fireEvent.pointerUp(root, { pointerId: 5, clientX: 800, clientY: 400 })
    })
    const pending = (): Element | null => container.querySelector('[data-pending-edge]')
    expect(pending()).toHaveAttribute('data-pending-edge', 'a')
    expect(pending()).toHaveAttribute('data-to-side', 'left')
    expect(pending()!.querySelector('path.canvas-display-path')).toBeTruthy()
    expect(pending()!.querySelector('polygon.canvas-path-end')).toBeTruthy()
    // Only drawn: the board data gains the connection once a card is chosen.
    expect(canvasSession('Test.canvas')!.get().data).toEqual(oneCard)
    await act(async () => { close(null); await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(pending()).toBeTruthy()
    await waitFor(() => expect(pending()).toBeNull())
    expect(canvasSession('Test.canvas')!.get().data).toEqual(oneCard)
  })

  it('puts the board in front when a connection starts, and on a resize press only while one of its menus is open', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    let close: (value: null) => void = () => {}
    vi.spyOn(mock.api.ui, 'openMenu').mockImplementation(() => new Promise((resolve) => { close = resolve }))
    const root = container.querySelector('.canvas-root') as HTMLElement
    const outside = document.createElement('input')
    document.body.appendChild(outside)
    const resizePress = async (): Promise<void> => {
      await act(async () => {
        fireEvent.pointerDown(container.querySelector('.canvas-node-resizer[data-resize="se"]')!, { button: 0, pointerId: 3 })
        fireEvent.pointerUp(root, { pointerId: 3 })
      })
    }
    fireEvent.pointerDown(container.querySelector('[data-node-id="a"]')!, { button: 0, pointerId: 2 })
    fireEvent.pointerUp(root, { pointerId: 2 })
    outside.focus()
    await resizePress()
    expect(document.activeElement).toBe(outside)
    await act(async () => {
      fireEvent.pointerDown(container.querySelector('.canvas-node-connection-point[data-side="right"]')!, { button: 0, pointerId: 4 })
    })
    expect(document.activeElement).toBe(root)
    await act(async () => {
      fireEvent.pointerMove(root, { pointerId: 4, buttons: 1, clientX: 800, clientY: 400 })
      fireEvent.pointerUp(root, { pointerId: 4, clientX: 800, clientY: 400 })
    })
    await waitFor(() => expect(mock.api.ui.openMenu).toHaveBeenCalled())
    fireEvent.pointerDown(container.querySelector('[data-node-id="a"]')!, { button: 0, pointerId: 5 })
    fireEvent.pointerUp(root, { pointerId: 5 })
    outside.focus()
    await resizePress()
    expect(document.activeElement).toBe(root)
    await act(async () => { close(null) })
    outside.remove()
  })

  it('lets a drop menu that closes late clear only its own pending connection, not the next one being drawn', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    let close: (value: null) => void = () => {}
    vi.spyOn(mock.api.ui, 'openMenu').mockImplementation(() => new Promise((resolve) => { close = resolve }))
    const root = container.querySelector('.canvas-root')!
    const point = (side: string): Element => container.querySelector(`.canvas-node-connection-point[data-side="${side}"]`)!
    await act(async () => {
      fireEvent.pointerDown(point('right'), { button: 0, pointerId: 5 })
      fireEvent.pointerMove(root, { pointerId: 5, buttons: 1, clientX: 800, clientY: 400 })
      fireEvent.pointerUp(root, { pointerId: 5, clientX: 800, clientY: 400 })
    })
    await waitFor(() => expect(mock.api.ui.openMenu).toHaveBeenCalled())
    fireEvent.pointerDown(point('bottom'), { button: 0, pointerId: 6 })
    fireEvent.pointerMove(root, { pointerId: 6, buttons: 1, clientX: 120, clientY: 500 })
    await act(async () => { close(null); await new Promise((resolve) => setTimeout(resolve, 80)) })
    expect(container.querySelector('[data-pending-edge]')).toHaveAttribute('data-from-side', 'bottom')
  })

  it('offers a card or a note when a new connection is released onto empty space, placed facing back at the source', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    await act(async () => {
      fireEvent.pointerDown(container.querySelector('.canvas-node-connection-point[data-side="right"]')!, { button: 0, pointerId: 5 })
      fireEvent.pointerMove(container.querySelector('.canvas-root')!, { pointerId: 5, buttons: 1, clientX: 800, clientY: 400 })
      fireEvent.pointerUp(container.querySelector('.canvas-root')!, { pointerId: 5, clientX: 800, clientY: 400 })
    })
    await waitFor(() => expect(mock.menus.length).toBeGreaterThan(0))
    const items = mock.menus.at(-1)!
    expect(items.filter((item) => 'label' in item).map((item) => item.label)).toEqual(['Add card', 'Add note from realm'])
    // The mock presenter closes the menu at once: nothing was added and the preview clears.
    await waitFor(() => expect(container.querySelector('[data-pending-edge]')).toBeNull())
    expect(canvasSession('Test.canvas')!.get().data).toEqual(oneCard)
    await act(async () => { await items.find((item) => item.label === 'Add card')!.onSelect!({ newTab: false }) })
    const data = canvasSession('Test.canvas')!.get().data
    expect(data.nodes).toHaveLength(2)
    expect(data.nodes[1]).toMatchObject({ type: 'text', x: 800, y: 370, width: 250, height: 60 })
    expect(data.edges).toMatchObject([{ fromNode: 'a', fromSide: 'right', toNode: data.nodes[1].id, toSide: 'left' }])
    expect(mock.undoActions).toHaveLength(1)
  })

  it('lists the notes a dropped connection\'s source note links to', async () => {
    const data: CanvasData = { nodes: [{ id: 'n', type: 'file', file: 'Source.md', x: 0, y: 0, width: 400, height: 400 }], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(data), 'Source.md': 'See [[Target]] and [other](Folder/Other.md) and [[Missing]].', 'Target.md': '# Target', 'Folder/Other.md': '# Other' })
    await waitFor(() => expect(container.querySelector('[data-node-id="n"]')).toBeTruthy())
    await act(async () => {
      fireEvent.pointerDown(container.querySelector('.canvas-node-connection-point[data-side="bottom"]')!, { button: 0, pointerId: 6 })
      fireEvent.pointerUp(container.querySelector('.canvas-root')!, { pointerId: 6, clientX: 200, clientY: 900 })
    })
    await waitFor(() => expect(mock.menus.length).toBeGreaterThan(0))
    const items = mock.menus.at(-1)!
    expect(items.filter((item) => 'label' in item).map((item) => item.label)).toEqual(['Add card', 'Add note from realm', 'Target', 'Other'])
    await act(async () => { await items.find((item) => item.label === 'Other')!.onSelect!({ newTab: false }) })
    const after = canvasSession('Test.canvas')!.get().data
    expect(after.nodes[1]).toMatchObject({ type: 'file', file: 'Folder/Other.md', x: 0, y: 900, width: 400, height: 400 })
    expect(after.edges).toMatchObject([{ fromNode: 'n', fromSide: 'bottom', toSide: 'top' }])
  })

  it('embeds HTTP pages in the host browser guest and never loads executable URLs', async () => {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas({ nodes: [
      { id: 'web', type: 'link', url: 'https://example.org/wetland', x: 0, y: 0, width: 400, height: 300 },
      { id: 'invalid', type: 'link', url: 'javascript:alert(1)', x: 500, y: 0, width: 400, height: 300 },
      { id: 'empty', type: 'link', url: '', x: 1000, y: 0, width: 400, height: 300 }
    ], edges: [] }) } }))
    const guest = vi.fn((props: { src: string; partition?: string; instanceId: string }) => React.createElement('div', { 'data-testid': 'guest' }, props.src))
    ;(mock.api.ui as unknown as { BrowserGuest: unknown }).BrowserGuest = guest
    initRuntime(mock.api)
    render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await waitFor(() => expect(screen.getAllByTestId('guest')).toHaveLength(1))
    expect(guest.mock.calls.at(-1)![0]).toMatchObject({ src: 'https://example.org/wetland', instanceId: 'canvas-link-web' })
    expect(screen.getByText('javascript:alert(1)')).toBeTruthy()
    // An empty web card waits for an explicit edit instead of taking focus when the board opens.
    expect(screen.getByText('No web address')).toBeTruthy()
    expect(document.querySelector('input')).toBeNull()
  })

  it('renders note cards through the host Markdown view with their own file context', async () => {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas({ nodes: [{ id: 'note', type: 'file', file: 'Review.md', x: 0, y: 0, width: 400, height: 300 }], edges: [] }), 'Review.md': '# Review\nEmbedded content' } }))
    const view = vi.fn((props: { value: string; context: { sourcePath?: string } }) => React.createElement('div', null, props.value))
    mock.api.ui.MarkdownView = view
    initRuntime(mock.api)
    render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await screen.findByText(/Embedded content/)
    expect(view.mock.calls.at(-1)![0]).toMatchObject({ value: '# Review\nEmbedded content', context: { sourcePath: 'Review.md' } })
  })

  it('awaits the newest dirty scene before allowing unload and performs no revoked-session save', async () => {
    const mounted = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    const editText = async (previous: string, next: string): Promise<void> => {
      fireEvent.doubleClick(await screen.findByText(previous))
      const textarea = await screen.findByDisplayValue(previous)
      await act(async () => {
        fireEvent.change(textarea, { target: { value: next } })
        fireEvent.keyDown(textarea, { key: 'Escape' })
      })
      expect(await screen.findByText(next)).toBeTruthy()
    }
    await editText('Hello canvas', 'Pending scene')
    const write = vi.mocked(mock.api.realm.writeFileGuarded).getMockImplementation()!
    let finish!: () => void
    const blocked = new Promise<void>((resolve) => { finish = resolve })
    vi.mocked(mock.api.realm.writeFileGuarded).mockImplementationOnce(async (...args) => { await blocked; return write(...args) })
    let completed = false
    const unload = mock.runBeforeUnload().then(() => { completed = true })
    await waitFor(() => expect(mock.api.realm.writeFileGuarded).toHaveBeenCalledTimes(1))
    expect(completed).toBe(false)
    await editText('Pending scene', 'Newest scene')
    await act(async () => { finish(); await unload })
    expect(parseCanvas(await mock.api.realm.readFile('Test.canvas')).nodes[0]).toMatchObject({ text: 'Newest scene' })
    expect(canvasDraft('Test.canvas')).toBeUndefined()
    expect(mock.api.realm.writeFileGuarded).toHaveBeenCalledTimes(2)
    const runtime = vi.spyOn(mock.api.runtime, 'getOrCreate').mockImplementation(() => { throw new Error('Plugin session is no longer active') })
    try { mounted.unmount(); expect(runtime).not.toHaveBeenCalled() } finally { runtime.mockRestore() }
    expect(mock.api.realm.writeFileGuarded).toHaveBeenCalledTimes(2)
  })

  it('rejects unload on a save conflict and keeps the editable draft without an implicit retry', async () => {
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    fireEvent.doubleClick(await screen.findByText('Hello canvas'))
    const textarea = await screen.findByDisplayValue('Hello canvas')
    fireEvent.change(textarea, { target: { value: 'Retained scene' } })
    fireEvent.keyDown(textarea, { key: 'Escape' })
    vi.mocked(mock.api.realm.writeFileGuarded).mockResolvedValueOnce({ ok: false, reason: 'conflict', current: null })
    await act(async () => { await expect(mock.runBeforeUnload()).rejects.toThrow('changed on disk') })
    expect(canvasDraft('Test.canvas')?.data.nodes[0]).toMatchObject({ text: 'Retained scene' })
    expect(screen.getByText('Retained scene')).toBeTruthy()
    expect(parseCanvas(await mock.api.realm.readFile('Test.canvas'))).toEqual(oneCard)
    await expect(mock.runBeforeUnload()).rejects.toThrow('changed on disk')
    expect(mock.api.realm.writeFileGuarded).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('Retry save'))
    await waitFor(() => expect(canvasDraft('Test.canvas')).toBeUndefined())
    await expect(mock.runBeforeUnload()).resolves.toBeUndefined()
  })

  it('renders edges with arrowheads that honor fromEnd/toEnd', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(wired) })
    await screen.findByText('Node A')

    // Every edge draws a visible line with a real path.
    const lines = container.querySelectorAll('path.canvas-display-path')
    expect(lines).toHaveLength(3)
    lines.forEach((line) => expect(line.getAttribute('d')).toBeTruthy())

    // Arrowheads: default(1) + double(2) + none(0) = 3 — direction is honored.
    expect(container.querySelectorAll('polygon.canvas-path-end')).toHaveLength(3)

    // The edge SVG is sized to the node bounds with a viewBox (not the old 0×0
    // box that culled every edge) — this is the invisible-edges bug fix.
    const svg = container.querySelector('svg.canvas-edges') as SVGSVGElement
    expect(svg.getAttribute('viewBox')).toBeTruthy()
    expect(Number(svg.getAttribute('width'))).toBeGreaterThan(0)
  })

  it('persists an edited text card back to the file as valid JSONCanvas', async () => {
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    const body = await screen.findByText('Hello canvas')

    // Double-click enters edit mode (a textarea seeded with the card text).
    fireEvent.doubleClick(body)
    const textarea = (await screen.findByDisplayValue('Hello canvas')) as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: 'Updated text' } })
    fireEvent.keyDown(textarea, { key: 'Escape' })

    // The debounced save writes parseable JSONCanvas with the new text.
    await waitFor(async () => {
      const text = await mock.api.realm.readFile('Test.canvas')
      const data = parseCanvas(text)
      expect(data.nodes).toHaveLength(1)
      expect((data.nodes[0] as { text: string }).text).toBe('Updated text')
    })
  })

  it('applies an API edit through the live guarded session and refuses read-only writes', async () => {
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    await act(async () => { await editCanvasTarget(mock.api, 'Test.canvas', { type: 'update-node', id: 'a', values: { text: 'Agent edit' } }, canvasSession('Test.canvas')!.get().revision) })
    expect(await screen.findByText('Agent edit')).toBeTruthy()
    expect(parseCanvas(await mock.api.realm.readFile('Test.canvas')).nodes[0]).toMatchObject({ text: 'Agent edit' })
    const menu = vi.spyOn(mock.api.ui, 'openMenu')
    fireEvent.contextMenu(document.querySelector('.canvas-root')!)
    const items = menu.mock.calls.at(-1)?.[0] ?? []
    const lock = items.find((item) => 'label' in item && item.label === 'Read-only')
    await act(async () => { if (lock && 'onSelect' in lock) await lock.onSelect?.({ newTab: false }) })
    await expect(editCanvasTarget(mock.api, 'Test.canvas', { type: 'delete-nodes', ids: ['a'] }, canvasSession('Test.canvas')!.get().revision)).rejects.toThrow('read-only')
  })

  it('keeps the live scene and external file intact when an API save conflicts', async () => {
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    vi.mocked(mock.api.realm.writeFileGuarded).mockResolvedValueOnce({ ok: false, reason: 'conflict', current: null })
    await act(async () => { await expect(editCanvasTarget(mock.api, 'Test.canvas', { type: 'delete-nodes', ids: ['a'] }, canvasSession('Test.canvas')!.get().revision)).rejects.toThrow('changed on disk') })
    expect(canvasSession('Test.canvas')?.get().data).toEqual(oneCard)
    expect(canvasDraft('Test.canvas')?.data).toEqual(oneCard)
    expect(parseCanvas(await mock.api.realm.readFile('Test.canvas'))).toEqual(oneCard)
    expect(screen.getByRole('alert').textContent).toContain('draft is preserved')
    expect(mock.api.realm.writeFileGuarded).toHaveBeenCalledTimes(1)
  })

  it('adds a card from the create menu and edits it straight away', async () => {
    const { container } = mountWith({ 'Test.canvas': '{ "nodes": [], "edges": [] }' })
    await waitFor(() => expect(canvasSession('Test.canvas')?.get().ready).toBe(true))
    fireEvent.click(screen.getByLabelText('Drag to add card'))
    await waitFor(() => expect(container.querySelector('.canvas-node.is-editing')).toBeTruthy())
    expect(screen.getByRole('textbox')).toBeTruthy()
    expect(canvasSession('Test.canvas')?.get().data.nodes[0]).toMatchObject({ type: 'text', width: 250, height: 60 })
  })

  it('creates a text card where the empty board is double-clicked', async () => {
    const { container } = mountWith({ 'Test.canvas': '{ "nodes": [], "edges": [] }' })
    await waitFor(() => expect(canvasSession('Test.canvas')?.get().ready).toBe(true))
    fireEvent.doubleClick(container.querySelector('.canvas-root')!, { clientX: 300, clientY: 200 })
    await waitFor(() => expect(canvasSession('Test.canvas')?.get().data.nodes).toHaveLength(1))
    expect(canvasSession('Test.canvas')!.get().data.nodes[0]).toMatchObject({ type: 'text', x: 175, y: 170 })
  })

  it('keeps an invalid file read-only and never writes it', async () => {
    const { container } = mountWith({ 'Test.canvas': '{ "nodes": [ broken' })
    await screen.findByRole('alert')
    expect(container.querySelector('.canvas-root')).toHaveClass('is-readonly')
    fireEvent.doubleClick(container.querySelector('.canvas-root')!, { clientX: 300, clientY: 200 })
    await expect(editCanvasTarget(mock.api, 'Test.canvas', { type: 'delete-nodes', ids: ['a'] }, canvasSession('Test.canvas')!.get().revision)).rejects.toThrow()
    await act(async () => { await mock.runBeforeUnload() })
    expect(mock.api.realm.writeFileGuarded).not.toHaveBeenCalled()
    expect(await mock.api.realm.readFile('Test.canvas')).toBe('{ "nodes": [ broken')
  })
})

/**
 * The board chrome. jsdom has no layout, so every assertion here is on classes,
 * attributes and what actually reaches the file — never on a measured rect
 * (AGENTS.md).
 */
describe('CanvasEditor chrome', () => {
  let mock: MockValleyApi

  function mountWith(files: Record<string, string>): ReturnType<typeof render> {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files }))
    initRuntime(mock.api)
    return render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
  }

  const overlapping: CanvasData = {
    nodes: [
      { id: 'under', type: 'text', text: 'Under', x: 0, y: 0, width: 200, height: 100 },
      { id: 'over', type: 'text', text: 'Over', x: 20, y: 20, width: 200, height: 100 }
    ],
    edges: []
  }

  const labelled: CanvasData = {
    nodes: [
      { id: 'a', type: 'text', text: 'Node A', x: 0, y: 0, width: 200, height: 100 },
      { id: 'b', type: 'text', text: 'Node B', x: 400, y: 0, width: 200, height: 100 }
    ],
    edges: [{ id: 'e1', fromNode: 'a', toNode: 'b', fromSide: 'right', toSide: 'left', label: 'because' }]
  }

  const nodeEl = (container: HTMLElement, id: string): HTMLElement =>
    container.querySelector(`[data-node-id="${id}"]`) as HTMLElement

  it('puts the create menu bottom centre and zoom and history controls top right', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    // Create menu (bottom centre): card, note, media, web page and group, each draggable.
    const cardMenu = container.querySelector('.canvas-card-menu') as HTMLElement
    expect(cardMenu).toBeTruthy()
    expect(cardMenu.querySelectorAll('button.mod-draggable')).toHaveLength(5)
    // Controls: zoom in, reset, fit, zoom out; undo, redo.
    const groups = [...container.querySelectorAll('.canvas-controls .canvas-control-group')]
    expect(groups.map((group) => group.querySelectorAll('button').length)).toEqual([4, 2])
    // Chrome paints above host content, so host widgets leave room for it.
    expect(cardMenu.hasAttribute('data-plugin-widget-occluder')).toBe(true)
    // The old toolbar/zoom-cluster classes are gone for good.
    expect(container.querySelector('.canvas-toolbar')).toBeNull()
    expect(container.querySelector('.canvas-zoom-cluster')).toBeNull()
  })

  it('counteracts zoom on the world so chrome holds its on-screen size', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const world = container.querySelector('.canvas-world') as HTMLElement
    expect(world.style.getPropertyValue('--zm')).toBe('1')
  })

  it('renders the card in its own container so the label can sit outside it', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    expect(container.querySelector('.canvas-node > .canvas-node-container')).toBeTruthy()
  })

  it('stacks nodes by array index, per the spec z-order rule', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(overlapping) })
    await screen.findByText('Over')
    const under = Number(nodeEl(container, 'under').style.zIndex)
    const over = Number(nodeEl(container, 'over').style.zIndex)
    expect(over).toBeGreaterThan(under)
  })

  it('brings a card to the front by moving it in the written file', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(overlapping) })
    await screen.findByText('Under')

    await act(async () => fireEvent.pointerDown(nodeEl(container, 'under'), { button: 0 }))
    await act(async () => fireEvent.contextMenu(nodeEl(container, 'under')))

    // `openMenu` is the host's shared presenter, so the mock records the items
    // rather than rendering them — drive the entry the way the presenter would.
    await waitFor(() => expect(mock.menus.length).toBeGreaterThan(0))
    const items = mock.menus[mock.menus.length - 1]
    const bringToFront = items.find((i) => i.label === 'Bring to front')
    expect(bringToFront).toBeTruthy()
    await act(async () => bringToFront!.onSelect!({ newTab: false }))

    await waitFor(async () => {
      const data = parseCanvas(await mock.api.realm.readFile('Test.canvas'))
      expect(data.nodes.map((n) => n.id)).toEqual(['over', 'under'])
    })
  })

  it('opens the colour swatches under the selection menu, with a custom swatch', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')

    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0 })
    fireEvent.click(screen.getByLabelText('Set color'))

    const picker = container.querySelector('.canvas-menu .canvas-submenu') as HTMLElement
    expect(picker.hasAttribute('data-plugin-widget-occluder')).toBe(true)
    // No colour + six presets + the custom swatch.
    expect(picker.querySelectorAll('.canvas-color-picker-item')).toHaveLength(8)
    expect(picker.querySelector('button.canvas-color-picker-custom')).toBeTruthy()

    // Presets render as palette variables, never a frozen hex.
    const preset = picker.querySelectorAll('.canvas-color-picker-item:not(.is-none):not(.canvas-color-picker-custom)')[0] as HTMLElement
    expect(preset.style.getPropertyValue('--canvas-color')).toContain('--color-red')

    fireEvent.click(preset)
    await waitFor(async () => {
      const data = parseCanvas(await mock.api.realm.readFile('Test.canvas'))
      expect(data.nodes[0].color).toBe('1')
    })
    fireEvent.click(screen.getByLabelText('Set color'))
    fireEvent.click(container.querySelector('.canvas-color-picker-custom')!)
    await waitFor(() => expect(mock.pickers).toHaveLength(1))
    expect(mock.pickers[0]).toMatchObject({ kind: 'color', options: { value: '' } })
    await act(async () => (mock.pickers[0].options as { onChange: (value: string) => void }).onChange('#13579b'))
    await waitFor(async () => expect(parseCanvas(await mock.api.realm.readFile('Test.canvas')).nodes[0].color).toBe('#13579b'))
    await act(async () => mock.pickers[0].resolve('#2468AC'))
    await waitFor(async () => expect(parseCanvas(await mock.api.realm.readFile('Test.canvas')).nodes[0].color).toBe('#2468ac'))
    fireEvent.click(screen.getByLabelText('Set color'))
    fireEvent.click(container.querySelector('.canvas-color-picker-item.is-none')!)
    await waitFor(async () => expect(parseCanvas(await mock.api.realm.readFile('Test.canvas')).nodes[0].color).toBeUndefined())
  })

  it('shows a selection menu over the selected card, and none with nothing selected', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    expect(container.querySelector('.canvas-menu')).toBeNull()

    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0 })
    const menu = container.querySelector('.canvas-menu') as HTMLElement
    expect(menu).toBeTruthy()
    expect([...menu.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Set color', 'Zoom to selection', 'Edit', 'Remove'])
  })

  it('duplicates the selection into the file with a fresh id', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')

    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0 })
    fireEvent.keyDown(container.querySelector('.canvas-root')!, { key: 'd', ctrlKey: true })

    await waitFor(async () => {
      const data = parseCanvas(await mock.api.realm.readFile('Test.canvas'))
      expect(data.nodes).toHaveLength(2)
      expect(new Set(data.nodes.map((n) => n.id)).size).toBe(2)
      expect((data.nodes[1] as { text: string }).text).toBe('Hello canvas')
    })
  })

  it('renders an edge label as DOM, not SVG text, and commits an edit', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(labelled) })
    await screen.findByText('Node A')

    const label = container.querySelector('.canvas-path-label') as HTMLElement
    expect(label.textContent).toBe('because')
    expect(container.querySelector('svg.canvas-edges text')).toBeNull()

    fireEvent.doubleClick(label)
    const input = (await screen.findByDisplayValue('because')) as HTMLInputElement
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe('because'.length)
    fireEvent.change(input, { target: { value: 'therefore' } })
    // Enter starts a new line in the label; Mod+Enter (or clicking away) commits.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByDisplayValue('therefore')).toBe(input)
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })

    await waitFor(async () => {
      const data = parseCanvas(await mock.api.realm.readFile('Test.canvas'))
      expect(data.edges[0].label).toBe('therefore')
    })
  })

  it('sets an edge to no arrows, one way or both ways', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(labelled) })
    await screen.findByText('Node A')

    fireEvent.pointerDown(container.querySelector('.canvas-interaction-path') as Element, { button: 0 })
    fireEvent.pointerUp(container.querySelector('.canvas-root')!)

    // The edge starts at the spec defaults (from: none, to: arrow), written as
    // neither key; a value equal to its spec default is omitted from the file.
    const ends = async (): Promise<[unknown, unknown]> => {
      const e = parseCanvas(await mock.api.realm.readFile('Test.canvas')).edges[0]
      return [e.fromEnd, e.toEnd]
    }
    const choose = async (id: string): Promise<void> => {
      fireEvent.click(screen.getByLabelText('Line direction'))
      await waitFor(() => expect(mock.menus.length).toBeGreaterThan(0))
      const item = mock.menus[mock.menus.length - 1].find((entry) => entry.id === id)!
      await act(async () => { await item.onSelect!({ newTab: false }) })
    }

    await choose('both')
    await waitFor(async () => expect(await ends()).toEqual(['arrow', undefined]))
    await choose('none')
    await waitFor(async () => expect(await ends()).toEqual([undefined, 'none']))
    await choose('one')
    await waitFor(async () => expect(await ends()).toEqual([undefined, undefined]))
  })

  it('paints a group background image in the declared style', async () => {
    const withGroup: CanvasData = {
      nodes: [
        {
          id: 'g',
          type: 'group',
          label: 'Frame',
          background: 'Images/braun.jpg',
          backgroundStyle: 'ratio',
          x: 0,
          y: 0,
          width: 400,
          height: 300
        }
      ],
      edges: []
    }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(withGroup) })
    await screen.findByText('Frame')
    const bg = container.querySelector('.canvas-group-background') as HTMLElement
    expect(bg).toBeTruthy()
    expect(bg.className).toContain('mod-ratio')
    // The asset URL percent-encodes the realm path, so match the encoded form.
    expect(bg.style.backgroundImage).toContain(encodeURIComponent('Images/braun.jpg'))
  })

  it('renders a file card title above the card, not as a header row inside it', async () => {
    const fileCard: CanvasData = {
      nodes: [{ id: 'f', type: 'file', file: 'Design/The Enclosure.md', x: 0, y: 0, width: 300, height: 200 }],
      edges: []
    }
    const { container } = mountWith({
      'Test.canvas': serializeCanvas(fileCard),
      'Design/The Enclosure.md': '# The Enclosure\n\nBody.\n'
    })
    const label = (await screen.findByTitle('Design/The Enclosure.md')) as HTMLElement
    expect(label.className).toContain('canvas-node-label')
    // The label is a sibling of the container, so nothing clips it.
    expect(label.parentElement?.className).toContain('canvas-node')
    expect(container.querySelector('.canvas-node-container .canvas-node-label')).toBeNull()
    expect(container.querySelector('.canvas-node-header')).toBeNull()
  })

  it('embeds only the addressed section when a file node carries a subpath', async () => {
    const subCard: CanvasData = {
      nodes: [
        {
          id: 'f',
          type: 'file',
          file: 'Note.md',
          subpath: '#Simplicity',
          x: 0,
          y: 0,
          width: 300,
          height: 200
        }
      ],
      edges: []
    }
    const { container } = mountWith({
      'Test.canvas': serializeCanvas(subCard),
      'Note.md': '# Note\n\nIntro.\n\n## Simplicity\n\nSay no.\n\n## Taste\n\nEdit.\n'
    })
    // The Markdown view stand-in renders its value as text.
    await waitFor(() => {
      const body = container.querySelector('[data-testid="markdown-view"]') as HTMLElement
      expect(body?.textContent).toContain('Say no.')
    })
    const body = container.querySelector('[data-testid="markdown-view"]') as HTMLElement
    expect(body.textContent).toContain('## Simplicity')
    expect(body.textContent).not.toContain('Intro.')
    expect(body.textContent).not.toContain('Edit.')
  })
})

describe('CanvasEditor board mechanics', () => {
  let mock: MockValleyApi

  function mountWith(files: Record<string, string>, settings: Record<string, unknown> = {}): ReturnType<typeof render> {
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files, settings }))
    initRuntime(mock.api)
    return render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
  }

  /** Give the board pane a real size (jsdom has no layout), before it mounts. */
  function sizePane(width = 800, height = 600): void {
    const isRoot = (el: Element): boolean => el.classList?.contains('canvas-root') ?? false
    const rect = Element.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return isRoot(this) ? width : 0 })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return isRoot(this) ? height : 0 })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return isRoot(this) ? { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect : rect.call(this)
    })
  }

  afterEach(() => { vi.restoreAllMocks() })

  const view = (): { x: number; y: number; zoom: number } => canvasSession('Test.canvas')!.get().viewport
  const data = (): CanvasData => canvasSession('Test.canvas')!.get().data
  const selected = (): string[] => canvasSession('Test.canvas')!.get().nodeIds
  const nodeOf = (id: string): CanvasData['nodes'][number] | undefined => data().nodes.find((node) => node.id === id)
  const rootOf = (container: HTMLElement): HTMLElement => container.querySelector('.canvas-root') as HTMLElement
  const nodeEl = (container: HTMLElement, id: string): HTMLElement => container.querySelector(`[data-node-id="${id}"]`) as HTMLElement
  const click = (container: HTMLElement, id: string, init: Record<string, unknown> = {}): void => {
    fireEvent.pointerDown(nodeEl(container, id), { button: 0, pointerId: 1, clientX: 1, clientY: 1, ...init })
    fireEvent.pointerUp(rootOf(container), { pointerId: 1, clientX: 1, clientY: 1 })
  }
  const card = (id: string, x: number, y: number, width = 100, height = 100): CanvasData['nodes'][number] => ({ id, type: 'text', text: id, x, y, width, height })

  it('resizes from a press just inside the border, corners on both axes, and moves from the middle', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [card('a', 0, 0, 200, 100)], edges: [] }) })
    await screen.findByText('a')
    act(() => { canvasSession('Test.canvas')!.restore({ viewport: { x: 0, y: 0, zoom: 1 } }) })
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    const drag = (from: [number, number], to: [number, number], id: number): void => {
      fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: id, clientX: from[0], clientY: from[1] })
      fireEvent.pointerMove(root, { pointerId: id, buttons: 1, clientX: to[0], clientY: to[1] })
      fireEvent.pointerUp(root, { pointerId: id, clientX: to[0], clientY: to[1] })
    }
    drag([3, 50], [-47, 50], 1)
    expect(nodeOf('a')).toMatchObject({ x: -50, y: 0, width: 250, height: 100 })
    drag([195, 95], [215, 125], 2)
    expect(nodeOf('a')).toMatchObject({ x: -50, y: 0, width: 270, height: 130 })
    drag([60, 60], [80, 60], 3)
    expect(nodeOf('a')).toMatchObject({ x: -30, y: 0, width: 270, height: 130 })
  })

  it('drops a card from the selection when a Shift resize ends over it, as the Shift-click that ends it does', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [card('a', 0, 0, 200, 100)], edges: [] }) })
    await screen.findByText('a')
    act(() => { canvasSession('Test.canvas')!.restore({ viewport: { x: 0, y: 0, zoom: 1 } }) })
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    const resize = (shiftKey: boolean, upX: number): void => {
      const corner = nodeEl(container, 'a').querySelector('.canvas-node-resizer[data-resize="se"]') as HTMLElement
      const r = nodeOf('a')!
      fireEvent.pointerDown(corner, { button: 0, pointerId: 1, clientX: r.width, clientY: r.height, shiftKey })
      fireEvent.pointerMove(root, { pointerId: 1, buttons: 1, clientX: r.width + 40, clientY: r.height + 20, shiftKey })
      fireEvent.pointerUp(root, { pointerId: 1, clientX: upX, clientY: 50, shiftKey })
    }
    resize(false, 100)
    expect(nodeEl(container, 'a')).toHaveClass('is-selected')
    resize(true, 400)
    expect(nodeEl(container, 'a')).toHaveClass('is-selected')
    resize(true, 100)
    expect(nodeOf('a')).toMatchObject({ width: 320, height: 160 })
    expect(nodeEl(container, 'a')).not.toHaveClass('is-selected')
  })

  it('resizes freely from a corner with Shift held; only a card with its own shape keeps its ratio', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [card('a', 0, 0, 200, 100)], edges: [] }) })
    await screen.findByText('a')
    act(() => { canvasSession('Test.canvas')!.restore({ viewport: { x: 0, y: 0, zoom: 1 } }) })
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    const corner = nodeEl(container, 'a').querySelector('.canvas-node-resizer[data-resize="se"]') as HTMLElement
    fireEvent.pointerDown(corner, { button: 0, pointerId: 1, clientX: 200, clientY: 100, shiftKey: true })
    fireEvent.pointerMove(root, { pointerId: 1, buttons: 1, clientX: 290, clientY: 110, shiftKey: true })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 290, clientY: 110, shiftKey: true })
    expect(nodeOf('a')).toMatchObject({ x: 0, y: 0, width: 290, height: 110 })
  })

  it('lets the focused card\'s border strips punch through its own host widget, not the cards stacked above it', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [card('a', 0, 0, 200, 100), card('b', 300, 0)], edges: [] }) })
    await screen.findByText('a')
    const strips = (id: string): (string | null)[] => [...nodeEl(container, id).querySelectorAll('.canvas-node-resizer')].map((el) => el.getAttribute('data-plugin-widget-occluder'))
    expect(strips('a').every((v) => v === null)).toBe(true)
    click(container, 'a', { clientX: 100, clientY: 50 })
    const layer = Number(nodeEl(container, 'a').getAttribute('data-plugin-widget-layer'))
    expect(strips('a')).toHaveLength(8)
    expect(strips('a').every((v) => v === String(layer + 0.5))).toBe(true)
    expect(strips('b').every((v) => v === null)).toBe(true)
  })

  it('moves the selection with Shift held instead of deselecting, and deselects on a Shift-click without movement', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [card('a', 0, 0, 200, 100), card('b', 300, 0, 200, 100)], edges: [] }) })
    await screen.findByText('b')
    act(() => { canvasSession('Test.canvas')!.restore({ viewport: { x: 0, y: 0, zoom: 1 } }) })
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    click(container, 'a', { clientX: 60, clientY: 50 })
    click(container, 'b', { clientX: 360, clientY: 50, shiftKey: true })
    expect(selected().sort()).toEqual(['a', 'b'])
    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: 4, clientX: 60, clientY: 50, shiftKey: true })
    fireEvent.pointerMove(root, { pointerId: 4, buttons: 1, clientX: 120, clientY: 60, shiftKey: true })
    fireEvent.pointerUp(root, { pointerId: 4, clientX: 120, clientY: 60 })
    expect(selected().sort()).toEqual(['a', 'b'])
    // Shift keeps the move on its dominant axis.
    expect(nodeOf('a')).toMatchObject({ x: 60, y: 0 })
    expect(nodeOf('b')).toMatchObject({ x: 360, y: 0 })
    click(container, 'a', { clientX: 120, clientY: 50, shiftKey: true })
    expect(selected()).toEqual(['b'])
  })

  it('snaps a Shift-held move only along its free axis, never the held one', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [card('a', 0, -12, 200, 100), card('b', 400, 0, 200, 100)], edges: [] }) }, { snapToGrid: false, snapToObjects: true })
    await screen.findByText('b')
    act(() => { canvasSession('Test.canvas')!.restore({ viewport: { x: 0, y: 0, zoom: 1 } }) })
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: 5, clientX: 60, clientY: 40 })
    fireEvent.pointerMove(root, { pointerId: 5, buttons: 1, clientX: 263, clientY: 42, shiftKey: true })
    // b's top is 12 away on the held axis: within the snap reach, yet the card keeps its y.
    expect(container.querySelectorAll('.canvas-snap-guide[data-orientation="h"]').length).toBe(0)
    expect(container.querySelectorAll('.canvas-snap-guide[data-orientation="v"]').length).toBe(1)
    fireEvent.pointerUp(root, { pointerId: 5, clientX: 263, clientY: 42 })
    expect(nodeOf('a')).toMatchObject({ y: -12 })
    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: 6, clientX: 260, clientY: 40 })
    fireEvent.pointerMove(root, { pointerId: 6, buttons: 1, clientX: 260, clientY: 47 })
    fireEvent.pointerUp(root, { pointerId: 6, clientX: 260, clientY: 47 })
    // Without Shift the same card snaps onto b's top.
    expect(nodeOf('a')).toMatchObject({ y: 0 })
  })

  it('draws connection labels below cards and above groups, and lifts the one being edited', async () => {
    const board: CanvasData = { nodes: [card('a', 0, 0), card('b', 300, 0)], edges: [{ id: 'e', fromNode: 'a', toNode: 'b', label: 'via' }] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('via')
    const labels = container.querySelector('.canvas-edge-labels') as HTMLElement
    expect(labels).not.toHaveClass('is-editing')
    expect(container.querySelector('.canvas-path-label')?.getAttribute('data-plugin-widget-occluder')).toBe('-1')
    fireEvent.doubleClick(container.querySelector('.canvas-path-label')!)
    await screen.findByDisplayValue('via')
    expect(labels).toHaveClass('is-editing')
  })

  it('nudges the selection a grid step with the arrow keys, five with Shift, as one undo step for a quick burst', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    click(container, 'a')
    fireEvent.keyDown(rootOf(container), { key: 'ArrowRight' })
    fireEvent.keyDown(rootOf(container), { key: 'ArrowDown', shiftKey: true })
    expect(data().nodes[0]).toMatchObject({ x: 20, y: 100 })
    expect(mock.undoActions).toHaveLength(1)
    // Modifier combinations are left to the host.
    fireEvent.keyDown(rootOf(container), { key: 'ArrowLeft', ctrlKey: true })
    expect(data().nodes[0]).toMatchObject({ x: 20, y: 100 })
  })

  it('first steps an off-grid selection onto the grid when grid snap is on', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [card('a', 7, 3)], edges: [] }) }, { snapToGrid: true })
    await screen.findByText('a')
    click(container, 'a')
    fireEvent.keyDown(rootOf(container), { key: 'ArrowLeft' })
    expect(data().nodes[0]).toMatchObject({ x: 0, y: 3 })
    fireEvent.keyDown(rootOf(container), { key: 'ArrowLeft' })
    expect(data().nodes[0]).toMatchObject({ x: -20, y: 3 })
    fireEvent.keyDown(rootOf(container), { key: 'ArrowDown' })
    expect(data().nodes[0]).toMatchObject({ x: -20, y: 20 })
  })

  it('eases the zoom buttons about the pane centre instead of jumping', async () => {
    sizePane()
    mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const before = view()
    const centre = { x: (400 - before.x) / before.zoom, y: (300 - before.y) / before.zoom }
    fireEvent.click(screen.getByLabelText('Zoom out'))
    expect(view()).toEqual(before)
    await waitFor(() => expect(view().zoom).toBeCloseTo(before.zoom * 2 ** -0.5, 6))
    expect((400 - view().x) / view().zoom).toBeCloseTo(centre.x)
    expect((300 - view().y) / view().zoom).toBeCloseTo(centre.y)
  })

  it('smart-zooms to the card under the pointer, else to the whole board', async () => {
    sizePane()
    const board: CanvasData = { nodes: [card('a', 0, 0), card('b', 1000, 0, 200, 100)], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('b')
    const v = view()
    const over = { x: 1100 * v.zoom + v.x, y: 50 * v.zoom + v.y }
    fireEvent.wheel(rootOf(container), { clientX: over.x, clientY: over.y, ctrlKey: true, deltaX: 0, deltaY: 0 })
    await waitFor(() => expect(view()).toEqual(fitView({ x: 1000, y: 0, width: 200, height: 100 }, 800, 600)))
    fireEvent.wheel(rootOf(container), { clientX: 790, clientY: 590, ctrlKey: true, deltaX: 0, deltaY: 0 })
    await waitFor(() => expect(view()).toEqual(fitView({ x: 0, y: 0, width: 1200, height: 100 }, 800, 600)))
  })

  it('opens the board menu at the right press, as macOS sends it, and never pans on a right-button drag', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = rootOf(container)
    const before = view()
    // Native order on macOS: pointerdown, contextmenu (still on the press), then the moves and the release.
    fireEvent.pointerDown(root, { button: 2, pointerId: 3, clientX: 100, clientY: 50 })
    fireEvent.contextMenu(root, { clientX: 100, clientY: 50 })
    await waitFor(() => expect(mock.menus).toHaveLength(1))
    fireEvent.pointerMove(root, { pointerId: 3, buttons: 2, clientX: 160, clientY: 130 })
    fireEvent.pointerUp(root, { pointerId: 3, clientX: 160, clientY: 130 })
    await act(async () => {})
    expect(view()).toEqual(before)
    expect(mock.menus).toHaveLength(1)
    // The new card's top-left corner is where the board was pressed, at its default size.
    const at = { x: (100 - view().x) / view().zoom, y: (50 - view().y) / view().zoom }
    await act(async () => { await mock.menus[0].find((item) => item.label === 'Add card')!.onSelect!({ newTab: false }) })
    expect(data().nodes[1]).toMatchObject({ type: 'text', x: Math.round(at.x), y: Math.round(at.y), width: 250, height: 60 })
  })

  it('opens a card\'s menu at the right press and selects the card, without moving it', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const el = nodeEl(container, oneCard.nodes[0].id)
    const before = { ...data().nodes[0] }
    const box = el.getBoundingClientRect()
    const at = { clientX: box.left + 10, clientY: box.top + 10 }
    fireEvent.pointerDown(el, { button: 2, pointerId: 5, ...at })
    fireEvent.contextMenu(el, at)
    await waitFor(() => expect(mock.menus).toHaveLength(1))
    expect(mock.menus[0].some((item) => 'label' in item && item.label === 'Add card')).toBe(false)
    expect(el).toHaveClass('is-selected')
    fireEvent.pointerMove(rootOf(container), { pointerId: 5, buttons: 2, clientX: at.clientX + 80, clientY: at.clientY + 40 })
    fireEvent.pointerUp(rootOf(container), { pointerId: 5, clientX: at.clientX + 80, clientY: at.clientY + 40 })
    await act(async () => {})
    expect(data().nodes[0]).toMatchObject({ x: before.x, y: before.y })
    expect(mock.menus).toHaveLength(1)
  })

  it('marquee-selects cards it touches and groups only when it holds them whole; Shift toggles', async () => {
    const board: CanvasData = { nodes: [{ id: 'g', type: 'group', label: 'G', x: 0, y: 0, width: 400, height: 400 }, card('c', 50, 50), card('d', 500, 0)], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('c')
    const root = rootOf(container)
    const marquee = (from: [number, number], to: [number, number], shiftKey = false): void => {
      fireEvent.pointerDown(root, { button: 0, pointerId: 2, clientX: from[0], clientY: from[1], shiftKey })
      fireEvent.pointerMove(root, { pointerId: 2, buttons: 1, clientX: to[0], clientY: to[1], shiftKey })
      fireEvent.pointerUp(root, { pointerId: 2, clientX: to[0], clientY: to[1], shiftKey })
    }
    marquee([40, 40], [160, 160])
    expect(selected()).toEqual(['c'])
    marquee([-10, -10], [410, 410])
    expect(selected().sort()).toEqual(['c', 'g'])
    marquee([490, 10], [520, 20], true)
    expect(selected().sort()).toEqual(['c', 'd', 'g'])
    marquee([60, 60], [70, 70], true)
    expect(selected().sort()).toEqual(['d', 'g'])
  })

  it('toggles a drag copy live with the clone key and keeps the copy ids stable', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: 9, clientX: 40, clientY: 30, ctrlKey: true })
    fireEvent.pointerMove(root, { pointerId: 9, buttons: 1, clientX: 80, clientY: 30, ctrlKey: true })
    expect(data().nodes).toHaveLength(2)
    const copy = data().nodes[1].id
    fireEvent.pointerMove(root, { pointerId: 9, buttons: 1, clientX: 90, clientY: 30 })
    expect(data().nodes).toHaveLength(1)
    expect(data().nodes[0]).toMatchObject({ id: 'a', x: 50 })
    fireEvent.pointerMove(root, { pointerId: 9, buttons: 1, clientX: 100, clientY: 30, ctrlKey: true })
    expect(data().nodes.map((node) => node.id)).toEqual(['a', copy])
    expect(data().nodes[0]).toMatchObject({ x: 0 })
    fireEvent.pointerMove(root, { pointerId: 9, buttons: 1, clientX: 110, clientY: 30 })
    fireEvent.pointerUp(root, { pointerId: 9, clientX: 110, clientY: 30 })
    expect(data().nodes).toEqual([{ ...oneCard.nodes[0], x: 70 }])
    expect(mock.undoActions).toHaveLength(1)
  })

  it('snaps a dragged card to the edges of cards in view, draws the guide, and lets Alt bypass the snap', async () => {
    const board: CanvasData = { nodes: [card('a', 0, 300), card('b', 300, 0)], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('b')
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: 5, clientX: 50, clientY: 350 })
    fireEvent.pointerMove(root, { pointerId: 5, buttons: 1, clientX: 50, clientY: 54 })
    expect(nodeOf('a')).toMatchObject({ x: 0, y: 0 })
    expect(container.querySelectorAll('.canvas-snap-guides .canvas-snap-guide').length).toBeGreaterThan(0)
    fireEvent.pointerMove(root, { pointerId: 5, buttons: 1, clientX: 50, clientY: 54, altKey: true })
    expect(nodeOf('a')).toMatchObject({ x: 0, y: 4 })
    expect(container.querySelector('.canvas-snap-guide')).toBeNull()
    fireEvent.pointerMove(root, { pointerId: 5, buttons: 1, clientX: 50, clientY: 54 })
    fireEvent.pointerUp(root, { pointerId: 5, clientX: 50, clientY: 54 })
    expect(container.querySelector('.canvas-snap-guide')).toBeNull()
    expect(nodeOf('a')).toMatchObject({ x: 0, y: 0 })
  })

  it('snaps a whole dragged set to the grid by its bounding box, keeping the cards\' own offsets', async () => {
    const board: CanvasData = { nodes: [card('a', 3, 7), card('b', 1000, 1011)], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) }, { snapToGrid: true, snapToObjects: false })
    await screen.findByText('b')
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    fireEvent.keyDown(root, { key: 'a', ctrlKey: true })
    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: 7, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(root, { pointerId: 7, buttons: 1, clientX: 35, clientY: 22 })
    fireEvent.pointerUp(root, { pointerId: 7, clientX: 35, clientY: 22 })
    expect(data().nodes.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 20, y: 20 }, { x: 1017, y: 1024 }])
  })

  it('scrolls the board while a drag holds the pointer near the pane edge', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    const before = view()
    const start = { x: 125 * before.zoom + before.x, y: 60 * before.zoom + before.y }
    fireEvent.pointerDown(nodeEl(container, 'a'), { button: 0, pointerId: 4, clientX: start.x, clientY: start.y })
    fireEvent.pointerMove(root, { pointerId: 4, buttons: 1, clientX: 795, clientY: start.y })
    const landed = data().nodes[0].x
    await waitFor(() => expect(view().x).toBeLessThan(before.x - 20))
    // The card stays under the pointer, so it travelled further across the board.
    expect(data().nodes[0].x).toBeGreaterThan(landed)
    fireEvent.pointerUp(root, { pointerId: 4, clientX: 795, clientY: start.y })
    const stopped = view().x
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(view().x).toBe(stopped)
  })

  it('snaps a new connection to the nearest side of a card within reach before the pointer gets there', async () => {
    const board: CanvasData = { nodes: [card('a', 0, 0, 200, 100), card('b', 400, 0, 200, 100)], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('b')
    const root = rootOf(container)
    fireEvent.pointerDown(nodeEl(container, 'a').querySelector('.canvas-node-connection-point[data-side="right"]')!, { button: 0, pointerId: 6 })
    fireEvent.pointerMove(root, { pointerId: 6, buttons: 1, clientX: 388, clientY: 50 })
    expect(container.querySelector('[data-pending-edge]')).toBeTruthy()
    fireEvent.pointerUp(root, { pointerId: 6, clientX: 388, clientY: 50 })
    expect(data().edges).toMatchObject([{ fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' }])
    fireEvent.pointerDown(nodeEl(container, 'a').querySelector('.canvas-node-connection-point[data-side="bottom"]')!, { button: 0, pointerId: 7 })
    fireEvent.pointerMove(root, { pointerId: 7, buttons: 1, clientX: 500, clientY: 110 })
    fireEvent.pointerUp(root, { pointerId: 7, clientX: 500, clientY: 110 })
    expect(data().edges[1]).toMatchObject({ fromNode: 'a', fromSide: 'bottom', toNode: 'b', toSide: 'bottom' })
    expect(mock.menus).toHaveLength(0)
  })

  it('edits a connection label with a second click, and deletes a mixed card-and-connection selection', async () => {
    const board: CanvasData = { nodes: [card('a', 0, 0, 200, 100), card('b', 400, 0, 200, 100), card('c', 0, 400)], edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' }] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('b')
    const root = rootOf(container)
    const path = (): Element => container.querySelector('[data-edge-id="e"] .canvas-interaction-path')!
    fireEvent.pointerDown(path(), { button: 0, pointerId: 1, clientX: 300, clientY: 50 })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 300, clientY: 50 })
    expect(container.querySelector('.canvas-path-label.is-editing')).toBeNull()
    fireEvent.pointerDown(path(), { button: 0, pointerId: 1, clientX: 300, clientY: 50 })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 300, clientY: 50 })
    expect(container.querySelector('.canvas-path-label.is-editing')).toBeTruthy()
    fireEvent.keyDown(container.querySelector('.canvas-path-label.is-editing')!, { key: 'Escape' })
    click(container, 'c')
    fireEvent.pointerDown(path(), { button: 0, pointerId: 1, clientX: 300, clientY: 50, shiftKey: true })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 300, clientY: 50 })
    expect(container.querySelector('[data-edge-id="e"]')).toHaveClass('is-focused')
    expect(selected()).toEqual(['c'])
    fireEvent.keyDown(root, { key: 'Delete' })
    expect(data().nodes.map((node) => node.id)).toEqual(['a', 'b'])
    expect(data().edges).toEqual([])
  })

  it('copies with the selection centre and pastes at the centre of the view', async () => {
    sizePane()
    let clipboard = ''
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (text: string) => { clipboard = text }), readText: vi.fn(async () => clipboard) } })
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = rootOf(container)
    click(container, 'a')
    fireEvent.keyDown(root, { key: 'c', ctrlKey: true })
    await waitFor(() => expect(clipboard).not.toBe(''))
    expect(JSON.parse(clipboard).center).toEqual({ x: 125, y: 60 })
    fireEvent.wheel(root, { clientX: 400, clientY: 300, deltaX: 300, deltaY: 200 })
    const v = view()
    const centre = { x: (400 - v.x) / v.zoom, y: (300 - v.y) / v.zoom }
    fireEvent.keyDown(root, { key: 'v', ctrlKey: true })
    await waitFor(() => expect(data().nodes).toHaveLength(2))
    expect(data().nodes[1]).toMatchObject({ x: Math.round(centre.x - 125), y: Math.round(centre.y - 60), width: 250, height: 120 })
  })

  it('lays several dropped files out by name without extension, ten to a row, the first at the drop point, all selected', async () => {
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [], edges: [] }) })
    await waitFor(() => expect(canvasSession('Test.canvas')?.get().ready).toBe(true))
    const paths = ['b/Zeta.md', 'a/Alpha.png', 'c/Alpha.md', 'Alpha-2.md']
    // jsdom's drag events carry no pointer position; a browser's always do.
    const drop = createEvent.drop(rootOf(container), { dataTransfer: { getData: (type: string) => type === 'application/x-valley-path' ? paths.join('\n') : '' } })
    Object.defineProperties(drop, { clientX: { value: 0 }, clientY: { value: 0 } })
    fireEvent(rootOf(container), drop)
    expect(data().nodes.map((node) => node.type === 'file' && [node.file, node.x, node.y])).toEqual([['a/Alpha.png', 0, 0], ['c/Alpha.md', 445, 0], ['Alpha-2.md', 890, 0], ['b/Zeta.md', 1335, 0]])
    expect(selected()).toHaveLength(4)
    expect(mock.undoActions).toHaveLength(1)
    // Let the file cards finish reading their (missing) notes.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  })

  it('remembers where a board was left and reopens it there', async () => {
    sizePane()
    const files = { 'Test.canvas': serializeCanvas(oneCard) }
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files }))
    initRuntime(mock.api)
    const first = render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await screen.findByText('Hello canvas')
    fireEvent.wheel(rootOf(first.container), { clientX: 400, clientY: 300, deltaX: 140, deltaY: -60 })
    const left = view()
    await waitFor(() => expect(mock.api.cache.set).toHaveBeenCalledWith('canvas.view', 'Test.canvas', expect.objectContaining({ readOnly: false })), { timeout: 2000 })
    first.unmount()
    render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await screen.findByText('Hello canvas')
    await waitFor(() => {
      expect(view().x).toBeCloseTo(left.x)
      expect(view().y).toBeCloseTo(left.y)
      expect(view().zoom).toBeCloseTo(left.zoom)
    })
  })

  it('mounts every card in view on open, then a few per frame, and culls connections out of view', async () => {
    sizePane()
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const cluster = (prefix: string, x0: number, y0: number): CanvasData['nodes'] => Array.from({ length: 25 }, (_, i) => card(`${prefix}${i}`, x0 + (i % 5) * 120, y0 + Math.floor(i / 5) * 120))
    const board: CanvasData = { nodes: [...cluster('n', 0, 0), ...cluster('f', 9000, 9000)], edges: [{ id: 'near', fromNode: 'n0', toNode: 'n1' }, { id: 'far', fromNode: 'f0', toNode: 'f1' }] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    const mounted = (prefix: string): number => [...container.querySelectorAll('.canvas-node')].filter((el) => el.getAttribute('data-node-id')!.startsWith(prefix)).length
    await waitFor(() => expect(mounted('n')).toBe(25))
    while (frames.length) await act(async () => { frames.shift()!(0) })
    const restore = (x: number, y: number): void => act(() => { canvasSession('Test.canvas')!.restore({ viewport: { x, y, zoom: 1 } }) })
    restore(0, 0)
    while (frames.length) await act(async () => { frames.shift()!(0) })
    expect(mounted('f')).toBe(0)
    expect(container.querySelector('[data-edge-id="far"]')).toBeNull()
    restore(-9000, -9000)
    expect(mounted('f')).toBeLessThanOrEqual(10)
    expect(mounted('f')).toBeGreaterThan(0)
    while (frames.length) await act(async () => { frames.shift()!(0) })
    expect(mounted('f')).toBe(25)
    expect(mounted('n')).toBe(0)
    expect(container.querySelector('[data-edge-id="far"]')).toBeTruthy()
    expect(container.querySelector('[data-edge-id="near"]')).toBeNull()
  })

  it('brings dragged cards to the front, and frames a multi-selection with its exact bounds', async () => {
    const board: CanvasData = { nodes: [card('under', 0, 0, 200, 100), card('over', 20, 20, 200, 100)], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('over')
    const root = rootOf(container)
    root.setPointerCapture = vi.fn()
    fireEvent.pointerDown(nodeEl(container, 'under'), { button: 0, pointerId: 3, clientX: 35, clientY: 35 })
    fireEvent.pointerMove(root, { pointerId: 3, buttons: 1, clientX: 135, clientY: 35 })
    fireEvent.pointerUp(root, { pointerId: 3, clientX: 135, clientY: 35 })
    expect(data().nodes.map((node) => node.id)).toEqual(['over', 'under'])
    fireEvent.keyDown(root, { key: 'a', ctrlKey: true })
    const box = container.querySelector('.mod-group-selection') as HTMLElement
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(['20px', '0px', '280px', '120px'])
  })

  it('eases a classic mouse wheel zoom but pans with it at once, pans over unfocused cards, and leaves the wheel to a focused card that scrolls unless Ctrl is held', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = rootOf(container)
    const before = view()
    const wheel = createEvent.wheel(root, { clientX: 400, clientY: 300, ctrlKey: true, deltaY: -100 })
    Object.defineProperty(wheel, 'wheelDeltaY', { value: 120 })
    fireEvent(root, wheel)
    expect(view()).toEqual(before)
    await waitFor(() => expect(view().zoom).toBeGreaterThan(before.zoom * 1.05))
    const content = nodeEl(container, 'a').querySelector('.canvas-node-content') as HTMLElement
    content.style.overflowY = 'auto'
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 500 })
    Object.defineProperty(content, 'clientHeight', { configurable: true, value: 100 })
    // Let the eased zoom land.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)) })
    const shown = view()
    expect(shown.zoom).toBeGreaterThan(before.zoom)
    // Over a card that is not focused the wheel pans the board, 93 px per 100 px of delta.
    fireEvent.wheel(content, { clientX: 400, clientY: 300, deltaY: 100 })
    expect(view()).toEqual({ ...shown, y: shown.y - 93 })
    fireEvent.wheel(content, { clientX: 400, clientY: 300, deltaY: 100, shiftKey: true })
    expect(view()).toEqual({ ...shown, x: shown.x - 93, y: shown.y - 93 })
    // A classic mouse wheel notch pans in the same event, without easing (measured live).
    const notch = createEvent.wheel(content, { clientX: 400, clientY: 300, deltaY: 100 })
    Object.defineProperty(notch, 'wheelDeltaY', { value: -120 })
    fireEvent(content, notch)
    expect(view()).toEqual({ ...shown, x: shown.x - 93, y: shown.y - 186 })
    click(container, 'a')
    expect(nodeEl(container, 'a')).toHaveClass('is-focused')
    const still = view()
    fireEvent.wheel(content, { clientX: 400, clientY: 300, deltaY: 40 })
    expect(view()).toEqual(still)
    fireEvent.wheel(content, { clientX: 400, clientY: 300, deltaY: -40, ctrlKey: true })
    expect(view().zoom).toBeGreaterThan(still.zoom)
  })

  it('pinches and pans with two fingers on a touch screen', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const root = rootOf(container)
    const before = view()
    const touch = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', pointerId: number, x: number, y: number): void => {
      const event = createEvent[type](root, { pointerId, clientX: x, clientY: y, buttons: type === 'pointerUp' ? 0 : 1 })
      Object.defineProperty(event, 'pointerType', { value: 'touch' })
      fireEvent(root, event)
    }
    touch('pointerDown', 1, 300, 300)
    touch('pointerDown', 2, 500, 300)
    touch('pointerMove', 2, 502, 300)
    expect(view()).toEqual(before)
    touch('pointerMove', 1, 200, 300)
    touch('pointerMove', 2, 600, 300)
    expect(view().zoom).toBeCloseTo(Math.min(before.zoom * 2, 2))
    const centre = { x: (400 - view().x) / view().zoom, y: (300 - view().y) / view().zoom }
    expect(centre.x).toBeCloseTo((400 - before.x) / before.zoom)
    expect(centre.y).toBeCloseTo((300 - before.y) / before.zoom)
    touch('pointerUp', 1, 200, 300)
    touch('pointerUp', 2, 600, 300)
    expect(data()).toEqual(oneCard)
  })

  it('keeps a board read-only across reopening', async () => {
    sizePane()
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas(oneCard) } }))
    initRuntime(mock.api)
    const first = render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await screen.findByText('Hello canvas')
    const root = rootOf(first.container)
    fireEvent.pointerDown(root, { button: 2, pointerId: 1, clientX: 700, clientY: 500 })
    fireEvent.contextMenu(root, { clientX: 700, clientY: 500 })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 700, clientY: 500 })
    await waitFor(() => expect(mock.menus.length).toBeGreaterThan(0))
    await act(async () => { await mock.menus.at(-1)!.find((item) => item.label === 'Read-only')!.onSelect!({ newTab: false }) })
    expect(canvasSession('Test.canvas')!.get().readOnly).toBe(true)
    await waitFor(() => expect(mock.api.cache.set).toHaveBeenLastCalledWith('canvas.view', 'Test.canvas', expect.objectContaining({ readOnly: true })), { timeout: 2000 })
    first.unmount()
    render(<CanvasEditor relPath="Test.canvas" tab={TAB} />)
    await screen.findByText('Hello canvas')
    await waitFor(() => expect(canvasSession('Test.canvas')!.get().readOnly).toBe(true))
  })

  it('settles media cards to their natural shape and audio cards to the player height, without an undo step', async () => {
    class LoadingImage {
      onload: (() => void) | null = null
      naturalWidth = 1600
      naturalHeight = 900
      set src(_value: string) { setTimeout(() => this.onload?.(), 0) }
    }
    vi.stubGlobal('Image', LoadingImage)
    const board: CanvasData = { nodes: [
      { id: 'pic', type: 'file', file: 'pic.png', x: 0, y: 0, width: 400, height: 400 },
      { id: 'wide', type: 'file', file: 'pic.png', x: 0, y: 500, width: 600, height: 264 },
      { id: 'near', type: 'file', file: 'pic.png', x: 700, y: 500, width: 470, height: 264 },
      { id: 'song', type: 'file', file: 'song.mp3', x: 500, y: 0, width: 400, height: 400 },
      { id: 'note', type: 'file', file: 'Note.md', x: 1000, y: 0, width: 400, height: 400 }
    ], edges: [] }
    mountWith({ 'Test.canvas': serializeCanvas(board), 'Note.md': '# Note' })
    await waitFor(() => expect(data().nodes.find((node) => node.id === 'pic')).toMatchObject({ width: 400, height: 225 }))
    // A box wider than the picture keeps its height and narrows to fit.
    expect(data().nodes.find((node) => node.id === 'wide')).toMatchObject({ width: 469, height: 264 })
    // Within a pixel of the shape is settled: reopening never rewrites the file.
    expect(data().nodes.find((node) => node.id === 'near')).toMatchObject({ width: 470, height: 264 })
    expect(data().nodes.find((node) => node.id === 'song')).toMatchObject({ width: 400, height: 42 })
    expect(data().nodes.find((node) => node.id === 'note')).toMatchObject({ width: 400, height: 400 })
    expect(mock.undoActions).toHaveLength(0)
    vi.unstubAllGlobals()
  })

  it('fits a text card to its text from a resizer double-click: height from top/bottom, narrowest width from the sides', async () => {
    const board: CanvasData = { nodes: [card('t', 0, 0, 250, 300)], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('t')
    const element = nodeEl(container, 't')
    const content = element.querySelector('.canvas-node-content') as HTMLElement
    // A stand-in layout: 600 px of text in 20 px lines, wrapped to the card width.
    const width = (): number => parseFloat(element.style.width)
    const height = (): number => parseFloat(element.style.height)
    Object.defineProperty(content, 'scrollHeight', { configurable: true, get: () => Math.max(height(), Math.ceil(600 / width()) * 20) })
    Object.defineProperty(content, 'clientHeight', { configurable: true, get: () => height() })
    fireEvent.doubleClick(element.querySelector('.canvas-node-resizer[data-resize="s"]')!)
    expect(data().nodes[0]).toMatchObject({ x: 0, y: 0, width: 250, height: 60 })
    fireEvent.doubleClick(nodeEl(container, 't').querySelector('.canvas-node-resizer[data-resize="w"]')!)
    expect(data().nodes[0]).toMatchObject({ x: 50, y: 0, width: 200, height: 60 })
    expect(mock.undoActions).toHaveLength(1)
  })

  it('promotes the board layer only while the view moves, so an idle board re-rasters at its current zoom', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const world = container.querySelector('.canvas-world') as HTMLElement
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) })
    expect(world.style.willChange).toBe('')
    fireEvent.wheel(rootOf(container), { clientX: 400, clientY: 300, deltaX: 0, deltaY: 40 })
    expect(world.style.willChange).toBe('transform')
    // A card rerender during the move leaves the flag alone.
    click(container, 'a')
    expect(world.style.willChange).toBe('transform')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) })
    expect(world.style.willChange).toBe('')
  })

  it('times the idle board layer on the board\'s own window, not the plugin\'s global timers', async () => {
    // A surface renders into another frame's document; that frame's timers run on time while the plugin's own may be delayed.
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const win = frame.contentWindow as Window & typeof globalThis
    const host = win.document.createElement('div')
    win.document.body.appendChild(host)
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas(oneCard) } }))
    initRuntime(mock.api)
    const { container, unmount } = render(<CanvasEditor relPath="Test.canvas" tab={TAB} />, { container: host })
    await waitFor(() => expect(container.querySelector('.canvas-world')).not.toBeNull())
    const world = container.querySelector('.canvas-world') as HTMLElement
    const boardTimer = vi.spyOn(win, 'setTimeout')
    fireEvent.wheel(container.querySelector('.canvas-root')!, { clientX: 400, clientY: 300, deltaX: 0, deltaY: 40 })
    expect(world.style.willChange).toBe('transform')
    expect(boardTimer.mock.calls.some(([, ms]) => ms === 200)).toBe(true)
    await act(async () => { await new Promise((resolve) => win.setTimeout(resolve, 250)) })
    expect(world.style.willChange).toBe('')
    unmount()
    frame.remove()
  })

  it('removes a pending connection after its drop menu closes on the board\'s own window timer', async () => {
    // A surface renders into another frame's document; that frame's timers run on time while the plugin's own may be delayed.
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const win = frame.contentWindow as Window & typeof globalThis
    const host = win.document.createElement('div')
    win.document.body.appendChild(host)
    mock = withHostUi(createMockValleyApi({ manifest: { id: 'canvas' }, files: { 'Test.canvas': serializeCanvas(oneCard) } }))
    initRuntime(mock.api)
    let close: (value: null) => void = () => {}
    vi.spyOn(mock.api.ui, 'openMenu').mockImplementation(() => new Promise((resolve) => { close = resolve }))
    const { container, unmount } = render(<CanvasEditor relPath="Test.canvas" tab={TAB} />, { container: host })
    await waitFor(() => expect(container.querySelector('.canvas-node-connection-point[data-side="right"]')).not.toBeNull())
    const root = container.querySelector('.canvas-root')!
    // The frame's own event classes; jsdom frames have no PointerEvent, so a mouse event carries the pointer fields.
    const pointer = (target: Element, type: string, init: MouseEventInit): void => {
      const event = new win.MouseEvent(type, { bubbles: true, cancelable: true, ...init })
      Object.defineProperty(event, 'pointerId', { value: 7 })
      target.dispatchEvent(event)
    }
    await act(async () => {
      pointer(container.querySelector('.canvas-node-connection-point[data-side="right"]')!, 'pointerdown', { button: 0, buttons: 1 })
      pointer(root, 'pointermove', { buttons: 1, clientX: 800, clientY: 400 })
      pointer(root, 'pointerup', { clientX: 800, clientY: 400 })
    })
    await waitFor(() => expect(mock.api.ui.openMenu).toHaveBeenCalled())
    expect(container.querySelector('[data-pending-edge]')).not.toBeNull()
    const boardTimer = vi.spyOn(win, 'setTimeout')
    await act(async () => { close(null); await new Promise((resolve) => win.setTimeout(resolve, 80)) })
    expect(boardTimer.mock.calls.some(([, ms]) => ms === 50)).toBe(true)
    expect(container.querySelector('[data-pending-edge]')).toBeNull()
    unmount()
    frame.remove()
  })

  it('restyles the board for the zoom in quarter-octave steps while a pinch zooms, and exactly once the view rests', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(oneCard) })
    await screen.findByText('Hello canvas')
    const world = container.querySelector('.canvas-world') as HTMLElement
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) })
    const zoom = (): number => view().zoom
    const zm = (): number => Number(world.style.getPropertyValue('--zm'))
    expect(zm()).toBeCloseTo(Math.sqrt(1 / zoom()), 10)
    const rest = zm()
    // A pinch a few percent in keeps the multiplier the board was styled with.
    fireEvent.wheel(rootOf(container), { clientX: 400, clientY: 300, deltaY: -4, ctrlKey: true })
    expect(zoom()).not.toBe(1)
    expect(zm()).toBe(rest)
    // Past a quarter octave of zoom it steps to the exact value at once.
    for (let i = 0; i < 12 && Math.log2(zoom()) < 0.3; i++) fireEvent.wheel(rootOf(container), { clientX: 400, clientY: 300, deltaY: -10, ctrlKey: true })
    expect(Math.log2(zoom())).toBeGreaterThan(0.25)
    const stepped = zm()
    expect(stepped).not.toBe(rest)
    fireEvent.wheel(rootOf(container), { clientX: 400, clientY: 300, deltaY: -2, ctrlKey: true })
    expect(zm()).toBe(stepped)
    expect(zm()).not.toBeCloseTo(Math.sqrt(1 / zoom()), 10)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) })
    expect(zm()).toBeCloseTo(Math.sqrt(1 / zoom()), 10)
  })

  it('opens an empty board with the world origin at the centre of the pane', async () => {
    sizePane()
    mountWith({ 'Test.canvas': serializeCanvas({ nodes: [], edges: [] }) })
    await waitFor(() => expect(view()).toEqual({ x: 400, y: 300, zoom: 1 }))
  })

  it('shows how to start on an empty board until the first card exists, and never over a malformed file (measured live)', async () => {
    sizePane()
    const { container, unmount } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [], edges: [] }) })
    const hint = await waitFor(() => { const el = container.querySelector('.canvas-empty-hint'); expect(el).toBeTruthy(); return el! })
    expect(hint.textContent).toContain('Drag from below or double click')
    expect(hint.textContent).toContain('Space + Drag to pan')
    expect(hint.textContent).toMatch(/(⌘|Ctrl) \+ Scroll to zoom/)
    fireEvent.doubleClick(container.querySelector('.canvas-root')!, { clientX: 400, clientY: 300 })
    await waitFor(() => expect(container.querySelector('.canvas-node')).toBeTruthy())
    expect(container.querySelector('.canvas-empty-hint')).toBeNull()
    unmount()
    const broken = mountWith({ 'Test.canvas': '{ "nodes": [' })
    await waitFor(() => expect(broken.container.querySelector('.canvas-banner')).toBeTruthy())
    expect(broken.container.querySelector('.canvas-empty-hint')).toBeNull()
  })

  it('offers to create the note, swap the file or remove the card when a card\'s file is gone (measured live)', async () => {
    const board = serializeCanvas({ nodes: [{ id: 'm', type: 'file', file: 'Gone.md', x: 0, y: 0, width: 300, height: 200 }, { id: 'p', type: 'file', file: 'Gone.png', x: 400, y: 0, width: 300, height: 200 }], edges: [] })
    const { container } = mountWith({ 'Test.canvas': board })
    const actions = (id: string): HTMLButtonElement[] => [...container.querySelectorAll<HTMLButtonElement>(`[data-node-id="${id}"] .canvas-file-missing-actions button`)]
    await waitFor(() => expect(actions('m').map((button) => button.textContent)).toEqual(['Create new note', 'Swap file…', 'Remove']))
    expect(actions('p').map((button) => button.textContent)).toEqual(['Swap file…', 'Remove'])
    fireEvent.click(actions('p')[0])
    await waitFor(() => expect(container.querySelector('.canvas-suggest')).toBeTruthy())
    fireEvent.keyDown(container.querySelector('.canvas-suggest-input')!, { key: 'Escape' })
    fireEvent.click(actions('p')[1])
    await waitFor(() => expect(data().nodes.map((node) => node.id)).toEqual(['m']))
    fireEvent.click(actions('m')[0])
    await waitFor(async () => expect(await mock.api.realm.readFile('Gone.md')).toBe(''))
    await act(async () => mock.emitRealmChanged({ changes: [{ relPath: 'Gone.md', kind: 'add' }] }))
    await waitFor(() => expect(container.querySelector('[data-node-id="m"] .canvas-file-missing')).toBeNull())
  })

  it('draws a board\'s card on itself as its minimap, one level deep (measured live)', async () => {
    const board = serializeCanvas({ nodes: [card('t', 0, 0, 300, 140), { id: 's', type: 'file', file: 'Test.canvas', x: 360, y: 0, width: 420, height: 300 }], edges: [] })
    const { container } = mountWith({ 'Test.canvas': board })
    const embed = await waitFor(() => { const el = container.querySelector('[data-node-id="s"] .canvas-minimap-embed'); expect(el).toBeTruthy(); return el! })
    await waitFor(() => expect(embed.querySelectorAll('rect')).toHaveLength(2))
    expect(embed.querySelector('.canvas-minimap-embed')).toBeNull()
  })

  it('shows no actions on a missing file\'s card in a read-only board', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [{ id: 'm', type: 'file', file: 'Gone.md', x: 0, y: 0, width: 300, height: 200 }], edges: [] }) })
    await waitFor(() => expect(container.querySelector('.canvas-file-missing-actions')).toBeTruthy())
    const root = rootOf(container)
    fireEvent.pointerDown(root, { button: 2, pointerId: 1, clientX: 700, clientY: 500 })
    fireEvent.contextMenu(root, { clientX: 700, clientY: 500 })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 700, clientY: 500 })
    await waitFor(() => expect(mock.menus.length).toBeGreaterThan(0))
    await act(async () => { await mock.menus.at(-1)!.find((item) => item.label === 'Read-only')!.onSelect!({ newTab: false }) })
    await waitFor(() => expect(container.querySelector('.canvas-file-missing-actions')).toBeNull())
    expect(container.querySelector('.canvas-file-missing')).toBeTruthy()
  })

  it('leaves the view where it is when a double-click creates a card that runs past the pane edge', async () => {
    sizePane()
    const { container } = mountWith({ 'Test.canvas': serializeCanvas({ nodes: [], edges: [] }) })
    await waitFor(() => expect(view()).toEqual({ x: 400, y: 300, zoom: 1 }))
    fireEvent.doubleClick(container.querySelector('.canvas-root')!, { clientX: 400, clientY: 590 })
    await waitFor(() => expect(container.querySelector('.canvas-node.is-editing')).toBeTruthy())
    expect(canvasSession('Test.canvas')!.get().data.nodes[0]).toMatchObject({ y: 260, height: 60 })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)) })
    expect(view()).toEqual({ x: 400, y: 300, zoom: 1 })
  })

  it('rounds fractional positions and sizes once a file has loaded, saved without an undo step', async () => {
    const board: CanvasData = { nodes: [{ id: 'f', type: 'text', text: 'Frac', x: 10.4, y: -3.5, width: 150.75, height: 90.25 }, card('w', 300, 0)], edges: [] }
    mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('Frac')
    await waitFor(() => expect(data().nodes[0]).toMatchObject({ x: 10, y: -3, width: 151, height: 90 }))
    expect(data().nodes[1]).toBe(data().nodes[1])
    await act(async () => { await mock.runBeforeUnload() })
    expect(parseCanvas(await mock.api.realm.readFile('Test.canvas')).nodes[0]).toMatchObject({ x: 10, y: -3, width: 151, height: 90 })
    expect(mock.undoActions).toHaveLength(0)
  })

  it('offers a connection menu on right-click whose "Follow connection" eases to the far end', async () => {
    sizePane()
    const board: CanvasData = { nodes: [card('a', 0, 0, 200, 100), card('b', 3000, 0, 200, 100)], edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' }] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await waitFor(() => expect(container.querySelector('[data-edge-id="e"]')).toBeTruthy())
    const v = view()
    const near = { x: 300 * v.zoom + v.x, y: 50 * v.zoom + v.y }
    const path = container.querySelector('[data-edge-id="e"] .canvas-interaction-path')!
    fireEvent.pointerDown(path, { button: 2, pointerId: 2, clientX: near.x, clientY: near.y })
    fireEvent.contextMenu(path, { clientX: near.x, clientY: near.y })
    await waitFor(() => expect(mock.menus).toHaveLength(1))
    fireEvent.pointerUp(rootOf(container), { pointerId: 2, clientX: near.x, clientY: near.y })
    const items = mock.menus[0]
    expect(items.filter((item) => 'label' in item).map((item) => item.label)).toEqual(['Follow connection', 'Edit label', 'Remove'])
    expect(container.querySelector('[data-edge-id="e"]')).toHaveClass('is-focused')
    await act(async () => { await items[0].onSelect!({ newTab: false }) })
    await waitFor(() => expect(view()).toEqual(fitView({ x: 3000, y: 0, width: 200, height: 100 }, 800, 600)))
  })

  it('offers the connection menu on a right press of its label', async () => {
    sizePane()
    const board: CanvasData = { nodes: [card('a', 0, 0, 200, 100), card('b', 600, 0, 200, 100)], edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', label: 'organize' }] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await waitFor(() => expect(container.querySelector('.canvas-path-label')).toBeTruthy())
    const label = container.querySelector('.canvas-path-label')!
    fireEvent.pointerDown(label, { button: 2, pointerId: 6, clientX: 400, clientY: 300 })
    fireEvent.contextMenu(label, { clientX: 400, clientY: 300 })
    await waitFor(() => expect(mock.menus).toHaveLength(1))
    expect(mock.menus[0].filter((item) => 'label' in item).map((item) => item.label)).toEqual(['Follow connection', 'Edit label', 'Remove'])
    fireEvent.pointerUp(rootOf(container), { pointerId: 6, clientX: 400, clientY: 300 })
  })

  it('follows a connection to the end whose side anchor, not whose card, is farther from the click (measured live)', async () => {
    sizePane()
    const board: CanvasData = { nodes: [card('b', 600, 0, 200, 100), card('d', 600, 400, 200, 100)], edges: [{ id: 'e', fromNode: 'b', fromSide: 'bottom', toNode: 'd', toSide: 'bottom' }] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await waitFor(() => expect(container.querySelector('[data-edge-id="e"]')).toBeTruthy())
    const v = view()
    const at = { x: 700 * v.zoom + v.x, y: 280 * v.zoom + v.y }
    const path = container.querySelector('[data-edge-id="e"] .canvas-interaction-path')!
    fireEvent.pointerDown(path, { button: 2, pointerId: 2, clientX: at.x, clientY: at.y })
    fireEvent.contextMenu(path, { clientX: at.x, clientY: at.y })
    await waitFor(() => expect(mock.menus).toHaveLength(1))
    fireEvent.pointerUp(rootOf(container), { pointerId: 2, clientX: at.x, clientY: at.y })
    await act(async () => { await mock.menus[0][0].onSelect!({ newTab: false }) })
    await waitFor(() => expect(view()).toEqual(fitView({ x: 600, y: 400, width: 200, height: 100 }, 800, 600)))
  })

  it('stacks groups behind every card, larger groups further back', async () => {
    const board: CanvasData = { nodes: [card('c', 10, 10), { id: 'small', type: 'group', x: 0, y: 0, width: 200, height: 200 }, { id: 'big', type: 'group', x: -50, y: -50, width: 600, height: 600 }], edges: [] }
    const { container } = mountWith({ 'Test.canvas': serializeCanvas(board) })
    await screen.findByText('c')
    const z = (id: string): number => Number(nodeEl(container, id).style.zIndex)
    expect(z('big')).toBeLessThan(z('small'))
    expect(z('small')).toBeLessThan(z('c'))
  })
})
