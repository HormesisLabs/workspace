import { mkdtempSync, existsSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runWithSecrets, type ExecInput } from './exec'
import { EXEC_SUPERVISOR } from './exec-supervisor'
import { SecretExecRuns } from './exec-runs'
import { addSecretForRedaction, resetRedactorForTest } from './redactor'

it.runIf(process.platform !== 'win32')('533 stopping the owner kills the group before a delayed side effect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-'))
  const controller = new AbortController()
  const input: ExecInput & { signal: AbortSignal } = {
    command: '(sleep 0.3; touch side-effect) & wait', cwd: dir,
    env: { PATH: '/usr/bin:/bin' }, secrets: { FAKE_KEY: 'FAKE-533-NOT-A-CREDENTIAL' },
    timeoutMs: 2000, signal: controller.signal,
  }
  try {
    const done = runWithSecrets(input)
    setTimeout(() => controller.abort(), 100)
    const result = await done
    await new Promise(resolve => setTimeout(resolve, 350))
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
    expect(result.signal).toBe('SIGKILL')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.platform !== 'win32')('533 app SIGKILL triggers watchdog cleanup, including grandchildren', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-crash-'))
  // This sacrificial owner represents Electron; all environments are synthetic.
  const ownerSource = `const {spawn}=require('node:child_process');
    const w=spawn(process.execPath,['-e',${JSON.stringify(EXEC_SUPERVISOR)}],{env:{PATH:'/bin:/usr/bin',FAKE_KEY:'FAKE-533-NOT-A-CREDENTIAL'},stdio:['ignore','ignore','ignore','ipc']});
    w.on('message',m=>{if(m.type==='pid'){w.send({type:'commit'});process.send(m)}});
    w.send({type:'start',cwd:process.argv[1],command:'touch started; (sleep 0.7; touch side-effect) & wait',timeoutMs:5000});`
  const owner = spawn(process.execPath, ['-e', ownerSource, dir], { env: { PATH: '/bin:/usr/bin' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }) // hermetic-env: explicit synthetic env
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('watchdog did not start')), 4000)
      owner.once('message', () => { clearTimeout(timer); resolve() })
    })
    for (let n = 0; n < 200 && !existsSync(join(dir, 'started')); n++) await new Promise(resolve => setTimeout(resolve, 10))
    expect(existsSync(join(dir, 'started'))).toBe(true)
    owner.kill('SIGKILL')
    await new Promise(resolve => setTimeout(resolve, 1000))
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
  } finally { owner.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.platform !== 'win32')('533 tracked retries run once, retain real exit, redact output and persist metadata only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-runs-'))
  const journal = join(dir, 'runs.json')
  const logs: string[] = []
  const runs = new SecretExecRuns(journal, l => logs.push(l))
  addSecretForRedaction('FAKE_KEY', 'FAKE-533-NOT-A-CREDENTIAL')
  const input: ExecInput = { command: 'printf x >> count; sleep 0.1; printf %s "$FAKE_KEY"; exit 7', cwd: dir, env: { PATH: '/bin:/usr/bin' }, secrets: { FAKE_KEY: 'FAKE-533-NOT-A-CREDENTIAL' }, timeoutMs: 3000 }
  try {
    const id = 'tracked-run-533-test'
    runs.start(id, 'p', 'pane', 'fingerprint', input, async () => {})
    runs.start(id, 'p', 'pane', 'fingerprint', input, async () => {})
    expect(runs.get(id, 'p', 'other-pane')).toBeUndefined()
    await runs.wait(id, 4000)
    expect(runs.get(id, 'p', 'pane')).toMatchObject({ state: 'exited', exitCode: 7, result: { stdout: '[secret:FAKE_KEY]' } })
    expect(readFileSync(join(dir, 'count'), 'utf8')).toBe('x')
    const stored = readFileSync(journal, 'utf8')
    expect(stored + logs.join('\n')).not.toContain('FAKE-533-NOT-A-CREDENTIAL')
    expect(stored).not.toContain('printf')
    expect(new SecretExecRuns(journal).get(id, 'p', 'pane')).toMatchObject({ state: 'exited', exitCode: 7, outputUnavailable: true })
  } finally { runs.stop(); resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.platform !== 'win32')('533 quit kills and blocks new starts; restart reports an unconfirmed outcome without signalling a stale PID', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-quit-'))
  const journal = join(dir, 'runs.json')
  const runs = new SecretExecRuns(journal)
  const input: ExecInput = { command: 'sleep 3; touch side-effect', cwd: dir, env: { PATH: '/bin:/usr/bin' }, secrets: {}, timeoutMs: 4000 }
  try {
    runs.start('quit-test-run-533', 'p', 'pane', 'f', input, async () => {})
    await new Promise(resolve => setTimeout(resolve, 150))
    const recovered = new SecretExecRuns(journal).get('quit-test-run-533', 'p', 'pane')
    expect(recovered).toMatchObject({ state: 'unknown-after-restart', action: expect.stringContaining('No stale PID') })
    runs.stop()
    await runs.wait('quit-test-run-533', 3000)
    expect(runs.get('quit-test-run-533', 'p', 'pane')).toMatchObject({ state: 'killed', reason: 'owner-stopped' })
    expect(() => runs.start('quit-new-run-5330', 'p', 'pane', 'f', input, async () => {})).toThrow('shutting down')
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
  } finally { runs.stop(); rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.platform === 'darwin')('533 the watchdog runs with Electron as Node, without launching the app', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-electron-'))
  const electron = createRequire(import.meta.url)('electron') as string
  try {
    const r = await runWithSecrets({ command: 'echo watchdog-ok', cwd: dir, env: { PATH: '/bin:/usr/bin' }, secrets: {}, timeoutMs: 4000, supervised: true,
      spawn: (_file, args, options) => spawn(electron, args, options), // hermetic-env: options contains explicit synthetic env
    })
    expect(r).toMatchObject({ exitCode: 0, stdout: 'watchdog-ok\n', killReason: null })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.platform !== 'win32')('533 a failed PID journal write prevents the command from starting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-journal-'))
  try {
    const r = await runWithSecrets({ command: 'touch side-effect', cwd: dir, env: { PATH: '/bin:/usr/bin' }, secrets: {}, timeoutMs: 4000, supervised: true,
      onSpawn: () => { throw new Error('synthetic journal failure') },
    })
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
    expect(r.killReason).toBe('owner-stopped')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.platform !== 'win32')('533 shell completion reaps background descendants that closed stdio', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-background-'))
  try {
    const r = await runWithSecrets({ command: '(sleep 0.3; touch side-effect) >/dev/null 2>&1 & exit 0', cwd: dir, env: { PATH: '/bin:/usr/bin' }, secrets: {}, timeoutMs: 4000, supervised: true })
    expect(r.exitCode).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('533 corrupt tracking metadata blocks new execution without overwriting evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-corrupt-'))
  const file = join(dir, 'runs.json')
  try {
    writeFileSync(file, 'broken-journal')
    const runs = new SecretExecRuns(file)
    expect(runs.list()[0]).toMatchObject({ state: 'unknown-after-restart', action: expect.stringContaining('refused') })
    expect(() => runs.start('corrupt-run-53300', 'p', 'pane', 'f', { command: 'true', cwd: dir, env: {}, secrets: {}, timeoutMs: 100 }, async () => {})).toThrow('journal unavailable')
    expect(readFileSync(file, 'utf8')).toBe('broken-journal')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.platform !== 'win32')('533 failed command-group registration prevents even an immediate side effect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-registration-'))
  try {
    const result = await runWithSecrets({ command: 'touch side-effect', cwd: dir,
      env: { PATH: '/bin:/usr/bin' }, secrets: { FAKE_KEY: 'synthetic-only' }, timeoutMs: 3000, supervised: true,
      onCommandPid: () => { throw new Error('synthetic registration failure') },
    })
    expect(result.killReason).toBe('owner-stopped')
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
