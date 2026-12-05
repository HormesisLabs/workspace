import { it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'fs'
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
const target = vi.hoisted(() => ({ leaf: {} as any, sibling: '' }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => target } }))
// Real PTY, foreground census and receipt readers; discovery enumerates only
// this fixture's actual file. Receipt confirmation must not bind the pane.
vi.mock('./codex-discovery', async original => ({
  ...await original<typeof import('./codex-discovery')>(),
  findCodexSessionsForCwd: async () => [
    ...(existsSync(target.leaf.codexRolloutPath) ? [{sessionId:uuid,rolloutPath:target.leaf.codexRolloutPath,startedAtMs:Date.now()}] : []),
    ...(existsSync(target.sibling) ? [{sessionId:'22222222-2222-4222-8222-222222222222',rolloutPath:target.sibling,startedAtMs:Date.now()}] : []),
  ],
}))
import { ptyManager } from './pty-manager'
const supported = process.platform === 'darwin' || process.platform === 'linux'
const uuid = '11111111-1111-4111-8111-111111111111'
let root: string
beforeAll(() => {
  if (!supported) return
  root = mkdtempSync(join(tmpdir(), 'hw-258-fixture-'))
  execFileSync('cc', [join(process.cwd(), 'src/test/fixtures/codex-lazy.c'), '-o', join(root, 'codex')], {env: hermeticEnv(process.env), timeout: 20000})
}, 30000) // Cold compiler startup can exceed Vitest's 10-second hook default.
afterAll(() => { if (root) rmSync(root, {recursive:true,force:true}) })
it.skipIf(!supported).each(['normal', 'unbound', 'first', 'all', 'sibling'])('VERIFIER lazy-rollout codex (real 0.159.2 behaviour): %s', async mode => {
  const dir = mkdtempSync(join(root, 'run-'))
  target.sibling = join(dir,'sibling.jsonl')
  target.leaf = { codexSessionId: mode === 'unbound' ? undefined : uuid, codexRolloutPath: join(dir,'rollout.jsonl'), cwd: dir }
  const id = ptyManager.create({ cwd: dir, kind:'codex', shell: '/bin/bash', fastShell: true, deferAutoCommand: true,
    autoCommand: `'${join(root,'codex')}' '${dir}' '${mode === 'sibling' ? 'first' : mode}' '${uuid}'` })
  const transcript: string[] = []
  const tap = (ptyManager.getSession(id) as any).pty.onData((data: string) => transcript.push(data))
  try {
    const shellDeadline = Date.now() + 15000
    while (!transcript.join('').includes('HW_FIXTURE_READY> ') && Date.now() < shellDeadline) await new Promise(r => setTimeout(r, 50))
    expect(transcript.join('')).toContain('HW_FIXTURE_READY> ')
    ptyManager.triggerDeferredAutoCommand(id)
    const pending = ptyManager.queueInput(id, 'the brief').delivery.catch((error: Error) => ({error: error.message}))
    if (mode === 'sibling') {
      const deadline = Date.now() + 15000
      while ((!existsSync(join(dir,'bytes')) || !readFileSync(join(dir,'bytes'),'utf8').includes('\r')) && Date.now() < deadline) await new Promise(r => setTimeout(r,50))
      expect(readFileSync(join(dir,'bytes'),'utf8')).toContain('\r')
      // B accepts a distinct brief while A's first Enter was dropped. A's
      // empty-file retry must be suppressed by B's late real rollout.
      writeFileSync(target.sibling,JSON.stringify({type:'session_meta',payload:{id:'22222222-2222-4222-8222-222222222222',cwd:dir,source:'cli'}})+'\n'+JSON.stringify({type:'response_item',timestamp:Date.now(),payload:{type:'message',role:'user',content:[{type:'input_text',text:'sibling brief'}]}})+'\n')
    }
    const result = await pending
    const runs = Number(readFileSync(join(dir,'runs'),'utf8'))
    const bytes = existsSync(join(dir,'bytes')) ? readFileSync(join(dir,'bytes'),'utf8') : ''
    if (mode === 'twice') {
      expect(result).toMatchObject({error:'agent exited before ready'})
      expect(runs).toBe(2); expect(bytes).toBe('')
    } else {
      expect(result).toMatchObject({typed:true, submitted: mode !== 'all' && mode !== 'sibling'})
      expect(runs).toBe(mode === 'update' ? 2 : 1)
      expect(bytes.split('the brief')).toHaveLength(2)
      expect(bytes.split('\r')).toHaveLength(mode === 'first' || mode === 'all' ? 3 : 2)
      if (mode === 'all' || mode === 'sibling') expect(result).toMatchObject({reason:'brief not taken'})
    }
  } finally { tap.dispose(); ptyManager.kill(id); rmSync(dir, {recursive:true,force:true}) }
}, 100000)
