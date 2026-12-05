import { readFileSync } from 'fs'
import { resolve } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 557: the sign-in card reaches Needs you at once. On a stranger's first launch (526 REPORT rank 3) Claude's sign-in
 * screen was up 18 s before its card, because the listener that raises it was installed by agent liveness, 11th in the
 * background queue (settle + 17 s). The watch now starts on its own, as soon as a window can show a card; agent
 * liveness keeps its slot, and 415's spawner notes still start with it.
 * the agent was opened by the human (onboarding's "Start Claude"); the agent was started by the lead the agent
 */
const h = vi.hoisted(() => ({
  toasts: [] as any[], resolved: [] as string[], sent: [] as Array<{ to: string; text: string }>, stopped: [] as string[],
  listener: undefined as any, exitListener: undefined as any, replay: [] as any[], current: {} as Record<string, any>, hostStarted: 0,
  /** r2: called at each toast, the moment toast.ts decides about the OS banner. */
  atToast: undefined as undefined | (() => unknown), sampled: [] as unknown[],
}))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getHealthRows: () => [], getAssignedClaudeSessionId: () => null, agentLivenessFacts: async () => null,
  humanKeyAt: () => undefined, forgetAgentDialog: () => null,
  setUnexpectedExitListener: (l: any) => { h.exitListener = l }, setAgentExitedProbe: () => {}, setResumeExitListener: () => {}, setCodexStartFailedListener: () => {},
  setDialogListener: (l: any) => { h.listener = l; if (l) for (const e of h.replay) l(e) },
  agentDialog: (id: string) => h.current[id] ?? null,
  sessionsOnDialog: (kind: string) => Object.keys(h.current).filter((id) => h.current[id]?.kind === kind),
  getSession: (id: string) => (id === 'pty-lead' ? { id } : undefined),
  queueInput: (to: string, text: string) => { h.sent.push({ to, text }); return { itemId: 'i', decided: Promise.resolve({ parked: true }), delivery: new Promise(() => {}) } },
} }))
const LEAVES: Record<string, any> = {
  'pty-ada': { tabId: 'tab-ada', leaf: { id: 'pane-ada', paneKind: 'claude', cwd: '/work/scratch', agentIdentity: { name: 'Ava W.' }, spawnedByPaneId: 'pane-lead' } },
  'pty-nora': { tabId: 'tab-nora', leaf: { id: 'pane-nora', paneKind: 'claude', cwd: '/Users/new/Projects/My First Project', agentIdentity: { name: 'Nora C.' } } },
}
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [{ sessionId: 'pty-lead', paneId: 'pane-lead', displayName: 'Lena T.', kind: 'claude' }],
  findPaneBySessionId: (id: string) => LEAVES[id],
  findPaneById: (id: string) => (id === 'pane-lead' ? { tabId: 'tab-lead', leaf: { id: 'pane-lead', agentIdentity: { name: 'Lena T.' } } } : null),
  getTabDisplayName: () => 'a tab', getTabDomainId: () => 'first-project',
} }))
vi.mock('./agent-liveness-host', () => ({ AgentLivenessHost: class { start() { h.hostStarted++ } stop() {} sweep() { return Promise.resolve() } livenessOf() { return null } } }))
vi.mock('./agent-stopped', () => ({ raiseAgentStopped: async (e: { sessionId: string }) => { h.stopped.push(e.sessionId); return 'stopped' } }))
vi.mock('./resume-hook-check-host', () => ({ startResumeHookCheck: () => {}, stopResumeHookCheck: () => {} }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./toast', () => ({
  pushToast: (t: any) => { h.toasts.push(t); if (h.atToast) h.sampled.push(h.atToast()) },
  resolveIncidentNotice: (paneId: string, incidentId: string) => { h.resolved.push(`${paneId} ${incidentId}`) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./settings', () => ({ getOsNotificationShownSync: () => false, markOsNotificationShown: async () => {} }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: vi.fn() }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: vi.fn() }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn() }))
vi.mock('./scrollback-journal', () => ({ readScrollback: async () => '' }))
vi.mock('./agent-runtime-capability', async (original) => ({ ...await original<typeof import('./agent-runtime-capability')>(), readRuntimeProcesses: async () => [] }))
import { humanSignInScreenUp, startAgentDialogWatch, startAgentLiveness, stopAgentLiveness } from './agent-liveness-wiring'
import { osBannerHold, resetOsBannerHoldForTests } from './sign-in-banner-hold'

const LOGIN = { kind: 'login', label: 'sign in', since: 1 }
const TRUST = { kind: 'trust', label: 'trust this folder', since: 2 }
/** pty-manager's side: the screen comes up (or goes) in the pane, and the listener hears it. */
const screen = (id: string, e: { opened?: any; closed?: any }) => {
  if (e.closed) delete h.current[id]
  if (e.opened) h.current[id] = e.opened
  h.listener?.({ id, ...e })
}
beforeEach(() => { h.toasts = []; h.resolved = []; h.sent = []; h.stopped = []; h.replay = []; h.current = {}; h.hostStarted = 0; h.listener = undefined; h.exitListener = undefined; h.atToast = undefined; h.sampled = []; resetOsBannerHoldForTests() })
afterEach(() => { stopAgentLiveness() })

describe('557: the dialog watch raises the sign-in item without waiting for agent liveness', () => {
  it('a sign-in screen in the pane the human opened is on Needs you at once; liveness has not started', () => {
    startAgentDialogWatch()
    expect(h.hostStarted).toBe(0)
    screen('pty-nora', { opened: LOGIN })
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject({ ttlMs: 0, source: { tabId: 'tab-nora', paneId: 'pane-nora' },
      agentNotice: { kind: 'question', sourceEvent: 'agent-dialog', paneId: 'pane-nora', incidentId: 'dialog:pty-nora:login' } })
    expect(h.toasts[0].actions?.map((a: any) => a.label)).toContain("I've signed in")
  })

  it('a screen already up when the watch starts is raised by the replay', () => {
    h.current['pty-nora'] = LOGIN
    h.replay = [{ id: 'pty-nora', opened: LOGIN }]
    startAgentDialogWatch()
    expect(h.toasts.map((t) => t.agentNotice?.incidentId)).toEqual(['dialog:pty-nora:login'])
  })

  it('a screen that goes retires its item, before liveness too', () => {
    startAgentDialogWatch()
    screen('pty-nora', { opened: TRUST })
    screen('pty-nora', { closed: TRUST })
    expect(h.resolved).toEqual(['pane-nora dialog:pty-nora:trust'])
  })

  it('starting twice installs one listener and replays once (agent liveness calls it again)', () => {
    h.current['pty-nora'] = LOGIN
    h.replay = [{ id: 'pty-nora', opened: LOGIN }]
    startAgentDialogWatch(); startAgentDialogWatch()
    startAgentLiveness()
    expect(h.toasts).toHaveLength(1)
    expect(h.hostStarted).toBe(1)
  })

  it('liveness alone (the window never listened) still starts the watch, as before 557', () => {
    h.current['pty-nora'] = LOGIN
    h.replay = [{ id: 'pty-nora', opened: LOGIN }]
    startAgentLiveness()
    expect(h.toasts).toHaveLength(1)
    screen('pty-ada', { opened: TRUST })
    expect(h.sent).toHaveLength(1)
  })

  it('a terminal that exits before liveness takes its item with it and raises no stopped item yet', () => {
    startAgentDialogWatch()
    screen('pty-nora', { opened: LOGIN })
    h.exitListener({ id: 'pty-nora', kind: 'claude', exitCode: 1 })
    expect(h.resolved).toContain('pane-nora dialog:pty-nora:login')
    expect(h.stopped).toEqual([])
    startAgentLiveness()
    h.exitListener({ id: 'pty-nora', kind: 'claude', exitCode: 1 })
    expect(h.stopped, 'liveness installs its own exit listener').toEqual(['pty-nora'])
  })
})

describe('557: spawner notes (415) keep their timing: they start with agent liveness', () => {
  it('a screen up before liveness is counted as already up: no "appeared" note, its end told once', () => {
    startAgentDialogWatch()
    screen('pty-ada', { opened: TRUST })
    expect(h.toasts, 'the human has it at once').toHaveLength(1)
    expect(h.sent).toEqual([])
    startAgentLiveness()
    expect(h.sent, 'no "appeared" note at liveness start').toEqual([])
    screen('pty-ada', { closed: TRUST })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].text).toMatch(/Ava W\. \(pane pane-ada\) is past the "trust this folder" screen/)
  })

  it('a screen that came and went before liveness: nobody is told anything', () => {
    startAgentDialogWatch()
    screen('pty-ada', { opened: TRUST })
    screen('pty-ada', { closed: TRUST })
    startAgentLiveness()
    expect(h.sent).toEqual([])
  })

  it('a screen that appears after liveness started: the spawner hears it, as before', () => {
    startAgentDialogWatch()
    startAgentLiveness()
    screen('pty-ada', { opened: TRUST })
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].text).toMatch(/which you started, is waiting on the "trust this folder" screen/)
  })
})

describe('557: "is the human signing in?" for the banner hold', () => {
  it('true only for a sign-in screen in a pane the human opened', () => {
    startAgentDialogWatch()
    expect(humanSignInScreenUp()).toBe(false)
    screen('pty-ada', { opened: LOGIN })
    expect(humanSignInScreenUp(), 'a worker an agent started').toBe(false)
    screen('pty-nora', { opened: TRUST })
    expect(humanSignInScreenUp(), 'not a sign-in screen').toBe(false)
    screen('pty-nora', { closed: TRUST, opened: LOGIN })
    expect(humanSignInScreenUp()).toBe(true)
  })

  it('r2 (review r1): a sign-in screen already up when the watch starts is held at the moment its item is raised (the replay)', () => {
    h.current['pty-nora'] = LOGIN
    h.replay = [{ id: 'pty-nora', opened: LOGIN }]
    h.atToast = () => osBannerHold()
    startAgentDialogWatch()
    expect(h.toasts).toHaveLength(1)
    expect(h.sampled, 'the banner decision during the replay').toEqual([expect.stringMatching(/sign-in screen/)])
  })

  it('r2: the same when agent liveness starts the watch itself (no window ever listened)', () => {
    h.current['pty-nora'] = LOGIN
    h.replay = [{ id: 'pty-nora', opened: LOGIN }]
    h.atToast = () => osBannerHold()
    startAgentLiveness()
    expect(h.sampled).toEqual([expect.stringMatching(/sign-in screen/)])
  })

  it('the watch registers it with the hold; stopping removes it', () => {
    startAgentDialogWatch()
    screen('pty-nora', { opened: LOGIN })
    expect(osBannerHold()).toMatch(/sign-in screen/)
    stopAgentLiveness()
    expect(osBannerHold()).toBeNull()
  })
})

describe('557: index.ts starts the dialog watch when a window can show a card, outside the background queue', () => {
  const src = readFileSync(resolve('src/main/index.ts'), 'utf8')
  it('whenToastListener starts it', () => {
    expect(src).toMatch(/whenToastListener\(\(\) => \{[\s\S]{0,200}startAgentDialogWatch\(\)/)
  })
  it('no afterStartup entry starts it (that queue waits for the startup scheduler, 5–30 s)', () => {
    for (const m of src.matchAll(/afterStartup\('[^']+', ([^\n]+)/g)) expect(m[1]).not.toMatch(/startAgentDialogWatch/)
  })
})
