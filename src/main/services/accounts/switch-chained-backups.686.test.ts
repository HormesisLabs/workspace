/** 686 (release344, 23 Nov): every move of the PM restarted it and failed. Each earlier move had kept a
 *  `.bak-<ms>-<uuid>` backup of every subagent file it replaced, and the next move copied those backups as conversation
 *  files and backed them up again. A subagent file name reached 253 bytes, and the move's temporary name
 *  (`<name>.hw-move-<uuid>.tmp`, 302 bytes) failed with ENAMETOOLONG. The copy ran only after the release, so the
 *  rollback relaunched the agent on every try. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { copyConversation, isWorkspaceCopyArtifact, switchAccount, type SwitchDeps, type SwitchPane } from './switch'
import type { AccountProfile } from '../../../shared/accounts'

const SID = '1c65571a-01e2-4dfd-a583-a842a43a2058'
const FOLDER = '-Users-me-Work-HormesisWorkspace'
const bak = (n: number) => `.bak-${1794318662496 + n}-2e8030e3-a0f8-4fcf-925d-97cdd159581${n}`
/** The founder's longest name, 253 bytes: a subagent meta file behind four chained backups. */
const CHAINED = `agent-a39522be6a0121a15.meta.json${bak(1)}${bak(2)}${bak(3)}${bak(4)}`

let root: string, A: string, B: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-686-')); A = join(root, 'a'); B = join(root, 'b') })
afterEach(() => rmSync(root, { recursive: true, force: true }))

function seed(cfg: string): string {
  const folder = join(cfg, 'projects', FOLDER)
  const subagents = join(folder, SID, 'subagents')
  mkdirSync(subagents, { recursive: true })
  writeFileSync(join(subagents, 'agent-a39522be6a0121a15.jsonl'), '{"type":"user"}\n')
  writeFileSync(join(subagents, 'agent-a39522be6a0121a15.meta.json'), '{}')
  writeFileSync(join(subagents, CHAINED), '{}')
  writeFileSync(join(subagents, `agent-a39522be6a0121a15.jsonl${bak(5)}`), '{"type":"user"}\n')
  const transcript = join(folder, `${SID}.jsonl`)
  writeFileSync(transcript, '{"type":"user","message":{"content":"hello"}}\n')
  return transcript
}

describe('686: a conversation copy never carries its own backups', () => {
  it('the founder\'s 253-byte chained name is a backup, a real subagent file is not', () => {
    expect(Buffer.byteLength(CHAINED)).toBe(253)
    expect(isWorkspaceCopyArtifact(CHAINED)).toBe(true)
    expect(isWorkspaceCopyArtifact('agent-a39522be6a0121a15.meta.json')).toBe(false)
    expect(isWorkspaceCopyArtifact(`${SID}.jsonl`)).toBe(false)
  })
  it('copies the conversation without its backups, so no name grows and nothing fails ENAMETOOLONG', () => {
    const transcript = seed(A)
    const out = copyConversation(transcript, SID, B)
    expect(existsSync(out.target), 'the transcript arrived').toBe(true)
    const copied = readdirSync(join(B, 'projects', FOLDER, SID, 'subagents')).sort()
    expect(copied).toEqual(['agent-a39522be6a0121a15.jsonl', 'agent-a39522be6a0121a15.meta.json'])
    for (const name of readdirSync(join(B, 'projects', FOLDER, SID, 'subagents'))) expect(Buffer.byteLength(name)).toBeLessThan(120)
    // 686 r4: a second move into the now non-empty destination is refused; nothing there changes.
    writeFileSync(join(A, 'projects', FOLDER, SID, 'subagents', 'agent-a39522be6a0121a15.meta.json'), '{"v":2}')
    expect(() => copyConversation(transcript, SID, B)).toThrow(/already has this conversation|earlier move left files/)
    expect(readFileSync(join(B, 'projects', FOLDER, SID, 'subagents', 'agent-a39522be6a0121a15.meta.json'), 'utf8')).toBe('{}')
  })
})

describe('686: a copy that cannot be made never restarts the agent', () => {
  const profA: AccountProfile = { id: 'acct_max2', label: 'Claude MAX2', provider: 'claude', configDir: null, createdAt: 0 }
  const profB: AccountProfile = { id: 'acct_default', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 1 }
  it('686 r3: a destination that cannot take the folder refuses the move before the release, the agent untouched', async () => {
    const transcript = seed(A)
    // The target's subagent folder is a FILE: the folder copy fails, exactly where the founder's failed (mid-folder).
    mkdirSync(join(B, 'projects', FOLDER, SID), { recursive: true })
    writeFileSync(join(B, 'projects', FOLDER, SID, 'subagents'), 'not a folder')
    const calls: string[] = []
    const pane: SwitchPane = { tabId: 't', paneId: 'pm', sessionId: 'pty-1', cwd: '/Users/me/Work/HormesisWorkspace', claudeSessionId: SID, accountProfileId: profA.id, dormant: false }
    const deps: SwitchDeps = {
      findPane: () => pane, resolveAccount: (r) => [profA, profB].find((p) => p.id === r) ?? null, getAccount: (id) => [profA, profB].find((p) => p.id === id) ?? null,
      claudeDirFor: (p) => (p.id === profA.id ? A : B), targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
      live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false, resolveTranscript: async () => transcript,
      releaseAndWait: async (id) => { calls.push(`release:${id}`) },
      relaunch: (_p, id) => { calls.push(`relaunch:${id}`); return { ok: true, sessionId: 'pty-2' } },
      remapGraph: () => {}, journal: () => {}, log: () => {},
    }
    const r = await switchAccount({ paneId: 'pm', account: profB.id }, deps)
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/(already has this conversation|earlier move left files).*was not restarted/) })
    expect(calls, 'never released, never relaunched').toEqual([])
  })
})
