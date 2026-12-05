/**
 * 265 — the prune guard holds a pane only for its OWN uncommitted edits.
 * Real git in a temp repo shaped like the founder's (30 Sep): an untracked tmp/ plus two
 * untracked docs/perf reports, and several panes on the same tree. The live stores are stubbed.
 */
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import { hermeticEnv } from '../../shared/hermetic-env'

interface Row { paneId: string; sessionId: string; tabId: string; kind: 'claude' | 'codex'; displayName: string; domainId: string; group: string | null; claudeSessionId?: string; codexSessionId?: string }
const world = vi.hoisted(() => ({
  rows: [] as Row[],
  cwd: new Map<string, { leafCwd?: string; tabCwd: string }>(),
  transcripts: new Map<string, string>(),
}))

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-userdata' } }))
vi.mock('./agent-liveness-wiring', () => ({ agentLivenessHost: () => ({ livenessOf: () => null }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ profileForClaudeSession: () => null, projectsDirFor: () => "/tmp" }) }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), getSuspensionSnapshot: () => [], listSessions: () => [] } }))
vi.mock('./tab-store', () => ({
  tabStore: {
    listActiveAgentPanes: () => world.rows,
    listArchivedAgentPanes: () => [],
    findPaneById: (id: string) => {
      const c = world.cwd.get(id)
      return c ? { tabId: `tab-${id}`, leaf: { id, cwd: c.leafCwd } } : null
    },
    get: (tabId: string) => ({ cwd: world.cwd.get(tabId.slice(4))?.tabCwd }),
  },
}))
vi.mock('./perma-agents/host', () => ({ permaBindingOf: () => null }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [], restoreRunHistory: async () => {} }))
vi.mock('./agent-graph/review-return/obligation-runtime', () => ({ obligationRuntime: () => ({ ledger: { snapshot: () => ({ assignments: [], obligations: [] }) } }) }))
vi.mock('./claude-discovery', () => ({ findResumableSessionFromCwd: async () => "/tmp" }))
vi.mock('./codex-discovery', () => ({ resolveCodexRolloutPath: (_p: string | undefined, id: string) => world.transcripts.get(id) ?? null }))
vi.mock('./conversation-tail', () => ({ resolveConversationPath: async ({ sessionId }: { sessionId: string }) => world.transcripts.get(sessionId) ?? null }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore', env: hermeticEnv(process.env) })
const claudeWrite = (file: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: file, content: 'x' } }] } })

let repo: string
beforeEach(async () => {
  vi.resetModules()
  world.rows.length = 0
  world.cwd.clear()
  world.transcripts.clear()
  repo = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-265-repo-'))))
  git(repo, 'init', '-q')
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'src', 'a.ts'), 'base\n')
  git(repo, 'add', '-A')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base')
  // The founder's shared dirt: untracked tmp/ (lane folders) and two untracked perf reports.
  mkdirSync(join(repo, 'tmp', 'next191', 'lane'), { recursive: true })
  writeFileSync(join(repo, 'tmp', 'next191', 'lane', 'PROGRESS.md'), 'p\n')
  mkdirSync(join(repo, 'docs', 'perf'), { recursive: true })
  writeFileSync(join(repo, 'docs', 'perf', 'nightly-2026-09-29.md'), 'r\n')
  writeFileSync(join(repo, 'docs', 'perf', 'nightly-2026-09-30.md'), 'r\n')
})

function pane(id: string, transcriptLines: string[] | null, opts: { leafCwd?: string; kind?: 'claude' | 'codex' } = {}): Row {
  const kind = opts.kind ?? 'claude'
  const conv = `conv-${id}`
  const row: Row = { paneId: id, sessionId: `s-${id}`, tabId: `tab-${id}`, kind, displayName: id, domainId: 'hw', group: null, ...(kind === 'claude' ? { claudeSessionId: conv } : { codexSessionId: conv }) }
  world.rows.push(row)
  world.cwd.set(id, { leafCwd: opts.leafCwd, tabCwd: repo })
  if (transcriptLines) {
    const t = join(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-265-tx-'))), `${conv}.jsonl`)
    writeFileSync(t, transcriptLines.join('\n') + '\n')
    world.transcripts.set(conv, t)
  }
  return row
}

async function snapshot() {
  const host = await import('./agent-gc-host')
  const own = await import('./pane-own-edits')
  own.clearOwnEditsCache()
  host.clearDirtyCache()
  return host.liveGcSnapshotNow(await host.gatherGc())
}
const asPane = (snap: Awaited<ReturnType<typeof snapshot>>, id: string) => snap.panes.find(p => p.paneId === id)!

describe('265 prune guard: own edits only', () => {
  it('shared untracked tmp/ + reports the pane did not write never hold it; the pane that wrote src/a.ts is held, file named', async () => {
    writeFileSync(join(repo, 'src', 'a.ts'), 'half-made\n')
    pane('bystander', [claudeWrite('/somewhere/else/not-a-repo.txt')])
    pane('author', [claudeWrite(join(repo, 'src', 'a.ts'))])
    const snap = await snapshot()
    expect(snap.hasUnstagedWork!(asPane(snap, 'bystander'))).toBe(false)
    expect(snap.hasUnstagedWork!(asPane(snap, 'author'))).toBe(true)
    expect(snap.unstagedWorkDetail!(asPane(snap, 'author'))).toBe('uncommitted edits this pane wrote: src/a.ts')
  })

  it('516: a note the pane wrote under the shared tree\'s untracked tmp/ does not hold it; a committed file does not either', async () => {
    pane('lane', [claudeWrite(join(repo, 'tmp', 'next191', 'lane', 'PROGRESS.md'))])
    pane('done', [claudeWrite(join(repo, 'src', 'a.ts'))])
    const snap = await snapshot()
    expect(snap.hasUnstagedWork!(asPane(snap, 'lane'))).toBe(false)
    expect(snap.hasUnstagedWork!(asPane(snap, 'done'))).toBe(false)
  })

  it('its own clone (sole pane, its own cwd): every dirty file there holds it; edits written into another repo count too', async () => {
    const clone = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-265-clone-'))))
    git(clone, 'init', '-q')
    writeFileSync(join(clone, 'wip.ts'), 'x\n')
    pane('cloneowner', null, { leafCwd: clone })
    // A pane in the shared repo whose transcript shows edits in a /private/tmp-style clone.
    const other = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-265-other-'))))
    git(other, 'init', '-q')
    writeFileSync(join(other, 'patch.ts'), 'x\n')
    pane('remote-author', [claudeWrite(join(other, 'patch.ts'))])
    const snap = await snapshot()
    expect(snap.unstagedWorkDetail!(asPane(snap, 'cloneowner'))).toBe('uncommitted changes in its own working tree: wip.ts')
    expect(snap.unstagedWorkDetail!(asPane(snap, 'remote-author'))).toBe(`uncommitted edits this pane wrote: ${join(other, 'patch.ts')}`)
  })

  it('r4 F2: a Write whose content (with braces) comes before file_path is still attributed', async () => {
    writeFileSync(join(repo, 'src', 'a.ts'), 'const x = { unfinished: true }\n')
    const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { content: 'const x = { unfinished: true }', file_path: join(repo, 'src', 'a.ts') } }] } })
    const spaced = `{ "type": "assistant", "message": { "content": [ { "type": "tool_use", "id": "t2", "name": "Edit", "input": { "old_string": "}", "new_string": "{", "file_path": ${JSON.stringify(join(repo, 'src', 'a.ts'))} } } ] } }`
    pane('content-first', [line])
    pane('spaced', [spaced])
    const snap = await snapshot()
    expect(snap.unstagedWorkDetail!(asPane(snap, 'content-first'))).toBe('uncommitted edits this pane wrote: src/a.ts')
    expect(snap.unstagedWorkDetail!(asPane(snap, 'spaced'))).toBe('uncommitted edits this pane wrote: src/a.ts')
  })

  it('r4 F3: a CLEAN own clone does not hide the pane\'s dirty edit in another repo', async () => {
    const clone = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-265-clean-'))))
    git(clone, 'init', '-q')
    const other = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw-265-ext-'))))
    git(other, 'init', '-q')
    writeFileSync(join(other, 'ext.ts'), 'x\n')
    pane('clean-owner', [claudeWrite(join(other, 'ext.ts'))], { leafCwd: clone })
    const snap = await snapshot()
    expect(snap.hasUnstagedWork!(asPane(snap, 'clean-owner'))).toBe(true)
    expect(snap.unstagedWorkDetail!(asPane(snap, 'clean-owner'))).toBe(`uncommitted edits this pane wrote: ${join(other, 'ext.ts')}`)
  })

  it('Codex apply_patch paths are attributed; 571: an unreadable transcript on a dirty shared tree is not ownership', async () => {
    writeFileSync(join(repo, 'src', 'a.ts'), 'codex edit\n')
    const patch = JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-base\n+codex edit\n*** End Patch' } })
    world.cwd.set('x', { tabCwd: repo })
    pane('codex', [patch], { kind: 'codex' })
    pane('blind', null)
    const snap = await snapshot()
    expect(snap.unstagedWorkDetail!(asPane(snap, 'codex'))).toBe('uncommitted edits this pane wrote: src/a.ts')
    expect(snap.hasUnstagedWork!(asPane(snap, 'blind'))).toBe(false)
  })
})
