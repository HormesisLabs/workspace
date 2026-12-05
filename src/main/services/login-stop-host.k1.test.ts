import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountProfile } from '../../shared/accounts'

/**
 * K1 (357; founder.356 hand check (k), tmp/next191/release355/hand-ui/356/REPORT.md): the "moved and is waiting" notice
 * appeared once with the right words, but no click on it opened the moved agent: its Home row offered only Dismiss. Main
 * names the pane in the notice's `source` (it is Workspace's notice about the agent, with no `agentNotice`), and Home took
 * a row's agent from `agentNotice.paneId` alone. These tests run main's own notice (733's harness) through the renderer's
 * record (the notification store) into Home's Work row and the notification center, and ask where each one opens.
 */
const PREV = 'acct_prevaaaa', DEF = 'acct_default_claude'
const m = vi.hoisted(() => ({
  profiles: [] as AccountProfile[],
  stops: {} as Record<string, { kind: 'usage' | 'model' | 'login'; at: number } | null>,
  queueInput: vi.fn((..._a: unknown[]) => ({ decided: Promise.resolve({ parked: true, reason: 'hook', waiting: 1 }) as Promise<{ parked: boolean; reason?: string; waiting: number }>, delivery: new Promise(() => {}) as Promise<{ typed: boolean; submitted: boolean }> })),
  leafAccount: {} as Record<string, string>,
  session: {} as Record<string, string>,
  movedAt: {} as Record<string, number>,
  toast: vi.fn((_t: Record<string, unknown>) => 'id' as string | null),
  resolve: vi.fn(),
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => null } }))
vi.mock('./agent-last-message', () => ({ readAgentLastMessage: vi.fn(async () => ({ found: false })) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: m.toast, resolveAttentionNotice: m.resolve }))
vi.mock('./toast-actions', () => ({ registerSenderCheckedToastActionPrefix: () => () => {} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => ({ tabId: 't', leaf: { id, sessionId: m.session[id] ?? `s-${id}`, claudeSessionId: 'c', paneKind: 'claude', accountProfileId: m.leafAccount[id] ?? DEF, archived: false, accountMovedAt: m.movedAt[id] ?? 0, userTitle: 'Iris P.' } }),
  getTabDomainId: (tabId: string) => (tabId === 't' ? 'proj-1' : null),
  revealPane: () => ({ ok: true }),
  listActiveAgentPanes: () => [],
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  capacityStopOf: (s: string) => m.stops[s] ?? null,
  inboxPending: () => 0,
  retryFounderInput: vi.fn(),
  queueInput: m.queueInput,
  inboxPendingItems: () => [],
  inboxOutcome: () => ({}),
  agentTurnSeenAt: () => undefined,
  printNotice: vi.fn(),
  getPid: (s: string) => s as unknown as number,
  getAccountConfigDir: () => undefined,
  agentDialog: () => null,
} }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({
  snapshot: () => ({ profiles: m.profiles.map((p) => ({ ...p })), defaultId: PREV }),
  get: (id: string) => m.profiles.find((p) => p.id === id) ?? null,
  noteLogin: (id: string, login: AccountProfile['login']) => { const p = m.profiles.find((x) => x.id === id); if (p) p.login = login },
}) }))
vi.mock('./accounts/account-groups-host', async () => {
  const { accountGroups, workingSiblingOf } = await import('./accounts/account-groups')
  const groups = () => accountGroups(m.profiles.map((p) => ({ ...p })), () => ({ state: 'signed-in' as const, fp: 'fp-k1', orgFp: null }))
  return { liveAccountGroups: groups, workingSiblingLive: (id: string) => workingSiblingOf(groups(), m.profiles, id) }
})
vi.mock('./accounts/switch-host', () => ({ moveAgentToAccount: vi.fn() }))
vi.mock('./accounts/switch', () => ({ switchRefusal: () => null }))
vi.mock('./accounts/resolve', () => ({ setWorkingSiblingFinder: () => {} }))
import { FEATURES } from '../../shared/feature-flags'
import { observeLoginStops, __resetLoginStops } from './login-stop-host'
import { signedInNow } from './accounts/login-health'
import type { HealthPane, HealthSnapshot } from './workspace-health/invariants'
import { createElement } from 'react'
// The renderer's own modules, by a path the main typecheck does not follow (as update-notifier.quiet.412.test.ts does).
const fromRenderer = <M>(path: string): Promise<M> => import(/* @vite-ignore */ `../../renderer/${path}`) as Promise<M>
type Row = { attentionKey?: string; group: string; owner?: { paneId?: string; title?: string }; projectId?: string; component?: { paneId: string } }
type Item = { paneId?: string; verb: string; text: string; clears?: Array<{ label: string }> }
type NC = { reset(): void; record(n: unknown): void; setExpanded(v: boolean): void; getState(): { pending: Array<{ attentionKey?: string }> } }
const r = async () => ({
  ...await fromRenderer<{ notificationCenter: NC }>('stores/notificationCenter'),
  ...await fromRenderer<{ useHome: { setState(s: object): void; getState(): { terminal?: { tabId: string; paneId: string } } } }>('lib/open-home'),
  ...await fromRenderer<{ workPromptsOf(s: unknown): unknown[]; workRows(a: object): { rows: Row[] } }>('views/home-work-model'),
  ...await fromRenderer<{ humanActions(a: object): Item[] }>('views/home/human-actions'),
  ...await fromRenderer<{ WorkNeedsYouRow: (p: { row: Row; now: number; selected: boolean; onSelect: (row: Row) => void; onOpen: (row: Row) => void }) => null }>('views/home/WorkNeedsYouRow'),
  ...await fromRenderer<{ openWorkPaneInMap(row: Row): Promise<void> }>('views/HomeWorkRail'),
  ...await fromRenderer<{ ToastContainer: (p: { currentTabId?: string }) => null }>('components/shared/ToastContainer'),
})

const T = Date.parse('2026-12-02T04:05:00Z')
const MIN = 60_000
type Tr = NonNullable<HealthPane['transcript']>
const pane = (id: string, transcript?: Tr): HealthPane => ({ paneId: id, sessionId: m.session[id] ?? `s-${id}`, tabId: 't', projectId: 'proj-1', group: null, title: id, kind: 'claude', state: 'idle', suspended: false, conversationId: 'c', spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 1, lastHumanInputAt: 0, blockedSince: null, stateSince: null, ...(transcript !== undefined ? { transcript: transcript && { conversationId: 'c', ...transcript } } : {}) })
const stopped = (at: number): Tr => ({ turnEnded: true, lastAt: at, mtime: at, loginStop: { reason: 'time-limit', at }, loginError: { reason: 'time-limit', at }, replyAt: at - 5 * MIN, loginOkAt: at - 5 * MIN })
const snap = (now: number, ps: HealthPane[]): HealthSnapshot => ({ now, bootAt: 0, panes: ps, runs: [], interactions: [], terminals: null, notifications: null })
const settle = () => new Promise((r) => setTimeout(r, 0))

/** 733's scenario: `a`'s 726 resume parked (no hook), then the founder's move to a working folder. One later pass raises the
 *  one notice. Returns main's payload exactly as `pushToast` received it. */
async function movedNotice(): Promise<Record<string, unknown>> {
  m.profiles[1].login = { dir: '/acct_prevaaaa', okAt: T - MIN }
  observeLoginStops(snap(T + MIN, [pane('a', stopped(T))]))
  const p = m.profiles.find((x) => x.id === DEF)!; p.login = signedInNow(p.configDir, T + 2 * MIN, p.login)
  observeLoginStops(snap(T + 3 * MIN, [pane('a', stopped(T))])); await settle()
  m.leafAccount['a'] = PREV; m.session['a'] = 's-a2'; m.movedAt['a'] = T + 4 * MIN
  // K1 r2: no hook of the stopped conversation in this harness (no `hookSessionOf`): the notice is the fallback, after
  // one pass's wait for the resumed Claude's SessionStart.
  for (const t of [5, 6]) { observeLoginStops(snap(T + t * MIN, [pane('a', stopped(T))])); await settle() }
  const sent = m.toast.mock.calls.map(([t]) => t).filter((t) => t.attentionKey === 'login-moved:a')
  expect(sent).toHaveLength(1)
  return sent[0]
}
/** What main's window send adds to it (toast.ts `full`: an id, its time; the policy's admission for a capacity stop). */
const wire = (p: Record<string, unknown>) => ({ ...p, id: 'toast-k1', createdAt: T + 5 * MIN, attention: { admission: 'human:capacity-stop', rule: 'human:capacity-stop', why: 'a stopped agent' } })
/** The renderer's record of it, field for field as ToastContainer's `notificationCenter.record` takes a sticky notice. */
const recorded = (w: ReturnType<typeof wire>) => ({ ...w, pending: true })
const AGENTS = [{ paneId: 'a', sessionId: 's-a2', displayName: 'Iris P.', title: 'Iris P.', state: 'idle', projectId: 'proj-1' }] as never
const TABS = { t: { id: 't', domainId: 'proj-1', cwd: '/x', title: 'Iris P.', tree: { kind: 'leaf', id: 'a', sessionId: 's-a2', paneKind: 'claude' }, activePaneId: 'a' } }

const flags = FEATURES as { loginAutoResume: boolean }
beforeEach(async () => {
  expect(flags.loginAutoResume).toBe(true)
  __resetLoginStops()
  m.profiles = [
    { id: DEF, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 },
    { id: PREV, label: 'Work account', provider: 'claude', configDir: '/acct_prevaaaa', createdAt: 1 },
  ]
  m.stops = {}; m.leafAccount = {}; m.session = {}; m.movedAt = {}
  m.toast.mockClear(); m.resolve.mockClear()
  const { notificationCenter, useHome } = await r()
  notificationCenter.reset()
  useHome.setState({ open: true, terminal: undefined })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn(() => () => {}),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: false } })) },
    toastAction: vi.fn(async () => {}),
    tabs: { snapshot: vi.fn(async () => ({ tabs: TABS })), setActivePane: vi.fn(async () => {}), setActiveTab: vi.fn(async () => {}) },
  }
})
afterEach(async () => { cleanup(); (await r()).notificationCenter.reset() })

it('Home: its Needs-you row is the moved agent\'s, and the row\'s action opens that agent', async () => {
  const { notificationCenter, useHome, workPromptsOf, workRows, humanActions, WorkNeedsYouRow, openWorkPaneInMap } = await r()
  const w = wire(await movedNotice())
  act(() => notificationCenter.record(recorded(w)))
  const { rows } = workRows({ runs: [], agents: AGENTS, receipts: [], panes: new Map([['a', 'live']]), prompts: workPromptsOf(notificationCenter.getState()), now: T + 6 * MIN })
  const row = rows.find((x) => x.attentionKey === 'login-moved:a') as Row
  expect(row).toMatchObject({ group: 'Needs you', owner: { paneId: 'a', title: 'Iris P.' }, projectId: 'proj-1' })
  // Its own words name the agent: never "Iris P. asks: Iris P. moved …". It keeps main's Dismiss beside the pane's action.
  const [item] = humanActions({ rows: [row], agents: AGENTS })
  expect(item).toMatchObject({ paneId: 'a', verb: 'Open agent', about: true })
  expect(item.text).toMatch(/^Iris P\. moved to Work account and is waiting: say carry on\./)
  expect(item.clears?.map((c) => c.label)).toEqual(['Dismiss'])
  // On screen: the row's primary action opens it, the way Home's default Open does (the agent in Home's dock).
  const onOpen = vi.fn((x: Row) => openWorkPaneInMap(x))
  render(createElement(WorkNeedsYouRow, { row, now: T + 6 * MIN, selected: false, onSelect: vi.fn(), onOpen }))
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy()
  // One Open, never two that do the same (PM, card v1).
  expect(screen.getAllByRole('button', { name: /^Open/ }).map((b) => b.textContent)).toEqual(['Open'])
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })) })
  expect(onOpen).toHaveBeenCalledTimes(1)
  await act(async () => { await onOpen.mock.results[0].value })
  expect(useHome.getState().terminal).toMatchObject({ tabId: 't', paneId: 'a' })
})

it('notification center: its card opens the moved agent in its project, and looking at that tab does not swallow it', async () => {
  const { notificationCenter, ToastContainer } = await r()
  const w = wire(await movedNotice())
  let deliver: (p: unknown) => void = () => {}
  ;(window as unknown as { workspace: { onToast: unknown } }).workspace.onToast = vi.fn((cb: (p: unknown) => void) => { deliver = cb; return () => {} })
  // The founder is on the moved agent's tab, window focused, when the notice arrives.
  const { rerender } = render(createElement(ToastContainer, { currentTabId: 't' }))
  act(() => { window.dispatchEvent(new Event('focus')) })
  await act(async () => { await settle(); deliver({ ...w }); await settle() })
  // It is an ask about that pane: recorded for Needs you, not dropped as "already on screen" nor resolved by the tab.
  expect(notificationCenter.getState().pending.map((n) => n.attentionKey)).toEqual(['login-moved:a'])
  // Elsewhere, the card in the center takes him to that pane, in its project.
  rerender(createElement(ToastContainer, { currentTabId: 'other' }))
  act(() => notificationCenter.setExpanded(true))
  const navigate = vi.fn()
  window.addEventListener('workspace-navigate', navigate)
  act(() => { fireEvent.click(screen.getByText('Iris P. moved to Work account and is waiting: say carry on')) })
  window.removeEventListener('workspace-navigate', navigate)
  expect(navigate).toHaveBeenCalledTimes(1)
  expect((navigate.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tabId: 't', paneId: 'a', domainId: 'proj-1', origin: 'notification' })
})
