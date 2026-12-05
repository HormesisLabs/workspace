import { it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, copyFileSync, readFileSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { hermeticEnv } from '../../shared/hermetic-env'
// Keep the real PTY and foreground census, but exclude the host's login RC files.
vi.mock('./login-env', () => ({ getCachedLoginEnv: () => ({ ...hermeticEnv(process.env), PS1: 'HW_FIXTURE_READY> ' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback() {}, readScrollback: async () => ({data:''}) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
const target = vi.hoisted(() => ({ leaf: {} as any }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => target } }))
// Real PTY, foreground process census, metadata and receipt readers. Only the
// tab association is supplied by the test rather than the app's 3s detector.
import { ptyManager } from './pty-manager'
const supported = process.platform === 'darwin' || process.platform === 'linux'
const uuid = '11111111-1111-4111-8111-111111111111'
let root: string
beforeAll(() => {
  if (!supported) return
  root = mkdtempSync(join(tmpdir(), 'hw-258-fixture-'))
  execFileSync('cc', [join(process.cwd(), 'src/test/fixtures/codex-launch.c'), '-o', join(root, 'codex')], {env: hermeticEnv(process.env), timeout: 20000})
  copyFileSync(join(root,'codex'),join(root,'brew'))
}, 30000) // Cold compiler startup can exceed Vitest's 10-second hook default.
afterAll(() => { if (root) rmSync(root, {recursive:true,force:true}) })
it.skipIf(!supported).each(['update', 'twice', 'first', 'all', 'normal'])('real fake codex executable: %s', async mode => {
  const dir = mkdtempSync(join(root, 'run-'))
  target.leaf = { codexSessionId: uuid, codexRolloutPath: join(dir,'rollout.jsonl'), cwd: dir }
  const id = ptyManager.create({ cwd: dir, kind:'codex', shell: '/bin/bash', fastShell: true, deferAutoCommand: true,
    autoCommand: `'${join(root,'codex')}' '${dir}' '${mode}' '${uuid}'` })
  const transcript: string[] = []
  const tap = (ptyManager.getSession(id) as any).pty.onData((data: string) => transcript.push(data))
  try {
    const shellDeadline = Date.now() + 15000
    while (!transcript.join('').includes('HW_FIXTURE_READY> ') && Date.now() < shellDeadline) await new Promise(r => setTimeout(r, 50))
    expect(transcript.join('')).toContain('HW_FIXTURE_READY> ')
    ptyManager.triggerDeferredAutoCommand(id)
    const result = await ptyManager.queueInput(id, 'the brief').delivery.catch((error: Error) => ({error: error.message}))
    const runs = Number(readFileSync(join(dir,'runs'),'utf8'))
    const bytes = existsSync(join(dir,'bytes')) ? readFileSync(join(dir,'bytes'),'utf8') : ''
    if (mode === 'twice') {
      expect(result).toMatchObject({error:'agent exited before ready'})
      expect(runs).toBe(2); expect(bytes).toBe('')
    } else {
      expect(result).toMatchObject({typed:true, submitted: mode !== 'all'})
      expect(runs).toBe(mode === 'update' ? 2 : 1)
      expect(bytes.split('the brief')).toHaveLength(2)
      expect(bytes.split('\r')).toHaveLength(mode === 'first' || mode === 'all' ? 3 : 2)
      if (mode === 'all') expect(result).toMatchObject({reason:'brief not taken'})
    }
  } finally { tap.dispose(); ptyManager.kill(id); rmSync(dir, {recursive:true,force:true}) }
}, 60000)
