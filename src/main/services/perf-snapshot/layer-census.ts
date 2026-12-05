import { layerSampleEvery, summarizeLayers, type PerfLayerCensus, type PerfLayerInput, type PerfLayerWhere } from '../../../shared/perf-snapshot'

/**
 * 553: the window's compositor layers, read once over the DevTools protocol (webContents.debugger) after the snapshot's
 * trace has stopped. Read-only: LayerTree.enable / compositingReasons and DOM.describeNode, nothing written to the page.
 * Only tag, plain id, class tokens and plain data-testid of each owning element reach the snapshot (`summarizeLayers`),
 * and (v2, 559) where it lives: nearest container, shown or not, rect count (`WHERE_FUNCTION`, read-only, never text).
 * Above PERF_LAYER_SAMPLE layers a stratified random sample (one per run of k, seeded, weighted by the run's size).
 *
 * Lifetime (Codex r1 P1): the census owns its attachment and gives it back within its budget, whatever the page does.
 *  - A debugger already attached (DevTools open, the 426 profile tool) is left alone: skipped with a note.
 *  - Every command has a deadline inside one overall budget; a command that never answers ends the census.
 *  - Release is synchronous and first: detach, no awaited disable before it (closing the session ends both agents).
 *  - Ownership is lost on the debugger's 'detach' event (DevTools took it, the window closed): from then on no command
 *    is sent and nothing is detached, so a late continuation can never end someone else's newer session.
 * Never rejects: a census that cannot finish resolves with `error` and whatever it had read.
 */
type Listener = (...args: unknown[]) => void
export interface CensusDebugger {
  isAttached(): boolean
  attach(protocolVersion?: string): void
  detach(): void
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>
  on(event: 'message' | 'detach', listener: Listener): unknown
  removeListener(event: 'message' | 'detach', listener: Listener): unknown
}
interface CdpLayer { layerId: string; backendNodeId?: number; width?: number; height?: number; drawsContent?: boolean }

export const LAYER_TREE_WAIT_MS = 3_000
/** The whole census, attach to detach (core.ts gives it PERF_LAYER_CENSUS_TIMEOUT_MS on top, which is longer). */
export const LAYER_CENSUS_BUDGET_MS = 15_000
export const LAYER_COMMAND_MS = 2_000

class CensusStop extends Error {}

/** v2 (559): runs IN the page on the owning element, read-only; returns where it lives and whether it shows, never
 *  text. Sent as a function declaration with Runtime.callFunctionOn. */
export const WHERE_FUNCTION = `function () {
  const el = this && this.nodeType === 1 ? this : this && this.parentElement
  if (!el) return null
  const tab = el.closest('[data-grid-tab]')
  const container = tab ? 'grid-tab' : el.closest('[data-home-dock]') ? 'home-dock' : el.closest('[data-home-agent]') ? 'home-agent'
    : el.closest('.xterm') ? 'xterm' : el.closest('nav, aside') ? 'nav/aside' : 'other'
  return { container, tabHidden: tab ? tab.getAttribute('aria-hidden') === 'true' : null, tabId: tab ? tab.getAttribute('data-grid-tab') : null,
    inXterm: !!el.closest('.xterm'), visible: typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : null,
    rects: el.getClientRects().length }
}`
const CONTAINERS: ReadonlySet<string> = new Set<PerfLayerWhere['container']>(['grid-tab', 'home-dock', 'home-agent', 'xterm', 'nav/aside', 'other'])
/** Only the expected shape survives (a page could return anything): the container must BE one of the strings, never
 *  something that merely stringifies to one (Codex r2: ['other'] passed `String(x)`). */
export function whereOf(v: unknown): PerfLayerWhere | null {
  const w = v as Record<string, unknown> | null
  if (!w || typeof w !== 'object' || Array.isArray(w) || typeof w.container !== 'string' || !CONTAINERS.has(w.container)) return null
  return {
    container: w.container as PerfLayerWhere['container'],
    tabHidden: typeof w.tabHidden === 'boolean' ? w.tabHidden : null,
    tabId: typeof w.tabId === 'string' ? w.tabId.slice(0, 64) : null,
    inXterm: w.inXterm === true,
    visible: typeof w.visible === 'boolean' ? w.visible : null,
    rects: typeof w.rects === 'number' && Number.isFinite(w.rects) ? Math.max(0, Math.round(w.rects)) : 0,
  }
}
const empty = (error: string): PerfLayerCensus => ({ ...summarizeLayers(0, []), error })

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CensusStop(what)), ms) })])
    .finally(() => { if (timer) clearTimeout(timer) })
}

/** A small seeded PRNG (mulberry32): the sample can be re-drawn from the reported seed. */
function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export async function takeLayerCensus(dbg: CensusDebugger, opts: { waitMs?: number; budgetMs?: number; commandMs?: number; now?: () => number; seed?: number } = {}): Promise<PerfLayerCensus> {
  const waitMs = opts.waitMs ?? LAYER_TREE_WAIT_MS, budgetMs = opts.budgetMs ?? LAYER_CENSUS_BUDGET_MS
  const commandMs = opts.commandMs ?? LAYER_COMMAND_MS, now = opts.now ?? Date.now
  if (dbg.isAttached()) return empty('a debugger is already attached (DevTools open?): census skipped')
  const deadline = now() + budgetMs
  let owned = false
  let layers: CdpLayer[] | null = null
  let k = 1
  const seed = (opts.seed ?? Date.now()) >>> 0
  // Exact from the full list (no extra command): the total and how many draw content. Only the histograms are sampled.
  const extraOf = (all: CdpLayer[]) => ({ drawsContent: all.filter((l) => l.drawsContent).length, ...(k > 1 ? { sampling: { method: 'stratified-random' as const, every: k, seed } } : {}) })
  const inputs: PerfLayerInput[] = []
  const onDetach: Listener = () => { owned = false }
  let onMessage: Listener | undefined
  const send = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    if (!owned) throw new CensusStop('the window took its debugger back')
    const left = Math.min(commandMs, deadline - now())
    if (left <= 0) throw new CensusStop(`over the ${budgetMs} ms budget`)
    const result = await within(dbg.sendCommand(method, params), left, `${method}: no answer in ${left} ms`)
    if (!owned) throw new CensusStop('the window took its debugger back')
    return result
  }
  dbg.attach('1.3')
  owned = true
  dbg.on('detach', onDetach)
  try {
    const tree = new Promise<CdpLayer[]>((resolve) => {
      onMessage = (_event, method, params) => {
        const ls = (params as { layers?: CdpLayer[] } | undefined)?.layers
        if (method === 'LayerTree.layerTreeDidChange' && Array.isArray(ls)) resolve(ls)
      }
      dbg.on('message', onMessage)
    })
    await send('DOM.enable')
    await send('DOM.getDocument', { depth: 0 })
    await send('LayerTree.enable')
    layers = await within(tree, Math.max(0, Math.min(waitMs, deadline - now())), `no layer tree in ${waitMs} ms`)
    // v2 r2 (Codex): a stratified random sample when there are more layers than the budget affords: one layer at a
    // seeded random place in each run of k, weighted by that run's real size, so no repeating structure can alias.
    k = layerSampleEvery(layers.length)
    const rand = mulberry32(seed)
    const picks: Array<{ index: number; weight: number }> = []
    for (let start = 0; start < layers.length; start += k) {
      const size = Math.min(k, layers.length - start)
      picks.push({ index: start + Math.floor(rand() * size), weight: size })
    }
    for (const { index, weight } of picks) {
      const l = layers[index]
      if (now() > deadline) break
      let reasons: string[] = []
      try { reasons = ((await send('LayerTree.compositingReasons', { layerId: l.layerId })) as { compositingReasonIds?: string[] }).compositingReasonIds ?? [] } catch (e) { if (e instanceof CensusStop) throw e }
      let node: PerfLayerInput['node'] = null
      if (l.backendNodeId) {
        try {
          const n = ((await send('DOM.describeNode', { backendNodeId: l.backendNodeId })) as { node?: { localName?: string; nodeName?: string; attributes?: string[] } }).node
          node = n ? { localName: n.localName, nodeName: n.nodeName, attributes: n.attributes } : null
        } catch (e) { if (e instanceof CensusStop) throw e }
      }
      let where: PerfLayerWhere | null = null
      if (l.backendNodeId) {
        try {
          const objectId = ((await send('DOM.resolveNode', { backendNodeId: l.backendNodeId, objectGroup: 'hw-layer-census' })) as { object?: { objectId?: string } }).object?.objectId
          if (objectId) where = whereOf(((await send('Runtime.callFunctionOn', { objectId, functionDeclaration: WHERE_FUNCTION, returnByValue: true, silent: true })) as { result?: { value?: unknown } }).result?.value)
        } catch (e) { if (e instanceof CensusStop) throw e }
      }
      inputs.push({ reasons, node, width: l.width ?? 0, height: l.height ?? 0, drawsContent: !!l.drawsContent, where, weight })
    }
    return summarizeLayers(layers.length, inputs, extraOf(layers))
  } catch (e) {
    const census = summarizeLayers(layers?.length ?? 0, inputs, layers ? extraOf(layers) : {})
    return { ...census, error: e instanceof Error ? e.message : String(e) }
  } finally {
    // Synchronous and first: nothing awaited before the attachment is given back.
    if (onMessage) dbg.removeListener('message', onMessage)
    dbg.removeListener('detach', onDetach)
    if (owned) { owned = false; try { dbg.detach() } catch { /* already gone */ } }
  }
}
