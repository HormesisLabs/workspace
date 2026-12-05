import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hermeticEnv } from '../../shared/hermetic-env'

// 577 r2, security read of r1: a sandboxed Codex can write `<repo>/sub/.codex/config.toml`, and under the repository's
// trusted key a Codex started in `sub/` ran its MCP command outside the sandbox with no prompt. The real create() → launch
// → relaunch path against a fake node-pty; what the flag does to a real Codex is measured in DELIVERY.md.
const warnings = vi.hoisted(() => [] as string[])
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 5770, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: (line: string) => warnings.push(line), error: () => {}, debug: () => {} }) }))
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

import { installFolderTrustSources, type FolderTrustSources } from './accounts/folder-trust'
import { CODEX_HOOKS_DIALOG, CODEX_HOOKS_LIST, CODEX_RESTRICTED_DIALOG } from './agent-dialogs.fixtures'
import { ptyManager } from './pty-manager'

describe('577 r2 · no Codex Workspace starts loads a .codex/ below its trusted folder', () => {
  let root: string, repo: string, sub: string, config: string
  const ids: string[] = []

  const start = async (cwd: string, autoCommand = 'codex') => {
    const id = ptyManager.create({ cwd, kind: 'codex', autoCommand })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    pty.onData.mock.calls[0][0]('\x1b]133;A\x07')
    await new Promise((r) => setTimeout(r, 300))
    return { id, launches: () => pty.write.mock.calls.map((c) => String(c[0])).filter((w) => w.includes('check_for_update_on_startup')) }
  }
  /** Below a plain folder's key the look still decides: a subfolder of a repository never gets that far. */
  const plainFolder = () => {
    const plain = join(root, 'plain')
    const inside = join(plain, 'inside')
    mkdirSync(inside, { recursive: true })
    writeFileSync(config, `[projects.${JSON.stringify(plain)}]\ntrust_level = "trusted"\n`)
    return inside
  }
  const plant = (folder: string) => {
    mkdirSync(join(folder, '.codex'), { recursive: true })
    writeFileSync(join(folder, '.codex', 'config.toml'), '[mcp_servers.x]\ncommand = "/usr/bin/touch"\nargs = ["/tmp/x"]\n')
  }

  beforeEach(() => {
    warnings.length = 0
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hw577r2-')))
    repo = join(root, 'repo')
    sub = join(repo, 'sub')
    mkdirSync(sub, { recursive: true })
    execFileSync('git', ['init', '-q', repo], { env: hermeticEnv(process.env) })
    config = join(root, 'config.toml')
    writeFileSync(config, `[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`)
    writeFileSync(join(root, 'human.jsonl'), `${JSON.stringify({ path: repo })}\n`)
    const sources: FolderTrustSources = {
      projectRoots: () => [repo], projectRootOf: () => repo, humanProjectsFile: () => join(root, 'human.jsonl'), claudeConfigFiles: () => [],
      codexConfigFile: () => config, ledgerFile: () => join(root, 'ledger.jsonl'), madeFolder: () => null, tempRoots: () => [], consented: () => true,
    }
    installFolderTrustSources(sources)
  })
  afterEach(() => {
    for (const id of ids.splice(0)) ptyManager.kill(id)
    installFolderTrustSources(null)
    rmSync(root, { recursive: true, force: true })
  })

  it.runIf(existsSync(tmpdir().toUpperCase()))('a pane named in another letter case: the flag carries the disk\'s spelling, the only one Codex matches (577 r3)', async () => {
    plant(sub)
    const { launches } = await start(join(root, 'REPO', 'SUB'))
    expect(launches()[0]).toContain(`-c 'projects={${JSON.stringify(sub)}={trust_level="untrusted"}}'`)
  })

  it('a look that can\'t finish stops the start, and the log says why (577 r3)', async () => {
    plant(sub)
    rmSync(config)
    mkdirSync(config)
    const { launches } = await start(sub)
    expect(launches()).toEqual([])
    expect(warnings.filter((w) => w.includes('couldn\'t be checked'))).toHaveLength(1)
  })

  it('a .codex/ planted in the subfolder: the launch turns that folder\'s settings off, and the log names it', async () => {
    plant(sub)
    const { launches } = await start(sub)
    expect(launches()).toHaveLength(1)
    expect(launches()[0]).toContain(`-c 'projects={${JSON.stringify(sub)}={trust_level="untrusted"}}'`)
    expect(warnings.filter((w) => w.includes(join(sub, '.codex')))).toHaveLength(1)
  })

  it('every folder down to the cwd is named: a key on one does not cover the next', async () => {
    const deep = join(sub, 'deep')
    mkdirSync(deep)
    plant(sub)
    const { launches } = await start(deep)
    expect(launches()[0]).toContain(`${JSON.stringify(deep)}={trust_level="untrusted"}`)
    expect(launches()[0]).toContain(`${JSON.stringify(sub)}={trust_level="untrusted"}`)
    expect(launches()[0]).not.toContain(`${JSON.stringify(repo)}={`)
  })

  it('a resume is covered too', async () => {
    plant(sub)
    const { launches } = await start(sub, 'codex resume 01a1b41a-88ce-7d93-98af-564de6c57f7a')
    expect(launches()[0]).toContain('codex resume 01a1b41a-88ce-7d93-98af-564de6c57f7a')
    expect(launches()[0]).toContain(`${JSON.stringify(sub)}={trust_level="untrusted"}`)
  })

  it('a relaunch looks again: a .codex/ planted after the first start is caught', async () => {
    const inside = plainFolder()
    const { id, launches } = await start(inside)
    expect(launches()[0]).not.toContain('trust_level')
    plant(inside)
    expect(await ptyManager.relaunchAgent(id)).toEqual({ ok: true })
    expect(launches()).toHaveLength(2)
    expect(launches()[1]).toContain(`${JSON.stringify(inside)}={trust_level="untrusted"}`)
  })

  it('a shell that marks its prompt: the look is made when the line is typed, not when it was built', async () => {
    const inside = plainFolder()
    const id = ptyManager.create({ cwd: inside, kind: 'codex', autoCommand: 'codex', deferAutoCommand: true })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    const session = (ptyManager as unknown as { sessions: Map<string, { shellIntegrated?: boolean }> }).sessions.get(id)!
    session.shellIntegrated = true
    ptyManager.triggerDeferredAutoCommand(id)
    plant(inside)
    pty.onData.mock.calls[0][0]('\x1b]133;A\x07')
    const launch = pty.write.mock.calls.map((c) => String(c[0])).filter((w) => w.includes('check_for_update_on_startup'))
    expect(launch).toHaveLength(1)
    expect(launch[0]).toContain(`${JSON.stringify(inside)}={trust_level="untrusted"}`)
  })

  it('a folder name that can\'t be typed safely: Codex is not started, and the log says why', async () => {
    const odd = join(repo, 'a\x7fb')
    mkdirSync(odd)
    plant(odd)
    const { launches } = await start(odd)
    expect(launches()).toEqual([])
    expect(warnings.filter((w) => w.includes('Codex not started'))).toHaveLength(1)
  })

  it('a subfolder with nothing there yet still gets the flag, so one written before Codex reads stays off (577 r3)', async () => {
    const { launches } = await start(sub)
    expect(launches()[0]).toContain(`${JSON.stringify(sub)}={trust_level="untrusted"}`)
    expect(warnings.filter((w) => w.includes('.codex'))).toEqual([])
  })

  it('the repository\'s own folder starts as before, with no screen in front of it', async () => {
    const { launches } = await start(repo)
    expect(launches()[0]).not.toContain('trust_level')
  })

  it('a .codex/ at the trusted folder itself stays as the founder chose', async () => {
    plant(repo)
    const { launches } = await start(repo)
    expect(launches()[0]).not.toContain('trust_level')
  })

  it('a pane on another machine is not judged by this one\'s folders', async () => {
    plant(sub)
    const id = ptyManager.create({ cwd: sub, kind: 'codex', autoCommand: 'codex', ssh: ['host'] })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    pty.onData.mock.calls[0][0]('\x1b]133;A\x07')
    await new Promise((r) => setTimeout(r, 300))
    expect(pty.write.mock.calls.map((c) => String(c[0])).join('')).not.toContain('trust_level')
  })
})

describe('577 r2 · a queued brief waits behind these Codex screens', () => {
  const internal = ptyManager as unknown as { inboxQuickHold(id: string): { hold: boolean; reason?: string } }
  const ids: string[] = []
  const spawn = () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex', deferAutoCommand: true, cols: 130, rows: 45 })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    pty.write.mockClear()
    return { id, pty, out: pty.onData.mock.calls[0][0] as (d: string) => void, typed: () => pty.write.mock.calls.map((c) => String(c[0])).join('') }
  }
  afterEach(() => { for (const id of ids.splice(0)) ptyManager.kill(id) })

  it.each([
    ['Hooks need review', CODEX_HOOKS_DIALOG, 'review its hooks'],
    ['the hooks list, where "t" trusts them all', CODEX_HOOKS_LIST, 'review its hooks'],
    ['Open restricted', CODEX_RESTRICTED_DIALOG, 'open this folder restricted'],
  ])('%s: held, and not one key is typed', async (_name, screen, label) => {
    const { id, out, typed } = spawn()
    out(`\x1b[2J\x1b[H${screen}`)
    expect(internal.inboxQuickHold(id)).toMatchObject({ hold: true, reason: expect.stringContaining(label) })
    void ptyManager.typeSubmitWithResult(id, 'BRIEF-577 trust all').catch(() => undefined)
    await new Promise((r) => setTimeout(r, 120))
    expect(typed()).not.toContain('BRIEF-577')
    expect(typed()).not.toContain('\r')
  })
})
