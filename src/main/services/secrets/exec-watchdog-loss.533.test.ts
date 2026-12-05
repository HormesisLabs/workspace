import { mkdtempSync, existsSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runWithSecrets, type ExecInput } from './exec'
import { SecretExecRuns } from './exec-runs'

// Sonnet's probe, exercised through the real owner rather than the watchdog alone.
// The standalone watchdog cannot clean up after its own SIGKILL; the live owner must.
it.runIf(process.platform !== 'win32')('533 watchdog SIGKILL makes main kill the known group before a side effect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-watchdog-loss-'))
  const journal = join(dir, 'runs.json')
  const logs: string[] = []
  const runs = new SecretExecRuns(journal, line => logs.push(line))
  let watchdog = 0, command = 0
  const input: ExecInput = { command: 'touch started; (sleep 0.7; touch side-effect) & wait', cwd: dir,
    env: { PATH: '/bin:/usr/bin' }, secrets: { FAKE_KEY: 'FAKE-533-NOT-A-CREDENTIAL' }, timeoutMs: 5000 }
  try {
    runs.start('watchdog-loss-533-test', 'p', 'pane', 'f', input, async () => {}, i => runWithSecrets({ ...i,
      onSpawn: pid => { watchdog = pid; i.onSpawn?.(pid) },
      onCommandPid: pid => { command = pid; i.onCommandPid?.(pid) },
    }))
    for (let n = 0; n < 200 && !existsSync(join(dir, 'started')); n++) await new Promise(resolve => setTimeout(resolve, 10))
    expect(existsSync(join(dir, 'started'))).toBe(true)
    // Freeze the gate's own disconnect cleanup: this proves main's fallback.
    process.kill(command, 'SIGSTOP')
    process.kill(watchdog, 'SIGKILL')
    await runs.wait('watchdog-loss-533-test', 3000)
    await new Promise(resolve => setTimeout(resolve, 900))
    expect(command).toBeGreaterThan(0)
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
    const view = runs.get('watchdog-loss-533-test', 'p', 'pane')!
    expect(view).toMatchObject({ state: 'killed', reason: 'supervisor-lost', exitCode: null,
      action: expect.stringContaining('SIGKILL sent'), result: { cleanupOutcome: 'signal-sent' } })
    expect(new SecretExecRuns(journal).get('watchdog-loss-533-test', 'p', 'pane')).toMatchObject({ state: 'killed', action: view.action })
    expect(readFileSync(journal, 'utf8') + logs.join('\n')).not.toContain('FAKE-533-NOT-A-CREDENTIAL')
  } finally {
    runs.stop()
    if (command) try { process.kill(-command, 'SIGKILL') } catch { /* already reaped */ }
    if (watchdog) try { process.kill(watchdog, 'SIGKILL') } catch { /* already reaped */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

it.runIf(process.platform !== 'win32')('533 failed fallback kill remains unknown and records failure without error text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-kill-failure-'))
  const runs = new SecretExecRuns()
  const realKill = process.kill.bind(process)
  let watchdog = 0, command = 0
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (command && pid === -command && signal === 'SIGKILL') throw Object.assign(new Error('FAKE-SECRET-ERROR'), { code: 'EPERM' })
    return realKill(pid, signal)
  })
  try {
    runs.start('watchdog-failed-5330', 'p', 'pane', 'f', { command: 'sleep 5', cwd: dir, env: { PATH: '/bin:/usr/bin' }, secrets: {}, timeoutMs: 6000 }, async () => {}, i => runWithSecrets({ ...i,
      onSpawn: pid => { watchdog = pid; i.onSpawn?.(pid) },
      onCommandPid: pid => { command = pid; i.onCommandPid?.(pid); realKill(watchdog, 'SIGKILL') },
    }))
    await runs.wait('watchdog-failed-5330', 3000)
    const view = runs.get('watchdog-failed-5330', 'p', 'pane')!
    expect(view).toMatchObject({ state: 'unknown-after-restart', action: expect.stringContaining('could not'), result: { cleanupOutcome: 'failed', exitCode: null, signal: null } })
    expect(JSON.stringify(view)).not.toContain('FAKE-SECRET-ERROR')
    expect(kill.mock.calls.filter(([pid, signal]) => pid === -command && signal === 'SIGKILL')).toHaveLength(1)
  } finally {
    kill.mockRestore()
    runs.stop()
    if (command) try { realKill(-command, 'SIGKILL') } catch { /* already reaped */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

it.runIf(process.platform !== 'win32')('review: watchdog loss before reporting the command PID cannot leave side effects running', async () => {
  const { spawn } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'hw533-before-pid-'))
  const runs = new SecretExecRuns()
  try {
    runs.start('pre-pid-loss-533-test', 'p', 'pane', 'f', {
      command: 'sleep 0.5; touch side-effect', cwd: dir,
      env: { PATH: '/bin:/usr/bin' }, secrets: { FAKE_KEY: 'synthetic-only' }, timeoutMs: 2000,
    }, async () => {}, i => runWithSecrets({ ...i, spawn: (file, args, options) => {
      const injected = args.map(a => a.includes("if (process.connected) process.send({ type: 'pid'")
        ? a.replace("if (process.connected) process.send({ type: 'pid', pid: child.pid });",
          "require('node:fs').writeFileSync(require('node:path').join(m.cwd, 'command-pid'), String(child.pid)); process.kill(process.pid, 'SIGKILL');") : a)
      return spawn(file, injected, options) // synthetic env provided by the real runner
    } }))
    await runs.wait('pre-pid-loss-533-test', 3000)
    await new Promise(resolve => setTimeout(resolve, 700))
    expect(runs.get('pre-pid-loss-533-test', 'p', 'pane')).toMatchObject({ state: 'unknown-after-restart', result: { cleanupOutcome: 'pid-unavailable' } })
    expect(existsSync(join(dir, 'side-effect'))).toBe(false)
    const gatedPid = Number(readFileSync(join(dir, 'command-pid'), 'utf8'))
    let alive = true
    for (let attempt = 0; attempt < 100 && alive; attempt++) {
      try { process.kill(gatedPid, 0) } catch { alive = false }
      if (alive) await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(alive).toBe(false)
  } finally {
    runs.stop()
    const pidFile = join(dir, 'command-pid')
    if (existsSync(pidFile)) try { process.kill(-Number(readFileSync(pidFile, 'utf8')), 'SIGKILL') } catch { /* already gone */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

it('533 lost gate outcome remains unknown and warns against repeating completed effects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw533-gate-outcome-'))
  const journal = join(dir, 'runs.json')
  const runs = new SecretExecRuns(journal)
  try {
    runs.start('gate-outcome-533-test', 'p', 'pane', 'f', {
      command: 'synthetic command', cwd: dir, env: {}, secrets: {}, timeoutMs: 1000,
    }, async () => {}, async () => ({
      exitCode: null, signal: 'SIGKILL', timedOut: false, stdout: '', stderr: '',
      truncated: false, redacted: 0, durationMs: 1, killReason: 'command-gate-lost',
    }))
    await runs.wait('gate-outcome-533-test', 1000)
    const expected = { state: 'unknown-after-restart', reason: 'command-gate-lost',
      action: expect.stringContaining('Do not repeat the command.') }
    expect(runs.get('gate-outcome-533-test', 'p', 'pane')).toMatchObject(expected)
    expect(new SecretExecRuns(journal).get('gate-outcome-533-test', 'p', 'pane')).toMatchObject(expected)
  } finally { runs.stop(); rmSync(dir, { recursive: true, force: true }) }
})
