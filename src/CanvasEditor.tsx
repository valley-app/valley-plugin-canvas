import { registerCanvasSession, pendingCanvasView, notifyCanvas, type CanvasSession } from './session'
import { canvasDocument } from './document'
import { applyCanvasSelectionAction } from './operations'
import type { MountedPluginView } from '@valley/plugin-sdk'
import { React, captureCanvasOwner, memoized, useStableCallback, type CanvasOwner } from './runtime'
import { classifyFilePath } from '@valley/plugin-sdk/fileTypes'
import { useCanvasViewport } from './viewport'
import { useCanvasSelection } from './selection'
import { GHOST_SIZE, useCanvasGestures } from './gestures'
import { CardMenu, Controls, FileSuggest, OCCLUDER, SelectionMenu, lineDirection, type CreateKind } from './menus'
import { CanvasMinimap } from './CanvasMinimap'
import {
  type CanvasColor,
  type CanvasData,
  type CanvasEdge,
  type CanvasNode,
  type FileNode,
  type GroupNode,
  type TextNode,
  type EdgeSide,
  DEFAULT_FILE_HEIGHT,
  DEFAULT_FILE_WIDTH,
  DEFAULT_GROUP_HEIGHT,
  DEFAULT_GROUP_WIDTH,
  DEFAULT_TEXT_HEIGHT,
  DEFAULT_TEXT_WIDTH,
  addNode,
  createFileNode,
  createGroupNode,
  createLinkNode,
  createTextNode,
  duplicateNodes,
  edgeById,
  genId,
  linkSize,
  nodeById,
  normalizeCanvas,
  parseCanvas,
  removeEdges,
  removeNodes,
  reorderNodes,
  serializeCanvas,
  setEdgeColor,
  setEdgeEnds,
  setEdgeLabel,
  setNodeRect,
  setNodesColor,
  updateNode
} from './canvasModel'
import {
  type Point,
  type Rect,
  type ResizeHandle,
  type Viewport,
  type NudgeDirection,
  ZOOMED_OUT_LOG2,
  MIN_ZOOM,
  MAX_ZOOM,
  boundsOf,
  distanceToRect,
  dropGridPosition,
  nearerEnd,
  fitRatio,
  fitView,
  fromCenterView,
  gridSpacing,
  nodeRect,
  nudgeDelta,
  oppositeSide,
  panIntoView,
  pointInRect,
  rectFromPoints,
  rectWithSideAt,
  rectsIntersect,
  screenToWorld,
  smallestFittingWidth,
  toCenterView,
  worldToScreen,
  zoomAt,
  zoomBy,
  steppedZoomMultiplier,
  zoomMultiplier,
  HIT_TOLERANCE_PX
} from './geometry'
import { NodeView, useNaturalSizes, type MissingFileAction } from './CanvasNode'
import { EdgeLayer, edgeGeometry } from './edges'
import { uiText } from './localization'
import {
  AlignCenterHorizontalIcon, AlignCenterVerticalIcon, AlignEndHorizontalIcon, AlignEndVerticalIcon, AlignStartHorizontalIcon, AlignStartVerticalIcon,
  ArrowRightIcon, AspectRatioIcon, BringToFrontIcon, ClipboardIcon, DistributeHorizontalIcon, DistributeVerticalIcon, DuplicateIcon, EditIcon,
  FileImageIcon, FileInputIcon, FileTextIcon, GlobeIcon, GroupIcon, ImageOffIcon, LayoutGridIcon, LineHorizontalIcon, MoveHorizontalIcon,
  OpenIcon, RedoIcon, RepeatIcon, ScalingIcon, SendToBackIcon, StackHorizontalIcon, StackVerticalIcon, StickyNoteIcon, StretchHorizontalIcon,
  StretchVerticalIcon, TableIcon, TrashIcon, UndoIcon, ZoomToSelectionIcon
} from './icons'

/** One press of the zoom buttons, in log2 octaves. */
const ZOOM_BUTTON_STEP = 0.5
/** Edits closer together than this fold into one undo step. */
const HISTORY_COALESCE_MS = 250
/** Cache namespace for the last viewport and read-only state of each board. */
const VIEW_CACHE = 'canvas.view'
/** At most this many cards mount per frame while the board scrolls new ones into view. */
const MOUNTS_PER_FRAME = 10
/**
 * The board layer is promoted to its own compositor layer (`will-change:
 * transform`) only while the view moves, and dropped this long after the last
 * step: a layer kept promoted stays rastered at a stale scale, and on a large
 * board zoomed out the browser then skips tiles and leaves cards unpainted.
 * The zoom multiplier (`--zm`, connection geometry) settles on its exact value
 * after the same pause.
 */
const WORLD_IDLE_MS = 200
/** Linked files a connection dropped from a note offers, at most. */
const LINKED_FILE_LIMIT = 20
/** Height of an audio card, when its player does not report one. */
const AUDIO_HEIGHT = 42
/** Assumed height of a connection label, in world units, for the toolbar above it. */
const EDGE_LABEL_HEIGHT = 20
const ARROW_KEYS: Record<string, NudgeDirection> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }
interface SavedView { x: number; y: number; zoom: number; readOnly?: boolean }
const isSavedView = (value: unknown): value is SavedView => {
  const v = value as Partial<SavedView> | null
  return Boolean(v) && [v!.x, v!.y, v!.zoom].every((n) => typeof n === 'number' && Number.isFinite(n)) && (v!.readOnly === undefined || typeof v!.readOnly === 'boolean')
}
const MIN_CARD = 50
const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
type MenuItems = Parameters<CanvasOwner['api']['ui']['openMenu']>[0]

interface ViewProps {
  relPath: string
  tab?: unknown
  mountedView?: MountedPluginView
  /** Set when the host embeds the file in another document. */
  thisPath?: string
  viewName?: string
}

/**
 * The `.canvas` file view. A board opened in its own tab is the editor; a board
 * embedded in a note or on another board is its minimap.
 */
const CanvasView = (props: ViewProps): ReturnType<typeof React.createElement> => {
  const [owner] = React.useState(() => captureCanvasOwner())
  const embedded = !props.tab || Boolean(props.thisPath && props.thisPath !== props.relPath)
  if (embedded) return <CanvasMinimap owner={owner} relPath={props.relPath} />
  return <CanvasEditor relPath={props.relPath} owner={owner} mountedView={props.mountedView} />
}

type Modal =
  | { type: 'pick'; kind: 'note' | 'media'; onPick: (path: string) => void }

const CanvasEditor = ({ relPath, owner, mountedView }: { relPath: string; owner: CanvasOwner; mountedView?: MountedPluginView }): ReturnType<typeof React.createElement> => {
  const api = owner.api
  // The host closes its menus when the board's frame takes focus; presses that keep focus put the board in front first.
  const openMenus = React.useRef(0)
  const openMenu = (items: MenuItems, at: Parameters<typeof api.ui.openMenu>[1]): Promise<string | null> => {
    openMenus.current++
    return api.ui.openMenu(items, at).finally(() => { openMenus.current-- })
  }
  const document = React.useMemo(() => canvasDocument(owner, relPath), [owner, relPath])
  const context = React.useMemo(() => ({ mounted: true, signature: '', signedRevision: '', revision: 0, draftRevision: 0, draftSignature: '', rawDrafts: new Set<string>() }), [document, mountedView?.mountId, mountedView?.generation])
  const latestContext = React.useRef(context)
  latestContext.current = context
  const isViewActive = React.useCallback(() => context.mounted && latestContext.current === context && owner.isActive(), [context, owner])
  const guardDraftInput = (event: React.SyntheticEvent): void => {
    if (!isViewActive() || document.isFrozen()) { event.preventDefault(); event.stopPropagation(); return }
    context.draftRevision++; notifyCanvas(owner)
  }
  const snapshot = React.useSyncExternalStore(document.subscribe, document.get, document.get)
  const { data: model, error: saveError } = snapshot
  const rootRef = React.useRef<HTMLDivElement>(null)
  const worldRef = React.useRef<HTMLDivElement>(null)
  const smartZoomRef = React.useRef<(point: Point) => void>(() => {})
  const viewportState = useCanvasViewport(rootRef, { onSmartZoom: (point) => smartZoomRef.current(point) })
  const { viewport, setViewport, animateViewport, setAxis, viewportRef, viewportSize, dimensions, worldAt } = viewportState
  const [readOnly, setReadOnly] = React.useState(false)
  const [modal, publishModal] = React.useState<Modal | null>(null)
  const modalRef = React.useRef<Modal | null>(null)
  const setModal = React.useCallback((value: Modal | null): void => { modalRef.current = value; publishModal(value) }, [])
  const interactionActive = React.useRef<() => boolean>(() => false)
  const propertyControls = React.useMemo(() => new Set<symbol>(), [context])

  const modelRef = React.useRef(model)
  const selectionState = useCanvasSelection(modelRef)
  const { selection, setSelection, selectionRef, selectedEdge, setSelectedEdge, selectedEdgeRef, editingId, setEditingId, editingRef, editingEdgeLabel, setEditingEdgeLabel, editingEdgeRef, extraEdges, extraEdgesRef, replaceSelection, selectSingleNode, selectSingleEdge, clearSelection, expandWithGroups } = selectionState
  const readOnlyRef = React.useRef(false)
  modelRef.current = model
  const locked = readOnly || snapshot.invalid
  readOnlyRef.current = locked || document.isFrozen() || snapshot.busy || !snapshot.ready || !isViewActive()

  const nodesById = React.useMemo(() => new Map(model.nodes.map((n) => [n.id, n])), [model.nodes])
  // The exact multiplier while the view rests at the zoom it last settled on; a
  // stepped one while it zooms (see steppedZoomMultiplier and WORLD_IDLE_MS).
  const [restZoom, setRestZoom] = React.useState(viewport.zoom)
  const shownZm = React.useRef(zoomMultiplier(viewport.zoom))
  const zm = viewport.zoom === restZoom ? zoomMultiplier(viewport.zoom) : steppedZoomMultiplier(shownZm.current, zoomMultiplier(viewport.zoom))
  shownZm.current = zm
  const zoomedOut = Math.log2(viewport.zoom) <= ZOOMED_OUT_LOG2

  const setModelBoth = React.useCallback((next: CanvasData): void => {
    if (!isViewActive()) return
    document.setData(next, mountedView)
    modelRef.current = document.get().data
  }, [document, isViewActive, mountedView?.mountId, mountedView?.generation])
  const flushSave = (next: CanvasData): Promise<void> => isViewActive() ? document.flush(next, true, mountedView) : Promise.resolve()
  const scheduleSave = (next: CanvasData): void => { if (isViewActive()) document.schedule(next, mountedView) }
  const lastHistoryAt = React.useRef(0)
  const pushUndo = (label: string, prev: CanvasData, next: CanvasData): void => {
    if (!isViewActive() || document.get().busy) return
    const previous = structuredClone(prev)
    const following = structuredClone(next)
    if (serializeCanvas(previous) === serializeCanvas(following)) return
    // Edits in quick succession (a burst of arrow-key nudges, say) are one step.
    const now = Date.now()
    const merge = now - lastHistoryAt.current < HISTORY_COALESCE_MS
    lastHistoryAt.current = now
    if (merge && document.extendHistory(previous, following)) return
    api.undo.push({ label, ...document.recordHistory(previous, following) })
  }
  /** Every editor write is in written shape: rounded coordinates, canonical key order, both connection sides. */
  const apply = (next: CanvasData, label: string): void => {
    if (readOnlyRef.current || !isViewActive() || document.get().busy) return
    const prev = document.get().data
    const written = normalizeCanvas(next)
    setModelBoth(written)
    scheduleSave(written)
    pushUndo(label, prev, written)
  }
  React.useEffect(() => {
    context.mounted = true
    const detach = document.attach()
    return () => { context.mounted = false; detach() }
  }, [document, context])
  // First view: the last viewport saved for this board, else fit everything.
  // The saved view arrives asynchronously; it replaces the fit only while the
  // user has not moved the board since.
  const fitted = React.useMemo(() => ({ done: false, view: null as Viewport | null, saved: undefined as SavedView | null | undefined }), [document])
  const restoreSaved = (): void => {
    const saved = fitted.saved
    const rect = viewportSize()
    if (!saved || !fitted.done || !fitted.view || viewportRef.current !== fitted.view || !rect || !isViewActive()) return
    fitted.view = fromCenterView(saved, rect.width, rect.height)
    setViewport(fitted.view)
    if (saved.readOnly !== undefined) setReadOnly(saved.readOnly)
  }
  React.useEffect(() => {
    const cache = api.cache
    if (typeof cache?.get !== 'function') { fitted.saved = null; return }
    let active = true
    void owner.run(() => cache.get(VIEW_CACHE, relPath)).then((value) => {
      if (!active) return
      fitted.saved = isSavedView(value) ? value : null
      restoreSaved()
    }).catch(() => { fitted.saved = null })
    return () => { active = false }
  }, [fitted, owner, relPath])
  React.useEffect(() => {
    if (!snapshot.ready || fitted.done || !context.mounted) return
    const rect = viewportSize()
    const bounds = boundsOf(snapshot.data.nodes)
    fitted.done = Boolean(rect && rect.width > 0 && rect.height > 0)
    // An empty board puts the world origin at the centre of the pane.
    if (rect && fitted.done) setViewport(bounds ? fitView(bounds, rect.width, rect.height) : { x: rect.width / 2, y: rect.height / 2, zoom: 1 })
    if (fitted.done) fitted.view = viewportRef.current
    const pending = pendingCanvasView(relPath, owner)
    if (pending?.viewport) { setViewport(pending.viewport); fitted.done = true; fitted.view = null }
    if (pending?.nodeIds) setSelection(new Set(pending.nodeIds))
    if (pending?.edgeId !== undefined) setSelectedEdge(pending.edgeId)
    restoreSaved()
  }, [snapshot, fitted, context, viewportSize, dimensions, setViewport, setSelection, setSelectedEdge, relPath, owner])
  // Remember where the board was left (and whether it was read-only) for the next time it opens.
  React.useEffect(() => {
    const cache = api.cache
    if (!fitted.done || typeof cache?.set !== 'function') return
    // Measured when the timer fires, not on every viewport frame: measuring forces a layout.
    const timer = setTimeout(() => {
      const rect = viewportSize()
      if (!owner.isActive() || !rect || rect.width <= 0) return
      void owner.run(() => cache.set(VIEW_CACHE, relPath, { ...toCenterView(viewport, rect.width, rect.height), readOnly })).catch(() => {})
    }, 400)
    return () => clearTimeout(timer)
  }, [viewport, readOnly, fitted, owner, relPath])

  const controlsBlocked = (current: ReturnType<typeof document.get>): boolean => document.isFrozen() || current.busy || current.invalid || modelRef.current !== current.data || Boolean(editingRef.current || editingEdgeRef.current || modalRef.current || interactionActive.current() || propertyControls.size)
  const bridgeRef = React.useMemo<{ current: CanvasSession | null }>(() => ({ current: null }), [document])
  bridgeRef.current = {
    get: () => {
      const current = document.get()
      const state = { data: current.data, viewport: viewportRef.current, nodeIds: [...selectionRef.current], edgeId: selectedEdgeRef.current, readOnly: readOnly || document.isFrozen() || current.invalid || current.busy || !current.ready || !isViewActive(), locked: readOnly, ready: current.ready && isViewActive(), invalid: current.invalid, revision: serializeCanvas(current.data), error: current.error, controlsBlocked: controlsBlocked(current) }
      const signature = JSON.stringify({ ...state, data: undefined, revision: undefined })
      if (signature !== context.signature || state.revision !== context.signedRevision) { context.signature = signature; context.signedRevision = state.revision; context.revision++ }
      return { ...state, viewRevision: `canvas-view:${mountedView?.mountId ?? 'legacy'}:${mountedView?.generation ?? 0}:${context.revision}` }
    },
    commit: async (next, revision, beforeWrite, beforeDispatch) => {
      owner.assertActive()
      if (bridgeRef.current!.get().readOnly) throw new Error(uiText('canvas.error.readOnly'))
      await document.commit(next, revision, beforeWrite, beforeDispatch, mountedView)
    },
    restore: (view) => {
      owner.assertActive()
      if (!isViewActive()) return
      if (view.viewport) setViewport(view.viewport)
      if (view.nodeIds) setSelection(new Set(view.nodeIds))
      if (view.edgeId !== undefined) setSelectedEdge(view.edgeId)
    },
    holdControls: () => {
      owner.assertActive()
      if (!isViewActive()) throw new Error('The Canvas view is no longer mounted.')
      if (document.isFrozen()) throw new Error('The Canvas draft is prepared for another operation.')
      const token = Symbol()
      propertyControls.add(token); notifyCanvas(owner)
      return () => { if (propertyControls.delete(token)) notifyCanvas(owner) }
    },
    persistence: document.persistence,
    lifecycle: (action, draftRevision, diskRevision, beforeEffect, beforeDispatch) => document.lifecycle(action, draftRevision, diskRevision, beforeEffect, beforeDispatch, mountedView),
    history: document.history,
    recordHistory: (before, after) => { if (serializeCanvas(before) === serializeCanvas(after)) return; api.undo.push({ label: uiText('canvas.command.edit'), ...document.recordHistory(before, after) }) },
    historyApply: (direction, revision, beforeWrite, beforeDispatch) => document.applyHistory(direction, revision, beforeWrite, beforeDispatch, mountedView),
    frozen: document.isFrozen,
    draftChanged: (key, dirty) => {
      if (!isViewActive()) throw new Error('The Canvas view is no longer mounted.')
      if (document.isFrozen()) throw new Error('The Canvas draft is prepared for another operation.')
      if (key) { if (dirty) context.rawDrafts.add(key); else context.rawDrafts.delete(key) }
      context.draftRevision++; notifyCanvas(owner)
    },
    control: async (id, value, expectedRevision, beforeEffect) => {
      const assertCurrent = (): void => {
        owner.assertActive()
        const current = bridgeRef.current!.get()
        if (!isViewActive() || !current.ready || current.viewRevision !== expectedRevision) throw Object.assign(new Error('The exact Canvas view changed. Inspect it again before changing controls.'), { code: 'REVISION_CONFLICT', outcome: 'not-applied' })
        if (current.controlsBlocked) throw Object.assign(new Error(uiText('canvas.error.viewBusy')), { code: 'VIEWER_BUSY', outcome: 'not-applied' })
        validateViewControl(id, value)
      }
      try { assertCurrent(); await beforeEffect(); assertCurrent() } catch (error) {
        if ((error as { outcome?: string; outcomeUnknown?: boolean } | null)?.outcome === 'unknown' || (error as { outcomeUnknown?: boolean } | null)?.outcomeUnknown === true) throw error
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { outcome: 'not-applied' })
      }
      try { applyViewControl(id, value) } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { outcome: 'unknown', outcomeUnknown: true, retryable: false }) }
    }
  }
  React.useEffect(() => registerCanvasSession(relPath, { get: () => bridgeRef.current!.get(), commit: (data, revision, beforeWrite, beforeDispatch) => bridgeRef.current!.commit(data, revision, beforeWrite, beforeDispatch), restore: (view) => bridgeRef.current!.restore(view), control: (id, value, revision, beforeEffect) => bridgeRef.current!.control!(id, value, revision, beforeEffect), persistence: document.persistence, lifecycle: (action, draftRevision, diskRevision, beforeEffect, beforeDispatch) => bridgeRef.current!.lifecycle!(action, draftRevision, diskRevision, beforeEffect, beforeDispatch), history: document.history, historyApply: (direction, revision, beforeWrite, beforeDispatch) => bridgeRef.current!.historyApply!(direction, revision, beforeWrite, beforeDispatch), recordHistory: (before, after) => bridgeRef.current!.recordHistory!(before, after), holdControls: () => bridgeRef.current!.holdControls!(), frozen: document.isFrozen, draftChanged: (key, dirty) => bridgeRef.current!.draftChanged!(key, dirty) }, owner, mountedView), [relPath, bridgeRef, owner, mountedView?.mountId, mountedView?.generation])
  React.useEffect(() => {
    if (!mountedView) return
    return document.attachEditor(mountedView, () => {
      const signature = JSON.stringify([editingRef.current, editingEdgeRef.current, Boolean(modalRef.current), interactionActive.current(), propertyControls.size, context.rawDrafts.size])
      if (signature !== context.draftSignature) { context.draftSignature = signature; context.draftRevision++ }
      return { revision: context.draftRevision, dirty: Boolean(editingRef.current || editingEdgeRef.current || modalRef.current || interactionActive.current() || propertyControls.size || context.rawDrafts.size), active: isViewActive() }
    }, frozen => {
      if (rootRef.current) rootRef.current.inert = frozen
      readOnlyRef.current = frozen || bridgeRef.current!.get().locked === true || document.get().busy || !document.get().ready || !isViewActive()
    })
  }, [document, context, mountedView?.mountId, mountedView?.generation, isViewActive])

  const reloadDisk = async (): Promise<void> => {
    if (mountedView) {
      const choice = await api.ui.confirm({ title: uiText('canvas.action.reload'), message: uiText('canvas.error.discard'), actions: [{ label: uiText('canvas.action.cancel'), value: 'cancel', variant: 'ghost' }, { label: uiText('canvas.action.reload'), value: 'reload', variant: 'danger' }] })
      if (choice !== 'reload') return
      const observed = await api.commands.executeOwn('disk-inspect', { mountedView })
      if (observed.ok) await runNativeAction('reload-disk', { expectedDraftRevision: (observed.value as { draftRevision: string }).draftRevision, expectedDiskRevision: (observed.value as { diskRevision: string }).diskRevision, discardDraft: true }).catch(() => {})
      return
    }
    const restored = await document.reload(() => api.ui.confirm({ title: uiText('canvas.action.reload'), message: uiText('canvas.error.discard'), actions: [{ label: uiText('canvas.action.cancel'), value: 'cancel', variant: 'ghost' }, { label: uiText('canvas.action.reload'), value: 'reload', variant: 'danger' }] }), isViewActive)
    if (restored && isViewActive()) { setSelection(new Set()); setSelectedEdge(null) }
  }

  // ── Create ───────────────────────────────────────────────────────────────────
  const commitNode = (node: CanvasNode, patch: Partial<CanvasNode>): void => {
    setEditingId(null)
    const current = nodeById(modelRef.current, node.id)
    if (!current || Object.entries(patch).every(([key, value]) => (current as Record<string, unknown>)[key] === value)) return
    apply(updateNode(modelRef.current, node.id, patch), uiText('auto.2077c3c7a6d7'))
  }

  const viewportCenterWorld = (): Point => {
    const r = viewportSize()
    return screenToWorld(viewportRef.current, (r?.width ?? 600) / 2, (r?.height ?? 400) / 2)
  }

  /** Bring `bounds` (world) into view with a grid step of room, moving as little as possible (zooming out only when it cannot fit). */
  const showBounds = (bounds: Rect): void => {
    const rect = viewportSize()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    animateViewport((target) => panIntoView(target, bounds, rect.width, rect.height, gridSpacing(target.zoom)))
  }
  const addAndSelect = (node: CanvasNode, label: string, edit = false): void => {
    apply(addNode(modelRef.current, node), label)
    replaceSelection(new Set([node.id]))
    setSelectedEdge(null)
    if (edit) startEditing(node)
    else showBounds(node)
  }
  /** Edit a card; zoomed far out, the board first zooms to the card. Otherwise the view stays put, even when the card runs past the pane edge. */
  const startEditing = (node: CanvasNode): void => {
    if (readOnlyRef.current) return
    replaceSelection(new Set([node.id]))
    setEditingId(node.id)
    const rect = viewportSize()
    if (rect && rect.width > 0 && Math.log2(viewportRef.current.zoom) < ZOOMED_OUT_LOG2 + 0.1) animateViewport(fitView(node, rect.width, rect.height))
  }
  /** Cards are centred on `at` (a pointer or drop point), or on the viewport centre. */
  const addText = (at?: Point, text = '', size?: Rect): void => {
    const c = at ?? viewportCenterWorld()
    const node = size ? createTextNode(size.x, size.y, text, size.width, size.height) : createTextNode(c.x - DEFAULT_TEXT_WIDTH / 2, c.y - DEFAULT_TEXT_HEIGHT / 2, text)
    addAndSelect(node, uiText('auto.0d93b235dd84'), !text)
  }
  const addFile = (file: string, at?: Point, size?: Rect, subpath?: string): void => {
    const c = at ?? viewportCenterWorld()
    const node = size ? createFileNode(size.x, size.y, file, size.width, size.height, subpath) : createFileNode(c.x - DEFAULT_FILE_WIDTH / 2, c.y - DEFAULT_FILE_HEIGHT / 2, file, undefined, undefined, subpath)
    addAndSelect(node, uiText('auto.44cc5b642313'))
  }
  const addLink = (at?: Point, url = '', size?: Rect): void => {
    const c = at ?? viewportCenterWorld()
    const link = linkSize(url)
    const node = size ? createLinkNode(size.x, size.y, url, size.width, size.height) : createLinkNode(c.x - link.width / 2, c.y - link.height / 2, url)
    addAndSelect(node, uiText('auto.d0194874754e'), !url)
  }
  const addGroup = (rect: Rect): void => {
    addAndSelect(createGroupNode(rect.x, rect.y, rect.width, rect.height), uiText('auto.2fca464f9c89'))
  }
  const pickFile = (kind: 'note' | 'media', onPick: (path: string) => void): void => {
    if (readOnlyRef.current) return
    setModal({ type: 'pick', kind, onPick: (path) => { setModal(null); if (isViewActive()) onPick(path) } })
  }
  const addOfKind = (kind: CreateKind, at?: Point, size?: Rect): void => {
    if (kind === 'text') addText(at, '', size)
    else if (kind === 'link') addLink(at, '', size)
    else if (kind === 'group') { const c = at ?? viewportCenterWorld(); addGroup(size ?? { x: c.x - DEFAULT_GROUP_WIDTH / 2, y: c.y - DEFAULT_GROUP_HEIGHT / 2, width: DEFAULT_GROUP_WIDTH, height: DEFAULT_GROUP_HEIGHT }) }
    else pickFile(kind, (path) => addFile(path, at, size))
  }

  /**
   * The kinds offered for a Mod-drawn rectangle (filling it), or a right-click
   * on the board: there the pointer is the new card's top-left corner and the
   * card has its kind's default size.
   */
  const creationItems = (corner: Point, size?: Rect): MenuItems => {
    const sized = (width: number, height: number): Rect => size ?? { x: corner.x, y: corner.y, width, height }
    return [
      { id: 'card', label: uiText('auto.91edf1fe47ea'), icon: <StickyNoteIcon />, enabled: !locked, onSelect: () => addText(undefined, '', sized(DEFAULT_TEXT_WIDTH, DEFAULT_TEXT_HEIGHT)) },
      { id: 'note', label: uiText('auto.f4ee7eb1d857'), icon: <FileTextIcon />, enabled: !locked, onSelect: () => pickFile('note', (path) => addFile(path, undefined, sized(DEFAULT_FILE_WIDTH, DEFAULT_FILE_HEIGHT))) },
      { id: 'media', label: uiText('auto.ddc84cc1637c'), icon: <FileImageIcon />, enabled: !locked, onSelect: () => pickFile('media', (path) => addFile(path, undefined, sized(DEFAULT_FILE_WIDTH, DEFAULT_FILE_HEIGHT))) },
      { id: 'web', label: uiText('auto.9b2b448d5f52'), icon: <GlobeIcon />, enabled: !locked, onSelect: () => { const link = linkSize(''); addLink(undefined, '', sized(link.width, link.height)) } },
      { id: 'group', label: uiText('auto.5a0b1c170fd5'), icon: <GroupIcon />, enabled: !locked, onSelect: () => addGroup(sized(DEFAULT_GROUP_WIDTH, DEFAULT_GROUP_HEIGHT)) }
    ]
  }

  const onCreateRect = (rect: Rect, client: Point): void => {
    if (!isViewActive()) return
    void openMenu(creationItems({ x: rect.x, y: rect.y }, rect), client)
  }

  /** Files a note links to (wiki links and Markdown links), resolved in the realm, at most {@link LINKED_FILE_LIMIT}. */
  const linkedFiles = async (path: string): Promise<string[]> => {
    if (!/\.(md|markdown)$/i.test(path)) return []
    const file = await owner.run(() => api.realm.readFileBaseline(path)).catch(() => null)
    if (!file) return []
    const targets: string[] = []
    for (const match of file.content.matchAll(/!?\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]|\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const raw = (match[1] ?? decodeURIComponent(match[2] ?? '')).trim()
      if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || targets.includes(raw)) continue
      targets.push(raw)
    }
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
    const found: string[] = []
    for (const target of targets) {
      if (found.length >= LINKED_FILE_LIMIT) break
      const name = target.replace(/^\.\//, '')
      const candidates = /\.[a-z0-9]+$/i.test(name) ? [name, folder + name] : [`${name}.md`, `${folder}${name}.md`]
      let resolved: string | null = null
      for (const candidate of candidates) {
        if (await owner.run(() => api.realm.fileInfo(candidate)).catch(() => null)) { resolved = candidate; break }
      }
      if (!resolved && !name.includes('/')) {
        const wanted = /\.[a-z0-9]+$/i.test(name) ? name.toLowerCase() : `${name.toLowerCase()}.md`
        const results = await owner.run(() => api.resources.search({ query: name, kinds: ['realm-file'], limit: 10 })).catch(() => [])
        resolved = results.map((result) => result.value).find((value) => basename(value).toLowerCase() === wanted) ?? null
      }
      if (resolved && resolved !== path && !found.includes(resolved)) found.push(resolved)
    }
    return found
  }

  /** A new connection dropped on empty board: offer a card, a note or one of the source note's links, placed facing back at the source. */
  const onConnectDrop = (from: { node: string; side: EdgeSide }, world: Point, client: Point, done: () => void): void => {
    const source = nodeById(modelRef.current, from.node)
    if (!source || readOnlyRef.current || !isViewActive()) { done(); return }
    const toSide = oppositeSide(from.side)
    const connect = (node: CanvasNode, edit: boolean): void => {
      const data = addNode(modelRef.current, node)
      apply({ ...data, edges: [...data.edges, { id: genId(), fromNode: from.node, fromSide: from.side, toNode: node.id, toSide }] }, uiText('auto.0d93b235dd84'))
      replaceSelection(new Set([node.id]))
      setSelectedEdge(null)
      if (edit) startEditing(node)
      else showBounds(node)
    }
    const fileCard = (path: string): void => {
      const r = rectWithSideAt(world, toSide, { width: DEFAULT_FILE_WIDTH, height: DEFAULT_FILE_HEIGHT })
      connect(createFileNode(r.x, r.y, path, r.width, r.height), false)
    }
    void (async () => {
      const links = source.type === 'file' ? await linkedFiles(source.file) : []
      if (!isViewActive()) { done(); return }
      const items: MenuItems = [
        { id: 'card', label: uiText('auto.91edf1fe47ea'), icon: <StickyNoteIcon />, onSelect: () => {
          const r = rectWithSideAt(world, toSide, { width: DEFAULT_TEXT_WIDTH, height: DEFAULT_TEXT_HEIGHT })
          connect(createTextNode(r.x, r.y, '', r.width, r.height), true)
        } },
        { id: 'note', label: uiText('auto.f4ee7eb1d857'), icon: <FileTextIcon />, onSelect: () => pickFile('note', fileCard) },
        ...(links.length ? [{ type: 'separator' as const }, ...links.map((path) => ({ id: `link:${path}`, label: displayName(path), icon: <FileTextIcon />, onSelect: () => fileCard(path) }))] : [])
      ]
      await openMenu(items, client)
      // The board's own window: timers of the hidden plugin frame run late.
      const win = rootRef.current?.ownerDocument.defaultView
      if (win) win.setTimeout(done, 50)
      else done()
    })().catch(() => done())
  }
  const displayName = (path: string): string => basename(path).replace(/\.(md|markdown)$/i, '')

  /** Natural media sizes keep pictures, videos and "ratio" group backgrounds in shape. */
  const mediaPaths = React.useMemo(() => [...new Set(model.nodes.flatMap((node) => {
    if (node.type === 'file' && ['image', 'video'].includes(classifyFilePath(node.file))) return [node.file]
    if (node.type === 'group' && node.background && node.backgroundStyle === 'ratio') return [node.background]
    return []
  }))], [model.nodes])
  const naturalSizes = useNaturalSizes(mediaPaths)
  const aspectRatioOf = (node: CanvasNode): number | null => {
    const path = node.type === 'file' ? node.file : node.type === 'group' && node.backgroundStyle === 'ratio' ? node.background : undefined
    const size = path ? naturalSizes.get(path) : undefined
    return size ? size.width / size.height : null
  }
  // Fractional positions and sizes in a file are rounded once it has loaded,
  // shown and saved whole, without an undo step (every edit writes whole numbers).
  const loadRounded = React.useMemo(() => ({ done: false }), [document])
  React.useEffect(() => {
    if (loadRounded.done || !snapshot.ready || snapshot.invalid || !isViewActive()) return
    loadRounded.done = true
    if (readOnlyRef.current) return
    const data = modelRef.current
    const whole = (node: CanvasNode): boolean => [node.x, node.y, node.width, node.height].every(Number.isInteger)
    if (data.nodes.every(whole)) return
    const next = { ...data, nodes: data.nodes.map((node) => whole(node) ? node : { ...node, x: Math.round(node.x), y: Math.round(node.y), width: Math.round(node.width), height: Math.round(node.height) }) }
    setModelBoth(next)
    scheduleSave(next)
  }, [snapshot, loadRounded])
  // A media card takes its file's shape once that is known (an audio card its
  // player's height), without an undo step: it is the card settling, not an edit.
  const settled = React.useMemo(() => new Set<string>(), [document])
  React.useEffect(() => {
    if (readOnlyRef.current || !isViewActive() || interactionActive.current()) return
    let data = modelRef.current
    for (const node of data.nodes) {
      const key = `${node.id}:${node.type === 'file' ? node.file : node.type === 'group' ? `${node.background}:${node.backgroundStyle}` : ''}`
      if (settled.has(key)) continue
      let size: { width: number; height: number } | null = null
      if (node.type === 'file' && classifyFilePath(node.file) === 'audio') {
        const player = rootRef.current?.querySelector(`[data-node-id="${CSS.escape(node.id)}"] audio`) as HTMLElement | null
        const height = player?.clientHeight || AUDIO_HEIGHT
        size = { width: node.width, height: Math.abs(height - node.height) > 1 ? height : node.height }
      } else {
        const ratio = aspectRatioOf(node)
        // Within a pixel of the file's shape is settled already: refitting the rounded size would rewrite the file on every open.
        const fitted = ratio ? fitRatio(node, ratio) : null
        if (fitted) size = Math.abs(fitted.width - node.width) <= 1 && Math.abs(fitted.height - node.height) <= 1 ? { width: node.width, height: node.height } : fitted
      }
      if (size === null) continue
      settled.add(key)
      if (size.width !== node.width || size.height !== node.height) data = setNodeRect(data, node.id, { x: node.x, y: node.y, ...size })
    }
    if (data === modelRef.current) return
    setModelBoth(data)
    scheduleSave(data)
  }, [naturalSizes, model.nodes, readOnly])

  /** Double-click on a text card's resizer: top/bottom fit the height to the text, left/right the narrowest width that wraps no more. */
  const fitTextToContent = (node: CanvasNode, handle: ResizeHandle): void => {
    if (readOnlyRef.current || node.type !== 'text') return
    const element = rootRef.current?.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`) as HTMLElement | null
    const content = element?.querySelector('.canvas-node-content') as HTMLElement | null
    if (!element || !content) return
    const original = { width: element.style.width, height: element.style.height }
    let rect: Rect = nodeRect(node)
    try {
      if (handle === 'n' || handle === 's') {
        let height = MIN_CARD
        for (let i = 0; i < 10; i++) {
          element.style.height = `${height}px`
          const overflow = content.scrollHeight - content.clientHeight
          if (overflow <= 0) break
          height += overflow
        }
        rect = { ...rect, height: Math.max(MIN_CARD, height), y: handle === 'n' ? node.y + node.height - Math.max(MIN_CARD, height) : node.y }
      } else if (handle === 'e' || handle === 'w') {
        const wraps = content.scrollHeight
        const width = smallestFittingWidth(MIN_CARD, node.width, (candidate) => {
          element.style.width = `${candidate}px`
          return content.scrollHeight <= wraps
        })
        rect = { ...rect, width, x: handle === 'w' ? node.x + node.width - width : node.x }
      } else return
    } finally {
      element.style.width = original.width
      element.style.height = original.height
    }
    if (rect.width === node.width && rect.height === node.height) return
    apply(setNodeRect(modelRef.current, node.id, rect), uiText('auto.fd41e3156204'))
  }

  const gestures = useCanvasGestures({ rootRef, modelRef, readOnlyRef, viewport: viewportState, selection: selectionState, setModelBoth, apply, pushUndo, scheduleSave, addOfKind, onCreateRect, onConnectDrop, onContextMenuAt: (target, client) => openContextMenu(target, client), aspectRatioOf, menuOpen: () => openMenus.current > 0 })
  const { marquee, preview, ghost, snapGuides, draggingIds, panning, onRootPointerDown, onRootPointerMove, onRootPointerUp, onNodePointerDown, onResizeStart, onConnectStart, onCreateStart, onEdgePointerDown, cancelInteraction } = gestures
  interactionActive.current = gestures.isInteracting
  const Node = memoized(NodeView)
  const Edges = memoized(EdgeLayer)
  const nodeHandlers = {
    onNodePointerDown: useStableCallback(onNodePointerDown),
    onResizeStart: useStableCallback(onResizeStart),
    onConnectStart: useStableCallback(onConnectStart),
    onStartEdit: useStableCallback((n: CanvasNode) => startEditing(n)),
    onCommit: useStableCallback((node: CanvasNode, patch: Partial<CanvasNode>) => commitNode(node, patch)),
    onCancelEdit: useStableCallback(() => setEditingId(null)),
    onResizerDoubleClick: useStableCallback((node: CanvasNode, handle: ResizeHandle) => fitTextToContent(node, handle)),
    onMissingFile: useStableCallback((node: FileNode, action: MissingFileAction) => { void resolveMissingFile(node, action) })
  }
  const edgeHandlers = {
    onEdgePointerDown: useStableCallback(onEdgePointerDown),
    onStartLabelEdit: useStableCallback((id: string) => { if (!readOnlyRef.current) setEditingEdgeLabel(id) }),
    onCommitLabel: useStableCallback((id: string, label: string) => commitEdgeLabel(id, label)),
    onCancelLabel: useStableCallback(() => setEditingEdgeLabel(null))
  }
  React.useEffect(() => notifyCanvas(owner), [owner, model, viewport, selection, selectedEdge, readOnly, saveError, editingId, editingEdgeLabel, modal, gestures.interacting])
  // View controls are published only on a notify; republish whenever a render settles them into a different state.
  const publishedControls = React.useRef<string | undefined>(undefined)
  React.useEffect(() => {
    const current = document.get()
    const signature = `${current.ready && isViewActive()}:${controlsBlocked(current)}`
    if (signature === publishedControls.current) return
    publishedControls.current = signature
    notifyCanvas(owner)
  })

  // ── History and clipboard ────────────────────────────────────────────────────
  const runNativeAction = async (id: string, extra: Record<string, unknown> = {}): Promise<void> => {
    if (!mountedView || !isViewActive()) return
    const state = bridgeRef.current!.get()
    const result = await api.commands.executeOwn(id, { mountedView, nodeIds: state.nodeIds, edgeId: state.edgeId, expectedRevision: state.revision, expectedViewRevision: state.viewRevision, ...extra })
    if (!result.ok) throw new Error(result.error.message)
  }
  const runHistory = (direction: 'undo' | 'redo'): void => {
    if (!isViewActive() || readOnlyRef.current) return
    if (!mountedView) { void document.applyHistory(direction, document.history().revision).catch(() => {}); return }
    const state = bridgeRef.current!.get()
    void api.commands.executeOwn(`history-${direction}`, { mountedView, expectedViewRevision: state.viewRevision, expectedRevision: state.revision, expectedHistoryRevision: document.history().revision, nodeIds: state.nodeIds, edgeId: state.edgeId })
  }
  const doUndo = (): void => runHistory('undo')
  const doRedo = (): void => runHistory('redo')

  /** The selected cards, the connections between them and their centre: what a copy puts on the clipboard. */
  const selectionFragment = (): CanvasData | null => {
    const ids = selectionRef.current
    if (!ids.size) return null
    const nodes = modelRef.current.nodes.filter((node) => ids.has(node.id))
    const edges = modelRef.current.edges.filter((edge) => ids.has(edge.fromNode) && ids.has(edge.toNode))
    const box = boundsOf(nodes)
    if (!box) return null
    return { nodes, edges, extra: { center: { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) } } }
  }
  const copySelection = async (cut: boolean): Promise<void> => {
    if (mountedView) { await runNativeAction(cut ? 'clipboard-cut' : 'clipboard-copy').catch(() => {}); return }
    const fragment = selectionFragment()
    if (!fragment) return
    try {
      await navigator.clipboard.writeText(serializeCanvas(fragment))
    } catch {
      return
    }
    if (cut && !readOnlyRef.current) deleteSelection()
  }
  /** Paste cards copied from a board, a URL as a web page, or text as a card, at `at`. */
  const pasteAt = async (at: Point): Promise<void> => {
    if (mountedView) { await runNativeAction('clipboard-paste', { at }).catch(() => {}); return }
    if (readOnlyRef.current) return
    let text = ''
    try { text = (await navigator.clipboard.readText()).trim() } catch { return }
    if (!text || !isViewActive() || readOnlyRef.current) return
    const fragment = text.startsWith('{') ? parseCanvas(text) : null
    if (fragment?.nodes.length) {
      const bounds = boundsOf(fragment.nodes)!
      const ids = new Map(fragment.nodes.map((node) => [node.id, genId()]))
      const dx = at.x - (bounds.x + bounds.width / 2)
      const dy = at.y - (bounds.y + bounds.height / 2)
      const nodes = fragment.nodes.map((node) => ({ ...node, id: ids.get(node.id)!, x: node.x + dx, y: node.y + dy }) as CanvasNode)
      const edges = fragment.edges.filter((edge) => ids.has(edge.fromNode) && ids.has(edge.toNode)).map((edge) => ({ ...edge, id: genId(), fromNode: ids.get(edge.fromNode)!, toNode: ids.get(edge.toNode)! }))
      const data = modelRef.current
      apply({ ...data, nodes: [...data.nodes, ...nodes], edges: [...data.edges, ...edges] }, uiText('auto.db2483000d15'))
      replaceSelection(new Set(nodes.map((node) => node.id)))
      return
    }
    if (/^https?:\/\/\S+$/i.test(text)) addLink(at, text)
    else addText(at, text)
  }
  /** Pasted cards land centred in the view. */
  const pastePoint = (): Point => viewportCenterWorld()

  // ── Selection actions ────────────────────────────────────────────────────────
  /** Connections selected: the sole one, or those picked into a mixed selection. */
  const selectedEdgeIds = (): Set<string> => new Set([...(selectedEdgeRef.current ? [selectedEdgeRef.current] : []), ...extraEdgesRef.current])
  const deleteSelection = (): void => {
    const edges = selectedEdgeIds()
    if (!edges.size && selectionRef.current.size === 0) return
    let data = modelRef.current
    if (edges.size) data = removeEdges(data, edges)
    if (selectionRef.current.size) data = removeNodes(data, selectionRef.current)
    apply(data, uiText('auto.f6fdbe48dc54'))
    setSelectedEdge(null)
    replaceSelection(new Set())
  }
  /** The actions a card whose file is gone offers. */
  const resolveMissingFile = async (node: FileNode, action: MissingFileAction): Promise<void> => {
    if (readOnlyRef.current) return
    if (action === 'remove') {
      apply(removeNodes(modelRef.current, new Set([node.id])), uiText('auto.f6fdbe48dc54'))
      if (selectionRef.current.has(node.id)) replaceSelection(new Set([...selectionRef.current].filter((id) => id !== node.id)))
    } else if (action === 'swap') {
      pickFile('note', (path) => apply(updateNode(modelRef.current, node.id, { file: path } as Partial<FileNode>), uiText('canvas.file.swapAction')))
    } else {
      await owner.run(() => api.realm.writeFileGuarded(node.file, '', null))
    }
  }
  const duplicateSelection = (): void => {
    if (readOnlyRef.current || selectionRef.current.size === 0) return
    const result = duplicateNodes(modelRef.current, selectionRef.current)
    if (result.ids.size === 0) return
    apply(result.data, uiText('auto.972d57379db3'))
    replaceSelection(result.ids)
  }
  const restack = (to: 'front' | 'back'): void => {
    if (readOnlyRef.current || selectionRef.current.size === 0) return
    apply(reorderNodes(modelRef.current, selectionRef.current, to), to === 'front' ? uiText('auto.1f65ed95fba6') : uiText('auto.e259d4e19e69'))
  }
  const applyColor = (color: CanvasColor | undefined): void => {
    const edges = selectedEdgeIds()
    if (!edges.size && !selectionRef.current.size) return
    let data = modelRef.current
    for (const id of edges) data = setEdgeColor(data, id, color)
    if (selectionRef.current.size) data = setNodesColor(data, selectionRef.current, color)
    apply(data, uiText('auto.1d0c8304baed'))
  }
  /** Fit `nodes` with a 10% margin: eased for the user's own buttons and keys, instant for automation. */
  const fitTo = (nodes: readonly CanvasNode[], animate = false): void => {
    const bounds = boundsOf(nodes)
    const rect = viewportSize()
    if (!bounds || !rect || rect.width <= 0 || rect.height <= 0) return
    const next = fitView(bounds, rect.width, rect.height)
    if (animate) animateViewport(next)
    else setViewport(next)
  }
  /** The zoom buttons: a half-octave step about the pane centre, eased. */
  const zoomStep = (direction: 1 | -1): void => {
    const rect = viewportSize()
    const x = (rect?.width ?? 0) / 2, y = (rect?.height ?? 0) / 2
    animateViewport((target) => zoomBy(target, x, y, direction * ZOOM_BUTTON_STEP))
  }
  const resetZoom = (): void => {
    const rect = viewportSize()
    const x = (rect?.width ?? 0) / 2, y = (rect?.height ?? 0) / 2
    animateViewport((target) => zoomAt(target, x, y, 1 / target.zoom))
  }
  /** macOS smart zoom (two-finger double tap): the selection under the pointer, else the smallest card there, else the whole board. */
  smartZoomRef.current = (point: Point): void => {
    const world = screenToWorld(viewportRef.current, point.x, point.y)
    const selected = boundsOf(modelRef.current.nodes.filter((node) => selectionRef.current.has(node.id)))
    if (selected && pointInRect(world.x, world.y, selected)) { zoomToSelection(true); return }
    const tolerance = HIT_TOLERANCE_PX / viewportRef.current.zoom
    const under = modelRef.current.nodes.filter((node) => distanceToRect(world, node) <= tolerance).sort((a, b) => a.width * a.height - b.width * b.height)[0]
    fitTo(under ? [under] : modelRef.current.nodes, true)
  }
  const validateViewControl = (id: string, value?: string | number | boolean): void => {
    if (id === 'select-node' || id === 'select-edge') {
      if (typeof value !== 'string' || !value.length || value.length > 256) throw Object.assign(new Error('Expected a bounded Canvas target ID.'), { code: 'INVALID_ARGUMENT' })
      const found = id === 'select-node' ? nodeById(modelRef.current, value) : edgeById(modelRef.current, value)
      if (!found) throw Object.assign(new Error('The Canvas selection target no longer exists.'), { code: 'CANVAS_TARGET_NOT_FOUND' })
      return
    }
    if ((id === 'viewport-x' || id === 'viewport-y') && typeof value === 'number' && Number.isFinite(value)) return
    if (id === 'zoom' && typeof value === 'number' && Number.isFinite(value) && value >= MIN_ZOOM && value <= MAX_ZOOM) return
    if (id === 'locked' && typeof value === 'boolean') return
    if (['fit', 'fit-selection', 'clear-selection'].includes(id) && value === undefined) {
      if (id === 'fit-selection') {
        const edge = selectedEdgeRef.current ? edgeById(modelRef.current, selectedEdgeRef.current) : undefined
        const ids = edge ? [edge.fromNode, edge.toNode] : [...selectionRef.current]
        if (!ids.length || Boolean(selectedEdgeRef.current && !edge) || ids.some(target => !nodeById(modelRef.current, target))) throw Object.assign(new Error('The selected Canvas cards or connection are unavailable.'), { code: 'CANVAS_TARGET_NOT_FOUND' })
      }
      return
    }
    throw Object.assign(new Error('Unsupported Canvas view control or value.'), { code: 'INVALID_ARGUMENT' })
  }
  const applyViewControl = (id: string, value?: string | number | boolean): void => {
    owner.assertActive()
    if (!isViewActive()) throw new Error('The Canvas view is no longer mounted.')
    if (id === 'locked' && typeof value === 'boolean') { setReadOnly(value); clearSelection(); return }
    if (id === 'select-node' && typeof value === 'string') { selectSingleNode(value); return }
    if (id === 'select-edge' && typeof value === 'string') { selectSingleEdge(value); return }
    if (id === 'clear-selection') { clearSelection(); return }
    if ((id === 'viewport-x' || id === 'viewport-y') && typeof value === 'number') { setAxis(id === 'viewport-x' ? 'x' : 'y', value); return }
    if (id === 'fit-selection') { zoomToSelection(); return }
    if (id === 'fit') { fitTo(modelRef.current.nodes); return }
    const rect = viewportSize()
    const x = (rect?.width ?? 0) / 2, y = (rect?.height ?? 0) / 2
    if (id === 'zoom' && typeof value === 'number' && Number.isFinite(value) && value >= MIN_ZOOM && value <= MAX_ZOOM) { setViewport(v => zoomAt(v, x, y, value / v.zoom)); return }
    if (id === 'zoom-in' || id === 'zoom-out') { setViewport(v => zoomBy(v, x, y, id === 'zoom-in' ? ZOOM_BUTTON_STEP : -ZOOM_BUTTON_STEP)); return }
    throw new Error('Unsupported Canvas view control.')
  }
  const zoomToSelection = (animate = false): void => {
    const edge = selectedEdgeRef.current ? edgeById(modelRef.current, selectedEdgeRef.current) : undefined
    fitTo(edge ? modelRef.current.nodes.filter((node) => node.id === edge.fromNode || node.id === edge.toNode) : modelRef.current.nodes.filter((node) => selectionRef.current.has(node.id)), animate)
  }
  const zoomToSelectionEased = (): void => zoomToSelection(true)
  const nativeSelectionAction = (action: string): void => {
    if (readOnlyRef.current) return
    try {
      const result = applyCanvasSelectionAction(modelRef.current, action, [...selectionRef.current], selectedEdgeRef.current, viewportRef.current.zoom)
      apply(result.data, uiText(action === 'group-selection' ? 'auto.5a0b1c170fd5' : 'canvas.menu.align'))
      replaceSelection(new Set(result.nodeIds)); setSelectedEdge(result.edgeId)
    } catch { return }
  }
  const createGroupFromSelection = (): void => nativeSelectionAction('group-selection')
  const align = (edge: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'): void => nativeSelectionAction(`align-${edge}`)
  const arrange = (layout: 'horizontal' | 'vertical' | 'grid'): void => nativeSelectionAction(`arrange-${layout}`)
  const distribute = (axis: 'horizontal' | 'vertical'): void => nativeSelectionAction(`distribute-${axis}`)
  const justify = (axis: 'horizontal' | 'vertical'): void => nativeSelectionAction(`justify-${axis}`)
  const openAlignMenu = (anchor: HTMLElement): void => {
    const r = anchor.getBoundingClientRect()
    void openMenu([
      { id: 'align-left', label: uiText('canvas.align.left'), icon: <AlignStartVerticalIcon />, onSelect: () => align('left') },
      { id: 'align-center', label: uiText('canvas.align.center'), icon: <AlignCenterVerticalIcon />, onSelect: () => align('center') },
      { id: 'align-right', label: uiText('canvas.align.right'), icon: <AlignEndVerticalIcon />, onSelect: () => align('right') },
      { type: 'separator' },
      { id: 'align-top', label: uiText('canvas.align.top'), icon: <AlignStartHorizontalIcon />, onSelect: () => align('top') },
      { id: 'align-middle', label: uiText('canvas.align.middle'), icon: <AlignCenterHorizontalIcon />, onSelect: () => align('middle') },
      { id: 'align-bottom', label: uiText('canvas.align.bottom'), icon: <AlignEndHorizontalIcon />, onSelect: () => align('bottom') },
      { type: 'separator' },
      { id: 'arrange-horizontal', label: uiText('canvas.align.arrangeHorizontal'), icon: <StackHorizontalIcon />, onSelect: () => arrange('horizontal') },
      { id: 'arrange-vertical', label: uiText('canvas.align.arrangeVertical'), icon: <StackVerticalIcon />, onSelect: () => arrange('vertical') },
      { id: 'arrange-grid', label: uiText('canvas.align.arrangeGrid'), icon: <LayoutGridIcon />, onSelect: () => arrange('grid') },
      { type: 'separator' },
      { id: 'distribute-horizontal', label: uiText('canvas.align.distributeHorizontal'), icon: <DistributeHorizontalIcon />, onSelect: () => distribute('horizontal') },
      { id: 'distribute-vertical', label: uiText('canvas.align.distributeVertical'), icon: <DistributeVerticalIcon />, onSelect: () => distribute('vertical') },
      { type: 'separator' },
      { id: 'justify-horizontal', label: uiText('canvas.align.justifyHorizontal'), icon: <StretchHorizontalIcon />, onSelect: () => justify('horizontal') },
      { id: 'justify-vertical', label: uiText('canvas.align.justifyVertical'), icon: <StretchVerticalIcon />, onSelect: () => justify('vertical') }
    ], { x: r.left, y: r.bottom + 4 })
  }
  const openLineDirectionMenu = (anchor: HTMLElement): void => {
    const edge = selectedEdgeRef.current ? edgeById(modelRef.current, selectedEdgeRef.current) : undefined
    if (!edge) return
    const current = lineDirection(edge)
    const set = (fromEnd: 'none' | 'arrow', toEnd: 'none' | 'arrow'): void => apply(setEdgeEnds(modelRef.current, edge.id, fromEnd, toEnd), uiText('canvas.menu.lineDirection'))
    const r = anchor.getBoundingClientRect()
    void openMenu([
      { id: 'none', label: uiText('canvas.direction.none'), icon: <LineHorizontalIcon />, type: 'checkbox', checked: current === 'none', onSelect: () => set('none', 'none') },
      { id: 'one', label: uiText('canvas.direction.one'), icon: <ArrowRightIcon />, type: 'checkbox', checked: current === 'one', onSelect: () => set('none', 'arrow') },
      { id: 'both', label: uiText('canvas.direction.both'), icon: <MoveHorizontalIcon />, type: 'checkbox', checked: current === 'both', onSelect: () => set('arrow', 'arrow') }
    ], { x: r.left, y: r.bottom + 4 })
  }
  const openBackgroundMenu = (anchor: HTMLElement): void => {
    const id = [...selectionRef.current][0]
    const group = id ? nodeById(modelRef.current, id) as GroupNode | undefined : undefined
    if (group?.type !== 'group') return
    const choose = (): void => pickFile('media', (path) => apply(updateNode(modelRef.current, group.id, { background: path } as Partial<GroupNode>), uiText('canvas.menu.setBackground')))
    if (!group.background) { choose(); return }
    const style = (value: 'cover' | 'ratio' | 'repeat'): void => apply(updateNode(modelRef.current, group.id, { backgroundStyle: value } as Partial<GroupNode>), uiText('canvas.menu.editBackground'))
    const current = group.backgroundStyle ?? 'cover'
    const r = anchor.getBoundingClientRect()
    void openMenu([
      { id: 'replace', label: uiText('canvas.background.replace'), icon: <RepeatIcon />, onSelect: choose },
      { id: 'remove', label: uiText('canvas.background.remove'), icon: <ImageOffIcon />, onSelect: () => {
        const data = modelRef.current
        apply({ ...data, nodes: data.nodes.map((node) => { if (node.id !== group.id) return node; const next = { ...node }; delete next.background; delete next.backgroundStyle; return next }) }, uiText('canvas.background.remove'))
      } },
      { type: 'separator' },
      { id: 'cover', label: uiText('canvas.background.cover'), icon: <ScalingIcon />, type: 'checkbox', checked: current === 'cover', onSelect: () => style('cover') },
      { id: 'ratio', label: uiText('canvas.background.ratio'), icon: <AspectRatioIcon />, type: 'checkbox', checked: current === 'ratio', onSelect: () => style('ratio') },
      { id: 'repeat', label: uiText('canvas.background.repeat'), icon: <LayoutGridIcon />, type: 'checkbox', checked: current === 'repeat', onSelect: () => style('repeat') }
    ], { x: r.left, y: r.bottom + 4 })
  }
  const editSelection = (): void => {
    if (readOnlyRef.current) return
    if (selectedEdgeRef.current) { setEditingEdgeLabel(selectedEdgeRef.current); return }
    const id = [...selectionRef.current][0]
    if (id && selectionRef.current.size === 1) setEditingId(id)
  }
  const removeLabel = (): void => {
    if (selectedEdgeRef.current) apply(setEdgeLabel(modelRef.current, selectedEdgeRef.current, ''), uiText('canvas.menu.removeLabel'))
  }
  const commitEdgeLabel = (id: string, label: string): void => {
    setEditingEdgeLabel(null)
    const edge = edgeById(modelRef.current, id)
    if (!edge || (edge.label ?? '') === label.trim()) return
    apply(setEdgeLabel(modelRef.current, id, label), uiText('auto.84e1c434e634'))
  }

  /** Turn a text card into a note next to the board, keeping its place, size and colour. */
  const convertToFile = async (node: TextNode): Promise<void> => {
    if (mountedView) {
      const folder = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : ''
      for (let n = 0; n < 1000; n++) {
        const name = `${n === 0 ? 'Untitled' : `Untitled ${n}`}.md`, destination = folder ? `${folder}/${name}` : name
        if ((await api.realm.readFileBaseline(destination))?.baseline) continue
        const observed = await api.commands.executeOwn('convert-text-to-note-observe', { destination })
        if (!observed.ok) return
        await runNativeAction('convert-text-to-note', { destination, expectedDestinationRevision: (observed.value as { revision: string }).revision }).catch(() => {})
        return
      }
      return
    }
    if (readOnlyRef.current) return
    const folder = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : ''
    for (let n = 0; n < 1000; n++) {
      const name = `${n === 0 ? 'Untitled' : `Untitled ${n}`}.md`
      const path = folder ? `${folder}/${name}` : name
      const written = await owner.run(() => api.realm.writeFileGuarded(path, node.text, null))
      if (written.ok) {
        if (!isViewActive()) return
        const data = modelRef.current
        apply({ ...data, nodes: data.nodes.map((entry) => entry.id !== node.id ? entry : { id: node.id, type: 'file', x: node.x, y: node.y, width: node.width, height: node.height, file: path, ...(node.color ? { color: node.color } : {}) } as FileNode) }, uiText('canvas.menu.convertToFile'))
        return
      }
      if (written.reason === 'error') return
    }
  }
  /** View names a `.base` file declares, in order. */
  const baseViews = async (path: string): Promise<string[]> => {
    const file = await owner.run(() => api.realm.readFileBaseline(path))
    if (!file) return []
    const names: string[] = []
    let inViews = false
    for (const line of file.content.split('\n')) {
      if (/^views\s*:/.test(line)) { inViews = true; continue }
      if (inViews && /^\S/.test(line)) break
      const match = inViews ? /^\s*(?:-\s*)?name\s*:\s*(.+?)\s*$/.exec(line) : null
      if (match) names.push(match[1].replace(/^(['"])(.*)\1$/, '$2'))
    }
    return names
  }

  const nodeMenuItems = async (node: CanvasNode): Promise<MenuItems> => {
    const items: MenuItems = []
    if (node.type === 'text') {
      items.push({ id: 'edit', label: uiText('canvas.menu.edit'), icon: <EditIcon />, enabled: !locked, onSelect: () => setEditingId(node.id) })
      items.push({ id: 'convert', label: uiText('canvas.menu.convertToFile'), icon: <FileInputIcon />, enabled: !locked, onSelect: () => convertToFile(node) })
      items.push({ type: 'separator' })
    }
    if (node.type === 'file' && node.file) {
      items.push({ id: 'open', label: uiText('canvas.menu.open'), icon: <OpenIcon />, onSelect: (context?: { newTab?: boolean }) => context?.newTab ? api.workspace.openFile(node.file, undefined, { newTab: true }) : api.workspace.openFile(node.file) })
      items.push({ id: 'open-tab', label: uiText('canvas.menu.openInNewTab'), icon: <OpenIcon />, onSelect: () => api.workspace.openFile(node.file, undefined, { newTab: true }) })
      if (classifyFilePath(node.file) === 'base') {
        const views = await baseViews(node.file)
        const setView = (name: string | null): void => {
          if (mountedView) { void api.commands.executeOwn('base-view-inspect', { mountedView }).then(result => { if (result.ok) return runNativeAction(name ? 'base-view-select' : 'base-view-default', { expectedBaseRevision: (result.value as { revision: string }).revision, ...(name ? { name } : {}) }) }).catch(() => {}); return }
          const data = modelRef.current
          apply({ ...data, nodes: data.nodes.map((entry) => { if (entry.id !== node.id) return entry; const next = { ...entry } as FileNode; if (name) next.subpath = `#${name}`; else delete next.subpath; return next }) }, uiText('canvas.menu.chooseView'))
        }
        items.push({ id: 'view', label: uiText('canvas.menu.chooseView'), icon: <TableIcon />, enabled: !locked, submenu: [
          { id: 'default', label: uiText('canvas.menu.defaultView'), type: 'checkbox', checked: !node.subpath, onSelect: () => setView(null) },
          ...views.map((name) => ({ id: `view-${name}`, label: name, type: 'checkbox' as const, checked: node.subpath === `#${name}`, onSelect: () => setView(name) }))
        ] })
      }
      items.push({ type: 'separator' })
    }
    items.push(
      { id: 'front', label: uiText('auto.1f65ed95fba6'), icon: <BringToFrontIcon />, enabled: !locked, onSelect: () => restack('front') },
      { id: 'back', label: uiText('auto.e259d4e19e69'), icon: <SendToBackIcon />, enabled: !locked, onSelect: () => restack('back') },
      { id: 'duplicate', label: uiText('auto.972d57379db3'), icon: <DuplicateIcon />, enabled: !locked, onSelect: duplicateSelection },
      { id: 'zoom', label: uiText('canvas.menu.zoomToSelection'), icon: <ZoomToSelectionIcon />, onSelect: zoomToSelectionEased },
      { type: 'separator' },
      { id: 'remove', label: uiText('canvas.menu.remove'), icon: <TrashIcon />, danger: true, enabled: !locked, onSelect: deleteSelection }
    )
    return items
  }

  // ── Keyboard ─────────────────────────────────────────────────────────────────
  /**
   * Arrow keys move the selection one grid step (five with Shift). With grid
   * snapping on, a selection off the grid first steps onto the nearest line in
   * that direction.
   */
  const nudgeSelection = (direction: NudgeDirection, big: boolean): void => {
    const ids = expandWithGroups(selectionRef.current)
    const nodes = modelRef.current.nodes.filter((node) => ids.has(node.id))
    const bounds = boundsOf(nodes)
    if (!bounds) return
    const snap = Boolean((api.settings.get() as { snapToGrid?: unknown }).snapToGrid)
    const delta = nudgeDelta(bounds, direction, gridSpacing(viewportRef.current.zoom), big, snap)
    if (!delta.x && !delta.y) return
    const data = modelRef.current
    apply({ ...data, nodes: data.nodes.map((node) => ids.has(node.id) ? { ...node, x: node.x + delta.x, y: node.y + delta.y } : node) }, uiText('auto.7a727a73ce56'))
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (editingRef.current) {
      if (e.key === 'Escape') setEditingId(null)
      return
    }
    const target = e.target as HTMLElement
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return
    const mod = isMac ? e.metaKey : e.ctrlKey
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (readOnlyRef.current) return
      e.preventDefault()
      deleteSelection()
    } else if (e.shiftKey && (e.code === 'Digit1' || e.code === 'Digit2')) {
      e.preventDefault()
      if (e.code === 'Digit1') fitTo(modelRef.current.nodes, true)
      else zoomToSelection(true)
    } else if (ARROW_KEYS[e.key] && !mod && !e.altKey) {
      if (readOnlyRef.current || !selectionRef.current.size) return
      e.preventDefault()
      nudgeSelection(ARROW_KEYS[e.key], e.shiftKey)
    } else if (e.key === 'Escape') {
      cancelInteraction()
      clearSelection()
    } else if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      replaceSelection(new Set(modelRef.current.nodes.map((n) => n.id)))
    } else if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault()
      duplicateSelection()
    } else if (mod && (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'x')) {
      if (!selectionRef.current.size) return
      e.preventDefault()
      void copySelection(e.key.toLowerCase() === 'x')
    } else if (mod && e.key.toLowerCase() === 'v') {
      e.preventDefault()
      void pasteAt(pastePoint())
    } else if (e.key === 'Enter' && selectionRef.current.size === 1 && !readOnlyRef.current) {
      e.preventDefault()
      editSelection()
    }
  }

  // ── Drag-drop realm files / URLs onto the canvas ─────────────────────────────
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    if (readOnlyRef.current) return
    const world = worldAt(e)
    const paths = e.dataTransfer.getData('application/x-valley-path').split('\n').map((path) => path.trim()).filter(Boolean)
    if (paths.length) {
      // Several files: sorted by name without extension (equal names keep their order), ten to a row, the first with its top-left on the drop point.
      const stem = (path: string): string => basename(path).replace(/\.[^.]*$/, '')
      const sorted = [...new Set(paths)].sort((a, b) => stem(a).localeCompare(stem(b)))
      const origin = world
      const nodes = sorted.map((path, index) => { const p = dropGridPosition(index, origin); return createFileNode(p.x, p.y, path) })
      const data = modelRef.current
      apply({ ...data, nodes: [...data.nodes, ...nodes] }, uiText('auto.44cc5b642313'))
      replaceSelection(new Set(nodes.map((node) => node.id)))
      setSelectedEdge(null)
      const box = boundsOf(nodes)
      if (box) showBounds(box)
      return
    }
    const text = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')).trim()
    if (/^https?:\/\//i.test(text)) addLink(world, text)
  }

  // ── Context menu ─────────────────────────────────────────────────────────────
  const onContextMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    if (!isViewActive() || gestures.deferContextMenu()) return
    openContextMenu(e.target as Element, { x: e.clientX, y: e.clientY })
  }
  /** The menu for a card under `target`, or the board's own at `at` (client coordinates). */
  const openContextMenu = (target: Element | null, at: Point): void => {
    if (!isViewActive()) return
    const nodeId = target?.closest?.('[data-node-id]')?.getAttribute('data-node-id') ?? null
    const world = worldAt({ clientX: at.x, clientY: at.y })
    const edgeId = nodeId ? null : target?.closest?.('[data-edge-id]')?.getAttribute('data-edge-id') ?? null
    const edge = edgeId ? edgeById(modelRef.current, edgeId) : undefined
    if (edge) {
      replaceSelection(new Set())
      setSelectedEdge(edge.id)
      void openMenu(edgeMenuItems(edge, world), at)
      return
    }
    if (nodeId) {
      if (!selectionRef.current.has(nodeId)) selectSingleNode(nodeId)
      const node = nodeById(modelRef.current, nodeId)
      if (node) void nodeMenuItems(node).then((items) => { if (isViewActive()) void openMenu(items, at) })
      return
    }
    void openMenu([
      ...creationItems(world),
      { type: 'separator' },
      { id: 'undo', label: uiText('auto.39fc72124884'), icon: <UndoIcon />, onSelect: doUndo },
      { id: 'redo', label: uiText('canvas.control.redo'), icon: <RedoIcon />, onSelect: doRedo },
      { id: 'paste', label: uiText('auto.db2483000d15'), icon: <ClipboardIcon />, enabled: !locked, onSelect: () => pasteAt(pastePoint()) },
      { type: 'separator' },
      { id: 'read-only', label: uiText('auto.9b19a5a212de'), type: 'checkbox', checked: readOnly, onSelect: () => applyViewControl('locked', !readOnly) }
    ], at)
  }

  /** A connection's own menu; "Follow connection" eases to the end whose side anchor is farther from where it was clicked. */
  const edgeMenuItems = (edge: CanvasEdge, at: Point): MenuItems => {
    const follow = (): void => {
      const geom = edgeGeometry(edge, new Map(modelRef.current.nodes.map((node) => [node.id, node])))
      const far = geom && nodeById(modelRef.current, nearerEnd(at, geom.from, geom.to) === 'from' ? edge.toNode : edge.fromNode)
      if (far) fitTo([far], true)
    }
    return [
      { id: 'follow', label: uiText('canvas.menu.followConnection'), icon: <ZoomToSelectionIcon />, onSelect: follow },
      { id: 'label', label: uiText('auto.84e1c434e634'), icon: <EditIcon />, enabled: !locked, onSelect: () => setEditingEdgeLabel(edge.id) },
      { type: 'separator' },
      { id: 'remove', label: uiText('canvas.menu.remove'), icon: <TrashIcon />, danger: true, enabled: !locked, onSelect: deleteSelection }
    ]
  }

  // ── Selection menu placement ─────────────────────────────────────────────────
  const selectedNodes = React.useMemo(() => model.nodes.filter((n) => selection.has(n.id)), [model.nodes, selection])
  const selectedEdgeObj: CanvasEdge | undefined = selectedEdge ? model.edges.find((x) => x.id === selectedEdge) : undefined
  const pane = viewportSize() ?? { width: 0, height: 0 }
  const menuAnchor = React.useMemo((): Point | null => {
    if (editingId || preview || marquee || draggingIds.size || panning) return null
    if (selectedEdgeObj) {
      const geom = edgeGeometry(selectedEdgeObj, nodesById)
      if (!geom) return null
      // Above the label (or where a label would sit): 20 screen px over the middle less half a label height.
      const p = worldToScreen(viewport, geom.mid.x, geom.mid.y - 20 / viewport.zoom - EDGE_LABEL_HEIGHT / 2)
      return { x: p.x, y: p.y }
    }
    const bounds = boundsOf(selectedNodes)
    if (!bounds) return null
    const lift = selectedNodes.some((node) => node.type === 'group') ? 35 * zm : selectedNodes[selectedNodes.length - 1]?.type === 'file' ? 30 * zm : 10 / viewport.zoom
    const top = worldToScreen(viewport, bounds.x + bounds.width / 2, bounds.y - lift)
    return { x: top.x, y: top.y }
  }, [selectedEdgeObj, selectedNodes, nodesById, viewport, zm, editingId, preview, marquee, draggingIds, panning])

  const groupSelection = React.useMemo((): Rect | null => {
    if (selectedNodes.length < 2) return null
    const bounds = boundsOf(selectedNodes)!
    const a = worldToScreen(viewport, bounds.x, bounds.y)
    const b = worldToScreen(viewport, bounds.x + bounds.width, bounds.y + bounds.height)
    return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }
  }, [selectedNodes, viewport])

  // ── Virtualization ──────────────────────────────────────────────────────────
  // Only cards on screen are in the DOM (plus the selected, edited and dragged
  // ones), and at most MOUNTS_PER_FRAME new ones mount per frame so a fast pan
  // never stalls. Connections off screen are not drawn. While the pane has no
  // size yet, everything renders.
  const visibleWorld = React.useMemo((): Rect | null => {
    const size = viewportSize()
    if (!size || size.width <= 0 || size.height <= 0) return null
    return rectFromPoints(screenToWorld(viewport, 0, 0), screenToWorld(viewport, size.width, size.height))
  }, [viewport, dimensions, viewportSize])
  const wantedIds = React.useMemo((): string[] | null => visibleWorld
    ? model.nodes.filter((node) => rectsIntersect(visibleWorld, node) || selection.has(node.id) || editingId === node.id || draggingIds.has(node.id)).map((node) => node.id)
    : null, [visibleWorld, model.nodes, selection, editingId, draggingIds])
  const [mountedIds, setMountedIds] = React.useState<ReadonlySet<string>>(new Set())
  const [mountFrame, setMountFrame] = React.useState(0)
  const mountBudget = React.useRef({ frame: -1 })
  React.useLayoutEffect(() => {
    if (!wantedIds) return
    const wanted = new Set(wantedIds)
    const next = new Set([...mountedIds].filter((id) => wanted.has(id)))
    // Opening a board mounts every card in view at once; later pans and zooms are budgeted.
    const budget = mountedIds.size === 0 ? Infinity : mountBudget.current.frame === mountFrame ? 0 : MOUNTS_PER_FRAME
    let added = 0
    let pending = false
    for (const id of wantedIds) {
      if (next.has(id)) continue
      const required = selectionRef.current.has(id) || editingRef.current === id || draggingIds.has(id)
      if (required || added < budget) { next.add(id); if (!required) added++ }
      else pending = true
    }
    if (added) mountBudget.current.frame = mountFrame
    if (next.size !== mountedIds.size || [...next].some((id) => !mountedIds.has(id))) setMountedIds(next)
    if (!pending) return
    const win = rootRef.current?.ownerDocument.defaultView
    if (win?.requestAnimationFrame) { const frame = win.requestAnimationFrame(() => setMountFrame((n) => n + 1)); return () => win.cancelAnimationFrame(frame) }
    const timer = setTimeout(() => setMountFrame((n) => n + 1), 16)
    return () => clearTimeout(timer)
  })
  const rendered = wantedIds ? mountedIds : null
  // Connections are culled against the view rounded out to a coarse grid, so a
  // pan re-renders the connection layer only when it crosses a cell.
  const cullCell = visibleWorld ? 2 ** Math.ceil(Math.log2(Math.max(visibleWorld.width, visibleWorld.height, 1))) : 0
  const cullX = visibleWorld ? Math.floor(visibleWorld.x / cullCell) * cullCell - cullCell : 0
  const cullY = visibleWorld ? Math.floor(visibleWorld.y / cullCell) * cullCell - cullCell : 0
  const edgeCull = React.useMemo((): Rect | null => visibleWorld ? { x: cullX, y: cullY, width: cullCell * 3, height: cullCell * 3 } : null, [visibleWorld !== null, cullX, cullY, cullCell])

  // will-change only while the view moves (see WORLD_IDLE_MS), and the exact
  // zoom multiplier once it rests. will-change is set on the
  // element directly: no render for the flag, and React never owns it. The
  // timer runs on the board's own window: the plugin's global timers belong to
  // a hidden controller frame, whose timers the browser delays by up to a second.
  const movedView = React.useRef(viewport)
  const idleTimer = React.useRef<{ win: Window; id: number } | null>(null)
  const clearIdleTimer = (): void => { const t = idleTimer.current; if (t) t.win.clearTimeout(t.id); idleTimer.current = null }
  React.useLayoutEffect(() => {
    const world = worldRef.current
    const win = world?.ownerDocument.defaultView
    if (!world || !win || movedView.current === viewport) return
    movedView.current = viewport
    world.style.willChange = 'transform'
    clearIdleTimer()
    idleTimer.current = { win, id: win.setTimeout(() => { world.style.willChange = ''; setRestZoom(viewportRef.current.zoom) }, WORLD_IDLE_MS) }
  }, [viewport])
  React.useEffect(() => clearIdleTimer, [])

  const rootClass =
    'canvas-root' +
    (preview ? ' is-connecting' : '') +
    (panning ? ' is-panning' : '') +
    (draggingIds.size ? ' is-dragging' : '') +
    (zoomedOut ? ' is-zoomed-out' : '') +
    (locked ? ' is-readonly' : '')
  // The tile is the *stepped* world spacing times the scale, so the dots keep a
  // near-constant screen density across the whole range. The position is the
  // pan modulo one tile — the grid still reads as world-locked.
  const gridPx = gridSpacing(viewport.zoom) * viewport.zoom
  const gridStyle: React.CSSProperties = {
    backgroundSize: `${gridPx}px ${gridPx}px`,
    backgroundPosition: `${viewport.x % gridPx - gridPx / 2}px ${viewport.y % gridPx - gridPx / 2}px`
  }
  const Modal = api.ui.Modal

  return (
    <div
      ref={rootRef}
      className={rootClass}
      style={gridStyle}
      tabIndex={0}
      onInputCapture={guardDraftInput}
      onChangeCapture={guardDraftInput}
      onPointerDown={onRootPointerDown}
      onPointerMove={onRootPointerMove}
      onPointerUp={onRootPointerUp}
      onPointerCancel={cancelInteraction}
      onDoubleClick={(e) => {
        if (e.target !== rootRef.current || readOnlyRef.current) return
        addText(worldAt(e))
      }}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <div
        ref={worldRef}
        className="canvas-world"
        style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`, ['--zm' as string]: String(zm) } as React.CSSProperties}
      >
        <Edges
          data={model}
          nodesById={nodesById}
          selectedEdge={selectedEdge}
          selectedEdges={extraEdges}
          visible={edgeCull}
          editingLabel={editingEdgeLabel}
          zm={zm}
          connecting={Boolean(preview)}
          {...edgeHandlers}
          preview={preview}
        />
        {model.nodes.map((node, index) => (!rendered || rendered.has(node.id)) && (
          <Node
            owner={owner}
            previewEnabled={!zoomedOut}
            sourcePath={relPath}
            key={nodesById.get(node.id) === node ? node.id : `${node.id}:${index}`}
            node={node}
            index={index}
            selected={selection.has(node.id)}
            focused={selection.size === 1 && selection.has(node.id) && !selectedEdge}
            editing={editingId === node.id}
            dragging={draggingIds.has(node.id)}
            zoom={node.type === 'link' ? viewport.zoom : 1}
            readOnly={locked}
            {...nodeHandlers}
          />
        ))}
      </div>

      {snapGuides.length > 0 && (
        <svg className="canvas-snap-guides" width="100%" height="100%">
          {snapGuides.map((g, i) => {
            const a = worldToScreen(viewport, g.x1, g.y1)
            const b = worldToScreen(viewport, g.x2, g.y2)
            return (
              <g key={i} className="canvas-snap-guide" data-orientation={g.orientation}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
                <circle cx={a.x} cy={a.y} r={4} />
                <circle cx={b.x} cy={b.y} r={4} />
              </g>
            )
          })}
        </svg>
      )}

      {groupSelection && !draggingIds.size && (
        <div
          className="canvas-selection mod-group-selection"
          style={{ left: groupSelection.x, top: groupSelection.y, width: groupSelection.width, height: groupSelection.height, pointerEvents: 'none' }}
        />
      )}
      {marquee && <div className="canvas-selection" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
      {ghost && (
        <div
          className="canvas-drag-ghost"
          style={{ left: ghost.x, top: ghost.y, width: GHOST_SIZE[ghost.kind].width * viewport.zoom, height: GHOST_SIZE[ghost.kind].height * viewport.zoom }}
        />
      )}

      {snapshot.invalid && (
        <div className="canvas-banner" role="alert" {...OCCLUDER} onPointerDown={(e) => e.stopPropagation()}>
          <span>{uiText('canvas.error.invalid')}</span>
          <button type="button" onClick={() => void reloadDisk()}>{uiText('canvas.action.reload')}</button>
        </div>
      )}
      {saveError && !snapshot.invalid && (
        <div className="canvas-banner" role="alert" {...OCCLUDER} onPointerDown={(e) => e.stopPropagation()}>
          <span>{saveError}</span>
          <button type="button" onClick={() => { if (mountedView) { void api.commands.executeOwn('disk-inspect', { mountedView }).then(result => { if (result.ok) return runNativeAction('retry-save', { expectedDraftRevision: (result.value as { draftRevision: string }).draftRevision, expectedDiskRevision: (result.value as { diskRevision: string }).diskRevision }) }).catch(() => {}) } else void flushSave(modelRef.current).catch(() => {}) }}>{uiText('canvas.action.retry')}</button>
          <button type="button" onClick={() => void reloadDisk()}>{uiText('canvas.action.reload')}</button>
        </div>
      )}

      {menuAnchor && (selectedNodes.length || selectedEdgeObj) && (
        <SelectionMenu
          owner={owner}
          anchor={menuAnchor}
          pane={pane}
          nodes={selectedNodes}
          edge={selectedEdgeObj}
          readOnly={locked}
          actions={{
            onRemove: deleteSelection,
            onColor: applyColor,
            onZoomToSelection: zoomToSelectionEased,
            onCreateGroup: createGroupFromSelection,
            onAlign: openAlignMenu,
            onLineDirection: openLineDirectionMenu,
            onRemoveLabel: removeLabel,
            onEdit: editSelection,
            onBackground: openBackgroundMenu
          }}
        />
      )}

      {snapshot.ready && !locked && !model.nodes.length && (
        <div className="canvas-empty-hint" role="note">
          <div>{uiText('canvas.emptyHint.create')}</div>
          <div>{uiText('canvas.emptyHint.pan')}</div>
          <div>{uiText('canvas.emptyHint.zoom', { mod: isMac ? '⌘' : 'Ctrl' })}</div>
        </div>
      )}
      <CardMenu owner={owner} readOnly={locked} onCreateStart={onCreateStart} onCreateClick={(kind) => addOfKind(kind)} />

      <Controls
        owner={owner}
        readOnly={readOnly}
        onUnlock={() => applyViewControl('locked', false)}
        onZoomIn={() => zoomStep(1)}
        onZoomOut={() => zoomStep(-1)}
        onReset={resetZoom}
        onFit={() => fitTo(modelRef.current.nodes, true)}
        onUndo={doUndo}
        onRedo={doRedo}
      />

      {modal?.type === 'pick' && (
        <Modal title={uiText(modal.kind === 'note' ? 'auto.f4ee7eb1d857' : 'auto.ddc84cc1637c')} onClose={() => setModal(null)} size="medium">
          <FileSuggest owner={owner} kind={modal.kind} onPick={modal.onPick} onClose={() => setModal(null)} />
        </Modal>
      )}
    </div>
  )
}

export default CanvasView
