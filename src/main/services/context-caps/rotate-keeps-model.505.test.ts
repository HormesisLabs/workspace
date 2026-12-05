import { afterEach, describe, expect, it, vi } from 'vitest'

// 505: a context rotation keeps what makes a pane a Fable lead or its Opus approvals helper. The successor runs the same
// explicit model (LeafNode.model: "retained across resume/restart") and an approvals helper stays attached to its lead.
const ports = vi.hoisted(() => ({ create: vi.fn((_o: unknown) => 'new-session'), addTab: vi.fn((_o: unknown) => ({ id: 'new-tab', activePaneId: 'successor' })), leaf: {} as Record<string, unknown> }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-505-unused' } }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { queueInput: () => ({ decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true }) }), create: ports.create, kill: vi.fn() } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => ({ leaf: ports.leaf }), archiveLeaf: () => ({ ok: true }), addTab: ports.addTab, setAgentIdentity: vi.fn(), setTabGroup: vi.fn(), markRotated: vi.fn() } }))
vi.mock('../resources/ledger-live', () => ({ resourceLedger: vi.fn() }))
vi.mock('../lanes/host', () => ({ lanes: () => ({ rebindParty: () => [] }), setCapacityHoldResolver: vi.fn() }))
vi.mock('../perma-agents/host', () => ({ permaBindingOf: () => null }))
vi.mock('../accounts/capacity-host', () => ({ capacityForProfile: vi.fn() }))
vi.mock('../accounts/account-facts', () => ({ accountFacts: vi.fn() }))
vi.mock('../retire-host', () => ({ buildRecord: async () => ({ reason: 'context cap', transcriptPath: null }), liveRetireDeps: { record: {} }, writeRecord: () => '/r/rec.json' }))
vi.mock('../pane-archive-host', () => ({ logArchiveEvent: vi.fn() }))
vi.mock('../judge-service', () => ({ awaitJudge: vi.fn(), listJudge: () => [], postJudgeCard: vi.fn(), withdrawJudge: vi.fn() }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../settings', () => ({ getContextCapsPrefsSync: vi.fn(), setContextCapsPrefs: vi.fn() }))
vi.mock('../agent-gc-host', () => ({ liveGcSnapshot: vi.fn() }))
vi.mock('../accounts/profiles', () => ({ accountStore: vi.fn() }))
vi.mock('../accounts/chips-host', () => ({ setCapacityLevelsProvider: vi.fn() }))
import { liveDeps } from './live'
import type { PaneFacts } from './host'

const pane: PaneFacts = { paneId: 'old', sessionId: 's', tabId: 't', name: 'Ida A. — Approvals helper', roleLabel: 'Approvals helper', group: 'Lead', lead: false, projectId: null, projectPath: '/p', cwd: '/p', conversationId: 'c1', account: null, state: 'idle', lastAgentOutputAt: 0, protectedPane: false }
const rotate = () => liveDeps().rotate({ pane, proposal: { level: 'soft', why: 'over' } as never, dies: [], handoff: 'note', handoffPath: '/n.md', transcriptPath: null, brief: () => 'continue', arm: 'compact' })
afterEach(() => { vi.clearAllMocks(); ports.leaf = {} })

describe('505 · a rotation keeps the model and the helper link', () => {
  it.each([
    ['an approvals helper', { model: 'opus', approvalHelperFor: 'lead' }, 'claude --model opus'],
    ['a Fable lead', { model: 'claude-fable-5-1' }, 'claude --model claude-fable-5-1'],
  ])('%s', async (_what, leaf, command) => {
    ports.leaf = { agentIdentity: { name: pane.name, role: 'Approvals helper', source: 'automatic' }, ...leaf }
    expect((await rotate()).ok).toBe(true)
    expect(ports.create).toHaveBeenCalledWith(expect.objectContaining({ autoCommand: command }))
    expect(ports.addTab).toHaveBeenCalledWith(expect.objectContaining(leaf))
  })
  it('a pane with no explicit model is unchanged: plain claude, nothing added', async () => {
    ports.leaf = { agentIdentity: { name: pane.name, role: 'Agent', source: 'automatic' } }
    expect((await rotate()).ok).toBe(true)
    expect(ports.create).toHaveBeenCalledWith(expect.objectContaining({ autoCommand: 'claude' }))
    const tab = ports.addTab.mock.calls[0][0] as Record<string, unknown>
    expect(tab.model).toBeUndefined()
    expect(tab.approvalHelperFor).toBeUndefined()
  })
  it('a model that is not a CLI model name is not typed into the shell', async () => {
    ports.leaf = { agentIdentity: { name: pane.name, role: 'Agent', source: 'automatic' }, model: 'opus; rm -rf ~' }
    expect((await rotate()).ok).toBe(true)
    expect(ports.create).toHaveBeenCalledWith(expect.objectContaining({ autoCommand: 'claude' }))
  })
})
