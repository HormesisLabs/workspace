import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { copyConversation, moveTargetProblem, switchAccount, switchRefusal, CACHE_NOTICE, NEVER_STARTED_NOTICE, type SwitchDeps, type SwitchPane, type LiveSnapshot } from './switch'
import type { AccountProfile } from '../../../shared/accounts'

const SID = '0f0e0d0c-1111-2222-3333-444455556666'
let root: string
let A: string
let B: string

function seedConversation(cfg: string): string {
  const folder = join(cfg, 'projects', '-Users-me-repo')
  mkdirSync(join(folder, SID, 'subagents'), { recursive: true })
  const transcript = join(folder, `${SID}.jsonl`)
  writeFileSync(transcript, ['{"type":"user","message":{"content":"hello"}}', '{"type":"assistant","message":{"content":"hi"}}', ''].join('\n'))
  writeFileSync(join(folder, SID, 'subagents', 'agent-x.jsonl'), '{"sub":1}\n')
  mkdirSync(join(cfg, 'todos'), { recursive: true })
  writeFileSync(join(cfg, 'todos', `${SID}-agent-${SID}.json`), '[]')
  writeFileSync(join(cfg, 'todos', 'other-session.json'), '[]')
  mkdirSync(join(cfg, 'file-history', SID), { recursive: true })
  writeFileSync(join(cfg, 'file-history', SID, 'v1'), 'backup')
  writeFileSync(join(cfg, '.credentials.json'), '{"never":"copied"}')
  const past = new Date(Date.now() - 120_000)
  utimesSync(transcript, past, past)
  return transcript
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-switch-'))
  A = join(root, 'dot-claude')
  B = join(root, 'accts', 'acct_bbbbbbbb')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('copyConversation', () => {
  it('copies only the transcript and subagents; the original is untouched', () => {
    const src = seedConversation(A)
    const before = { body: readFileSync(src, 'utf8'), mtime: statSync(src).mtimeMs }
    const { copied, target } = copyConversation(src, SID, B)
    expect(target).toBe(join(B, 'projects', '-Users-me-repo', `${SID}.jsonl`))
    // Resume on B shows identical prior messages: byte-identical transcript.
    expect(readFileSync(target, 'utf8')).toBe(before.body)
    expect(readFileSync(join(B, 'projects', '-Users-me-repo', SID, 'subagents', 'agent-x.jsonl'), 'utf8')).toBe('{"sub":1}\n')
    expect(existsSync(join(B, 'todos', `${SID}-agent-${SID}.json`))).toBe(false)
    expect(existsSync(join(B, 'todos', 'other-session.json'))).toBe(false)
    expect(existsSync(join(B, 'file-history', SID, 'v1'))).toBe(false)
    expect(copied.length).toBe(2)
    // Never credentials, never another session.
    expect(existsSync(join(B, '.credentials.json'))).toBe(false)
    expect(copied.some((f) => f.includes('credentials'))).toBe(false)
    // Original unchanged.
    expect(readFileSync(src, 'utf8')).toBe(before.body)
    expect(statSync(src).mtimeMs).toBe(before.mtime)
    expect(readFileSync(join(A, '.credentials.json'), 'utf8')).toBe('{"never":"copied"}')
  })

  it('moving back refreshes the stale copy; a newer destination is never overwritten', () => {
    const srcA = seedConversation(A)
    const { target: onB } = copyConversation(srcA, SID, B)
    writeFileSync(onB, readFileSync(onB, 'utf8') + '{"type":"user","message":{"content":"on B"}}\n')
    // 686 r4: a move copies only into an empty destination. A still has the conversation: moving back is refused, A unchanged.
    const before = readFileSync(srcA, 'utf8')
    expect(() => copyConversation(onB, SID, A)).toThrow(/already has this conversation|earlier move left files/)
    expect(readFileSync(srcA, 'utf8')).toBe(before)
    utimesSync(srcA, new Date(), new Date())
  })

  it('is a no-op when source and target are the same directory', () => {
    const src = seedConversation(A)
    expect(copyConversation(src, SID, A)).toEqual({ copied: [], target: src })
  })

  it('leaves no temp files behind', () => {
    const src = seedConversation(A)
    copyConversation(src, SID, B)
    const walk = (d: string): string[] => require('fs').readdirSync(d, { withFileTypes: true }).flatMap((e: { name: string; isDirectory(): boolean }) => e.isDirectory() ? walk(join(d, e.name)) : [e.name])
    expect(walk(B).filter((n) => n.includes('.tmp'))).toEqual([])
  })
})

describe('switchRefusal', () => {
  const at = (state: LiveSnapshot['state'], draft = false): LiveSnapshot => ({ state, draft })
  it('refuses while the agent is working, blocked or starting — a discarded draft does not change that', () => {
    expect(switchRefusal(at('working'), false)).toMatchObject({ code: 'turn', message: expect.stringMatching(/working/) })
    expect(switchRefusal(at('blocked'), false)).toMatchObject({ message: expect.stringMatching(/needs an answer/) })
    expect(switchRefusal(at('starting'), false)).toMatchObject({ message: expect.stringMatching(/starting/) })
    expect(switchRefusal(at('working', true), false, { discardDraft: true })).toMatchObject({ code: 'turn' })
  })
  it('D30: a monitoring agent is refused truthfully — its turn is over, but a move stops its background work', () => {
    const r = switchRefusal(at('monitoring'), false)
    expect(r).toMatchObject({ code: 'turn', message: expect.stringMatching(/background work/) })
    expect(r!.message).not.toMatch(/after its turn ends/)
  })
  it('refuses an unsent draft unless the human chose to discard it, and a running subagent', () => {
    expect(switchRefusal(at('idle', true), false)).toMatchObject({ code: 'draft' })
    expect(switchRefusal(at('idle', true), false, { discardDraft: true })).toBeNull()
    expect(switchRefusal(at('idle'), true)).toMatchObject({ code: 'subagent' })
  })
  it('allows a finished turn (idle or awaiting you), and dormant panes', () => {
    expect(switchRefusal(at('idle'), false)).toBeNull()
    expect(switchRefusal(at('awaiting'), false)).toBeNull()
    expect(switchRefusal(null, false)).toBeNull()
  })
  it('move-when-idle: `allowMonitoring` makes a monitoring agent movable (it is told to re-arm); everything else still refuses', () => {
    expect(switchRefusal(at('monitoring'), false, { allowMonitoring: true })).toBeNull()
    expect(switchRefusal(at('monitoring', true), false, { allowMonitoring: true })).toMatchObject({ code: 'draft' })
    expect(switchRefusal(at('monitoring'), true, { allowMonitoring: true })).toMatchObject({ code: 'subagent' })
    expect(switchRefusal(at('working'), false, { allowMonitoring: true })).toMatchObject({ code: 'turn' })
  })
})

describe('switchAccount', () => {
  const profA: AccountProfile = { id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 }
  let profB: AccountProfile

  function setup(over: Partial<SwitchDeps> = {}, pane: Partial<SwitchPane> = {}) {
    profB = { id: 'acct_bbbbbbbb', label: 'Client Max', provider: 'claude', configDir: B, createdAt: 1 }
    const src = seedConversation(A)
    const calls: string[] = []
    let state: LiveSnapshot = { state: 'idle', draft: false }
    const p: SwitchPane = { tabId: 't', paneId: 'pane-1', sessionId: 'pty-1', cwd: '/Users/me/repo', claudeSessionId: SID, accountProfileId: profA.id, dormant: false, ...pane }
    const deps: SwitchDeps = {
      findPane: () => p,
      resolveAccount: (r) => [profA, profB].find((x) => x.id === r || x.label === r) ?? null,
      getAccount: (id) => [profA, profB].find((x) => x.id === id) ?? null,
      claudeDirFor: (x) => x.configDir ?? A,
      targetProblem: () => null,
      prepareTarget: (x) => { calls.push(`prepare:${x.id}`) },
      ensureHooks: async () => null,
      live: () => { calls.push('live'); return state },
      subagentsRunning: async () => false,
      resolveTranscript: async () => src,
      releaseAndWait: async (id) => { calls.push(`release:${id}`) },
      relaunch: (_pane, id) => { calls.push(`relaunch:${id}:exists=${existsSync(join(B, 'projects', '-Users-me-repo', `${SID}.jsonl`))}`); return { ok: true, sessionId: 'pty-2' } },
      remapGraph: (paneId, sid) => { calls.push(`remap:${paneId}:${sid}`) },
      journal: (paneId, text) => { calls.push(`journal:${paneId}:${text.includes('Client Max')}`) },
      log: () => {},
      ...over,
    }
    return { deps, calls, src, setState: (s: LiveSnapshot) => { state = s } }
  }

  it('578: a move asks for the target\'s hooks before anything is released, a dormant pane\'s too; no answer, no move', async () => {
    const asked: string[] = []
    const first = setup({ ensureHooks: async (p) => { asked.push(p.id); first.calls.push('hooks'); return null } })
    expect((await switchAccount({ paneId: 'pane-1', account: profB.id }, first.deps)).ok).toBe(true)
    expect(asked).toEqual([profB.id])
    expect(first.calls.indexOf('hooks')).toBeLessThan(first.calls.findIndex((c) => c.startsWith('release:')))
    // 686 r6: the first move put the conversation on B, and a move only goes into an empty destination; clear it so this
    // case is about the hooks.
    rmSync(join(B, 'projects'), { recursive: true, force: true })
    const dormant = setup({ ensureHooks: async () => 'no hooks here' }, { dormant: true })
    const refused = await switchAccount({ paneId: 'pane-1', account: profB.id }, dormant.deps)
    expect(refused).toMatchObject({ ok: false, error: 'not moved: no hooks here; the agent stays on "Default Claude" and was not restarted' })
    expect(dormant.calls.filter((c) => c.startsWith('relaunch:'))).toEqual([])
  })

  it('578: a model change restarts on the same account: the hook step is a move\'s', async () => {
    const ensureHooks = vi.fn(async () => null)
    const { deps } = setup({ ensureHooks, relaunch: vi.fn(() => ({ ok: true as const, sessionId: 'pty-model' })) })
    expect((await switchAccount({ paneId: 'pane-1', model: 'opus' }, deps)).ok).toBe(true)
    expect(ensureHooks).not.toHaveBeenCalled()
  })

  it('changes only the model on the same pane/account, preserving the conversation', async () => {
    const relaunch = vi.fn(() => ({ ok: true as const, sessionId: 'pty-model' }))
    const { deps, calls, src } = setup({ relaunch })
    const before = readFileSync(src, 'utf8')
    const result = await switchAccount({ paneId: 'pane-1', model: 'claude-fable-5-1' }, deps)
    expect(result).toMatchObject({ ok: true, paneId: 'pane-1', copied: 0 })
    expect(relaunch).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'pane-1', claudeSessionId: SID }), 'acct_default_claude', 'claude-fable-5-1')
    expect(calls).toContain('release:pty-1')
    expect(readFileSync(src, 'utf8')).toBe(before)
  })

  it('does not turn a missing conversation into a fresh model launch', async () => {
    const { deps, calls } = setup({ resolveTranscript: async () => null, conversationOnDisk: () => false, agentTurnSeen: () => false })
    expect(await switchAccount({ paneId: 'pane-1', model: 'claude-fable-5-1' }, deps)).toMatchObject({ ok: false, error: expect.stringContaining('refusing a fresh conversation') })
    expect(calls.some(c => c.startsWith('release'))).toBe(false)
  })

  it('refuses a model change while working or with a draft, before release', async () => {
    const { deps, calls, setState } = setup()
    for (const state of [{ state: 'working' as const, draft: false }, { state: 'idle' as const, draft: true }]) {
      setState(state)
      expect(await switchAccount({ paneId: 'pane-1', model: 'claude-fable-5-1' }, deps)).toMatchObject({ ok: false })
    }
    expect(calls.some(c => c.startsWith('release'))).toBe(false)
  })

  it('releases, copies, then relaunches the same pane on the target and rebinds the graph', async () => {
    const { deps, calls, src } = setup()
    const before = readFileSync(src, 'utf8')
    const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
    expect(r).toMatchObject({ ok: true, paneId: 'pane-1', sessionId: 'pty-2', from: 'Default Claude', to: 'Client Max', fromId: 'acct_default_claude', toId: 'acct_bbbbbbbb', notice: CACHE_NOTICE })
    expect(calls.filter((c) => c !== 'live')).toEqual(['release:pty-1', 'prepare:acct_bbbbbbbb', `relaunch:acct_bbbbbbbb:exists=true`, 'remap:pane-1:pty-2', 'journal:pane-1:true'])
    expect(readFileSync(src, 'utf8')).toBe(before)
  })

  it('569: refuses if the conversation identity changes while resolving a dormant move', async () => {
    const { deps, calls, src } = setup({}, { dormant: true })
    let current = { ...deps.findPane({})! }
    deps.findPane = () => ({ ...current })
    deps.resolveTranscript = async () => { current.claudeSessionId = 'new-conversation'; return src }
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: false, busy: true })
    expect(calls).toEqual([])
    expect(existsSync(join(B, 'projects', '-Users-me-repo', `${SID}.jsonl`))).toBe(false)
  })

  it('569: refuses a re-pin if a final hook changes identity during PTY release', async () => {
    const { deps, calls } = setup()
    let current = { ...deps.findPane({})! }
    deps.findPane = () => ({ ...current })
    deps.releaseAndWait = async () => { current.claudeSessionId = 'last-hook-conversation' }
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: false, busy: true })
    expect(calls.some(c => c.startsWith('relaunch:'))).toBe(false)
    expect(existsSync(join(B, 'projects', '-Users-me-repo', `${SID}.jsonl`))).toBe(false)
  })

  it('254-r2 B7: a wake during transcript preparation refuses the move without touching the awakened PTY', async () => {
    const { deps, calls, src } = setup({}, { dormant: true, suspended: true })
    let current = { ...deps.findPane({ paneId: 'pane-1' })! }
    deps.findPane = () => ({ ...current })
    let finish!: (path: string) => void
    const reading = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
    deps.resolveTranscript = reading
    const pending = switchAccount({ paneId: 'pane-1', account: profB.id }, deps)
    expect(reading).toHaveBeenCalledOnce()
    // The human wakes the SAME shell while the async disk lookup is pending.
    current = { ...current, dormant: false, suspended: false }
    finish(src)
    expect(await pending).toMatchObject({ ok: false, busy: true, error: expect.stringContaining('pane changed') })
    expect(calls).toEqual([]) // no release, relaunch, prepare, graph remap or journal
    expect(existsSync(join(B, 'projects', '-Users-me-repo', `${SID}.jsonl`))).toBe(false)
  })

  it('is refused while the agent is working — nothing released, nothing copied; flagged `busy` so the human can queue it for idle', async () => {
    const { deps, calls, setState } = setup()
    setState({ state: 'working', draft: false })
    const r = await switchAccount({ paneId: 'pane-1', account: 'acct_bbbbbbbb' }, deps)
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/working/), busy: true })
    expect(r).not.toHaveProperty('draft')
    setState({ state: 'monitoring', draft: false })
    expect(await switchAccount({ paneId: 'pane-1', account: 'acct_bbbbbbbb' }, deps)).toMatchObject({ ok: false, busy: true })
    expect(calls.some((c) => c.startsWith('release') || c.startsWith('relaunch'))).toBe(false)
    expect(existsSync(join(B, 'projects'))).toBe(false)
  })

  it('move-when-idle: with `allowMonitoring` a monitoring agent moves (its turn is over; the queued path tells it to re-arm)', async () => {
    const { deps, calls, setState } = setup()
    setState({ state: 'monitoring', draft: false })
    expect(await switchAccount({ paneId: 'pane-1', account: 'acct_bbbbbbbb', allowMonitoring: true }, deps)).toMatchObject({ ok: true, to: 'Client Max' })
    expect(calls).toContain('release:pty-1')
  })

  it('S2-R1: an unsent draft refuses the agent path (flagged so the human can choose), and the human can move anyway', async () => {
    const { deps, calls, setState } = setup()
    setState({ state: 'idle', draft: true })
    // Agent/API path: no discardDraft — refused, nothing touched.
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: false, draft: true, error: expect.stringMatching(/not been sent/) })
    expect(calls.some((c) => c.startsWith('release'))).toBe(false)
    // Human confirmed "Move anyway (draft discarded)".
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max', discardDraft: true }, deps)).toMatchObject({ ok: true, to: 'Client Max' })
    expect(calls.some((c) => c === 'release:pty-1')).toBe(true)
  })

  it('re-checks right before releasing (a draft typed during the subagent read)', async () => {
    const ctx = setup({ subagentsRunning: async () => { ctx.setState({ state: 'idle', draft: true }); return false } })
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, ctx.deps)).toMatchObject({ ok: false, draft: true })
    expect(ctx.calls.some((c) => c.startsWith('release'))).toBe(false)
  })

  it('158: a conversation that cannot be found refuses BEFORE the release — the agent is not restarted', async () => {
    const { deps, calls } = setup({ resolveTranscript: async () => null })
    const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/could not be found on disk; the agent stays on "Default Claude" and was not restarted/) })
    expect(calls.filter((c) => c.startsWith('release') || c.startsWith('relaunch'))).toEqual([])
  })

  // 193: five panes (four legacy sign-in panes, one nightly-audit node that
  // never started) failed the founder's switch with "could not be found on
  // disk": their ids were pre-assigned at spawn and never written anywhere.
  describe('a pane that never started a conversation', () => {
    const nowhere = { resolveTranscript: async () => null, conversationOnDisk: () => false }
    it('live, no turn in this PTY: restarts fresh on the new account — nothing copied, a neutral notice, not a failure', async () => {
      const { deps, calls } = setup({ ...nowhere, agentTurnSeen: () => false })
      const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
      expect(r).toMatchObject({ ok: true, to: 'Client Max', copied: 0, notice: NEVER_STARTED_NOTICE, neverStarted: true })
      expect(calls.filter((c) => c !== 'live')).toEqual(['release:pty-1', 'prepare:acct_bbbbbbbb', 'relaunch:acct_bbbbbbbb:exists=false', 'remap:pane-1:pty-2', 'journal:pane-1:true'])
      expect(existsSync(join(B, 'projects'))).toBe(false)
    })
    it('dormant: re-pinned to the new account with nothing to carry', async () => {
      const { deps, calls } = setup(nowhere, { dormant: true })
      expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: true, neverStarted: true })
      expect(calls.filter((c) => c.startsWith('release'))).toEqual([])
    })
    it('158 still holds: a LIVE agent that took a turn is not "never started" — refused, not restarted', async () => {
      for (const agentTurnSeen of [() => true, undefined]) {
        const { deps, calls } = setup({ ...nowhere, agentTurnSeen })
        expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: false, error: expect.stringMatching(/could not be found on disk/) })
        expect(calls.filter((c) => c.startsWith('release') || c.startsWith('relaunch'))).toEqual([])
      }
    })
    it('a conversation that exists somewhere (another account) is never treated as never started', async () => {
      const { deps } = setup({ resolveTranscript: async () => null, conversationOnDisk: () => true, agentTurnSeen: () => false })
      expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: false })
    })
  })

  it('158: a stale recorded id (a resume that started a fresh conversation) is corrected from the live process, then the move runs', async () => {
    const liveSid = '9f9f9f9f-0000-4000-8000-000000000001'
    const recorded: string[] = []
    const { deps, calls, src } = setup({
      resolveTranscript: async (sid) => (sid === liveSid ? src : null),
      liveClaudeSessionId: async () => liveSid,
      recordClaudeSessionId: (_pane, sid) => { recorded.push(sid) },
    })
    const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
    expect(r.ok).toBe(true)
    expect(recorded).toEqual([liveSid])
    expect(calls.filter((c) => c.startsWith('release'))).toEqual(['release:pty-1'])
  })

  it('158: a target with fewer than 10 % of its week left is refused with the number, and moves with the human\'s confirmation of that number', async () => {
    const low = { weekLeftPercent: 4, fiveHourLeftPercent: 60, resetsAt: null, stale: false, observedAt: 1 }
    const { deps, calls } = setup({ headroom: (id) => (id === 'acct_bbbbbbbb' ? low : null) })
    const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
    expect(r).toMatchObject({ ok: false, lowQuota: { percentLeft: 4 }, error: expect.stringMatching(/"Client Max" has only 4 % of its week left/) })
    expect(calls.filter((c) => c.startsWith('release'))).toEqual([])
    const wrong = await switchAccount({ paneId: 'pane-1', account: 'Client Max', confirmLowQuota: 40 }, deps)
    expect(wrong.ok).toBe(false)
    const ok = await switchAccount({ paneId: 'pane-1', account: 'Client Max', confirmLowQuota: 4 }, deps)
    expect(ok.ok).toBe(true)
    // Unknown quota is not a "0 %": no gate. (686 r4: into an empty destination again: the move above filled B.)
    rmSync(join(B, 'projects'), { recursive: true, force: true })
    const unknown = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, setup({ headroom: () => null }).deps)
    expect(unknown.ok).toBe(true)
  })

  it('dedupe: a target that is the same Claude account on another directory is refused before anything is touched', async () => {
    const { deps, calls } = setup({ sameAccount: (a, b) => a === 'acct_default_claude' && b === 'acct_bbbbbbbb' })
    const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
    expect(r).toMatchObject({ ok: false, error: /same Claude account this agent already runs on/ })
    expect(calls.filter((c) => c.startsWith('release') || c.startsWith('relaunch'))).toEqual([])
  })

  it('686: a copy that fails before the release (the conversation folder) refuses the move and never restarts the agent', async () => {
    const { deps, calls } = setup({ claudeDirFor: (x) => (x.id === 'acct_bbbbbbbb' ? '/dev/null/not-a-dir' : A) })
    const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/stays on "Default Claude" and was not restarted/) })
    expect(calls.filter((c) => c.startsWith('release') || c.startsWith('relaunch'))).toEqual([])
  })

  it('a copy refused after the release (the destination moved on meanwhile) brings the agent back, the destination untouched', async () => {
    // 686 r3: everything is checked before the release, and again on the one snapshot taken after it. Here another writer
    // put a different conversation on the target while the agent stopped.
    const onB = join(B, 'projects', '-Users-me-repo', `${SID}.jsonl`), theirs = '{"type":"user","message":{"content":"written on B meanwhile"}}\n'
    const { deps, calls } = setup({ releaseAndWait: async (id) => { calls.push(`release:${id}`); mkdirSync(dirname(onB), { recursive: true }); writeFileSync(onB, theirs) } })
    const r = await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/stays on "Default Claude"/) })
    expect(calls.filter((c) => c.startsWith('relaunch'))).toEqual(['relaunch:acct_default_claude:exists=true'])
    expect(readFileSync(onB, 'utf8')).toBe(theirs)
  })

  it('moves a dormant (archived) pane without touching any process', async () => {
    const { deps, calls } = setup({}, { dormant: true })
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: true })
    expect(calls.some((c) => c === 'live' || c.startsWith('release'))).toBe(false)
    expect(calls.some((c) => c.startsWith('relaunch:acct_bbbbbbbb:exists=true'))).toBe(true)
  })

  it('signin-fix r2 R2: refuses to move onto an account that is not signed in, before touching the agent', async () => {
    const unsigned = (p: AccountProfile) => (p.id === 'acct_bbbbbbbb' ? `Sign in to "${p.label}" first (Settings → Accounts → Sign in).` : null)
    const { deps, calls } = setup({ targetProblem: (p) => moveTargetProblem(p, () => ({ ok: true }), unsigned) })
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: false, error: expect.stringMatching(/Sign in to "Client Max" first/) })
    expect(calls).toEqual([])
    expect(existsSync(B)).toBe(false)
    expect(moveTargetProblem(profA, () => ({ ok: false, error: 'folder missing' }), unsigned)).toBe('folder missing')
    expect(moveTargetProblem(profA, () => ({ ok: true }), unsigned)).toBeNull()
  })

  it('refuses a target whose folder is gone before touching the agent', async () => {
    const { deps, calls } = setup({ targetProblem: () => 'The folder for account "Client Max" is missing' })
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, deps)).toMatchObject({ ok: false, error: expect.stringMatching(/missing/) })
    expect(calls).toEqual([])
    expect(existsSync(B)).toBe(false)
  })

  it('refuses nonsense: unknown account, same account, no conversation, concurrent move', async () => {
    const { deps } = setup()
    expect(await switchAccount({ paneId: 'pane-1', account: 'Nope' }, deps)).toMatchObject({ ok: false, error: expect.stringMatching(/unknown account/) })
    expect(await switchAccount({ paneId: 'pane-1', account: 'Default Claude' }, deps)).toMatchObject({ ok: false, error: expect.stringMatching(/already runs/) })
    expect(await switchAccount({ paneId: 'pane-1' }, deps)).toMatchObject({ ok: false })
    const noConvo = setup({}, { claudeSessionId: undefined })
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, noConvo.deps)).toMatchObject({ ok: false, error: expect.stringMatching(/no identified Claude conversation/) })
    let release!: () => void
    const slow = setup({ releaseAndWait: () => new Promise<void>((r) => { release = r }) })
    const first = switchAccount({ paneId: 'pane-1', account: 'Client Max' }, slow.deps)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(await switchAccount({ paneId: 'pane-1', account: 'Client Max' }, slow.deps)).toMatchObject({ ok: false, error: expect.stringMatching(/in progress/) })
    release()
    expect(await first).toMatchObject({ ok: true })
  })
})
