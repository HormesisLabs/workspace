import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 415: the real dialog listener (agent-liveness-wiring) and the real notice, their ports mocked; then the real
 * `/api/agents/queue-input` callback (transpiled, the harness of queue-input-draft-route.test.ts).
 * the agent was started by the lead the agent in /work/scratch; the agent was opened by the human.
 */
const h = vi.hoisted(() => ({
  toasts: [] as any[], resolved: [] as string[], sent: [] as Array<{ to: string; text: string; source?: string }>, listener: undefined as any,
  leadLive: true, typedIntoWorker: [] as string[],
  /** r2: dialogs already up, replayed by setDialogListener as pty-manager does; the worker PTY's spawn time; its current dialog. */
  replay: [] as any[], adaSpawnedAt: undefined as number | undefined, current: null as any,
}))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getHealthRows: () => [], getAssignedClaudeSessionId: () => null, agentLivenessFacts: async () => null,
  humanKeyAt: () => undefined, forgetAgentDialog: () => null,
  setUnexpectedExitListener: () => {}, setAgentExitedProbe: () => {},
  setDialogListener: (l: any) => { h.listener = l; if (l) for (const e of h.replay) l(e) },
  agentDialog: () => h.current,
  getSession: (id: string) => (id === 'pty-lead' && h.leadLive ? { id } : id === 'pty-ada' && h.adaSpawnedAt !== undefined ? { id, spawnedAt: h.adaSpawnedAt } : undefined),
  queueInput: (to: string, text: string, meta: { source?: string }) => {
    if (to !== 'pty-lead') h.typedIntoWorker.push(to)
    h.sent.push({ to, text, source: meta?.source })
    return { itemId: 'i', decided: Promise.resolve({ parked: true, waiting: 1 }), delivery: new Promise(() => {}) }
  },
  write: (id: string) => { h.typedIntoWorker.push(id) },
} }))
const LEAVES: Record<string, any> = {
  'pty-ada': { tabId: 'tab-ada', leaf: { id: 'pane-ada', paneKind: 'claude', cwd: '/work/scratch', agentIdentity: { name: 'Ava W.' }, spawnedByPaneId: 'pane-lead' } },
  'pty-omar': { tabId: 'tab-omar', leaf: { id: 'pane-omar', paneKind: 'claude', cwd: '/work/other', agentIdentity: { name: 'Omar H.' } } },
}
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [{ sessionId: 'pty-lead', paneId: 'pane-lead', displayName: 'Lena T.', kind: 'claude' }],
  findPaneBySessionId: (id: string) => LEAVES[id],
  findPaneById: (id: string) => (id === 'pane-lead' ? { tabId: 'tab-lead', leaf: { id: 'pane-lead', agentIdentity: { name: 'Lena T.' } } } : null),
  getTabDisplayName: () => 'a tab', getTabDomainId: () => 'orbit',
} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./toast', () => ({
  pushToast: (t: any) => { h.toasts.push(t) },
  resolveIncidentNotice: (paneId: string, incidentId: string) => { h.resolved.push(`${paneId} ${incidentId}`) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn() }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
vi.mock('./scrollback-journal', () => ({ readScrollback: async () => '' }))
vi.mock('./agent-runtime-capability', async original => ({ ...await original<typeof import('./agent-runtime-capability')>(), readRuntimeProcesses: async () => [] }))
import { startAgentLiveness, stopAgentLiveness, SETUP_NOTICE_SOURCE } from './agent-liveness-wiring'
import { setupNeedOf } from './agent-setup-need'
import { parkedResponse, queueInputOutcome } from './queue-input-confirm'
import { hookSender } from './hook-envelope'
import { DialogWatch } from './agent-dialogs'
import { COMPOSER_AFTER_TRUST, TRUST_DIALOG } from './agent-dialogs.fixtures'

const TRUST = { kind: 'trust', label: 'trust this folder', since: 1 }
const LOGIN = { kind: 'login', label: 'sign in', since: 2 }
beforeEach(() => { h.toasts = []; h.resolved = []; h.sent = []; h.typedIntoWorker = []; h.leadLive = true; h.replay = []; h.adaSpawnedAt = undefined; h.current = null; startAgentLiveness() })
afterEach(() => {
  // Leave no "told" state behind: close whatever a test left open.
  for (const id of ['pty-ada', 'pty-omar']) for (const d of [TRUST, LOGIN]) h.listener?.({ id, closed: d })
  stopAgentLiveness()
})

describe('415: the spawner hears once when its pane lands on the trust screen, once when it clears', () => {
  it('opened: one message to the spawning lead, naming the pane, the folder and that the human has it', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]).toMatchObject({ to: 'pty-lead', source: SETUP_NOTICE_SOURCE })
    expect(h.sent[0].text).toMatch(/^\[workspace\] Ava W\. \(pane pane-ada\), which you started, is waiting on the "trust this folder" screen for \/work\/scratch \(needs: trust-folder\)/)
    expect(h.sent[0].text).toMatch(/only the human can clear it, and it is already on their Needs-you list/i)
  })

  it('the human\'s item is raised as before and at the same moment, and now says who started the pane', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject({ title: 'Claude asks to trust /work/scratch', ttlMs: 0, source: { tabId: 'tab-ada', paneId: 'pane-ada' } })
    expect(h.toasts[0].detail).toBe('Ava W., started by Lena T., is waiting on Claude\'s "trust this folder" screen. Answer it in the pane; any message for it is held until then (typing it would pick the screen\'s default).')
    expect(h.toasts[0].agentNotice).toMatchObject({ sourceEvent: 'agent-dialog', paneId: 'pane-ada' })
  })

  it('a replayed or repeated "opened" does not tell the lead twice', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    h.listener({ id: 'pty-ada', opened: TRUST })
    expect(h.sent).toHaveLength(1)
  })

  it('cleared: exactly one more message; a second "closed" says nothing', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    h.listener({ id: 'pty-ada', closed: TRUST })
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent.map((s) => s.to)).toEqual(['pty-lead', 'pty-lead'])
    expect(h.sent[1].text).toMatch(/Ava W\. \(pane pane-ada\) is past the "trust this folder" screen for \/work\/scratch\. Its held messages are being delivered/)
    expect(h.resolved).toContain('pane-ada dialog:pty-ada:trust')
  })

  it('a "closed" with no "opened" told (the lead was never told) says nothing', () => {
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent).toEqual([])
  })

  it('r2: trust answered with a sign-in still pending is ONE note, a change, and promises no delivery', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    h.listener({ id: 'pty-ada', closed: TRUST, opened: LOGIN })
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].text).toMatch(/Ava W\. \(pane pane-ada\), which you started, is past the "trust this folder" screen for \/work\/scratch and is now waiting on a sign-in screen \(needs: sign-in\)/)
    expect(h.sent[1].text).toMatch(/Its brief is still held/)
    expect(h.sent.map((s) => s.text).join('\n')).not.toMatch(/being delivered/)
    // The sign-in ends (the human said so): now, and only now, the delivery sentence.
    h.listener({ id: 'pty-ada', closed: LOGIN })
    expect(h.sent).toHaveLength(3)
    expect(h.sent[2].text).toMatch(/is past a sign-in screen\. Its held messages are being delivered/)
  })

  it('r2: the same transition through the REAL dialog watch (sign-in, trust in front of it, sign-in again, released)', () => {
    const watch = new DialogWatch()
    const emit = (r: { opened?: unknown; closed?: unknown }) => { if (r.opened || r.closed) { h.current = watch.current; h.listener({ id: 'pty-ada', ...r }) } }
    emit(watch.feed('\x1b[?2004h Select login method:\r\n 1. Claude account with subscription\r\n\r\n Enter to confirm · Esc to cancel', 1))
    expect(watch.current?.kind).toBe('login')
    watch.humanKey(2, '\r'); emit(watch.feed(TRUST_DIALOG, 3))
    expect(watch.current?.kind).toBe('trust')
    watch.humanKey(4, '\r'); emit(watch.feed(COMPOSER_AFTER_TRUST, 5))
    expect(watch.current?.kind, 'the pending sign-in holds the pane again').toBe('login')
    expect(h.sent).toHaveLength(3)
    expect(h.sent[0].text).toMatch(/which you started, is waiting on a sign-in screen \(needs: sign-in\)/)
    expect(h.sent[1].text).toMatch(/is past a sign-in screen and is now waiting on the "trust this folder" screen for \/work\/scratch \(needs: trust-folder\)/)
    expect(h.sent[2].text).toMatch(/is past the "trust this folder" screen for \/work\/scratch and is now waiting on a sign-in screen \(needs: sign-in\)/)
    expect(h.sent.map((s) => s.text).join('\n'), 'no delivery promise while a screen still holds the pane').not.toMatch(/being delivered/)
    for (const s of h.sent.slice(1)) expect(s.text).toMatch(/Its brief is still held/)
    emit(watch.releaseSignIn())
    expect(watch.current).toBeNull()
    expect(h.sent).toHaveLength(4)
    expect(h.sent[3].text).toMatch(/is past a sign-in screen\. Its held messages are being delivered/)
  })

  it('r2: a screen replaced by one this lane does not name (text style) is "past it, still held", never "delivered"', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    h.listener({ id: 'pty-ada', closed: TRUST, opened: { kind: 'theme', label: 'pick a text style', since: 3 } })
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].text).toMatch(/is past the "trust this folder" screen for \/work\/scratch, but another setup screen is up in that pane, so its messages are still held/)
    expect(h.sent[1].text).not.toMatch(/being delivered/)
  })

  it('r2: a "cleared" that arrives while another dialog is still current says held, not delivered', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    h.current = { kind: 'api-key', label: 'approve an API key', since: 4 }
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent[1].text).toMatch(/still held/)
    expect(h.sent[1].text).not.toMatch(/being delivered/)
  })

  it('a pane the human opened has no spawner: nobody is messaged, his item is unchanged', () => {
    h.listener({ id: 'pty-omar', opened: TRUST })
    expect(h.sent).toEqual([])
    expect(h.toasts[0].detail).toBe('Omar H. is waiting on Claude\'s "trust this folder" screen. Answer it in the pane; any message for it is held until then (typing it would pick the screen\'s default).')
  })

  it('a spawner that is not live is not woken for it; told later screens normally once it is back', () => {
    h.leadLive = false
    h.listener({ id: 'pty-ada', opened: TRUST })
    expect(h.sent).toEqual([])
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent).toEqual([])
    h.leadLive = true
    h.listener({ id: 'pty-ada', opened: TRUST })
    expect(h.sent).toHaveLength(1)
  })

  it('the other startup screens (text style) tell the spawner nothing', () => {
    h.listener({ id: 'pty-ada', opened: { kind: 'theme', label: 'pick a text style', since: 1 } })
    expect(h.sent).toEqual([])
    expect(h.toasts).toHaveLength(1)
  })

  it('NOTHING is ever typed or queued into the pane on the screen', () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    h.listener({ id: 'pty-ada', closed: TRUST, opened: LOGIN })
    h.listener({ id: 'pty-ada', closed: LOGIN })
    expect(h.typedIntoWorker).toEqual([])
  })
})

/**
 * r2 (review P2 1, PM ruling): the "told" state is in memory. After an app restart a screen that is still up must not be
 * announced to the spawner a second time: a screen ALREADY up when the watch starts sends no "appeared" note (its state
 * is on agents.list/find; the human's item is restored by its own path); its end is told once; a screen that appears
 * after start-up notifies as before.
 */
describe('415 r2: a cold start does not announce a screen that was already up', () => {
  /** A fresh process: the module state is new, the same panes exist, and pty-manager replays `replay` to the listener. */
  async function coldStart(replay: any[], adaSpawnedAt?: number) {
    // The old process is gone with its memory. (This file's statically imported module lives on for the other tests, so
    // its own bookkeeping is emptied here; that is test hygiene, not part of the scenario.)
    for (const d of [TRUST, LOGIN]) h.listener?.({ id: 'pty-ada', closed: d })
    stopAgentLiveness()
    vi.resetModules()
    h.sent = []; h.toasts = []; h.replay = replay; h.adaSpawnedAt = adaSpawnedAt
    const fresh = await import('./agent-liveness-wiring')
    fresh.startAgentLiveness()
    return fresh
  }

  it('told before the restart, still up after it (replayed by the pane manager): no second "appeared" note', async () => {
    h.listener({ id: 'pty-ada', opened: TRUST })
    expect(h.sent).toHaveLength(1)
    const fresh = await coldStart([{ id: 'pty-ada', opened: TRUST }])
    expect(h.sent, 'the spawner is not told again').toEqual([])
    expect(h.toasts, 'the human\'s item is raised for the replayed screen, as before').toHaveLength(1)
    // Its end is still told, exactly once.
    h.listener({ id: 'pty-ada', closed: TRUST })
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].text).toMatch(/is past the "trust this folder" screen for \/work\/scratch\. Its held messages are being delivered/)
    fresh.stopAgentLiveness()
  })

  // r3 (review of r2): only the incident that is up AT start-up is silent. The terminal's age decides nothing: a new
  // CLI run starts inside the existing PTY (pty-manager keeps `spawnedAt`), so these all keep the SAME, older terminal.
  it('r3: a terminal older than the watch with NO screen at start-up, then a sign-in screen: one "appeared" note, its end once', async () => {
    const fresh = await coldStart([], Date.now() - 60_000)
    h.listener({ id: 'pty-ada', opened: LOGIN })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].text).toMatch(/which you started, is waiting on a sign-in screen \(needs: sign-in\)/)
    h.listener({ id: 'pty-ada', closed: LOGIN })
    expect(h.sent).toHaveLength(2)
    fresh.stopAgentLiveness()
  })

  it('r3: the replayed trust screen clears (one end note), then a NEW sign-in on the same terminal notifies: two notes', async () => {
    const fresh = await coldStart([{ id: 'pty-ada', opened: TRUST }], Date.now() - 60_000)
    expect(h.sent).toEqual([])
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent).toHaveLength(1)
    h.listener({ id: 'pty-ada', opened: LOGIN })
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].text).toMatch(/which you started, is waiting on a sign-in screen/)
    fresh.stopAgentLiveness()
  })

  it('r3: the same kind of screen again on the same terminal after the replayed one ended (a later CLI start) notifies, and ends once', async () => {
    const fresh = await coldStart([{ id: 'pty-ada', opened: TRUST }], Date.now() - 60_000)
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent).toHaveLength(1)
    h.listener({ id: 'pty-ada', opened: TRUST })
    h.listener({ id: 'pty-ada', opened: TRUST })
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].text).toMatch(/which you started, is waiting on the "trust this folder" screen/)
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent).toHaveLength(3)
    fresh.stopAgentLiveness()
  })

  it('r3: a replayed screen stays silent whatever the age of its terminal (here: newer than the watch)', async () => {
    const fresh = await coldStart([{ id: 'pty-ada', opened: TRUST }], Date.now() + 5_000)
    expect(h.sent).toEqual([])
    h.listener({ id: 'pty-ada', closed: TRUST })
    expect(h.sent).toHaveLength(1)
    fresh.stopAgentLiveness()
  })

  it('the already-up screen replaced after start-up is a change the spawner hears of (one note)', async () => {
    const fresh = await coldStart([{ id: 'pty-ada', opened: TRUST }], Date.now() - 60_000)
    h.listener({ id: 'pty-ada', closed: TRUST, opened: LOGIN })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].text).toMatch(/is past the "trust this folder" screen for \/work\/scratch and is now waiting on a sign-in screen/)
    h.listener({ id: 'pty-ada', closed: LOGIN })
    fresh.stopAgentLiveness()
  })
})

describe('415: POST /api/agents/queue-input to a pane on the trust screen', () => {
  function mount(dialog: { kind: string } | null, handle: { itemId: string; decided: Promise<unknown>; delivery: Promise<unknown> }) {
    const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
    const start = source.indexOf("app.post('/api/agents/queue-input'")
    const end = source.indexOf("app.get('/api/agents/interactions'", start)
    const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    let route!: (req: unknown, res: unknown) => Promise<void>
    class AgentNotReadyError extends Error {}
    const bindings = {
      app: { post: (_p: string, _a: unknown, r: typeof route) => { route = r } },
      requireAuth: () => {},
      tabStore: { listActiveAgentPanes: () => [{ sessionId: 'pty-ada', kind: 'claude', tabId: 't', paneId: 'pane-ada', title: 'Ava W.', cwd: '/work/scratch' }, { sessionId: 'pty-lead', kind: 'claude', tabId: 't2', paneId: 'pane-lead', title: 'Lena T.' }] },
      interactions: () => ({ begin: async (x: object) => ({ id: 'ix-1', ...x }), finish: async () => {} }),
      callerSession: () => 'pty-lead',
      ptyManager: { queueInput: () => handle, getAssignedClaudeSessionId: () => null, agentDialog: () => dialog },
      transcriptTargetForPane: () => null,
      watchAgentTranscript: vi.fn(),
      sanitizePasteBody: (s: string) => s,
      queueInputOutcome, parkedResponse, hookSender, setupNeedOf,
      AgentNotReadyError,
      pushToast: () => {},
      tellSender: async () => 'sender',
    }
    new Function(...Object.keys(bindings), script)(...Object.values(bindings))
    const call = async () => {
      const res = { statusCode: 0, body: undefined as any, writableEnded: false,
        status(c: number) { this.statusCode = c; return this }, json(b: unknown) { this.body = b; this.writableEnded = true; return this } }
      await route({ body: { sessionId: 'pty-ada', prompt: 'the brief' }, headers: {} }, res)
      return res
    }
    return { call, AgentNotReadyError }
  }
  const parked = { itemId: 'inbox-1', decided: Promise.resolve({ parked: true, reason: 'Claude is showing its "trust this folder" screen in this pane', waiting: 1 }), delivery: new Promise(() => {}) }

  it('parked: 202 with needs, the folder, and no promise of a hook delivery', async () => {
    const res = await mount({ kind: 'trust' }, parked).call()
    expect(res.statusCode).toBe(202)
    expect(res.body).toMatchObject({ parked: true, needs: 'trust-folder', folder: '/work/scratch', needsHuman: true, deliverOn: ['human-clears-screen'], interactionId: 'ix-1' })
    expect(res.body.warning).toMatch(/only the human can clear/i)
    expect(res.body.warning).not.toMatch(/next tool call|wake hook/)
  })

  it('negative control: the same parked message with no screen up keeps the ordinary reply', async () => {
    const res = await mount(null, parked).call()
    expect(res.statusCode).toBe(202)
    expect(res.body).not.toHaveProperty('needs')
    expect(res.body.warning).toMatch(/next tool call/)
  })

  it('the readiness wait that ends on the screen: 504 says needs-human and the folder, not only "never became ready"', async () => {
    // The handle rejects with the route's own error class, made once the route is mounted.
    const failing: { itemId: string; decided: Promise<unknown>; delivery: Promise<unknown> } = { itemId: 'inbox-2', decided: Promise.resolve(), delivery: new Promise(() => {}) }
    const m = mount({ kind: 'trust' }, failing)
    failing.decided = Promise.reject(new m.AgentNotReadyError('the agent is waiting for the human to trust this folder — input not delivered'))
    const res = await m.call()
    expect(res.statusCode).toBe(504)
    expect(res.body).toMatchObject({ error: expect.stringContaining('trust this folder'), code: 'needs-human', needs: 'trust-folder', folder: '/work/scratch', needsHuman: true })
  })

  it('a readiness timeout with no screen up answers the plain 504', async () => {
    const failing: { itemId: string; decided: Promise<unknown>; delivery: Promise<unknown> } = { itemId: 'inbox-3', decided: Promise.resolve(), delivery: new Promise(() => {}) }
    const m = mount(null, failing)
    failing.decided = Promise.reject(new m.AgentNotReadyError('agent never became ready'))
    const res = await m.call()
    expect(res.statusCode).toBe(504)
    expect(res.body).toEqual({ error: 'agent never became ready' })
  })
})
