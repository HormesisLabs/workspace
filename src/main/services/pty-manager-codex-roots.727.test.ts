import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hermeticEnv } from '../../shared/hermetic-env'

// 727: the real create() → launch → relaunch path against a fake node-pty (as pty-manager-codex-folders.577.test.ts): what
// a Codex in a linked worktree is started with, and Codex's own title read from its stream. What the roots do to a real
// Codex is in codex-worktree-roots.727.test.ts (opt-in) and DELIVERY.md §2.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 5771, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentResidencyObservation: vi.fn(async () => ({ state: 'absent', shellForeground: true, takenAt: Date.now() })),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
vi.mock('./codex-launch-receipt', () => ({ watchCodexLaunchReceipt: vi.fn(async () => ({ confirm: async () => ({ status: 'confirmed' }), retryAllowed: true, setTypedAt() {}, dispose() {} })) }))

import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { laneScratchPath } from './codex-worktree-roots'

const ASK = '\u001b]0;[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130\u0007\u001b]7501;state=blocked:app=codex:kind=permission\u001b\\'

describe('727 · a Codex in a linked worktree starts able to commit on its own branch', () => {
  let root: string, main: string, tree: string
  const ids: string[] = []
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=p@example.invalid', '-c', 'user.name=p', ...args], { cwd, env: hermeticEnv(process.env), stdio: 'pipe' })
  /** The pane's leaf as the spawn route records it (r2: the trusted branch lives there, never in the tree). */
  let leaf: Record<string, unknown> | null = null
  const start = async (cwd: string, autoCommand = 'codex') => {
    const id = ptyManager.create({ cwd, kind: 'codex', autoCommand })
    ids.push(id)
    vi.spyOn(tabStore, 'findPaneBySessionId').mockImplementation(((sid: string) => sid === id && leaf ? { tabId: 'tab', leaf } : null) as never)
    const pty = ptyInstances[ptyInstances.length - 1]
    pty.onData.mock.calls[0][0]('\x1b]133;A\x07')
    await new Promise((r) => setTimeout(r, 300))
    return { id, pty, launches: () => pty.write.mock.calls.map((c) => String(c[0])).filter((w) => w.includes('check_for_update_on_startup')) }
  }
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hw727pty-')))
    main = join(root, 'repo'); mkdirSync(main)
    git(main, 'init', '-q', '-b', 'main')
    writeFileSync(join(main, 'a.txt'), 'a\n'); git(main, 'add', 'a.txt'); git(main, 'commit', '-qm', 'base')
    tree = join(root, 'trees', 'paywall-v2-copy')
    git(main, 'worktree', 'add', '-q', '-b', 'hw/paywall-v2-copy', tree, 'main')
    leaf = { id: 'leaf', kind: 'leaf', paneKind: 'codex', codexTrustedBranch: { tree, branch: 'hw/paywall-v2-copy', at: 1 } }
  })
  afterEach(() => {
    vi.restoreAllMocks()
    for (const id of ids.splice(0)) ptyManager.kill(id)
    rmSync(laneScratchPath(tree), { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  })
  const G = () => join(main, '.git')
  const flagsFor = (...roots: string[]) => roots.map((r) => ` --add-dir '${r}'`).join('')

  it('the launch line carries exactly the roots, right after the startup flag, and the scratch folder exists', async () => {
    const { launches } = await start(tree)
    expect(launches()).toHaveLength(1)
    const scratch = laneScratchPath(tree)
    const W = join(G(), 'worktrees/paywall-v2-copy')
    const want = flagsFor(...['index', 'index.lock', 'HEAD.lock', 'AUTO_MERGE.lock', 'COMMIT_EDITMSG', 'logs/HEAD'].map((f) => join(W, f)),
      join(G(), 'objects'), join(G(), 'refs/heads/hw/paywall-v2-copy'), join(G(), 'refs/heads/hw/paywall-v2-copy.lock'), join(G(), 'logs/refs/heads/hw/paywall-v2-copy'), scratch)
    expect(launches()[0]).toContain(`codex --approve-for-me -c check_for_update_on_startup=false${want}`)
    expect(launches()[0]).not.toContain(` --add-dir '${main}'`)
    expect(launches()[0]).not.toContain(` --add-dir '${G()}'`)
    expect(launches()[0]).not.toContain(` --add-dir '${W}'`)
    expect(() => realpathSync(scratch)).not.toThrow()
  })
  it('a resume is covered too', async () => {
    const { launches } = await start(tree, 'codex resume 01a1b41a-88ce-7d93-98af-564de6c57f7a')
    expect(launches()[0]).toMatch(/^.*codex resume 01a1b41a-88ce-7d93-98af-564de6c57f7a .*--add-dir '[^']*\/worktrees\/paywall-v2-copy\/index'/)
  })
  it('a relaunch reads again: after a switch to a founder branch the ref roots are gone, the gitdir stays, nothing is doubled', async () => {
    const { id, launches } = await start(tree)
    git(tree, 'checkout', '-q', '-b', 'feature/founder')
    expect(await ptyManager.relaunchAgent(id)).toEqual({ ok: true })
    expect(launches()).toHaveLength(2)
    expect(launches()[1]).not.toContain('refs/heads')
    expect(launches()[1].split(`--add-dir '${join(G(), 'worktrees/paywall-v2-copy/index')}'`)).toHaveLength(2)
  })
  it('r2 (review F1): the tree moved to an unchecked-out sibling lane branch: its relaunch gets no ref roots for it', async () => {
    git(main, 'branch', 'hw/other-lane')
    const { id, launches } = await start(tree)
    expect(launches()[0]).toContain('refs/heads/hw/paywall-v2-copy')
    git(tree, 'checkout', '-q', 'hw/other-lane')
    expect(await ptyManager.relaunchAgent(id)).toEqual({ ok: true })
    expect(launches()[1]).not.toContain('refs/heads/hw/other-lane')
    expect(launches()[1]).not.toContain('refs/heads/hw/paywall-v2-copy')
  })
  it('no recorded trusted branch (no leaf yet, or a pane from before 727): no ref roots at all', async () => {
    leaf = null
    const { launches } = await start(tree)
    expect(launches()[0]).toContain('--add-dir')
    expect(launches()[0]).not.toContain('refs/heads')
  })
  it('a Codex in the main checkout gets no roots: its own .git stays Codex-protected', async () => {
    const { launches } = await start(main)
    expect(launches()[0]).not.toContain('--add-dir')
  })
  it('a custom wrapper line is left alone', async () => {
    const { launches } = await start(tree, 'my-codex-wrapper --flag')
    expect(launches().join('')).not.toContain('--add-dir')
  })
  it('Codex\'s own "Action Required" title is read from its stream, and a new run starts without it', async () => {
    const { id, pty } = await start(tree)
    pty.onData.mock.calls[0][0](ASK)
    expect(ptyManager.codexTerminalTitle(id)).toBe('[ ! ] Action Required | Read paywall copy brief | paywall-v2-copy-20261130')
    expect(await ptyManager.relaunchAgent(id)).toEqual({ ok: true })
    expect(ptyManager.codexTerminalTitle(id)).toBeUndefined()
  })
})
