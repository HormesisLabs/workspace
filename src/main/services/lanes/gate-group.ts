import { spawn, spawnSync } from 'child_process'

/**
 * 435 S4 r6 (the agent's ruling 1): a branch gate runs as its own process group (`detached`, so the shell leads a new
 * group). When the shell exits, or at the timeout, the WHOLE group is ended (TERM, then KILL) and waited for, so no
 * process the gate started outlives it. `settled: false` = a member was still alive after the wait. Known limits: a
 * process that deliberately leaves the group (`setsid`) is not followed; on Windows the tree is ended with `taskkill /T`
 * and only its exit status is known.
 */
const GROUP_TERM_MS = 2_000
const GROUP_WAIT_MS = 5_000
export function groupAlive(pid: number): boolean {
  try { process.kill(-pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException)?.code === 'EPERM' }
}
export async function endGroup(pid: number | undefined): Promise<boolean> {
  if (!pid) return true
  if (process.platform === 'win32') {
    const tk = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    return tk.status === 0 || tk.status === 128
  }
  const signal = (sig: NodeJS.Signals) => { try { process.kill(-pid, sig) } catch { /* gone */ } }
  signal('SIGTERM')
  const started = Date.now()
  let killed = false
  while (groupAlive(pid)) {
    if (Date.now() - started > GROUP_WAIT_MS) return false
    if (!killed && Date.now() - started > GROUP_TERM_MS) { signal('SIGKILL'); killed = true }
    await new Promise((res) => setTimeout(res, 50))
  }
  return true
}
export function runGroup(cmd: string, args: string[], cwd: string, timeout: number): Promise<{ ok: boolean; output: string; settled: boolean }> {
  return new Promise((res) => {
    const child = spawn(cmd, args, { cwd, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const add = (b: Buffer) => { if (output.length < 8 * 1024 * 1024) output += b.toString() }
    child.stdout?.on('data', add)
    child.stderr?.on('data', add)
    // The output's tail may arrive after 'exit'; both pipes close once the group is gone (bounded, below).
    const closed = new Promise<void>((bothClosed) => { let n = 0; const one = () => { if (++n === 2) bothClosed() }; child.stdout?.once('close', one); child.stderr?.once('close', one) })
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      // On 'exit', not 'close': a background process holding the pipes open must not keep the gate waiting.
      void endGroup(child.pid).then(async (settled) => {
        await Promise.race([closed, new Promise((r) => setTimeout(r, 1_000))])
        res({ ok, output, settled })
      })
    }
    const timer = setTimeout(() => { output += `\ngate timed out after ${Math.round(timeout / 1000)}s`; finish(false) }, timeout)
    child.on('error', (err) => { output += String(err); finish(false) })
    child.on('exit', (code) => finish(code === 0))
  })
}

