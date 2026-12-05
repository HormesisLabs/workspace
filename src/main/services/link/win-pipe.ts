import { spawn as nodeSpawn, type ChildProcess } from 'child_process'
import { Duplex } from 'stream'

/**
 * The Windows gateway pipe with a CURRENT-USER-ONLY security descriptor (529 r1, brief "Windows" item 1).
 *
 * Node cannot set a pipe's DACL: libuv calls CreateNamedPipeW with no security attributes, and the default descriptor
 * "grant[s] full control to the LocalSystem account, administrators, and the creator owner [and] read access to
 * members of the Everyone group and the anonymous account" (Win32 docs, CreateNamedPipeW, lpSecurityAttributes). So
 * on Windows every pipe INSTANCE is created by a small Windows PowerShell 5.1 acceptor with .NET Framework's
 * `NamedPipeServerStream(name, InOut, MaxAllowedServerInstances, Byte, Asynchronous, in, out, PipeSecurity)`
 * (learn.microsoft.com, System.IO.Pipes.NamedPipeServerStream constructor with PipeSecurity; PipeSecurity /
 * PipeAccessRule). The PipeSecurity has ONE allow rule, FullControl for the current user's SID, and inheritance off
 * (`SetAccessRuleProtection($true, $false)`): no Everyone, no anonymous, no other user. The acceptor waits for ONE
 * client, says so on stderr, and relays the pipe to its own stdio (an anonymous pipe only this process holds), which
 * the gateway treats as the connection; the gateway token proof then runs over it exactly as over a unix socket.
 * One acceptor always waits; the next one starts when it connects. Windows PowerShell 5.1 ships with Windows 10/11.
 */

/** The acceptor. Reads the pipe's short name from HW_LINK_PIPE. Kept ASCII; sent as -EncodedCommand (no file, no policy). */
export const PIPE_ACCEPTOR_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$name = $env:HW_LINK_PIPE',
  '$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
  '$sec = New-Object System.IO.Pipes.PipeSecurity',
  '$sec.SetAccessRuleProtection($true, $false)',
  '$rule = New-Object System.IO.Pipes.PipeAccessRule($user, [System.IO.Pipes.PipeAccessRights]::FullControl, [System.Security.AccessControl.AccessControlType]::Allow)',
  '$sec.AddAccessRule($rule)',
  '$pipe = New-Object System.IO.Pipes.NamedPipeServerStream($name, [System.IO.Pipes.PipeDirection]::InOut, -1, [System.IO.Pipes.PipeTransmissionMode]::Byte, [System.IO.Pipes.PipeOptions]::Asynchronous, 65536, 65536, $sec)',
  "[Console]::Error.WriteLine('ready')",
  '$pipe.WaitForConnection()',
  "[Console]::Error.WriteLine('connected')",
  '$out = [Console]::OpenStandardOutput()',
  '$in = [Console]::OpenStandardInput()',
  '$a = $pipe.CopyToAsync($out)',
  '$b = $in.CopyToAsync($pipe)',
  '[void][System.Threading.Tasks.Task]::WaitAny(@($a, $b))',
  '$pipe.Dispose()',
].join('\n')

/** `\\.\pipe\hormesis-link-…` → `hormesis-link-…` (what NamedPipeServerStream takes). */
export function pipeShortName(address: string): string {
  const m = /^\\\\[.?]\\pipe\\(.+)$/.exec(address)
  if (!m || !/^[A-Za-z0-9._-]{1,200}$/.test(m[1])) throw new Error('not a named pipe address this gateway makes')
  return m[1]
}

export function powershellArgs(script: string = PIPE_ACCEPTOR_SCRIPT): string[] {
  return ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
}

type SpawnFn = (cmd: string, args: string[], opts: { stdio: ['pipe', 'pipe', 'pipe']; env: NodeJS.ProcessEnv; windowsHide: boolean }) => ChildProcess

export interface PipeAcceptorOptions {
  address: string
  spawn?: SpawnFn
  powershell?: string
  onConnection(stream: Duplex): void
  onProblem?(why: string): void
  /** Give up re-spawning after this many acceptors died without a client in a row. */
  maxFailures?: number
}

/** Keeps exactly one acceptor waiting; each connected acceptor is handed over as a Duplex over its stdio. */
export class WindowsPipeAcceptor {
  private waiting: ChildProcess | null = null
  private readonly live = new Set<ChildProcess>()
  private stopped = false
  private failures = 0
  private readonly spawnFn: SpawnFn
  private readonly name: string

  constructor(private readonly o: PipeAcceptorOptions) {
    this.spawnFn = o.spawn ?? (nodeSpawn as unknown as SpawnFn)
    this.name = pipeShortName(o.address)
  }

  /** Resolves once the first acceptor says `ready` (the pipe exists, current-user-only). */
  start(): Promise<void> {
    return new Promise((resolve, reject) => this.next({ resolve, reject }))
  }

  private next(first?: { resolve: () => void; reject: (e: Error) => void }): void {
    if (this.stopped) return
    const child = this.spawnFn(this.o.powershell ?? 'powershell.exe', powershellArgs(), {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, windir: process.env.windir, PATH: process.env.PATH, HW_LINK_PIPE: this.name },
      windowsHide: true,
    })
    this.waiting = child
    this.live.add(child)
    let said = ''
    let connected = false
    let ready = false
    const readyTimer = setTimeout(() => { if (!ready) { this.o.onProblem?.('acceptor-timeout'); try { child.kill() } catch { /* gone */ } } }, 15_000)
    readyTimer.unref?.()
    child.stderr?.on('data', (d: Buffer) => {
      said += d.toString('utf8')
      if (!ready && /(^|\n)ready\r?\n/.test(said)) { ready = true; clearTimeout(readyTimer); this.failures = 0; first?.resolve() }
      if (!connected && /(^|\n)connected\r?\n/.test(said)) {
        connected = true
        if (this.waiting === child) this.waiting = null
        this.next()
        const stream = Duplex.from({ readable: child.stdout!, writable: child.stdin! } as unknown as Parameters<typeof Duplex.from>[0])
        stream.on('error', () => { /* the client left */ })
        child.stdin?.on('error', () => { /* the client left */ })
        child.stdout?.on('error', () => { /* destroying the wrapper errors it (AbortError) */ })
        stream.on('close', () => { try { child.kill() } catch { /* gone */ } })
        try { this.o.onConnection(stream) } catch { try { child.kill() } catch { /* gone */ } }
      }
      if (said.length > 4096) said = said.slice(-1024)
    })
    child.on('error', (e) => { this.o.onProblem?.(`acceptor-spawn: ${e.message}`) })
    child.on('exit', () => {
      clearTimeout(readyTimer)
      this.live.delete(child)
      if (this.waiting === child) this.waiting = null
      if (connected || this.stopped) return
      this.failures += 1
      if (!ready && first) { first.reject(new Error(`the pipe acceptor did not start: ${said.trim().slice(0, 200) || 'no output'}`)); return }
      if (this.failures >= (this.o.maxFailures ?? 5)) { this.o.onProblem?.('acceptor-gave-up'); return }
      const t = setTimeout(() => this.next(), 1000 * this.failures)
      t.unref?.()
    })
  }

  stop(): void {
    this.stopped = true
    for (const c of this.live) { try { c.kill() } catch { /* gone */ } }
    this.live.clear()
    this.waiting = null
  }
}
