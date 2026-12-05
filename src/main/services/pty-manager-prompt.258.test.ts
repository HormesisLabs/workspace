import { it, expect, vi, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, existsSync, rmSync, copyFileSync } from 'fs'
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
// Real PTY, foreground census and receipt readers; discovery enumerates only
// this fixture's actual file. Receipt confirmation must not bind the pane.
vi.mock('./codex-discovery', async original => ({
  ...await original<typeof import('./codex-discovery')>(),
  findCodexSessionsForCwd: async () => existsSync(target.leaf.codexRolloutPath)
    ? [{sessionId:uuid,rolloutPath:target.leaf.codexRolloutPath,startedAtMs:Date.now()}] : [],
}))
import { ptyManager } from './pty-manager'
const supported = process.platform === 'darwin' || process.platform === 'linux'
const uuid = '11111111-1111-4111-8111-111111111111'
let root: string
beforeAll(() => {
  if (!supported) return
  root = mkdtempSync(join(tmpdir(), 'hw-258-verify-prompt-'))
  execFileSync('cc', [join(process.cwd(), 'src/test/fixtures/codex-prompt.c'), '-o', join(root, 'codex')], {env: hermeticEnv(process.env), timeout: 20000})
  copyFileSync(join(root,'codex'), join(root,'brew'))
}, 30000) // Cold compiler startup can exceed Vitest's 10-second hook default.
afterAll(() => { if (root) rmSync(root, {recursive:true,force:true}) })
it.skipIf(!supported)('VERIFIER real update MENU (bracketed paste on, no brew child yet): the brief must not go into the menu', async () => {
  const dir = mkdtempSync(join(root, 'run-'))
  target.leaf = { codexSessionId: undefined, codexRolloutPath: join(dir,'rollout.jsonl'), cwd: dir }
  const id = ptyManager.create({ cwd: dir, kind:'codex', shell: '/bin/bash', fastShell: true, deferAutoCommand: true,
    autoCommand: `'${join(root,'codex')}' '${dir}' prompt '${uuid}'` })
  const transcript:string[]=[]
  const tap=(ptyManager.getSession(id) as any).pty.onData((data:string)=>transcript.push(data))
  try {
    const shellDeadline = Date.now() + 15000
    while (!transcript.join('').includes('HW_FIXTURE_READY> ') && Date.now() < shellDeadline) await new Promise(r => setTimeout(r, 50))
    expect(transcript.join('')).toContain('HW_FIXTURE_READY> ')
    ptyManager.triggerDeferredAutoCommand(id)
    const pending = ptyManager.queueInput(id, 'the brief').delivery.catch((error: Error) => ({error:error.message}))
    expect(await ptyManager.waitForCodexStartupScreen(id)).toBe('settled')
    expect(ptyManager.agentDialog(id)?.kind).toBe('codex-update')
    const deadline=Date.now()+30000
    while (!existsSync(join(dir,'runs')) && Date.now()<deadline) await new Promise(r=>setTimeout(r,250))
    if (!existsSync(join(dir,'runs'))) console.log('LAUNCH TRANSCRIPT',transcript.join(''))
    expect(existsSync(join(dir,'runs'))).toBe(true)
    await new Promise(r=>setTimeout(r,5000))
    const beforeHuman = existsSync(join(dir,'bytes-run1')) ? readFileSync(join(dir,'bytes-run1'),'utf8') : ''
    expect(existsSync(join(dir,'runs'))).toBe(true)
    expect(ptyManager.agentDialog(id)?.kind).toBe('codex-update')
    expect(beforeHuman).toBe('')
    expect(ptyManager.getSession(id)?.launchReady).not.toBe(true)
    ptyManager.write(id,'\r') // Only the human chooses Update now.
    await new Promise(r=>setTimeout(r,12000))
    expect(Number(readFileSync(join(dir,'runs'),'utf8'))).toBe(2)
    expect(existsSync(join(dir,'bytes-run2'))).toBe(true)
    const result = await pending
    expect(result).toMatchObject({typed:true,submitted:true})
    const runs = Number(readFileSync(join(dir,'runs'),'utf8'))
    const run1 = existsSync(join(dir,'bytes-run1')) ? readFileSync(join(dir,'bytes-run1'),'utf8') : ''
    const run2 = existsSync(join(dir,'bytes-run2')) ? readFileSync(join(dir,'bytes-run2'),'utf8') : ''
    const s = ptyManager.getSession(id) as any
    console.log('VERIFIER-OBSERVED', JSON.stringify({ result, runs, run1HasBrief: run1.includes('the brief'), run1Bytes: JSON.stringify(run1), run2HasBrief: run2.includes('the brief'), launchReady: s?.launchReady, launchFailure: s?.launchFailure, briefFailure: s?.briefFailure }))
    expect(run1).toBe('\r') // the explicit human answer is the only run-1 input
    expect(run1.includes('the brief')).toBe(false)        // never typed into the updater menu
    expect(runs).toBe(2)                                   // relaunched once after the update
    expect(run2.split('the brief')).toHaveLength(2)        // landed once in the real TUI
  } finally { tap.dispose(); ptyManager.kill(id); rmSync(dir, {recursive:true,force:true}) }
}, 120000)
