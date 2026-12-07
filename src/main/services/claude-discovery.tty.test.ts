import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, execFile, type ChildProcess } from 'child_process'
import { mkdtempSync, symlinkSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { agentOwnsForeground } from './claude-discovery'
import { hermeticEnv } from '../../shared/hermetic-env'

const execFileP = promisify(execFile) // hermetic-env: called only through run(), which passes it
const run = (file: string, args: string[]) => execFileP(file, args, { env: hermeticEnv(process.env) })

/**
 * REAL-WORLD integration for the queue-input readiness signal — no mocks.
 *
 * The unit tests (claude-discovery.foreground.test.ts) lock the resolution
 * logic against synthetic process tables; every readiness bug so far lived on
 * the other side of that boundary — the real ps output format, the real
 * kernel's foreground bookkeeping. So this spawns an actual pty (`script`),
 * runs a fake `claude` on it (a symlink to the running node, holding a timer;
 * execve sets comm from the path's last component, so the kernel reports it
 * as "claude"), and
 * asserts agentOwnsForeground flips exactly when the kernel's routing does.
 *
 * If the ps column layout, the tpgid parse, or the foreground resolution ever
 * drift from reality, this is the test that goes red — the unit tests, by
 * construction, cannot.
 *
 * Unix-only (tpgid is a POSIX tty concept; the gate refuses cleanly on
 * Windows either way).
 */
const d = process.platform === 'win32' ? describe.skip : describe

/** Poll until `fn` returns `want`, or time out. Real processes need real
 *  settle time (script fork + exec + the 750ms ps-snapshot memo). */
async function eventually(fn: () => Promise<boolean>, want: boolean, ms = 8000): Promise<boolean> {
  const start = Date.now()
  for (;;) {
    if ((await fn()) === want) return true
    if (Date.now() - start >= ms) return false
    await new Promise((r) => setTimeout(r, 200))
  }
}

/** Run `cmd` under a REAL pty. Python's pty module rather than `script`:
 *  BSD script refuses a non-tty stdin (vitest hands us a socketpair), while
 *  pty.spawn allocates the pty unconditionally and puts the child in a fresh
 *  session with it as controlling terminal — the same shape as a pane. */
function spawnUnderPty(cmd: string): ChildProcess {
  return spawn(
    'python3',
    ['-c', 'import pty,sys; pty.spawn(["bash","-c",sys.argv[1]])', cmd],
    { stdio: ['pipe', 'ignore', 'ignore'], env: hermeticEnv(process.env) },
  )
}

/** The shell/leader process `script` spawned onto the pty — the analogue of
 *  the pane's shell pid that production passes to agentOwnsForeground. */
async function ptyChildPid(scriptPid: number): Promise<number | null> {
  if (process.platform === 'win32') throw new Error('POSIX ps/tty helper; suite skips Windows')
  const { stdout } = await run('ps', ['-axo', 'pid,ppid'])
  for (const line of stdout.split('\n').slice(1)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)$/)
    if (m && Number(m[2]) === scriptPid) return Number(m[1])
  }
  return null
}

d('agentOwnsForeground against a real tty (no mocks)', () => {
  let dir: string
  const children: ChildProcess[] = []

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-fg-'))
    // execve names the process after the path it was invoked by, so this
    // node IS "claude" as far as the kernel's comm is concerned. Not a symlink
    // to /bin/sleep (#41): uutils coreutils (Ubuntu 26.04's default) is a
    // multi-call binary that dispatches on argv[0] and refuses to run as
    // "claude" ("Security violation: Requested utility `claude` does not match
    // executable name"). node ignores argv[0], and it is always present here.
    symlinkSync(process.execPath, join(dir, 'claude'))
    writeFileSync(join(dir, 'hold.js'), 'setTimeout(() => {}, Number(process.argv[2]) * 1000)\n')
  })

  const panePids: number[] = []

  afterAll(() => {
    // The pty child lives in its OWN session (pty.spawn setsid), so killing
    // the python parent alone would orphan it — kill both explicitly.
    for (const pid of panePids) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
    for (const c of children) {
      try {
        c.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }
    rmSync(dir, { recursive: true, force: true })
  })

  async function spawnPane(cmd: string): Promise<number> {
    const proc = spawnUnderPty(cmd)
    children.push(proc)
    let child: number | null = null
    await eventually(async () => {
      child = await ptyChildPid(proc.pid!)
      return child != null
    }, true)
    expect(child, 'pty helper never produced a child').not.toBeNull()
    panePids.push(child!)
    return child!
  }

  it('sees a path-launched claude with argv0 longer than 16 bytes take the pty foreground', async () => {
    expect(`${dir}/claude`.length).toBeGreaterThan(16)
    const pane = await spawnPane(`${dir}/claude ${dir}/hold.js 60`)
    expect(await eventually(() => agentOwnsForeground(pane, 'claude'), true)).toBe(true)
    // And the discriminator holds on real data too: this is not a codex.
    expect(await agentOwnsForeground(pane, 'codex')).toBe(false)
  }, 20_000)

  it('never claims a bare pty running something else (the #91 shape)', async () => {
    const pane = await spawnPane('sleep 60')
    // Positive control first — the pid must be checkable at all, otherwise
    // "false" would also pass for a dead pid and prove nothing.
    expect(pane).toBeGreaterThan(0)
    // Give the world a beat (and the snapshot memo a refresh), then ask.
    await new Promise((r) => setTimeout(r, 1200))
    expect(await agentOwnsForeground(pane, 'claude')).toBe(false)
  }, 20_000)

  it('loses ownership when the fake claude exits and the pty moves on', async () => {
    // claude runs 3s, then the same pty runs a plain sleep — the kernel
    // reroutes input, and the signal must follow it down.
    const pane = await spawnPane(`${dir}/claude ${dir}/hold.js 3; sleep 60`)
    expect(await eventually(() => agentOwnsForeground(pane, 'claude'), true)).toBe(true)
    expect(await eventually(() => agentOwnsForeground(pane, 'claude'), false, 12_000)).toBe(true)
  }, 30_000)
})
