import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const io = vi.hoisted(() => ({ feeds: [] as Array<(s: string) => void>, writes: [] as string[] }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('node-pty', () => ({ spawn: () => {
  let exit: (() => void) | undefined
  return { pid: 98766, write: (s: string) => { io.writes.push(s) }, resize: () => {}, onData: (f: (s: string) => void) => io.feeds.push(f), onExit: (f: () => void) => { exit = f }, kill: () => exit?.() }
} }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback() {}, readScrollback: async () => ({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({ findAgentDescendantPid: async () => null, agentForegroundObservation: async () => ({ owned: true, takenAt: Date.now() }) }))
import { FEATURES } from '../../shared/feature-flags'
import { installFolderTrustSources } from './accounts/folder-trust'
import { ptyManager } from './pty-manager'

let root: string, project: string
const ids: string[] = []
beforeEach(() => {
  ;(FEATURES as { antigravity: boolean }).antigravity = true
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-593-pty-')))
  project = join(root, 'project')
  mkdirSync(join(project, 'sub'), { recursive: true })
  writeFileSync(join(root, 'human.jsonl'), `${JSON.stringify({ path: project })}\n`)
  installFolderTrustSources({
    projectRoots: () => [project], projectRootOf: () => project, humanProjectsFile: () => join(root, 'human.jsonl'), claudeConfigFiles: () => [],
    codexConfigFile: () => join(root, 'config.toml'), ledgerFile: () => join(root, 'ledger.jsonl'), madeFolder: () => null, tempRoots: () => [], consented: () => true,
  })
})
afterEach(() => {
  for (const id of ids.splice(0)) ptyManager.kill(id)
  installFolderTrustSources(null)
  ;(FEATURES as { antigravity: boolean }).antigravity = false
  io.writes.length = 0
  rmSync(root, { recursive: true, force: true })
})

const launched = async (cwd: string, autoCommand = 'agy'): Promise<string> => {
  const id = ptyManager.create({ cwd, kind: 'antigravity', autoCommand, deferAutoCommand: true })
  ids.push(id)
  ptyManager.triggerDeferredAutoCommand(id)
  io.feeds.at(-1)!('\x1b]133;A\x07')
  await vi.waitFor(() => expect(io.writes.join('')).toContain('--log-file'))
  return io.writes.join('')
}

it('an agy start at the top of a project the human added opens trusted for that start (593)', async () => {
  expect(await launched(project)).toContain(` --settings '{"trustedWorkspaces":["${project}"]}'`)
})
it('a resume there too: it is a start like any other', async () => {
  expect(await launched(project, 'agy --conversation 12345678-1234-1234-1234-123456789abc')).toContain(`"trustedWorkspaces":["${project}"]`)
})
it('a subfolder keeps agy\'s own screen: no flag', async () => {
  expect(await launched(join(project, 'sub'))).not.toContain('--settings')
})
