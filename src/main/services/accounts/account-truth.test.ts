import { describe, expect, it } from 'vitest'
import { reconcileAccounts, type TruthDeps, type TruthPane, type TruthProcess } from './account-truth'

// account-truth (founder.149): the pane record's pin is intent; the session's
// process and transcript are evidence, and evidence wins.

const A = 'acct_default_claude', B = 'acct_bbbbbbbb', C = 'acct_cccccccc'
const DIR: Record<string, string | null> = { [A]: null, [B]: '/accounts/B', [C]: '/accounts/C' }
const pane = (over: Partial<TruthPane> = {}): TruthPane => ({ paneId: 'p1', sessionId: 'pty-1', pinned: A, claudeSessionId: 'conv-1', cwd: '/proj', ...over })

function deps(world: { conversations: Record<string, string[]>; newest?: string | null }): TruthDeps {
  const idOf = (dir: string | null) => Object.entries(DIR).find(([, d]) => d === dir)?.[0] ?? null
  return {
    profileForDir: idOf,
    hasConversation: (dir, sid) => (world.conversations[dir ?? 'default'] ?? []).includes(sid),
    transcriptDir: () => world.newest ?? null,
  }
}

describe('reconcileAccounts', () => {
  it("the pane's own process (its config dir holds the conversation) is the truth; a pin that disagrees is a mismatch", () => {
    const procs: TruthProcess[] = [{ paneId: 'p1', configDir: '/accounts/B' }]
    const [t] = reconcileAccounts([pane({ pinned: A })], procs, deps({ conversations: { '/accounts/B': ['conv-1'] } }))
    expect(t).toMatchObject({ accountProfileId: B, accountSource: 'observed', evidence: 'process', pinned: A, observed: B, mismatch: true })
    const [ok] = reconcileAccounts([pane({ pinned: B })], procs, deps({ conversations: { '/accounts/B': ['conv-1'] } }))
    expect(ok).toMatchObject({ accountProfileId: B, accountSource: 'observed', mismatch: false })
  })

  it('a process with no CLAUDE_CONFIG_DIR is the default account', () => {
    const [t] = reconcileAccounts([pane({ pinned: B })], [{ paneId: 'p1', configDir: null }], deps({ conversations: { default: ['conv-1'] } }))
    expect(t).toMatchObject({ accountProfileId: A, accountSource: 'observed', mismatch: true })
  })

  it('R2: a nested claude that inherited the pane id but runs on a dir WITHOUT the conversation is ignored', () => {
    const procs: TruthProcess[] = [{ paneId: 'p1', configDir: '/accounts/C' }]
    const [t] = reconcileAccounts([pane({ pinned: A })], procs, deps({ conversations: { default: ['conv-1'] }, newest: null }))
    expect(t).toMatchObject({ accountProfileId: A, accountSource: 'pinned', mismatch: false })
    expect(t.evidence).toBeUndefined()
  })

  it('two processes on dirs that both hold the conversation (a frozen copy after a move): the copy being written breaks the tie, then the pin', () => {
    const procs: TruthProcess[] = [{ paneId: 'p1', configDir: null }, { paneId: 'p1', configDir: '/accounts/B' }]
    const both = { default: ['conv-1'], '/accounts/B': ['conv-1'] }
    expect(reconcileAccounts([pane({ pinned: A })], procs, deps({ conversations: both, newest: '/accounts/B' }))[0]).toMatchObject({ accountProfileId: B, evidence: 'process', mismatch: true })
    expect(reconcileAccounts([pane({ pinned: B })], procs, deps({ conversations: both, newest: null }))[0]).toMatchObject({ accountProfileId: B, mismatch: false })
    expect(reconcileAccounts([pane({ pinned: C })], procs, deps({ conversations: both, newest: null }))[0]).toMatchObject({ accountProfileId: A, mismatch: true })
  })

  it('no readable process: the newest transcript copy names the account; no transcript either: the pin stands', () => {
    expect(reconcileAccounts([pane({ pinned: A })], [], deps({ conversations: {}, newest: '/accounts/B' }))[0]).toMatchObject({ accountProfileId: B, accountSource: 'observed', evidence: 'transcript', mismatch: true })
    expect(reconcileAccounts([pane({ pinned: B })], [], deps({ conversations: {}, newest: null }))[0]).toEqual({ paneId: 'p1', sessionId: 'pty-1', accountProfileId: B, accountSource: 'pinned', pinned: B, observed: null, mismatch: false })
    expect(reconcileAccounts([pane({ pinned: '', claudeSessionId: null })], [{ paneId: 'p1', configDir: '/accounts/B' }], deps({ conversations: { '/accounts/B': ['conv-1'] } }))[0]).toMatchObject({ accountProfileId: A, accountSource: 'pinned' })
  })

  it('processes of other panes, or without a pane id, never count', () => {
    const procs: TruthProcess[] = [{ paneId: 'p2', configDir: '/accounts/B' }, { paneId: null, configDir: '/accounts/B' }]
    expect(reconcileAccounts([pane({ pinned: A })], procs, deps({ conversations: { '/accounts/B': ['conv-1'] } }))[0]).toMatchObject({ accountProfileId: A, accountSource: 'pinned' })
  })
})
