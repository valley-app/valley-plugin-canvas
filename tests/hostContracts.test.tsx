import { readdirSync, readFileSync as readStyleFile } from 'node:fs'
import { join as joinStylePath } from 'node:path'
import { DEFAULT_PALETTE } from '@valley/plugin-sdk/palette'
import type { ValleyPluginManifest } from '@valley/plugin-sdk/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FILE_TREE_CONTEXT_ITEM_V1, METADATA_PANEL_SEGMENT_V1, PLUGIN_SURFACE_V1, WORKSPACE_BOOKMARK_V1 } from '@valley/plugin-sdk'
import { createMockValleyApi } from '@valley/plugin-testkit'
import * as plugin from '../src/index'
import manifest from '../manifest.json'
import config from '../config.json'
import { injectStyles } from '../src/styles'

const id = manifest.id
const withoutProperties = false
const requiresWritePreview = true
const declared = { ...manifest, ...config } as unknown as ValleyPluginManifest

afterEach(() => { document.head.querySelectorAll('style[id]').forEach((style) => style.remove()); delete document.documentElement.dataset.theme })

describe('package host contracts', () => {
  it.each([
    ['Boards', null, 'Boards'],
    ['Boards/Notes.md', { size: 20, mtimeMs: 1 }, 'Boards'],
    ['Notes.md', { size: 20, mtimeMs: 1 }, ''],
    ['', null, '']
  ])('registers New canvas in the target folder for %s', async (path, info, folder) => {
    const mock = createMockValleyApi({ manifest: declared })
    const dispose = plugin.register(mock.api)
    const stat = vi.spyOn(mock.api.realm, 'fileInfo').mockResolvedValue(info)
    const execute = vi.spyOn(mock.api.commands, 'executeOwn')
    try {
      expect(declared.provides?.some((entry) => entry.id === FILE_TREE_CONTEXT_ITEM_V1.id)).toBe(true)
      const [provider] = mock.api.interop.extensions.providers(FILE_TREE_CONTEXT_ITEM_V1)
      expect(provider.extension).toMatchObject({ label: 'New canvas', directories: true })
      await provider.extension.run(path)
      const target = `${folder ? `${folder}/` : ''}Untitled.canvas`
      expect(execute).toHaveBeenCalledWith('create-observe', { path: target })
      expect(execute).toHaveBeenCalledWith('create', { path: target, expectedRevision: expect.stringContaining('canvas:absent:'), open: true })
      expect(await mock.api.realm.readFile(target)).toContain('nodes')
    } finally { stat.mockRestore(); execute.mockRestore(); await dispose() }
    expect(mock.api.interop.extensions.providers(FILE_TREE_CONTEXT_ITEM_V1)).toEqual([])
  })

  it('registers attributed command schemas and declared contextual surfaces', async () => {
    const mock = createMockValleyApi({ manifest: declared })
    const dispose = plugin.register(mock.api)
    try {
      await Promise.resolve()
      const commands = mock.api.commands.list()
      expect(commands.length, `${id} did not register its commands`).toBeGreaterThan(0)
      expect(commands.filter((command) => command.acceptsInput && !command.inputSchema).map((command) => command.id)).toEqual([])
      expect(commands.every((command) => command.pluginId === id && command.id.startsWith(`${id}:`))).toBe(true)
      for (const commandId of ['canvas:create-observe', 'canvas:get']) expect(commands.find(command => command.id === commandId)).toMatchObject({ sideEffect: 'read', recovery: 'observational', idempotent: true })
      for (const commandId of ['canvas:create', 'canvas:edit', 'canvas:properties-edit']) {
        expect(commands.find(command => command.id === commandId)).toMatchObject({ sideEffect: 'write', recovery: 'non-replayable', idempotent: false,
          revisionRequirements: [{ argument: 'expectedRevision', inspectionCommand: commandId === 'canvas:create' ? 'canvas:create-observe' : 'canvas:get', description: expect.any(String) }] })
      }
      for (const commandId of ['canvas:create-new', 'canvas:open']) expect(commands.find(command => command.id === commandId)).toMatchObject({ sideEffect: 'write', recovery: 'non-replayable', agentVisibility: 'forbidden', outputSchema: expect.any(Object) })
      if (requiresWritePreview) {
        expect(mock.commands.filter((command) => command.sideEffect === 'write' && (!command.preview || !command.revision)).map((command) => command.id)).toEqual([])
      }
      const properties = mock.api.interop.extensions.providers(METADATA_PANEL_SEGMENT_V1)
      const declaredExtensions = (declared.provides ?? []).filter((contract) => contract.kind === 'extension').map((contract) => contract.id)
      if (withoutProperties) {
        expect(declaredExtensions).not.toContain(METADATA_PANEL_SEGMENT_V1.id)
        expect(properties).toEqual([])
      } else {
        expect(declaredExtensions).toContain(METADATA_PANEL_SEGMENT_V1.id)
        expect(properties.length, `${id} did not register contextual Properties`).toBeGreaterThan(0)
      }
      expect(declaredExtensions).toContain(PLUGIN_SURFACE_V1.id)
      for (const { extension } of properties) {
        expect(extension.pluginSurfaces === undefined || extension.pluginSurfaces.every((surface) => surface === 'main_workspace')).toBe(true)
        expect(extension.inspect, `${id}:${extension.id} is missing machine-readable Properties`).toBeTypeOf('function')
        if (extension.editCommand) {
          expect(extension.editCommand).not.toContain(':')
          expect(commands.find((command) => command.id === `${id}:${extension.editCommand}`), extension.editCommand).toMatchObject({ pluginId: id, sideEffect: 'write' })
        }
      }
      const surfaces = mock.api.interop.extensions.providers(PLUGIN_SURFACE_V1).map(({ extension }) => extension.surface)
      const bookmarks = mock.api.interop.services.providers(WORKSPACE_BOOKMARK_V1)
      expect(bookmarks).toHaveLength(surfaces.length)
      for (const surface of Object.keys(declared.uiSlots ?? {})) {
        const provider = bookmarks.find(provider => (provider.metadata as { surface: string }).surface === surface)!
        expect(provider).toBeDefined()
        const captured = await provider.invoke('capture', [{ surface }])
        expect(captured).toMatchObject({ ok: true, value: { status: 'ready', bookmark: { surface, title: expect.any(String), description: expect.any(String), state: expect.any(Object) } } })
      }

      for (const surface of Object.keys(declared.uiSlots ?? {})) expect(surfaces, `${id}:${surface}`).toContain(surface)
      if (Object.keys(declared.fileViews ?? {}).length) expect(surfaces).toContain('main_workspace')
      if (properties.some(({ extension }) => extension.pluginSurfaces?.includes('main_workspace'))) expect(surfaces).toContain('main_workspace')
      expect(new Set(commands.map((command) => command.id)).size).toBe(commands.length)
    } finally { dispose() }
  })
  it('draws the board mechanics at their measured sizes', () => {
    const dispose = injectStyles()
    const css = document.querySelector('#canvas-plugin-styles')!.textContent!
    dispose()
    expect(css).toContain('.canvas-node-connection-point { position: absolute; width: calc(20px * var(--zm)); height: calc(20px * var(--zm));')
    expect(css).toMatch(/\.canvas-edges:not\(\.is-connecting\) g:hover path\.canvas-display-path,\s*\.canvas-edges:not\(\.is-connecting\) g\.is-focused path\.canvas-display-path \{ stroke-width: calc\(5\.5px \* var\(--zm\)\); \}/)
    expect(css).toContain('.canvas-snap-guides { position: absolute; inset: 0; z-index: 14; pointer-events: none; overflow: visible; opacity: .6; }')
    expect(css).toContain('.canvas-snap-guide line { stroke: var(--accent-color); stroke-width: 1px; }')
    expect(css).toContain('.canvas-edges { position: absolute; overflow: visible; pointer-events: none; z-index: -1; }')
    expect(css).toContain('.canvas-edge-labels { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: -1; }')
    expect(css).toContain('.canvas-edge-labels.is-editing { z-index: 300000; }')
    // The board layer is promoted only while it moves (set inline by the editor), never by the stylesheet.
    expect(css).toContain('.canvas-world { position: absolute; top: 0; left: 0; transform-origin: 0 0; }')
    expect(css).not.toContain('will-change: transform')
    const start = css.indexOf('\n.canvas-group-label {')
    const label = css.slice(start, css.indexOf('}', start))
    expect(label).toContain('padding: 4px 8px')
    expect(label).toContain('font-size: 1.5em')
    expect(label).toContain('line-height: 1;')
  })
  it('aligns each paragraph of a card by its own script direction, as the reference does (measured live)', () => {
    const dispose = injectStyles()
    const css = document.querySelector('#canvas-plugin-styles')!.textContent!
    dispose()
    expect(css).toContain('.canvas-markdown :is(p, h1, h2, h3, h4, h5, h6, li) { unicode-bidi: plaintext; text-align: start; }')
    expect(css).toContain('.canvas-file-missing-subpath {')
  })

  it('owns and disposes its stylesheet in every theme', () => {
    for (const theme of ['dark', 'light']) {
      document.documentElement.dataset.theme = theme
      for (let pass = 0; pass < 2; pass++) {
        const dispose = injectStyles()
        expect(document.querySelectorAll('#canvas-plugin-styles')).toHaveLength(1)
        dispose()
        expect(document.querySelectorAll('#canvas-plugin-styles')).toHaveLength(0)
      }
    }
  })
})

function styleSources(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink() || /claude/i.test(entry.name) || ['tests', '__tests__', 'node_modules'].includes(entry.name)) return []
    const file = joinStylePath(root, entry.name)
    return entry.isDirectory() ? styleSources(file) : /\.(?:css|ts|tsx)$/.test(entry.name) ? [file] : []
  })
}

it('keeps package styles tokenized, scalable, and consistent with SDK drop markers', () => {
  const hexes = new Set(DEFAULT_PALETTE.flatMap((color) => [color.light, color.dark]))
  hexes.delete('#3b82f6')
  const fixedGlyph = new RegExp('(?!)')
  const retired = /var\(--(?:pink-color|danger-color|red-color|red|monospace-font|font-monospace|font-mono|code-font|ui-font|tint-blue-(?:bg|text))\b|--(?:pink-color|danger-color|red-color|red|monospace-font|font-monospace|font-mono|code-font|ui-font|tint-blue-(?:bg|text))\s*:/
  for (const file of styleSources(joinStylePath(process.cwd(), 'src'))) {
    const source = readStyleFile(file, 'utf8')
    expect(source, file).not.toMatch(retired)
    for (const hex of hexes) expect(source.toLowerCase(), file).not.toContain(hex)
    for (const [, selector, body] of source.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      if (/\.drop-(?:before|after)\b|\[data-drop-position|is-drop-target/.test(selector) && /\bheight:/.test(body)) expect(body, `${file}: ${selector}`).toContain('var(--drop-indicator-fill)')
      if (/(?<![-\w])font-size:\s*[0-9.]+px/.test(body)) expect(selector, file).toMatch(fixedGlyph)
    }
  }
})

describe('package naming', () => {
  // The vendored spec sample is third-party data and stays byte-identical.
  const scanned = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = joinStylePath(dir, entry.name)
    return entry.isDirectory() ? scanned(path) : path.endsWith('sample.canvas') ? [] : [path]
  })
  it('never names another application in its source, tests, catalogs or package files', () => {
    const root = joinStylePath(__dirname, '..')
    const files = [...scanned(joinStylePath(root, 'src')), ...scanned(joinStylePath(root, 'tests')), ...scanned(joinStylePath(root, 'locales')), ...['manifest.json', 'config.json', 'README.md', 'package.json'].map((file) => joinStylePath(root, file))]
    const reference = ['obs', 'idian'].join('')
    expect(files.filter((file) => readStyleFile(file, 'utf8').toLowerCase().includes(reference))).toEqual([])
  })
})
