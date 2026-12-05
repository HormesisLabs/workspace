// 672b r7: Nils X.'s review R6 / 715 R3 Trust probe, copied from his detached tree (the 577 suite plus his paired race case).
import { mkdtempSync, realpathSync, rmSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 577: Health's Trust, on the real create() → onData → mirror path against a fake node-pty, fed the captured screens.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4577, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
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
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '', claudeThemeFlag: () => '', claudeSpawnPromptFlag: () => '',
}))

import { ClaudeFolderNeededError, installFolderTrustSources, type FolderTrustSources } from './accounts/folder-trust'
import { CODEX_TRUST_DIALOG, TRUST_DIALOG } from './agent-dialogs.fixtures'
import { ptyManager } from './pty-manager'

const FIXTURE_FOLDER = '/private/tmp/hw-223-qa/proj-alpha'
const CLEAR = '\x1b[2J\x1b[H'
const claudeScreen = (folder: string): string => CLEAR + TRUST_DIALOG.replace(FIXTURE_FOLDER, folder)
/** Claude's redraw after Down: the marker moves to the second row. */
const onYes = (screen: string): string => screen.replace('❯\x1b[4GNo,', ' \x1b[4GNo,').replace('\x1b[4GYes,', '\x1b[2G❯\x1b[4GYes,')

describe('577 · Trust answers only a screen it has identified', () => {
  let folder: string
  const ids: string[] = []
  const spawn = (kind: 'claude' | 'codex', cwd = folder) => {
    const id = ptyManager.create({ cwd, kind, autoCommand: kind, deferAutoCommand: true, cols: 130, rows: 45 })
    ids.push(id)
    const pty = ptyInstances[ptyInstances.length - 1]
    pty.write.mockClear()
    const out = pty.onData.mock.calls[0][0] as (d: string) => void
    return { id, pty, out, typed: () => pty.write.mock.calls.map((c) => String(c[0])) }
  }
  const settled = async (id: string) => { await ptyManager.signInScreenRead(id); await new Promise((r) => setTimeout(r, 30)) }

  beforeEach(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), 'hw577-'))) })
  afterEach(() => {
    for (const id of ids.splice(0)) ptyManager.kill(id)
    rmSync(folder, { recursive: true, force: true })
  })

  it('Claude: Down, and Enter only once the screen shows the yes selected', async () => {
    const { id, pty, out, typed } = spawn('claude')
    const screen = claudeScreen(folder)
    out(screen)
    await settled(id)
    expect(ptyManager.trustPrompt(id)).toEqual({ answerable: true })
    pty.write.mockImplementation((data: string) => { if (data === '\x1b[B') setTimeout(() => out(onYes(screen)), 120) })
    await expect(ptyManager.answerFolderTrust(id)).resolves.toEqual({ ok: true })
    expect(typed()).toEqual(['\x1b[B', '\r'])
  })

  it('Claude: a selection that never moves gets no Enter, because Enter there is "No, exit"', async () => {
    const { id, out, typed } = spawn('claude')
    out(claudeScreen(folder))
    await settled(id)
    const answer = await ptyManager.answerFolderTrust(id)
    expect(answer.ok).toBe(false)
    expect(typed()).toEqual(['\x1b[B'])
  })

  it('a prompt naming another folder is not answered', async () => {
    const { id, out, typed } = spawn('claude')
    out(claudeScreen('/somewhere/else'))
    await settled(id)
    expect(ptyManager.trustPrompt(id)).toEqual({ answerable: false })
    expect((await ptyManager.answerFolderTrust(id)).ok).toBe(false)
    expect(typed()).toEqual([])
  })

  it('Codex: its yes is the default, so one Enter', async () => {
    const { id, out, typed } = spawn('codex')
    out(CLEAR + CODEX_TRUST_DIALOG)
    await settled(id)
    expect(ptyManager.agentDialog(id)?.kind).toBe('trust')
    expect(ptyManager.trustPrompt(id)).toEqual({ answerable: true })
    await expect(ptyManager.answerFolderTrust(id)).resolves.toEqual({ ok: true })
    expect(typed()).toEqual(['\r'])
  })

  it('Codex with the selection moved off its yes is not answered', async () => {
    const { id, out, typed } = spawn('codex')
    out(CLEAR + CODEX_TRUST_DIALOG.replace('› 1. Trust and continue', '  1. Trust and continue'))
    await settled(id)
    expect(ptyManager.trustPrompt(id)).toEqual({ answerable: false })
    expect((await ptyManager.answerFolderTrust(id)).ok).toBe(false)
    expect(typed()).toEqual([])
  })

  it('a Claude pane showing Codex\'s screen is not answered: the provider must match', async () => {
    const { id, out, typed } = spawn('claude')
    out(CLEAR + CODEX_TRUST_DIALOG)
    await settled(id)
    expect(ptyManager.trustPrompt(id)).toEqual({ answerable: false })
    expect((await ptyManager.answerFolderTrust(id)).ok).toBe(false)
    expect(typed()).toEqual([])
  })

  it('no prompt up: nothing is typed, and it says so', async () => {
    const { id, typed } = spawn('claude')
    expect(ptyManager.trustPrompt(id)).toBeNull()
    await expect(ptyManager.answerFolderTrust(id)).resolves.toMatchObject({ ok: false, why: expect.stringMatching(/No folder-trust prompt/) })
    expect(typed()).toEqual([])
  })

  it.each([false, true])('reviewer trust await concurrent human edit=%s', async (edit) => {
    const { id, out, typed } = spawn('codex')
    out(CLEAR + CODEX_TRUST_DIALOG)
    await settled(id)
    const original = ptyManager.signInScreenRead.bind(ptyManager)
    const spy = vi.spyOn(ptyManager, 'signInScreenRead').mockImplementationOnce(async (pane) => {
      await original(pane)
      if (edit) { ptyManager.write(id, '\r'); ptyManager.write(id, 'human draft') }
    })
    const answer = await ptyManager.answerFolderTrust(id)
    spy.mockRestore()
    console.log('reviewer trust race', JSON.stringify({ edit, answer, writes: typed() }))
    expect(typed()).toEqual(edit ? ['\r', 'human draft'] : ['\r'])
  })

  describe('where Claude starts', () => {
    const sources = (projectRoot: string | null) => installFolderTrustSources({
      projectRoots: () => [], projectRootOf: () => projectRoot, humanProjectsFile: () => join(folder, 'human.jsonl'), claudeConfigFiles: () => [],
      codexConfigFile: () => join(folder, 'config.toml'), ledgerFile: () => join(folder, 'ledger.jsonl'), madeFolder: () => null, consented: () => true,
    } satisfies FolderTrustSources)
    afterEach(() => installFolderTrustSources(null))
    const fresh = (over: { cwd: string; domainId?: string; pickedFolder?: boolean }) => {
      const id = ptyManager.create({ kind: 'claude', autoCommand: 'claude', deferAutoCommand: true, ...over })
      ids.push(id)
      return id
    }

    it('a fresh Claude in home opens in the project root, and says it moved', () => {
      sources(folder)
      expect(ptyManager.claudeMovedTo(fresh({ cwd: homedir(), domainId: 'p' }))).toBe(folder)
    })
    it('with nowhere to go no PTY opens, and the caller is told to ask', () => {
      sources(null)
      const before = ptyInstances.length
      expect(() => fresh({ cwd: homedir() })).toThrow(ClaudeFolderNeededError)
      expect(ptyInstances).toHaveLength(before)
    })
    it('a folder the human picked is recorded as moved, so the pane follows it', () => {
      sources(null)
      expect(ptyManager.claudeMovedTo(fresh({ cwd: folder, pickedFolder: true }))).toBe(folder)
    })
    it('a start that stays put is not marked', () => {
      sources(folder)
      expect(ptyManager.claudeMovedTo(fresh({ cwd: folder, domainId: 'p' }))).toBeUndefined()
    })
    it('a shell in home is no business of this rule', () => {
      sources(null)
      const id = ptyManager.create({ cwd: homedir(), kind: 'shell' })
      ids.push(id)
      expect(ptyManager.claudeMovedTo(id)).toBeUndefined()
    })
  })

  it('a pane that is gone answers nothing', async () => {
    expect(ptyManager.trustPrompt('no-such-pane')).toBeNull()
    expect((await ptyManager.answerFolderTrust('no-such-pane')).ok).toBe(false)
  })

  it('Codex\'s mirror goes with the prompt: no per-output parse for the rest of the session', async () => {
    const { id, out } = spawn('codex')
    out(CLEAR + CODEX_TRUST_DIALOG)
    await settled(id)
    await ptyManager.answerFolderTrust(id)
    out(`${CLEAR}Ask Codex to do anything\r\n`)
    await settled(id)
    expect(ptyManager.agentDialog(id)).toBeNull()
    expect(ptyManager.trustPrompt(id)).toBeNull()
  })
})
