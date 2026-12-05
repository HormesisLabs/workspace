import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { componentForHumanNotice, COMPONENT_FOR_HUMAN_EVENT } from '../../shared/component-for-human'

/**
 * 222 item 5, 26 Sep: the agent rendered "v41 UI approval" and called
 * openComponent → {ok, reused:true} in its OWN tab; the founder, on Home, saw
 * nothing — the renderer drops agent navigation over Home, and nothing else was
 * raised. He wants to STAY in the map (PM, 26 Sep), so the fix is the item, not
 * a navigation: a sticky "Look at: <name>" whose click opens the component pane.
 * The REAL component routes, sliced out of api-server.ts.
 */

const SOURCE = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')

function mount(existing = true, opts: { beside?: boolean; split?: boolean } = {}) {
  const helper = SOURCE.indexOf('222 item 5: a component opened for the founder')
  const start = helper > 0 ? SOURCE.lastIndexOf('  /**', helper) : SOURCE.indexOf('  // Render an agent-authored UI component')
  const end = SOURCE.indexOf('  // Move a whole tab INTO', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const script = ts.transpileModule(SOURCE.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const routes: Record<string, (req: unknown, res: unknown) => unknown> = {}
  const sent: Array<[string, any]> = []
  const toasts: any[] = []
  const created: any[] = []
  const rec = { name: 'v41 UI approval', domainId: 'birdbite', spec: { root: { type: 'text', text: 'rows' } } }
  const bindings = {
    app: { post: (p: string, _a: unknown, h: any) => { routes[p] = h }, get: (p: string, _a: unknown, h: any) => { routes[`GET ${p}`] = h } },
    requireAuth: () => {},
    electronApp: { getPath: () => '/tmp' },
    getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }),
    domains: {}, eq: () => undefined, cwdInProject: () => false,
    getComponent: () => rec, listComponents: () => [rec], saveComponent: vi.fn(),
    tabStore: {
      findNamedDynamicPane: () => existing ? { tabId: 'jules-tab', paneId: 'comp-pane' } : undefined,
      updateViewState: vi.fn(),
      findPaneById: () => ({ leaf: { sessionId: 'pty-jules', agentIdentity: { name: 'Jules D.' } } }),
      getTabDisplayName: () => 'Jules', getTabDomainId: () => 'birdbite', listActiveClaudePanes: () => [],
      splitViewBesidePane: () => opts.beside === false ? null : ({ tabId: 'jules-tab', paneId: 'new-pane' }),
      splitViewIntoActiveTab: () => opts.split ? ({ tabId: 'his-tab', paneId: 'split-pane' }) : null,
      createViewPane: (a: unknown) => { created.push(a); return { id: 'new-tab', activePaneId: 'new-pane' } },
    },
    BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch: string, p: any) => sent.push([ch, p]) } }] },
    IPC: { WINDOW_REQUEST_NAVIGATE: 'nav' },
    graphWorkerRequest: () => false,
    resolveAgentPane: () => ({ tabId: 'jules-tab', paneId: 'jules-pane' }),
    pushToast: (t: unknown) => toasts.push(t),
    logger: { info: vi.fn(), warn: vi.fn() },
    componentForHumanNotice,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const call = async (path: string, body: Record<string, unknown>) => {
    const res = { body: undefined as any, statusCode: 200, status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; return this } }
    await routes[path]({ body, header: () => undefined }, res)
    return res
  }
  return { call, sent, toasts, created }
}

it('openComponent (for the human by default): a sticky Needs-you item that opens the component; his view is not switched', async () => {
  const m = mount()
  const res = await m.call('/api/components/open', { name: 'v41 UI approval' })
  expect(res.body).toMatchObject({ ok: true, tabId: 'jules-tab', paneId: 'comp-pane', reused: true, forHuman: true })
  // 222 r2 F3: no navigation at all — the item is the route.
  expect(m.sent.filter(([ch]) => ch === 'nav')).toEqual([])
  expect(m.toasts).toHaveLength(1)
  expect(m.toasts[0]).toMatchObject({
    ttlMs: 0, title: 'Look at: v41 UI approval',
    source: { tabId: 'jules-tab', paneId: 'comp-pane', domainId: 'birdbite' },
    agentNotice: { sourceEvent: COMPONENT_FOR_HUMAN_EVENT, incidentId: 'component:birdbite:v41 ui approval', humanRequest: { basis: 'explicit-escalation' } },
  })
  expect(m.toasts[0].detail).toContain('Jules D.')
})

it('openComponent with forHuman:false stays quiet (an agent reopening its own tool)', async () => {
  const m = mount()
  await m.call('/api/components/open', { name: 'v41 UI approval', forHuman: false })
  expect(m.toasts).toHaveLength(0)
})

it('renderComponent re-rendering in place with forHuman is not silent', async () => {
  const m = mount()
  const res = await m.call('/api/component', { name: 'v41 UI approval', spec: { root: { type: 'text', text: 'v2' } }, forHuman: true })
  expect(res.body).toMatchObject({ reused: true, forHuman: true })
  expect(m.toasts).toHaveLength(1)
  expect(m.toasts[0].detail).toContain('updated')
  // Same component → same incident: the second render updates the one item (toast.ts dedups by incident).
  expect(m.toasts[0].agentNotice.incidentId).toBe('component:birdbite:v41 ui approval')
})

it('renderComponent without forHuman keeps today\'s behaviour', async () => {
  const m = mount(false)
  await m.call('/api/component', { name: 'scratch', spec: { root: { type: 'text', text: 'x' } } })
  expect(m.toasts).toHaveLength(0)
})

// 222 r2 F3: a navigate hides the Home the app STARTS on (bootDefault follows agent navigation), so no for-human path
// may send one — nor switch his active tab — on any branch. Verifier G: openComponent → 1 navigate; a forHuman
// re-render of an explicit tabId+paneId navigated where the base did not.
describe('222 r2 F3: a component for the human never moves him', () => {
  const nav = (m: ReturnType<typeof mount>) => m.sent.filter(([ch]) => ch === 'nav')
  it.each([
    ['openComponent, existing pane', () => mount(true), '/api/components/open', { name: 'v41 UI approval' }],
    ['openComponent, split into his tab', () => mount(false, { split: true }), '/api/components/open', { name: 'v41 UI approval' }],
    ['openComponent, new tab', () => mount(false), '/api/components/open', { name: 'v41 UI approval' }],
    ['renderComponent, explicit tabId+paneId', () => mount(false), '/api/component', { name: 'v41 UI approval', spec: {}, tabId: 'jules-tab', paneId: 'comp-pane', forHuman: true }],
    ['renderComponent, same-named pane', () => mount(true), '/api/component', { name: 'v41 UI approval', spec: {}, forHuman: true }],
    ['renderComponent, beside the agent', () => mount(false), '/api/component', { name: 'v41 UI approval', spec: {}, forHuman: true }],
    ['renderComponent, new tab', () => mount(false, { beside: false }), '/api/component', { name: 'v41 UI approval', spec: {}, forHuman: true }],
  ] as const)('%s: no navigate, the Look-at item raised', async (_l, make, path, body) => {
    const m = make()
    await m.call(path, body as Record<string, unknown>)
    expect(nav(m)).toEqual([])
    expect(m.toasts).toHaveLength(1)
    for (const c of m.created) expect(c.activate).toBe(false)
  })
  it('without forHuman the component routes still navigate as before', async () => {
    const m = mount(false, { beside: false })
    await m.call('/api/component', { name: 'scratch', spec: {} })
    expect(nav(m)).toHaveLength(1)
    expect(m.created[0].activate).toBe(true)
  })
})
