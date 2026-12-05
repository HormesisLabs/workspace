import { execFile } from 'child_process'
import { readdirSync, readFileSync, readlinkSync } from 'fs'
import { powershellExe } from '../win-tool-paths'
import { readWin32Processes } from '../win-process-table'

/**
 * Which local process is on the other end of an API request's TCP connection, its ancestry, and (macOS, Linux) the
 * pane id in its environment (529 provenance, the SHELL path: an agent's `curl` to the API carries no pane header
 * and no token, but it runs inside the pane's process tree, or, detached, still carries the pane's
 * HORMESIS_PANE_ID). Asked only on an effect route and only while some pane is link-tainted.
 *
 *   macOS   lsof -nP -iTCP:<port> -sTCP:ESTABLISHED -Fpn, then `ps -axo pid=,ppid=`, `ps -E -p <pid>`
 *   Linux   /proc/net/tcp{,6} → socket inode → /proc/<pid>/fd, /proc/<pid>/status, /proc/<pid>/environ
 *   Windows Get-NetTCPConnection (OwningProcess), Win32_Process for ancestry; no environment (Windows does not
 *           expose another process's environment without reading its memory): a detached process there is a known
 *           limit, stated in link/CLAUDE.md.
 * Null = could not tell, which the effect boundary treats as "refuse" while any pane is tainted (fail closed).
 */

export interface PeerProcess {
  pid: number
  /** The pid and its ancestors, nearest first (the pid itself first). */
  ancestry: number[]
  /** HORMESIS_PANE_ID from the process's environment, when readable. */
  envPaneSession: string | null
}

const run = (cmd: string, args: string[], timeout = 3000): Promise<string | null> =>
  new Promise((resolve) => execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, out) => resolve(err && !out ? null : String(out))))

/**
 * The pid holding the CLIENT end (`<clientPort>-><serverPort>`). Workspace itself may be it (an internal call).
 * Two different pids holding such a socket (a descriptor shared across a fork) is ambiguous: null (security review).
 */
export function parseLsofClient(out: string, clientPort: number, serverPort: number): number | null {
  let pid: number | null = null
  const owners = new Set<number>()
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid) {
      // n127.0.0.1:52000->127.0.0.1:7020 (also [::1]:52000->[::1]:7020)
      const m = /:(\d+)->.*:(\d+)$/.exec(line.slice(1))
      if (m && Number(m[1]) === clientPort && Number(m[2]) === serverPort) owners.add(pid)
    }
  }
  return owners.size === 1 ? [...owners][0] : null
}

/** The inode of the ESTABLISHED socket whose local port is the client's and remote port the server's; null when none or several. */
export function procNetInode(table: string, clientPort: number, serverPort: number): string | null {
  const local = `:${clientPort.toString(16).toUpperCase().padStart(4, '0')}`
  const remote = `:${serverPort.toString(16).toUpperCase().padStart(4, '0')}`
  const hits: string[] = []
  for (const line of table.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/)
    if (cols[1]?.endsWith(local) && cols[2]?.endsWith(remote) && cols[3] === '01') hits.push(cols[9])
  }
  return hits.length === 1 ? hits[0] : null
}

export function ancestryOf(pid: number, parents: Map<number, number>): number[] {
  const out: number[] = []
  let p: number | undefined = pid
  for (let i = 0; p && p > 1 && i < 64 && !out.includes(p); i++) { out.push(p); p = parents.get(p) }
  return out
}

export function parsePsTable(out: string): Map<number, number> {
  const m = new Map<number, number>()
  for (const line of out.split('\n')) {
    const [a, b] = line.trim().split(/\s+/).map(Number)
    if (Number.isInteger(a) && Number.isInteger(b)) m.set(a, b)
  }
  return m
}

/** HORMESIS_PANE_ID=<id> from `ps -E` output (macOS appends the environment to the command). */
export function envPaneFromPs(out: string): string | null {
  const m = /(?:^|\s)HORMESIS_PANE_ID=([A-Za-z0-9._:-]{1,80})(?=\s|$)/.exec(out)
  return m ? m[1] : null
}

async function darwin(clientPort: number, serverPort: number): Promise<PeerProcess | null> {
  const out = await run('lsof', ['-nP', `-iTCP:${clientPort}`, '-sTCP:ESTABLISHED', '-Fpn'])
  if (!out) return null
  const pid = parseLsofClient(out, clientPort, serverPort)
  if (!pid) return null
  if (pid === process.pid) return { pid, ancestry: [], envPaneSession: null }
  const table = await run('ps', ['-axo', 'pid=,ppid='])
  if (!table) return null
  const env = await run('ps', ['-E', '-ww', '-p', String(pid), '-o', 'command='])
  return { pid, ancestry: ancestryOf(pid, parsePsTable(table)), envPaneSession: env ? envPaneFromPs(env) : null }
}

function linux(clientPort: number, serverPort: number): PeerProcess | null {
  let inode: string | null = null
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    try { inode = procNetInode(readFileSync(f, 'utf8'), clientPort, serverPort) } catch { /* not there */ }
    if (inode) break
  }
  if (!inode) return null
  const parents = new Map<number, number>()
  let owner: number | null = null
  let owners = 0
  for (const name of readdirSync('/proc')) {
    const pid = Number(name)
    if (!Number.isInteger(pid)) continue
    try {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8')
      const pp = /PPid:\s+(\d+)/.exec(status)
      if (pp) parents.set(pid, Number(pp[1]))
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        try { if (readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${inode}]`) { owner = pid; owners += 1; break } } catch { /* raced */ }
      }
    } catch { /* gone or not ours */ }
  }
  if (!owner || owners !== 1) return null
  if (owner === process.pid) return { pid: owner, ancestry: [], envPaneSession: null }
  let env: string | null = null
  try { env = readFileSync(`/proc/${owner}/environ`, 'utf8').split('\0').find((e) => e.startsWith('HORMESIS_PANE_ID='))?.slice(17) ?? null } catch { /* not readable */ }
  return { pid: owner, ancestry: ancestryOf(owner, parents), envPaneSession: env }
}

async function win32(clientPort: number, serverPort: number): Promise<PeerProcess | null> {
  const out = await run(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', `(Get-NetTCPConnection -LocalPort ${clientPort} -RemotePort ${serverPort} -State Established -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`], 8000)
  const pid = Number(out?.trim())
  if (!Number.isInteger(pid) || pid <= 0) return null
  let rows: Awaited<ReturnType<typeof readWin32Processes>> = []
  try { rows = await readWin32Processes({ startedAfter: Date.now() }) } catch { return null }
  if (!rows.some((row) => row.pid === pid)) return null
  return { pid, ancestry: ancestryOf(pid, new Map(rows.map((r) => [r.pid, r.ppid]))), envPaneSession: null }
}

export async function peerProcessOf(clientPort: number, serverPort: number, platform: NodeJS.Platform = process.platform): Promise<PeerProcess | null> {
  try {
    if (platform === 'darwin') return await darwin(clientPort, serverPort)
    if (platform === 'linux') return linux(clientPort, serverPort)
    if (platform === 'win32') return await win32(clientPort, serverPort)
  } catch { /* fall through */ }
  return null
}
