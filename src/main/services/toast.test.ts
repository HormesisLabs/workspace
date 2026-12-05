// Transport contracts: admission and channel policy have separate integration probes in lane 460.
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (p: unknown) => ({ payload: p }) }) }))
import { describe, it, expect, vi, beforeEach } from 'vitest'
const routeLog = vi.hoisted(() => vi.fn())
vi.mock('./logger', () => ({ getLogger: () => ({ info: routeLog, warn: vi.fn() }) }))

/**
 * Tests for the toast service — specifically the native notification
 * click-through that should send WINDOW_REQUEST_NAVIGATE to the renderer.
 */

// Mock electron before importing the module under test
const mockSend = vi.fn()
const mockShow = vi.fn()
const mockFocus = vi.fn()
const mockRestore = vi.fn()
let notificationClickHandler: (() => void) | null = null
/** Options the last native Notification was constructed with. */
let nativeOpts: Record<string, unknown> | null = null

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      {
        isFocused: () => false,
        isMinimized: () => false,
        isDestroyed: () => false,
        show: mockShow,
        focus: mockFocus,
        restore: mockRestore,
        webContents: { send: mockSend },
      },
    ],
  },
  Notification: class MockNotification {
    static isSupported() {
      return true
    }
    constructor(opts: Record<string, unknown>) {
      nativeOpts = opts
    }
    on(event: string, handler: () => void) {
      if (event === 'click') notificationClickHandler = handler
    }
    show() {}
  },
  app: {
    focus: vi.fn(),
    getName: () => 'Hormesis Workspace',
  },
}))

const policyPrefs = { nativeEnabled: true, muteAll: false, minSeverity: 'info', agentModes: {} as Record<string, string>, agentRelationships: {} as Record<string, string> }
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [
  { runId: 'orphaned-launch', launchedBy: { sessionId: 'gone-lead' }, nodes: { child: { sessionId: 'orphan-child', paneId: 'orphan-pane' } } },
  { runId: 'lead-run', nodes: { lead: { sessionId: 'lead-session' } } },
  { runId: 'child-run', parentRunId: 'lead-run', parentNodeId: 'lead', nodes: { child: { sessionId: 'child-session', paneId: 'child-pane' } } },
] }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => policyPrefs,
}))

// Tab + project branding lookups. Only 'tab-known' / 'proj-known' resolve, so
// the click-through tests below (which use unknown ids) see an unmodified
// source, while the branding tests get the enriched one.
vi.mock('./tab-store', () => ({
  tabStore: {
    findPaneBySessionId: (sessionId: string) => sessionId === 'lead-session' ? { tabId: 'lead-tab', leaf: { id: 'lead-pane' } } : null,
    getTabDisplayName: (tabId: string) =>
      tabId === 'tab-known' ? 'agent-3' : undefined,
  },
}))

const PROJECT_ROW = {
  name: 'BirdBite',
  icon: '📦',
  iconDataUrl: 'data:image/png;base64,AAAA',
}

vi.mock('./database', () => ({
  domains: { id: 'id', name: 'name', icon: 'icon', iconDataUrl: 'iconDataUrl' },
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: (cond: { id: string }) => ({
          get: () => (cond.id === 'proj-known' ? PROJECT_ROW : undefined),
        }),
      }),
    }),
  }),
}))

vi.mock('drizzle-orm', () => ({ eq: (_col: unknown, id: string) => ({ id }) }))

// Dynamic import after mocks are set up
const { pushToast, notificationStats } = await import('./toast')

beforeEach(() => {
  vi.clearAllMocks()
  notificationClickHandler = null
  nativeOpts = null
  policyPrefs.muteAll = false
  policyPrefs.agentModes = {}
  policyPrefs.agentRelationships = {}
})

describe('pushToast', () => {
  it('sends toast to renderer via TOAST_PUSH', () => {
    pushToast({ severity: 'info', title: 'Test toast' })
    expect(mockSend).toHaveBeenCalledWith(
      'toast:push',
      expect.objectContaining({ title: 'Test toast', severity: 'info' }),
    )
  })

  // Regression: these lookups lived behind `require('./tab-store')` /
  // `require('./database')`, which cannot resolve in the bundled main process
  // (electron-vite emits a single dist/main/index.js with no sibling modules).
  // The MODULE_NOT_FOUND landed in a silent catch, so every agent-raised
  // `workspace.toast` — whose source carries only { tabId, domainId } — reached
  // the renderer with no project name or icon and rendered with no chip.
  describe('source branding', () => {
    it('resolves project name + icon from domainId', () => {
      pushToast({
        severity: 'info',
        title: 'Build finished',
        source: { tabId: 'tab-known', domainId: 'proj-known' },
      })
      expect(mockSend).toHaveBeenCalledWith(
        'toast:push',
        expect.objectContaining({
          source: expect.objectContaining({
            domainId: 'proj-known',
            domainName: 'BirdBite',
            projectIcon: '📦',
            projectIconDataUrl: 'data:image/png;base64,AAAA',
          }),
        }),
      )
    })

    it('resolves the tab display name from tabId', () => {
      pushToast({
        severity: 'info',
        title: 'Build finished',
        source: { tabId: 'tab-known' },
      })
      expect(mockSend).toHaveBeenCalledWith(
        'toast:push',
        expect.objectContaining({
          source: expect.objectContaining({ tabName: 'agent-3' }),
        }),
      )
    })

    it('leaves a caller-supplied name/icon untouched', () => {
      pushToast({
        severity: 'info',
        title: 'Build finished',
        source: {
          tabId: 'tab-known',
          domainId: 'proj-known',
          tabName: 'my tab',
          domainName: 'Explicit',
          projectIcon: '🚀',
        },
      })
      expect(mockSend).toHaveBeenCalledWith(
        'toast:push',
        expect.objectContaining({
          source: expect.objectContaining({
            tabName: 'my tab',
            domainName: 'Explicit',
            projectIcon: '🚀',
          }),
        }),
      )
    })

    it('leaves the source alone when the project is unknown', () => {
      pushToast({
        severity: 'info',
        title: 'Build finished',
        source: { domainId: 'proj-missing' },
      })
      expect(mockSend).toHaveBeenCalledWith(
        'toast:push',
        expect.objectContaining({ source: { domainId: 'proj-missing' } }),
      )
    })
  })

  describe('native notification click-through', () => {
    it('sends WINDOW_REQUEST_NAVIGATE when native notification is clicked with source', () => {
      const source = { domainId: 'proj-1', tabId: 'tab-1' }
      // Severity warn + ttlMs 0 (sticky) to pass native filter with unfocused window
      pushToast({ severity: 'warn', title: 'Claude needs you', ttlMs: 0, source })

      expect(notificationClickHandler).not.toBeNull()
      notificationClickHandler!()

      expect(mockFocus).toHaveBeenCalled()
      expect(mockSend).toHaveBeenCalledWith('window:request-navigate', source)
    })

    it('does not send navigate when source is missing', () => {
      pushToast({ severity: 'warn', title: 'No source toast', ttlMs: 0 })

      if (notificationClickHandler) {
        notificationClickHandler()
      }

      // Should not have sent a navigate event (only TOAST_PUSH)
      const navigateCalls = mockSend.mock.calls.filter(
        (c) => c[0] === 'window:request-navigate',
      )
      expect(navigateCalls).toHaveLength(0)
    })

    it('sends navigate with domainId only when tabId is missing', () => {
      const source = { domainId: 'proj-2' }
      pushToast({ severity: 'warn', title: 'Project-level toast', ttlMs: 0, source })

      expect(notificationClickHandler).not.toBeNull()
      notificationClickHandler!()

      expect(mockSend).toHaveBeenCalledWith('window:request-navigate', source)
    })
  })
})

/**
 * TASK O. macOS clips a banner body to ~2 lines whatever we pass, so the raw
 * detail got hard-cut mid-word with the point off the end. We can't make the OS
 * show more; we choose what lands in those lines.
 */
describe('native notification text', () => {
  const LONG =
    'Restore failed for three panes because the recorded conversation ids no longer exist on disk. They were started with --continue instead, so their history is only in the journal.'

  it('sends a summarised body to the OS but the FULL detail to the app', () => {
    pushToast({ severity: 'warn', title: 'Restore failed', ttlMs: 0, detail: LONG })

    // In-app card: everything.
    const pushed = mockSend.mock.calls.find((c) => c[0] === 'toast:push')?.[1] as {
      detail: string
    }
    expect(pushed.detail).toBe(LONG)

    // OS banner: short, and not a mid-word hard cut.
    const body = nativeOpts?.body as string
    expect(body.length).toBeLessThan(LONG.length)
    expect(body.length).toBeLessThanOrEqual(115)
    // Trimmed at a boundary: what we kept is a prefix of the original ending
    // where a sentence or word ends, not part-way through a word.
    const kept = body.replace(/…$/, '')
    expect(LONG.startsWith(kept)).toBe(true)
    expect([' ', undefined]).toContain(LONG[kept.length])
  })

  it('puts the project in the TITLE, which no platform clips away', () => {
    pushToast({
      severity: 'warn',
      title: 'Claude needs you',
      ttlMs: 0,
      source: { domainId: 'd1', domainName: 'BirdBite', tabName: 'landing CRO' },
    })
    // subtitle is macOS-only in Electron, so the project cannot live only there.
    expect(nativeOpts?.title).toContain('BirdBite')
    expect(nativeOpts?.title).toContain('Claude needs you')
    expect(nativeOpts?.subtitle).toBe('landing CRO')
  })

  it('leaves a short detail alone', () => {
    pushToast({ severity: 'warn', title: 'Done', ttlMs: 0, detail: 'Build passed.' })
    expect(nativeOpts?.body).toBe('Build passed.')
    // Same shape as every other notification: source · event. An app-level
    // notice falls back to the app name rather than going bare, so a stack in
    // Notification Center reads as a set instead of ad-hoc strings.
    expect(nativeOpts?.title).toBe('Hormesis Workspace · Done')
  })
})


describe('delegated notification transport', () => {
  it('sends quiet history without a native sound/banner and preserves origin', () => {
    pushToast({ title: 'Done', severity: 'info', source: { tabId: 'child-tab' }, agentNotice: { sessionId: 'child-session', kind: 'routine' } })
    expect(mockSend).toHaveBeenCalledWith('toast:push', expect.objectContaining({ quiet: true, coordinatorSessionId: 'lead-session', source: { tabId: 'child-tab' } }))
    expect(nativeOpts).toBeNull()
  })
  it('follow subscribes to actionable requests but never overrides global mute', () => {
    policyPrefs.agentModes = { 'pane:child-pane': 'follow' }
    const payload = { title: 'Question', severity: 'warn' as const, agentNotice: { sessionId: 'child-session', kind: 'question' as const, needsYou: { ask: 'question' as const } } }
    pushToast(payload)
    expect(nativeOpts).not.toBeNull()
    mockSend.mockClear()
    policyPrefs.muteAll = true
    pushToast(payload)
    expect(mockSend).not.toHaveBeenCalled()
  })
  it('keeps generic authored notifications and unrelated system errors visible', () => {
    for (const severity of ['info', 'error'] as const) pushToast({ title: 'Done', severity, source: { tabId: 'child-tab' } })
    expect(mockSend.mock.calls.every(([, payload]) => !payload.quiet)).toBe(true)
    expect(nativeOpts).not.toBeNull()
  })
  it('does not treat matching incident IDs as proven forwarding', () => {
    pushToast({ title: 'Approval', severity: 'warn', agentNotice: { sessionId: 'child-session', kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'Approval prompt' }, incidentId: 'transport-approval' } })
    pushToast({ title: 'Worker approval', severity: 'warn', agentNotice: { sessionId: 'lead-session', kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'Approval prompt' }, incidentId: 'transport-approval' } })
    expect(mockSend.mock.calls[0][1].quiet).toBe(false)
    expect(mockSend.mock.calls[1][1].quiet).toBe(false)
  })
})


it('routes a current graph worker question to its live lead', () => {
  pushToast({ title: 'Graph needs you', severity: 'error', agentNotice: { runId: 'child-run', kind: 'question', needsYou: { ask: 'question' as const } } })
  expect(mockSend).toHaveBeenCalledWith('toast:push', expect.objectContaining({ title: 'Waiting for lead', quiet: true, waitingFor: 'lead', intendedResponder: { kind: 'lead', sessionId: 'lead-session' } }))
  expect(nativeOpts).toBeNull()
})
it('keeps orphan blockers visible without claiming the human is their responder', () => {
  pushToast({ title: 'Needs you', severity: 'error', agentNotice: { runId: 'missing', kind: 'failure' } })
  expect(mockSend).toHaveBeenCalledWith('toast:push', expect.objectContaining({ title: 'Unresolved request · responder unknown', quiet: false, waitingFor: 'unknown' }))
  expect(nativeOpts).not.toBeNull()
})
it('does not let waiting-lead dedup suppress a later human escalation of the same incident', () => {
  const agentNotice = { runId: 'child-run', kind: 'question' as const, incidentId: 'promotion', needsYou: { ask: 'question' as const } }
  pushToast({ title: 'Question', severity: 'warn', agentNotice })
  pushToast({ title: 'Needs you', severity: 'warn', agentNotice: { ...agentNotice, humanRequest: { basis: 'explicit-escalation', reason: 'Lead cannot resolve this' } } })
  expect(mockSend.mock.calls[0][1].quiet).toBe(true)
  expect(mockSend.mock.calls[1][1].quiet).toBe(false)
  expect(nativeOpts).not.toBeNull()
})
it('keeps repeated top-level stop/retry bursts silent including followed agent completions', () => {
  policyPrefs.agentModes = { 'run:lead-run': 'follow', 'pane:child-pane': 'follow' }
  for (let i = 0; i < 10; i++) for (const title of ['Scheduling stopped', 'Retry', 'Recovery']) {
    pushToast({ title, severity: 'info', agentNotice: { runId: 'lead-run', scope: 'graph', kind: 'routine' } })
  }
  expect(mockSend.mock.calls).toHaveLength(30)
  expect(mockSend.mock.calls.every(([, payload]) => payload.quiet)).toBe(true)
  expect(nativeOpts).toBeNull()
  pushToast({ title: 'Agent done', severity: 'info', agentNotice: { sessionId: 'child-session', kind: 'routine' } })
  expect(mockSend.mock.calls[30][1].quiet).toBe(true)
  expect(nativeOpts).toBeNull()
})


it('distinguishes a persistent direct-user relationship from follow and coordinator rank', () => {
  const agentNotice = { sessionId: 'child-session', kind: 'question' as const, needsYou: { ask: 'question' as const } }
  pushToast({ title: 'Question', severity: 'warn', agentNotice })
  expect(mockSend.mock.calls[0][1].intendedResponder.kind).toBe('lead')
  expect(nativeOpts).toBeNull()
  policyPrefs.agentRelationships = { 'pane:child-pane': 'user' }
  pushToast({ title: 'Question', severity: 'warn', agentNotice })
  expect(mockSend.mock.calls[1][1].intendedResponder).toMatchObject({ kind: 'human', basis: 'direct-user' })
  expect(nativeOpts).not.toBeNull()
})


// 341: these fixtures model a declared request (a notice with no producer stamp is never an ask); routing is unchanged.
describe.each(['Claude', 'Codex'])('%s actual toast regression', agent => {
  it.each(['question', 'permission', 'failure'] as const)('delivers direct %s to renderer and native with unknown recipient intact', kind => {
    pushToast({ title: `${agent} request`, severity: 'warn', ttlMs: 0, source: { tabId: `direct-${agent}-${kind}` }, agentNotice: { sessionId: `direct-${agent}-${kind}`, kind, ...(kind === 'failure' ? {} : { needsYou: { ask: kind } }) } })
    expect(mockSend).toHaveBeenCalledWith('toast:push', expect.objectContaining({ quiet: false, intendedResponder: { kind: 'unknown' }, source: { tabId: `direct-${agent}-${kind}` } }))
    expect(nativeOpts).not.toBeNull()
  })
})
it('delivers a user-launched root graph failure without fabricating a human recipient', () => {
  pushToast({ title: 'Graph failed', severity: 'error', ttlMs: 0, agentNotice: { scope: 'graph', runId: 'lead-run', kind: 'failure' } })
  expect(mockSend).toHaveBeenCalledWith('toast:push', expect.objectContaining({ quiet: false, intendedResponder: { kind: 'unknown' } }))
  expect(nativeOpts).not.toBeNull()
})
it('follow delivers a live graph question while retaining lead responder', () => {
  policyPrefs.agentModes = { 'pane:child-pane': 'follow' }
  pushToast({ title: 'Followed question', severity: 'warn', ttlMs: 0, agentNotice: { sessionId: 'child-session', kind: 'question', incidentId: 'follow-actionable', needsYou: { ask: 'question' as const } } })
  // 282: a followed (founder-visible) notice names its agent, by its session when the pane carries no name.
  expect(mockSend).toHaveBeenCalledWith('toast:push', expect.objectContaining({ quiet: false, waitingFor: 'lead', title: expect.stringMatching(/^Session child-se/), intendedResponder: { kind: 'lead', sessionId: 'lead-session' } }))
  expect(nativeOpts).not.toBeNull()
})


it('a quiet observation cannot consume the alert slot when the user explicitly follows', () => {
  const notice = { title: 'Follow now', severity: 'warn' as const, agentNotice: { sessionId: 'child-session', kind: 'question' as const, incidentId: 'follow-promotion', needsYou: { ask: 'question' as const } } }
  // 297: a session's superseded question is retired by a resolution echo (`resolvedAttentionKey`); count toasts only.
  const toasts = () => mockSend.mock.calls.map(c => c[1]).filter(p => !p.resolvedAttentionKey)
  pushToast(notice)
  expect(toasts()[0].quiet).toBe(true)
  policyPrefs.agentModes = { 'pane:child-pane': 'follow' }
  pushToast(notice)
  expect(toasts()[1].quiet).toBe(false)
  expect(nativeOpts).not.toBeNull()
  pushToast(notice)
  expect(toasts()[2].quiet).toBe(true)
})


it('fails open for critical requests whose recorded launcher no longer has a pane', () => {
  pushToast({ title: 'Orphan permission', severity: 'warn', ttlMs: 0, agentNotice: { sessionId: 'orphan-child', kind: 'permission', needsYou: { ask: 'permission' as const } } })
  expect(mockSend).toHaveBeenCalledWith('toast:push', expect.objectContaining({ quiet: false, intendedResponder: { kind: 'unknown' } }))
  expect(nativeOpts).not.toBeNull()
  pushToast({ title: 'Orphan routine', severity: 'info', agentNotice: { sessionId: 'orphan-child', kind: 'routine' } })
  expect(mockSend.mock.calls[1][1].quiet).toBe(true)
})


describe('release132 replay and repeated prompt regression', () => {
  it('retains a 28-pane restored-state burst without native alerts, even with Follow', () => {
    for (let i = 0; i < 28; i++) {
      const paneId = `restored-${i}`
      policyPrefs.agentModes[`pane:${paneId}`] = 'follow'
      pushToast({ title: 'Native permission', severity: 'warn', agentNotice: {
        paneId, sessionId: `pty-${i}`, kind: 'permission', incidentId: `call-${i}`,
        delivery: 'snapshot', sourceEvent: 'state-snapshot',
        humanRequest: { basis: 'native-permission', reason: 'Native prompt' },
      } })
    }
    expect(mockSend.mock.calls).toHaveLength(28)
    expect(mockSend.mock.calls.every(([, p]) => p.quiet)).toBe(true)
    expect(nativeOpts).toBeNull()
    // A snapshot cannot consume the first actual event's notification slot.
    pushToast({ title: 'Native permission', severity: 'warn', agentNotice: {
      paneId: 'restored-0', sessionId: 'pty-0', kind: 'permission', incidentId: 'call-0',
      humanRequest: { basis: 'native-permission', reason: 'Native prompt' },
    } })
    expect(mockSend.mock.calls[28][1].quiet).toBe(false)
  })
  it.each(['permission', 'question'] as const)('deduplicates an identified %s beyond 20 seconds without merging origins or prompts', kind => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    const emit = (paneId: string, incidentId: string) => pushToast({ title: 'Unresolved prompt', severity: 'warn', agentNotice: { paneId, sessionId: paneId, kind, incidentId, needsYou: { ask: kind } } })
    try {
      emit(`repeat-${kind}`, 'prompt-a')
      now.mockReturnValue(160000)
      for (let i = 0; i < 28; i++) emit(`repeat-${kind}`, 'prompt-a')
      expect(mockSend.mock.calls.slice(1).every(([, p]) => p.quiet)).toBe(true)
      emit(`repeat-${kind}`, 'prompt-b')
      emit(`other-${kind}`, 'prompt-a')
      expect(mockSend.mock.calls.slice(-2).every(([, p]) => !p.quiet)).toBe(true)
    } finally { now.mockRestore() }
  })
  it('defaults unknown routine events to retained quiet history, preserving generic user notes', () => {
    pushToast({ title: 'Unknown worker completed', severity: 'info', agentNotice: { kind: 'routine', paneId: 'unknown-routine' } })
    expect(mockSend.mock.calls[0][1].quiet).toBe(true)
    expect(nativeOpts).toBeNull()
    pushToast({ title: 'User-authored note', severity: 'info' })
    expect(mockSend.mock.calls[1][1].quiet).not.toBe(true)
    expect(nativeOpts).not.toBeNull()
  })
})

it('logs a bounded title, exact resolved pane, source event and opaque dedupe key', () => {
  pushToast({ title: 'Diagnose this request', detail: 'Private prompt body', severity: 'warn', agentNotice: {
    sessionId: 'lead-session', kind: 'permission', incidentId: 'log-call', sourceEvent: 'codex-hook:PermissionRequest',
  } })
  expect(routeLog).toHaveBeenCalledWith('agent-notification-route', expect.objectContaining({
    originalTitle: 'Diagnose this request', paneId: 'lead-pane', sessionId: 'lead-session', sourceEvent: 'codex-hook:PermissionRequest',
    dedupeKey: expect.stringMatching(/^[a-f0-9]{64}$/), processId: process.pid, runtime: 'test',
  }))
  expect(JSON.stringify(routeLog.mock.calls)).not.toContain('Private prompt body')
})

describe('notification stats for Workspace Health', () => {
  it('counts alerts and agent alerts with no known responder, never quiet or muted toasts', () => {
    const before = notificationStats(60 * 60_000)
    pushToast({ severity: 'warn', title: 'Build failed' })
    pushToast({ severity: 'info', title: 'quiet', quiet: true })
    pushToast({ severity: 'warn', title: 'Needs you', agentNotice: { scope: 'agent', kind: 'permission', sessionId: 'orphan-child', incidentId: `health-${Date.now()}`, needsYou: { ask: 'permission' as const } } })
    policyPrefs.muteAll = true
    pushToast({ severity: 'error', title: 'muted' })
    policyPrefs.muteAll = false
    const after = notificationStats(60 * 60_000)
    expect(after.alerts - before.alerts).toBe(2)
    expect(after.agentAlerts - before.agentAlerts).toBe(1)
    expect(after.unknownRecipient - before.unknownRecipient).toBe(1)
    expect(after.windowMs).toBeGreaterThanOrEqual(10 * 60_000)
    expect(notificationStats(60 * 60_000, Date.now() + 2 * 60 * 60_000).alerts).toBe(0)
  })
})

// 193: the founder saw a dropped account move as "<Agent> asks: The move to
// Default Claude…" with "Open to answer". Through the REAL pipeline: the old
// payload (an agentNotice from the moved pane, explicit-escalation) is routed as
// that agent's human-bound ask; the notice Workspace sends now is plain status.
describe('a dropped account move is Workspace status, never an agent ask', () => {
  const n = { kind: 'dropped' as const, pane: { paneId: 'p9', sessionId: 'child-session', title: 'Worker', accountProfileId: 'acct_a', dormant: false, tabId: 'child-tab' }, toId: 'acct_b', toLabel: 'Default Claude', reason: 'its conversation could not be found on disk' }
  it('the old shape (a human-bound request owned by the agent before 341) is no longer an ask at all', () => {
    pushToast({ severity: 'warn', title: 'Worker couldn\'t move', ttlMs: 0, agentNotice: { kind: 'failure', incidentId: 'move-dropped:p9:acct_b', paneId: 'p9', sessionId: 'child-session', humanRequest: { basis: 'explicit-escalation', reason: 'Worker could not move' } } })
    // 341: an undeclared escalation that reads as no ask ("Worker could not move") is a status line now, so even the
    // old shape no longer reaches the founder as that agent's ask.
    expect(mockSend.mock.calls.at(-1)![1]).toMatchObject({ quiet: true })
    expect(mockSend.mock.calls.at(-1)![1].intendedResponder?.kind).not.toBe('human')
  })
  it('what the host sends now carries no agent, no responder, and clears by its key on Retry', async () => {
    const { droppedMoveToast } = await import('./accounts/move-notices')
    const { resolveMoveDroppedNotice } = await import('./toast')
    pushToast(droppedMoveToast(n))
    const sent = mockSend.mock.calls.at(-1)![1]
    expect(sent).toMatchObject({ severity: 'warn', ttlMs: 0, attentionKey: 'move-dropped:p9:acct_b', actions: [expect.objectContaining({ label: 'Retry when idle' })] })
    expect(sent.agentNotice).toBeUndefined()
    expect(sent.intendedResponder).toBeUndefined()
    resolveMoveDroppedNotice('p9', 'acct_b')
    expect(mockSend.mock.calls.at(-1)![1]).toMatchObject({ resolvedAttentionKey: 'move-dropped:p9:acct_b' })
  })
})
