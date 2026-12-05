import { trackTempDir } from '../../test-support/temp-dirs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DraftInbox, type InboxDeliveryResult } from '../draft-inbox'

// 236: the live wiring of hand-off-then-compact. The note request is typed like /compact (never parked, never hook
// text), the note path is the rotation's, its mtime is read from disk, and a rotation's record carries the A/B arm.
const ports = vi.hoisted(() => ({ queue: vi.fn(), record: vi.fn(), archiveEvent: vi.fn(), owner: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-236-unused' } }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { queueInput: ports.queue, create: () => 'new-session', kill: vi.fn() } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: (...args: unknown[]) => ports.owner(...args) ?? ({ leaf: { agentIdentity: { name: 'Norah Z.', role: 'Accounts', source: 'automatic' } } }), archiveLeaf: () => ({ ok: true }), addTab: () => ({ id: 'new-tab', activePaneId: 'successor' }), setAgentIdentity: vi.fn(), setTabGroup: vi.fn(), markRotated: vi.fn() } }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: vi.fn() }))
vi.mock('../lanes/host', () => ({ lanes: () => ({ rebindParty: () => [] }), setCapacityHoldResolver: vi.fn() }))
vi.mock('../perma-agents/host', () => ({ permaBindingOf: () => null }))
vi.mock('../accounts/capacity-host', () => ({ capacityForProfile: vi.fn() }))
vi.mock('../accounts/account-facts', () => ({ accountFacts: vi.fn() }))
vi.mock('../retire-host', () => ({ buildRecord: async () => ({ reason: 'context cap', transcriptPath: '/t/c1.jsonl' }), liveRetireDeps: { record: {} }, writeRecord: (r: unknown) => { ports.record(r); return '/r/rec.json' } }))
vi.mock('../pane-archive-host', () => ({ logArchiveEvent: ports.archiveEvent }))
vi.mock('../judge-service', () => ({ awaitJudge: vi.fn(), listJudge: () => [], postJudgeCard: vi.fn(), withdrawJudge: vi.fn() }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../settings', () => ({ getContextCapsPrefsSync: vi.fn(), setContextCapsPrefs: vi.fn() }))
vi.mock('../agent-gc-host', () => ({ liveGcSnapshot: vi.fn() }))
vi.mock('../accounts/profiles', () => ({ accountStore: vi.fn() }))
vi.mock('../accounts/chips-host', () => ({ setCapacityLevelsProvider: vi.fn() }))
import { accountFacts } from '../accounts/account-facts'
import { capacityLaneHold, freshStarts, handoffPathFor, liveDeps } from './live'
import { FreshStartHost, type FreshStartState, type FreshStartDeps } from './fresh-start'
import type { PaneFacts } from './host'

const root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-236-live-')))
const pane: PaneFacts = { paneId: 'old', sessionId: 's', tabId: 't', name: 'Norah Z. — Accounts', roleLabel: 'Accounts', group: null, lead: false, projectId: null, projectPath: root, cwd: root, conversationId: 'c1', account: null, state: 'idle', lastAgentOutputAt: 0, protectedPane: false }
const ASK = '[context] Norah Z.: over. Before Workspace compacts this pane, write or refresh your hand-off note …'
let inbox: DraftInbox | undefined
const tick = () => new Promise((r) => setTimeout(r, 0))
afterEach(() => { inbox?.dispose(); inbox = undefined; vi.clearAllMocks() })
const through = (i: DraftInbox) => { inbox = i; ports.queue.mockImplementation((id: string, text: string, meta: never) => i.submit(id, text, meta)) }

describe('236 · live: the note request is typed at the prompt only', () => {
  it('uncontested: typed', async () => {
    through(new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: async () => ({ typed: true, submitted: true, method: 'bracketed-paste' }) }))
    expect(await liveDeps().ask(pane, ASK)).toBe('typed')
    expect(ports.queue).toHaveBeenCalledWith('s', ASK, expect.objectContaining({ neverPark: true }))
  })

  it('someone at the pane: withdrawn, and no hook ever takes it as text', async () => {
    through(new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, reason: 'draft', draft: true }), deliver: vi.fn() }))
    expect(await liveDeps().ask(pane, ASK)).toBe('withdrawn')
    expect(inbox!.takeForHook('s', 'PostToolUse')).toEqual([])
  })

  it('the human starts typing mid-delivery: withdrawn, never re-parked for a hook', async () => {
    let finish!: (v: InboxDeliveryResult) => void
    through(new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: () => new Promise((r) => { finish = r }) }))
    const res = liveDeps().ask(pane, ASK)
    await tick()
    finish({ typed: false, submitted: false, method: 'bracketed-paste', heldForHuman: true })
    await tick()
    expect(inbox!.takeForHook('s', 'PostToolUse')).toEqual([])
    expect(await res).toBe('withdrawn')
  })
})

describe('236 · live: the note', () => {
  it('one path: the ask names it, the rotation reads it; its mtime and size come from disk', () => {
    const d = liveDeps()
    const path = d.handoffPath(pane)
    expect(path).toBe(handoffPathFor(pane))
    expect(path).toBe(join(root, 'tmp', 'handoff', 'Norah Z..md'))
    expect(d.noteStat(pane)).toBeNull()
    mkdirSync(join(root, 'tmp', 'handoff'), { recursive: true })
    writeFileSync(path, 'task: 236\nnext: deliver\n')
    utimesSync(path, 1_700_000_000, 1_700_000_000)
    expect(d.noteStat(pane)).toEqual({ path, mtimeMs: 1_700_000_000_000, size: 24 })
    expect(d.readHandoff(pane)?.path).toBe(path)
  })

  it('a rotation after compactions: the retirement record and the archive event carry the arm', async () => {
    ports.queue.mockReturnValue({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) })
    const res = await liveDeps().rotate({ pane, proposal: { level: 'soft', why: '2 compactions left it over' } as never, dies: [], handoff: 'note', handoffPath: '/n.md', transcriptPath: null, brief: () => 'continue', arm: 'handoff-compact' })
    expect(res.ok).toBe(true)
    expect(ports.record).toHaveBeenCalledWith(expect.objectContaining({ capArm: 'handoff-compact' }))
    expect(ports.archiveEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'context-rotate', arm: 'handoff-compact' }))
  })
})

// ── 236 r2: Verifier F's (the agent) probes, folded in: any hold withdraws both lines; a hook delivery never counts as typed. ──
describe('VF 236 · live typing: only at the prompt, never hook text', () => {
  it.each(['busy', 'turn', 'dialog', 'draft'])('any hold (%s) withdraws the ask and the compaction; nothing is left for a hook', async (reason) => {
    through(new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, reason } as never), deliver: vi.fn() }))
    expect(await liveDeps().ask(pane, ASK)).toBe('withdrawn')
    expect(await liveDeps().compact(pane, '/compact x')).toBe('withdrawn')
    expect(inbox!.takeForHook('s', 'PostToolUse')).toEqual([])
    expect(inbox!.takeForHook('s', 'Stop')).toEqual([])
  })
  it('a delivery that went through a hook is never counted as typed', async () => {
    through(new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: async () => ({ typed: true, submitted: true, method: 'hook' }) as never }))
    expect(await liveDeps().ask(pane, ASK)).not.toBe('typed')
    expect(await liveDeps().compact(pane, '/compact x')).not.toBe('typed')
  })
  it('the note path is tmp/handoff/<person>.md under the project, and its mtime is read from disk', () => {
    const p = handoffPathFor(pane)
    expect(p).toBe(join(root, 'tmp', 'handoff', 'Norah Z..md'))
    mkdirSync(join(root, 'tmp', 'handoff'), { recursive: true }); writeFileSync(p, 'x'); utimesSync(p, 1000, 2000)
    expect(liveDeps().noteStat(pane)).toMatchObject({ path: p, mtimeMs: 2_000_000, size: 1 })
  })
})

describe('449.17 lane capacity belongs to the owner pane', () => {
  it('never attributes Codex or an unbound owner to the default Claude account', () => {
    vi.mocked(accountFacts).mockImplementation((id) => ({ id, label: id } as never))
    liveDeps().setLaneHold('acct_default_claude', true, 'default at wall')
    ports.owner.mockReturnValue({ leaf: { paneKind: 'codex' } })
    expect(capacityLaneHold('codex-owner')).toBeNull()
    ports.owner.mockReturnValue({ leaf: { paneKind: 'claude' } })
    expect(capacityLaneHold('unbound-owner')).toBeNull()
    ports.owner.mockReturnValue({ leaf: { paneKind: 'claude', accountProfileId: 'other' } })
    expect(capacityLaneHold('other-owner')).toBeNull()
    ports.owner.mockReturnValue({ leaf: { paneKind: 'claude', accountProfileId: 'acct_default_claude' } })
    expect(capacityLaneHold('default-owner')).toBe('default at wall')
    liveDeps().setLaneHold('acct_default_claude', false, null)
    ports.owner.mockReset()
  })
})

it('keeps the fallback pointer outstanding if the PTY closes after the paste and before Enter', async () => {
  ports.queue.mockReset().mockReturnValue({ delivery: Promise.resolve({ typed: true, submitted: false, method: 'bracketed-paste' }) })
  const live = (freshStarts() as unknown as { d: FreshStartDeps }).d
  const current = { ...pane, conversationId: 'successor' }
  let saved: FreshStartState = { requests: {}, dismissed: [], auto: {}, done: [], records: {
    old: { successor: 'successor', oldConversation: 'writer', attempt: 'a', notePath: 'n.md', transcriptPath: null,
      dispatchedTo: 's', dispatchedAt: 0, text: 'Read n.md' },
  } }
  const deps = { ...live, panes: () => [current], liveConversation: async () => 'successor', loadState: () => structuredClone(saved),
    saveState: (s: FreshStartState) => { saved = structuredClone(s) } }
  // Hook reply lost. The only fallback paste never gets its Enter before the PTY is lost.
  await new FreshStartHost(deps).step()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(ports.queue).toHaveBeenCalledTimes(1)
  current.sessionId = 'restored'
  ports.queue.mockReturnValue({ delivery: Promise.resolve({ typed: true, submitted: true, method: 'bracketed-paste' }) })
  await new FreshStartHost(deps).step()
  expect(ports.queue).toHaveBeenCalledTimes(2)
})
