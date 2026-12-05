import { trackTempDir } from '../../test-support/temp-dirs'
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The wiring around the service: which panes it looks at, what facts it reads, how it calls the runner. */

const BOOT = Date.parse('2026-09-15T06:20:00Z')
const CUT = BOOT - 4 * 60_000
// The clock the service reads: a minute after boot, so the 24 h interrupted
// horizon is measured from the fixture's boot, not from the day the test runs.
const NOW = BOOT + 60_000
const h = vi.hoisted(() => ({
  /** G1 A2 r3: perma bindings count in the founder build only; this file pins that build unless a case says public. */
  founder: true,
  boot: Date.parse('2026-09-15T06:20:00Z'),
  asleep: new Set<string>(),
  /** 669: sessions the live-agent budget holds (a deferred launch: snapshot `queued`, suspended). */
  queued: new Set<string>(),
  blocked: new Set<string>(),
  turns: {} as Record<string, number>,
  toasts: [] as Array<{ detail?: string }>,
  receipt: true,
  receiptDelayMs: 0,
  liveIds: {} as Record<string, string>,
  taps: [] as string[],
  logs: [] as string[],
  sent: [] as Array<[string, unknown]>,
  typed: [] as Array<[string, string]>,
  inbox: [] as Array<{ id: string; text: string; source?: string }>,
  recover: vi.fn(async () => ({ ok: true, plan: [] })),
  resume: vi.fn(async (_id: string, opts: { nodes?: string[] }) => ({ ok: true, resumed: opts.nodes ?? [], needs: [] })),
  graphHealth: [] as unknown[],
  runs: [] as unknown[],
  needs: {} as Record<string, unknown[]>,
  prefs: { autoContinueInterrupted: false, autoResumeScheduledGraphNodes: true },
  archived: [] as unknown[],
  dir: '',
  paths: {} as Record<string, string>,
}))
vi.mock('electron', () => ({ app: { getPath: () => h.dir }, BrowserWindow: { getAllWindows: () => [{ webContents: { send: (ch: string, p: unknown) => h.sent.push([ch, p]) } }] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: (s: string) => h.logs.push(s), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
vi.mock('../agent-graph/brief-delivery', async orig => {
  const module = await orig<typeof import('../agent-graph/brief-delivery')>()
  module.BRIEF_DELIVERY.confirmTimeoutMs = 5
  module.BRIEF_DELIVERY.lastLookMs = 1
  module.BRIEF_DELIVERY.clearSettleMs = 1
  return module
})
vi.mock('../toast', () => ({ pushToast: (t: { detail?: string }) => h.toasts.push(t) }))
vi.mock('../settings', () => ({ getRestorePrefsSync: () => h.prefs }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? h.founder : Reflect.get(t, k) }) }
})
vi.mock('../pty-manager', () => ({
  ptyManager: {
    tapAgentOutput: (id: string, cb: (s: string) => void) => { h.taps.push(id); cb('❯ ' + (h.typed.at(-1)?.[1] ?? '')); return () => {} },
    agentTurnSeenAt: (id: string) => h.turns[id],
    clearUnsubmittedPaste: async () => false,
    getMoveSnapshot: (id: string) => ((id.startsWith('dead') || h.liveIds[id] === 'no-pty') ? null : { suspended: h.asleep.has(id) || h.queued.has(id), state: h.queued.has(id) ? 'queued' : h.blocked.has(id) ? 'blocked' : id === 's-busy' ? 'working' : 'idle', draft: id === 's-keyed' }),
    // The draft inbox (WS-027): a touched composer parks the item behind the chip.
    queueInput: (id: string, text: string, meta: { source?: string }) => {
      if (id === 'dead-old') { id = 's-old'; h.liveIds['p-old'] = id }
      if (id === 's-keyed') {
        h.inbox.push({ id, text, source: meta.source })
        return { itemId: 'i1', decided: Promise.resolve({ parked: true, reason: 'someone has typed in this pane since Workspace last delivered to it', waiting: 1 }), delivery: new Promise(() => {}) }
      }
      h.typed.push([id, text])
      if (h.receipt && h.paths[`p-${id.slice(2)}`]) {
        const record = () => appendFileSync(h.paths[`p-${id.slice(2)}`], JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: text } }) + '\n')
        if (h.receiptDelayMs) setTimeout(record, h.receiptDelayMs); else record()
      }
      return { itemId: 'i2', decided: Promise.resolve({ parked: false, waiting: 0 }), delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) }
    },
    getInboxItems: (id: string) => h.inbox.filter((i) => i.id === id),
  },
}))
vi.mock('../tab-store', () => ({
  tabStore: {
    listActiveAgentPanes: () => [
      { paneId: 'p-agy', sessionId: 's-agy', kind: 'antigravity', displayName: 'Fixture Antigravity' },
      { paneId: 'p-a', sessionId: 's-a', tabId: 't', domainId: 'proj', group: 'Backend', kind: 'claude', displayName: 'Ada', claudeSessionId: 'c-a', codexSessionId: null },
      { paneId: 'p-keyed', sessionId: 's-keyed', tabId: 't', domainId: 'proj', group: null, kind: 'claude', displayName: 'Kim', claudeSessionId: 'c-keyed', codexSessionId: null },
      { paneId: 'p-cx', sessionId: 's-cx', tabId: 't', domainId: 'proj', group: null, kind: 'codex', displayName: 'Cody', claudeSessionId: null, codexSessionId: 'x-cx' },
      { paneId: 'p-sched', sessionId: 's-sched', tabId: 't', domainId: 'proj', group: 'Monitors', kind: 'claude', displayName: 'Daily report', claudeSessionId: 'c-sched', codexSessionId: null },
      { paneId: 'p-unread', sessionId: 's-unread', tabId: 't', domainId: 'proj', group: 'Monitors', kind: 'claude', displayName: 'Unreadable perma', claudeSessionId: 'c-unread', codexSessionId: null },
    ],
    listArchivedAgentPanes: () => h.archived,
    findPaneById: (paneId: string) => ({ tabId: 't', leaf: paneId === 'p-cx' ? { id: paneId, codexSessionId: 'x-cx', codexRolloutPath: h.paths[paneId] } : { id: paneId, sessionId: h.liveIds[paneId], claudeSessionId: `c-${paneId.slice(2)}`, cwd: '/w', ...(paneId === 'p-sched' ? { permaAgentId: 'daily-report' } : paneId === 'p-unread' ? { permaAgentId: 'gone' } : {}) } }),
  },
}))
vi.mock('../conversation-tail', async (orig) => ({
  ...(await orig<typeof import('../conversation-tail')>()),
  resolveConversationPath: async ({ sessionId }: { sessionId: string }) => h.paths[`p-${sessionId.slice(2)}`] ?? null,
}))
vi.mock('../codex-discovery', () => ({ resolveCodexRolloutPath: (p: string | undefined) => p ?? null }))
vi.mock('../perma-agents/host', () => ({ permaBindingOf: (paneId: string) => (paneId === 'p-sched' ? { id: 'daily-report', lifecycle: 'scheduled', displayName: 'Daily report' } : null) }))
vi.mock('../agent-graph/runner', () => ({
  getProcessStartedAt: () => h.boot,
  restoreRunHistory: async () => {},
  runHealthSnapshot: () => h.graphHealth,
  listRunsForRestore: () => h.runs,
  recoverRun: h.recover,
  resumeNeeds: async (runId: string) => ({ ok: true, needs: h.needs[runId] ?? [] }),
  resumeRun: h.resume,
  markOrphanedRun: () => null,
}))

const at = (ms: number) => new Date(ms).toISOString()
const claudeCut = [
  { type: 'user', timestamp: at(CUT - 60_000), message: { role: 'user', content: 'go' } },
  { type: 'assistant', timestamp: at(CUT), message: { id: 'm', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } },
].map((r) => JSON.stringify(r)).join('\n') + '\n'
const codexCut = JSON.stringify({ type: 'event_msg', timestamp: at(CUT), payload: { type: 'task_started' } }) + '\n'

let dir: string
let stopHeartbeat: (() => void) | undefined
afterEach(() => { stopHeartbeat?.(); vi.useRealTimers() })
beforeEach(async () => {
  vi.resetModules()
  h.founder = true
  h.asleep = new Set(); h.queued = new Set(); h.blocked = new Set(); h.prefs.autoContinueInterrupted = false; h.prefs.autoResumeScheduledGraphNodes = true; h.turns = {}; h.toasts = []; h.receipt = true; h.receiptDelayMs = 0; h.liveIds = {}; h.taps = []; h.logs = []; h.sent.length = 0; h.typed.length = 0; h.inbox.length = 0; h.runs = []; h.needs = {}; h.archived = []; h.paths = {}
  h.recover.mockClear(); h.resume.mockClear()
  dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-rr-')))
  h.graphHealth = []
  h.dir = dir
  h.boot = BOOT
  writeFileSync(join(dir, 'restart-resume-launch.json'), JSON.stringify({ version: 2, bootAt: BOOT - 10 * 60_000, lastAliveAt: BOOT - 1000, activeTurns: [], livePanes: ['p-a', 'p-keyed', 'p-cx', 'p-old', 'p-sched', 'p-unread'] }))
  for (const [pane, body] of [['p-a', claudeCut], ['p-keyed', claudeCut], ['p-cx', codexCut], ['p-old', claudeCut], ['p-sched', claudeCut], ['p-unread', claudeCut]] as const) {
    const path = join(dir, `${pane}.jsonl`)
    writeFileSync(path, body)
    h.paths[pane] = path
  }
  const { initializeRestartResumeLaunch, stopRestartResume } = await import('./index')
  initializeRestartResumeLaunch({ now: () => NOW })
  stopHeartbeat = stopRestartResume
})

describe('restart-resume wiring', () => {
  it('scans live panes and the ones this boot archived, reads their transcripts, and pushes the report', async () => {
    h.archived = [
      { paneId: 'p-old', sessionId: 'dead-old', tabId: 't', domainId: 'proj', group: null, kind: 'claude', displayName: 'Old', claudeSessionId: 'c-old', codexSessionId: null, archivedAt: BOOT + 2000 },
      { paneId: 'p-older', sessionId: 'dead-older', tabId: 't', domainId: 'proj', group: null, kind: 'claude', displayName: 'Older', claudeSessionId: 'c-older', codexSessionId: null, archivedAt: BOOT - 3 * 60 * 60_000 },
    ]
    const { restartResume } = await import('./index')
    const svc = restartResume({ now: () => NOW })
    await svc.boot()
    // p-sched (scheduled perma) and p-unread (bound, definition unreadable) are the supervisor's: never marked.
    expect(svc.list().map((a) => [a.paneId, a.kind, a.archived ?? false])).toEqual([['p-a', 'claude', false], ['p-keyed', 'claude', false], ['p-cx', 'codex', false], ['p-old', 'claude', true]])
    expect(svc.list()[0]).toMatchObject({ title: 'Ada', group: 'Backend', projectId: 'proj', cutAt: CUT, conversationId: 'c-a' })
    expect(h.sent.at(-1)?.[0]).toBe('interrupted:updated')
  })

  it('G1 A2 r3, public build: panes an older build bound to a perma agent (scheduled; definition gone) are ordinary panes: marked, and Continue types into them', async () => {
    h.founder = false
    const { restartResume } = await import('./index')
    const { continueText } = await import('./service')
    const svc = restartResume({ now: () => NOW })
    await svc.boot()
    expect(svc.list().map((a) => a.paneId)).toEqual(expect.arrayContaining(['p-sched', 'p-unread']))
    expect(await svc.continue('p-unread', 'ui')).toMatchObject({ status: 'typed' })
    expect(await svc.continue('p-sched', 'ui')).toMatchObject({ status: 'typed' })
    expect(h.typed).toEqual([['s-unread', continueText(BOOT, 'Bash')], ['s-sched', continueText(BOOT, 'Bash')]])
  })

  it('Continue goes through the draft inbox (F4): a touched composer parks behind the chip with the restart-resume source, an untouched pane is typed; a waiting continue is never queued twice', async () => {
    const { restartResume, CONTINUE_SOURCE } = await import('./index')
    const { continueText } = await import('./service')
    const svc = restartResume({ now: () => NOW })
    await svc.boot()
    expect(await svc.continue('p-keyed', 'ui')).toMatchObject({ status: 'parked', detail: expect.stringContaining("waits in the pane's chip") })
    expect(h.inbox).toMatchObject([{ id: 's-keyed', text: continueText(BOOT, 'Bash'), source: CONTINUE_SOURCE }])
    expect(await svc.continue('p-keyed', 'ui')).toMatchObject({ status: 'parked' })
    expect(h.inbox).toHaveLength(1)
    // Another agent's message pending for the session (any source) refuses a Continue.
    h.inbox.push({ id: 's-cx', text: 'Coordinator: carry on', source: undefined })
    expect(await svc.continue('p-cx', 'ui')).toMatchObject({ status: 'refused', detail: expect.stringContaining('another message is on its way') })
    expect(await svc.continue('p-a', 'ui')).toMatchObject({ status: 'typed' })
    expect(h.typed).toEqual([['s-a', continueText(BOOT, 'Bash')]])
  })

  it('recovers interrupted runs WITHOUT the runner\'s own resume, then resumes per policy', async () => {
    h.runs = [{ runId: 'r1', graph: 'prod-daily-report', projectId: 'proj', scheduled: true, interrupted: true, finished: false, running: ['report'] }]
    h.needs = { r1: [{ node: 'report', paneId: 'p-a', sessionId: 's-a', reason: 'restart', lastTurnAt: CUT }] }
    const { restartResume } = await import('./index')
    await restartResume({ now: () => NOW }).boot()
    expect(h.recover).toHaveBeenCalledWith('r1', { apply: true, resume: false })
    expect(h.resume).toHaveBeenCalledWith('r1', { apply: true, nodes: ['report'], stillWanted: expect.any(Function) })
  })
})

// QA-32: the exact base success signal, but Claude never writes the prompt.
it('does not log a PTY submit as delivered when the resumed Claude has no transcript receipt', async () => {
  h.receipt = false
  const { restartResume } = await import('./index')
  const svc = restartResume({ now: () => NOW })
  await svc.boot()
  const result = await svc.continue('p-a', 'auto')
  expect(h.typed).toHaveLength(1)
  expect(result).toMatchObject({ status: 'refused', detail: expect.stringMatching(/not delivered|not confirmed/) })
  expect(h.logs.join('\n')).not.toContain('continue (auto) → typed')
  expect(svc.list().some(p => p.paneId === 'p-a')).toBe(true)
})

it('confirms an archived pane on its new PTY and observes output there', async () => {
  h.liveIds['p-old'] = 'dead-old'
  h.archived = [{ paneId: 'p-old', sessionId: 'dead-old', tabId: 't', domainId: 'proj', group: null, kind: 'claude', displayName: 'Old', claudeSessionId: 'c-old', codexSessionId: null, archivedAt: BOOT + 2000 }]
  const { restartResume } = await import('./index')
  const svc = restartResume({ now: () => NOW }); await svc.boot()
  expect(await svc.continue('p-old', 'auto')).toMatchObject({ status: 'typed', detail: 'continue confirmed in the agent transcript' })
  expect(h.typed.map(([id]) => id)).toEqual(['s-old'])
  expect(h.taps).toEqual(['s-old'])
})

it('a pending transcript receipt prevents a second Continue after the inbox drains', async () => {
  const { BRIEF_DELIVERY } = await import('../agent-graph/brief-delivery')
  BRIEF_DELIVERY.confirmTimeoutMs = 5_000
  h.receiptDelayMs = 3_400
  const { restartResume } = await import('./index')
  const svc = restartResume({ now: () => NOW }); await svc.boot()
  expect(await svc.continue('p-a', 'auto')).toMatchObject({ status: 'queued' })
  expect(await svc.continue('p-a', 'ui')).toMatchObject({ status: 'queued' })
  expect(h.typed).toHaveLength(1)
  await vi.waitFor(() => expect(svc.list().some(p => p.paneId === 'p-a')).toBe(false), { timeout: 2_000 })
  expect(h.logs.join('\n')).toContain('confirmed in the agent transcript')
})

it('C4: a human turn on the woken PTY withdraws an archived continue before delivery', async () => {
  const { DraftInbox } = await import('../draft-inbox')
  const { ptyManager } = await import('../pty-manager')
  h.liveIds['p-old'] = 'dead-old'
  h.archived = [{ paneId: 'p-old', sessionId: 'dead-old', tabId: 't', domainId: 'proj', group: null, kind: 'claude', displayName: 'Old', claudeSessionId: 'c-old', codexSessionId: null, archivedAt: BOOT + 2000 }]
  let touched = true
  const inbox = new DraftInbox({
    exists: id => id === 's-old',
    quickHold: () => touched ? { hold: true, draft: true, reason: 'human draft' } : { hold: false },
    deliver: async (id, text) => { h.typed.push([id, text]); return { typed: true, submitted: true, method: 'bracketed-paste' } },
  })
  let handle!: ReturnType<typeof inbox.submit>
  const queue = vi.spyOn(ptyManager, 'queueInput').mockImplementation((id, text, meta) => {
    expect(id).toBe('dead-old')
    h.liveIds['p-old'] = 's-old' // queueInput's synchronous archived wake
    return (handle = inbox.submit('s-old', text, meta))
  })
  try {
    const { restartResume } = await import('./index')
    const svc = restartResume({ now: () => NOW }); await svc.boot()
    expect(await svc.continue('p-old', 'auto')).toMatchObject({ status: 'parked' })
    expect(inbox.waiting('s-old')).toHaveLength(1)
    // The user sends their own prompt after the wake; only the new PTY observes it.
    h.turns['s-old'] = Date.now() + 1
    touched = false
    inbox.deliverNow('s-old')
    expect(await handle.delivery).toMatchObject({ withdrawn: true, typed: false, submitted: false })
    expect(h.typed).toEqual([])
    await vi.waitFor(() => expect(svc.list().some(p => p.paneId === 'p-old')).toBe(false))
    expect(h.logs.join('\n')).toContain('the agent moved on')
  } finally { queue.mockRestore(); await inbox.failAll('test over', 0) }
})

it.each(['claude', 'codex', 'unverifiable'] as const)('unconfirmed %s continue toast warns to check the pane before sending again', async kind => {
  h.receipt = false
  const paneId = kind === 'codex' ? 'p-cx' : 'p-a'
  h.paths = { [paneId]: h.paths[paneId] }
  h.prefs.autoContinueInterrupted = true
  const { BRIEF_DELIVERY } = await import('../agent-graph/brief-delivery')
  BRIEF_DELIVERY.confirmTimeoutMs = 5
  const receipts = await import('../agent-receipt')
  const target = kind === 'unverifiable' ? vi.spyOn(receipts, 'transcriptTargetForPane').mockReturnValue(null) : undefined
  try {
    const { restartResume } = await import('./index')
    const svc = restartResume({ now: () => NOW })
    await svc.boot()
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0].detail).toMatch(/may already have arrived; check the pane before sending another\./i)
    expect(h.toasts[0].detail).toContain('Workspace Health lists them with Continue')
    expect(h.typed).toHaveLength(1)
    expect(svc.list().some(p => p.paneId === paneId)).toBe(true)
  } finally { target?.mockRestore() }
})

it('nothing-typed refusals keep the Health pointer without suggesting a continue arrived', async () => {
  h.paths = { 'p-a': h.paths['p-a'] }
  h.blocked.add('s-a')
  h.prefs.autoContinueInterrupted = true
  const { restartResume } = await import('./index')
  const svc = restartResume({ now: () => NOW }); await svc.boot()
  expect(h.typed).toEqual([])
  expect(h.toasts).toHaveLength(1)
  expect(h.toasts[0].detail).toContain('waiting at a prompt only you can answer')
  expect(h.toasts[0].detail).not.toContain('may already have arrived')
  expect(h.toasts[0].detail).toContain('Workspace Health lists them with Continue')
  expect(svc.list().some(p => p.paneId === 'p-a')).toBe(true)
})

it('mixed refusals warn about the unconfirmed continue and retain the nothing-typed reason', async () => {
  h.paths = { 'p-a': h.paths['p-a'], 'p-cx': h.paths['p-cx'] }
  h.blocked.add('s-a')
  h.prefs.autoContinueInterrupted = true
  const receipts = await import('../agent-receipt')
  const target = vi.spyOn(receipts, 'transcriptTargetForPane').mockReturnValue(null)
  try {
    const { restartResume } = await import('./index')
    const svc = restartResume({ now: () => NOW }); await svc.boot()
    expect(h.typed.map(([id]) => id)).toEqual(['s-cx'])
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0].detail).toContain('Ada: waiting at a prompt only you can answer')
    expect(h.toasts[0].detail).toContain('Cody: continue not confirmed')
    expect(h.toasts[0].detail).toContain('Workspace Health lists them with Continue')
    expect(h.toasts[0].detail).toContain('An unconfirmed continue may already have arrived; check the pane before sending another.')
    expect(svc.list()).toHaveLength(2)
  } finally { target.mockRestore() }
}, 10_000)

it.each([
  ['AgentNotReadyError', 'the agent never became ready — input not delivered'],
  ['AgentExitedError', 'the agent exited — input not delivered'],
])('r2: %s preserves the definite non-delivery reason without an arrival warning', async (name, message) => {
  h.paths = { 'p-a': h.paths['p-a'] }
  h.prefs.autoContinueInterrupted = true
  const { ptyManager } = await import('../pty-manager')
  const queue = vi.spyOn(ptyManager, 'queueInput').mockImplementation(() => ({
    itemId: 'failed-readiness',
    decided: Promise.resolve({ parked: false, waiting: 0 }),
    delivery: Promise.reject(Object.assign(new Error(message), { name })),
  }))
  try {
    const { restartResume } = await import('./index')
    const svc = restartResume({ now: () => NOW }); await svc.boot()
    expect(queue).toHaveBeenCalledTimes(1)
    expect(h.typed).toEqual([])
    expect(svc.list().find(p => p.paneId === 'p-a')?.continue).toMatchObject({ status: 'refused', detail: message })
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0].detail).toContain(message)
    expect(h.toasts[0].detail).toContain('Workspace Health lists them with Continue')
    expect(h.toasts[0].detail).not.toContain('may already have arrived')
    expect(h.toasts[0].detail).not.toContain('continue not confirmed')
  } finally { queue.mockRestore() }
})

it('r2: unconfirmed bytes still queued in the terminal retain the arrival warning even with typed false', async () => {
  h.paths = { 'p-a': h.paths['p-a'] }
  h.prefs.autoContinueInterrupted = true
  const { ptyManager } = await import('../pty-manager')
  const queue = vi.spyOn(ptyManager, 'queueInput').mockImplementation(() => ({
    itemId: 'not-read',
    decided: Promise.resolve({ parked: false, waiting: 0 }),
    delivery: Promise.resolve({ typed: false, submitted: false, method: 'raw' }),
  }))
  try {
    const { restartResume } = await import('./index')
    const svc = restartResume({ now: () => NOW }); await svc.boot()
    expect(queue).toHaveBeenCalledTimes(1)
    expect(svc.list().find(p => p.paneId === 'p-a')?.continue).toMatchObject({ status: 'refused', detail: expect.stringMatching(/^continue not confirmed:/) })
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0].detail).toContain('may already have arrived')
  } finally { queue.mockRestore() }
})


it('252 persists the launch before a zero scan and only once, even when no service is constructed', async () => {
  const { readFileSync } = await import('fs')
  const { initializeRestartResumeLaunch } = await import('./index')
  initializeRestartResumeLaunch()
  initializeRestartResumeLaunch()
  h.paths = { 'p-a': h.paths['p-a'] }
  expect(JSON.parse(readFileSync(join(dir, 'restart-resume-launch.json'), 'utf8'))).toEqual({ version: 2, bootAt: BOOT, lastAliveAt: BOOT, activeTurns: [] })
  h.prefs.autoContinueInterrupted = true
  const { restartResume } = await import('./index')
  await restartResume({ now: () => NOW }).boot()
  expect(h.typed.some(([sid]) => sid === 's-a')).toBe(true) // retained PREVIOUS boundary, not this boot
})

it('252 missing initialization fails closed even for fresh tails', async () => {
  stopHeartbeat?.()
  vi.resetModules() // simulate a caller before the main startup hook
  h.prefs.autoContinueInterrupted = true
  const { restartResume } = await import('./index')
  await restartResume({ now: () => NOW }).boot()
  expect(h.typed).toEqual([])
})


it('252 a launch with no scan durably consumes old tails for the next process', async () => {
  // beforeEach performed the main startup hook, but no service/scan exists.
  // A later cold process may now read a pane missed altogether by that launch.
  stopHeartbeat?.()
  vi.resetModules()
  h.boot = BOOT + 60_000
  h.prefs.autoContinueInterrupted = true
  const { initializeRestartResumeLaunch, restartResume, stopRestartResume } = await import('./index')
  initializeRestartResumeLaunch({ now: () => h.boot + 10_000 })
  stopHeartbeat = stopRestartResume
  const svc = restartResume({ now: () => h.boot + 10_000 })
  await svc.boot()
  expect(h.typed).toEqual([])
  expect(svc.list().some(m => m.paneId === 'p-a')).toBe(true)
  expect(h.logs).toContain('[restart-resume] pane p-a: skipped: consumed')
  expect((await svc.continue('p-a', 'ui')).status).toBe('typed')
})


async function heartbeatFixture() {
  stopHeartbeat?.()
  vi.resetModules()
  vi.useFakeTimers()
  const path = join(dir, 'restart-resume-launch.json')
  writeFileSync(path, JSON.stringify({ version: 2, bootAt: BOOT - 60 * 60_000, lastAliveAt: BOOT - 1000, activeTurns: [], livePanes: ['p-a', 'p-keyed', 'p-cx', 'p-old', 'p-sched', 'p-unread'] }))
  let clock = BOOT
  const host = await import('./index')
  host.initializeRestartResumeLaunch({ now: () => clock })
  stopHeartbeat = host.stopRestartResume
  const read = () => JSON.parse(readFileSync(path, 'utf8'))
  const tick = async (at: number) => {
    clock = at
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(read().lastAliveAt).toBe(at))
  }
  return { host, path, read, tick, clock: (at: number) => { clock = at } }
}

it('r2 heartbeat records real running/tool evidence once per 30 seconds, and quit stamps synchronously', async () => {
  const f = await heartbeatFixture()
  const cut = BOOT + 1000
  writeFileSync(h.paths['p-a'], claudeCut.replaceAll(at(CUT), at(cut)).replaceAll(at(CUT - 60_000), at(BOOT)))
  h.graphHealth = [{ runId: 'r', finished: false, interrupted: false, nodes: [
    { nodeId: 'n', state: 'running', paneId: 'p-a', briefedAt: cut },
    { nodeId: 'old', state: 'running', paneId: 'p-keyed', briefedAt: BOOT - 1000 },
  ] }]
  f.clock(BOOT + 30 * 60_000)
  await vi.advanceTimersByTimeAsync(29_999)
  expect(f.read().lastAliveAt).toBe(BOOT)
  await vi.advanceTimersByTimeAsync(1)
  await vi.waitFor(() => expect(f.read().lastAliveAt).toBe(BOOT + 30 * 60_000))
  expect(f.read().activeTurns).toEqual([
    { kind: 'graph', paneId: 'p-a', conversationId: 'c-a', cutAt: cut, runId: 'r', nodeId: 'n' },
    { kind: 'tool', paneId: 'p-a', conversationId: 'c-a', cutAt: cut },
  ])
  f.clock(BOOT + 31 * 60_000)
  f.host.stampRestartResumeQuit()
  expect(f.read().lastAliveAt).toBe(BOOT + 31 * 60_000) // no await / file read at OS quit
  f.clock(BOOT + 32 * 60_000)
  f.host.stampRestartResumeQuit()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.read().lastAliveAt).toBe(BOOT + 31 * 60_000)
})

it('r2 real persisted P3 survives a 72-hour shutdown; a declined restore is never recaptured by heartbeat', async () => {
  const f = await heartbeatFixture()
  const cut = BOOT + 1000, lastAlive = BOOT + 31 * 60_000
  h.graphHealth = [{ runId: 'r', finished: false, interrupted: false, nodes: [{ nodeId: 'n', state: 'running', paneId: 'p-a', briefedAt: cut }] }]
  await f.tick(lastAlive)
  f.host.stopRestartResume()
  vi.resetModules()
  h.boot = lastAlive + 72 * 60 * 60_000
  const host = await import('./index')
  host.initializeRestartResumeLaunch({ now: () => h.boot + 10_000 })
  stopHeartbeat = host.stopRestartResume
  h.runs = [{ runId: 'r', graph: 'daily', scheduled: true, interrupted: true, finished: false }]
  h.needs = { r: [{ node: 'n', paneId: 'p-a', sessionId: 's-a', lastTurnAt: cut, reason: 'restart' }] }
  const svc = host.restartResume({ now: () => h.boot + 10_000 })
  const boot = svc.boot()
  await vi.advanceTimersByTimeAsync(10)
  await boot
  expect(h.resume).toHaveBeenCalledOnce()
  expect(h.resume).toHaveBeenCalledWith('r', expect.objectContaining({ nodes: ['n'] }))
  await svc.boot()
  expect(h.resume).toHaveBeenCalledOnce()
  // A restored/declined run's old running bit and old tool cannot be minted
  // into this launch's heartbeat. Only a new brief/resume/event may do that.
  await vi.advanceTimersByTimeAsync(30_000)
  await vi.waitFor(() => expect(f.read().lastAliveAt).toBe(h.boot + 10_000))
  expect(f.read().activeTurns).toEqual([])
})

it('r2 a failed heartbeat disables queued automatic input and leaves no reusable boundary', async () => {
  const f = await heartbeatFixture()
  mkdirSync(`${f.path}.${process.pid}.tmp`)
  f.clock(BOOT + 30_000)
  await vi.advanceTimersByTimeAsync(30_000)
  await vi.waitFor(() => expect(h.logs).toContain('launch generation could not be saved; automatic continue disabled'))
  h.prefs.autoContinueInterrupted = true
  const svc = f.host.restartResume({ now: () => NOW })
  await svc.boot()
  expect(h.typed).toEqual([])
  expect(() => readFileSync(f.path)).toThrow()
})


it('r2 a heartbeat finishing after quit cannot overwrite the final stamp or re-arm old work', async () => {
  const f = await heartbeatFixture()
  const tails = await import('../conversation-tail')
  let release!: (tail: { lines: string[]; omitted: boolean }) => void
  const read = vi.spyOn(tails, 'readConversationTail').mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  try {
    f.clock(BOOT + 30_000)
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    f.clock(BOOT + 31_000)
    f.host.stampRestartResumeQuit()
    const atQuit = readFileSync(f.path, 'utf8')
    release({ lines: claudeCut.replaceAll(at(CUT), at(BOOT + 1000)).split('\n'), omitted: false })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(readFileSync(f.path, 'utf8')).toBe(atQuit)
    expect(f.read().activeTurns).toEqual([])
  } finally { read.mockRestore() }
})


it('r2 widens a progress-only tail to preserve a genuinely in-flight long tool', async () => {
  const f = await heartbeatFixture()
  h.paths = { 'p-a': h.paths['p-a'] }
  writeFileSync(h.paths['p-a'], claudeCut.replaceAll(at(CUT), at(BOOT + 1000)) + JSON.stringify({ type: 'progress', data: 'x'.repeat(80_000) }) + '\n')
  await f.tick(BOOT + 20 * 60_000)
  expect(f.read().activeTurns).toEqual([{ kind: 'tool', paneId: 'p-a', conversationId: 'c-a', cutAt: BOOT + 1000 }])
})

it('r2 a failed snapshot cannot leave an old heartbeat looking like the final shutdown', async () => {
  const f = await heartbeatFixture()
  const runner = await import('../agent-graph/runner')
  const sample = vi.spyOn(runner, 'runHealthSnapshot').mockImplementationOnce(() => { throw new Error('unavailable') })
  try {
    f.clock(BOOT + 30_000)
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(h.logs).toContain('heartbeat evidence unavailable; automatic continue disabled'))
    expect(() => readFileSync(f.path)).toThrow()
  } finally { sample.mockRestore() }
})

it('538: quit excludes asleep panes and automatic continue cannot wake them after restart', async () => {
  const f = await heartbeatFixture()
  h.asleep.add('s-a')
  f.clock(BOOT + 1000)
  f.host.stampRestartResumeQuit()
  expect(f.read().livePanes).not.toContain('p-a')
  expect(f.read().livePanes).toContain('p-cx')
  f.host.stopRestartResume()
  vi.useRealTimers()
  vi.resetModules()
  h.boot = BOOT + 2000
  h.prefs.autoContinueInterrupted = true
  const host = await import('./index')
  host.initializeRestartResumeLaunch({ now: () => h.boot + 1000 })
  stopHeartbeat = host.stopRestartResume
  await host.restartResume({ now: () => h.boot + 1000 }).boot()
  expect(h.typed.some(([id]) => id === 's-a')).toBe(false)
})

it.each([{ livePanes: undefined }, { livePanes: [] as string[] }])('538 S1: legacy live evidence falls back only when livePanes is absent (%j)', async ({ livePanes }) => {
  stopHeartbeat?.()
  vi.resetModules()
  writeFileSync(join(dir, 'restart-resume-launch.json'), JSON.stringify({
    version: 2, bootAt: BOOT - 10 * 60_000, lastAliveAt: BOOT - 1000,
    workingPanes: ['p-a'],
    activeTurns: [{ kind: 'tool', paneId: 'p-cx', conversationId: 'x-cx', cutAt: CUT }],
    ...(livePanes === undefined ? {} : { livePanes }),
  }))
  const host = await import('./index')
  host.initializeRestartResumeLaunch({ now: () => NOW })
  stopHeartbeat = host.stopRestartResume
  const evidence = host.previousLaunchRestoreEvidence()!
  expect([...(evidence.live ?? [])].sort()).toEqual(livePanes === undefined ? ['p-a', 'p-cx'] : [])
  expect(evidence.live?.has('p-keyed')).toBe(false) // no prior-live evidence: stays asleep
})

it('669 (rule 7): the quit stamp lists the panes queued for a slot apart from the live ones, and the next launch reads them', async () => {
  const f = await heartbeatFixture()
  h.queued = new Set(['s-keyed'])
  f.clock(BOOT + 5 * 60_000)
  f.host.stampRestartResumeQuit()
  expect(f.read().queuedPanes).toEqual(['p-keyed'])
  expect(f.read().livePanes).not.toContain('p-keyed')
  stopHeartbeat?.()
  vi.resetModules()
  h.boot = BOOT + 10 * 60_000
  const next = await import('./index')
  next.initializeRestartResumeLaunch({ now: () => BOOT + 10 * 60_000 })
  stopHeartbeat = next.stopRestartResume
  expect(next.previousLaunchRestoreEvidence()?.queued).toEqual(new Set(['p-keyed']))
})

it('review: Antigravity slot waiters appear in the quit census', async () => {
  const f=await heartbeatFixture()
  h.queued=new Set(['s-keyed','s-agy'])
  f.clock(BOOT+1000); f.host.stampRestartResumeQuit()
  expect(f.read().queuedPanes).toEqual(expect.arrayContaining(['p-keyed','p-agy']))
})
it('review: second clean quit while a queued pane is awaiting its startup turn', async () => {
  const f=await heartbeatFixture()
  h.queued=new Set(['s-keyed']); f.clock(BOOT+1000); f.host.stampRestartResumeQuit()
  expect(f.read().queuedPanes).toContain('p-keyed')
  stopHeartbeat?.(); vi.resetModules(); h.boot=BOOT+2000
  h.queued.clear(); h.liveIds['s-keyed']='no-pty'
  const second=await import('./index')
  second.initializeRestartResumeLaunch({now:()=>BOOT+3000}); stopHeartbeat=second.stopRestartResume
  expect(second.previousLaunchRestoreEvidence()?.queued.has('p-keyed')).toBe(true)
  second.stampRestartResumeQuit(); stopHeartbeat?.(); vi.resetModules(); h.boot=BOOT+4000
  const third=await import('./index')
  third.initializeRestartResumeLaunch({now:()=>BOOT+5000}); stopHeartbeat=third.stopRestartResume
  expect(third.previousLaunchRestoreEvidence()?.queued.has('p-keyed')).toBe(true)
})
