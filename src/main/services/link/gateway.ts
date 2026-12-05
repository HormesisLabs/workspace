import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, statSync, unlinkSync } from 'fs'
import { createConnection, createServer, type Server } from 'net'
import type { Duplex } from 'stream'
import { WindowsPipeAcceptor, type PipeAcceptorOptions } from './win-pipe'
import { join } from 'path'
import { writeFileAtomic } from './atomic-file'

/**
 * The answering side's door (529, plan §4 "Transport"; brief "Windows" item 1). One interface, two addresses:
 *   - macOS / Linux: a unix socket in a 0700 folder, the socket itself 0600 (owner and mode checked at start);
 *   - Windows: a named pipe `\\.\pipe\hormesis-link-<workspaceId>-<random>`.
 * No TCP port is ever opened: sshd is the only listener, and its forced command (`hormesis-link`) is the only thing
 * that connects here, from the same user.
 *
 * Before a single link frame is read, both ends prove they know the gateway TOKEN, which only the descriptor file
 * holds (`<userData>/link/gateway.json`, 0600, in the user's own profile): the gateway sends a nonce, the helper
 * answers with a MAC and its own nonce, the gateway answers with a MAC over both. That token is a
 * second check, never the access boundary: on Windows the pipe itself is current-user-only, every instance created
 * by the PowerShell acceptor with an explicit PipeSecurity (win-pipe.ts), because the descriptor libuv would give a
 * Node-made pipe grants Everyone read access (CreateNamedPipe docs). The random suffix plus the gateway's own MAC
 * means a pipe squatted in our name learns nothing (the helper refuses it).
 *
 * The helper reports `via` (ssh when sshd started it), which pairing binds: over ssh the dialler must report the
 * host key it saw, and it must be one of this machine's own.
 */

export const GATEWAY_HANDSHAKE_MS = 5_000
const MAX_GATEWAY_LINE = 1024
/** macOS sun_path is 104 bytes; Linux 108. Keep under both, with room for the terminator. */
const MAX_UNIX_PATH = 100

export interface GatewayDescriptor { v: 1; address: string; token: string; pid: number; ws: string }

export function gatewayAddress(input: { platform: NodeJS.Platform; userData: string; workspaceId: string; tmpdir: string; random?: string }): string {
  const rand = input.random ?? randomBytes(6).toString('hex')
  if (input.platform === 'win32') return `\\\\.\\pipe\\hormesis-link-${input.workspaceId}-${rand}`
  const inUserData = join(input.userData, 'link', 'run', 'gw.sock')
  if (Buffer.byteLength(inUserData) <= MAX_UNIX_PATH) return inUserData
  const short = createHash('sha256').update(input.userData).digest('hex').slice(0, 10)
  return join(input.tmpdir, `hwl-${short}`, 'gw.sock')
}

const mac = (token: string, label: string, ...parts: string[]): string => {
  const h = createHmac('sha256', Buffer.from(token, 'base64url')).update(label).update('\0')
  for (const p of parts) h.update(p)
  return h.digest('base64url')
}

function same(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false
  const x = Buffer.from(a, 'base64url'), y = Buffer.from(b, 'base64url')
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}

/**
 * The helper's proof line, or null for anything else: a plain JSON object with exactly `gw: 1`, `mac`, `cnonce`, `via`
 * of the allowed types and sizes (no other key). `null`, arrays, numbers, strings and deep nesting are all null here.
 */
export function parseProof(line: string): { mac: string; cnonce: string; via: 'ssh' | 'local' } | null {
  let raw: unknown
  try { raw = JSON.parse(line) } catch { return null }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) return null
  const o = raw as Record<string, unknown>
  const keys = Object.keys(o)
  if (keys.length !== 4 || !['gw', 'mac', 'cnonce', 'via'].every((k) => Object.prototype.hasOwnProperty.call(o, k))) return null
  if (o.gw !== 1) return null
  if (typeof o.mac !== 'string' || o.mac.length < 16 || o.mac.length > 64) return null
  if (typeof o.cnonce !== 'string' || o.cnonce.length < 16 || o.cnonce.length > 64 || !/^[A-Za-z0-9_-]+$/.test(o.cnonce)) return null
  if (o.via !== 'ssh' && o.via !== 'local') return null
  return { mac: o.mac, cnonce: o.cnonce, via: o.via }
}

export interface GatewayConnection {
  socket: Duplex
  via: 'ssh' | 'local'
  /** Bytes the helper sent after its proof, before the session took the socket. */
  head: Buffer
}

export interface GatewayOptions {
  userData: string
  workspaceId: string
  platform?: NodeJS.Platform
  tmpdir: string
  onConnection(conn: GatewayConnection): void
  onRefused?(why: string): void
  /** Windows: how pipe instances are made (default: the PowerShell acceptor with a current-user-only DACL). A seam
   *  for tests on other systems; there is NO fallback to a pipe Node creates with the default descriptor. */
  windowsAcceptor?(o: PipeAcceptorOptions): { start(): Promise<void>; stop(): void }
}

/** Start the gateway; resolves once it listens and the descriptor is written. */
export class LinkGateway {
  private server: Server | null = null
  private acceptor: { start(): Promise<void>; stop(): void } | null = null
  private readonly sockets = new Set<Duplex>()
  private token = randomBytes(32).toString('base64url')
  readonly address: string
  readonly descriptorPath: string
  private readonly platform: NodeJS.Platform

  constructor(private readonly opts: GatewayOptions) {
    this.platform = opts.platform ?? process.platform
    this.address = gatewayAddress({ platform: this.platform, userData: opts.userData, workspaceId: opts.workspaceId, tmpdir: opts.tmpdir })
    this.descriptorPath = join(opts.userData, 'link', 'gateway.json')
  }

  async start(): Promise<void> {
    if (this.platform === 'win32') {
      // Every pipe instance is made with a current-user-only security descriptor (win-pipe.ts). Fail closed: if the
      // acceptor cannot start, there is no gateway on this machine (no default-DACL pipe instead).
      const make = this.opts.windowsAcceptor ?? ((o: PipeAcceptorOptions) => new WindowsPipeAcceptor(o))
      const acceptor = make({ address: this.address, onConnection: (s) => this.accept(s), onProblem: (why) => this.opts.onRefused?.(why) })
      await acceptor.start()
      this.acceptor = acceptor
      this.writeDescriptor()
      return
    }
    await this.prepareUnixPath()
    const server = createServer((socket) => this.accept(socket))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.address, () => { server.off('error', reject); resolve() })
    })
    chmodSync(this.address, 0o600)
    const st = statSync(this.address)
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) { server.close(); throw new Error('link gateway socket is not owned by this user') }
    this.server = server
    this.writeDescriptor()
  }

  private writeDescriptor(): void {
    const d: GatewayDescriptor = { v: 1, address: this.address, token: this.token, pid: process.pid, ws: this.opts.workspaceId }
    writeFileAtomic(this.descriptorPath, JSON.stringify(d))
  }

  private async prepareUnixPath(): Promise<void> {
    const dir = join(this.address, '..')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    const st = lstatSync(dir)
    if (!st.isDirectory() || (typeof process.getuid === 'function' && st.uid !== process.getuid())) throw new Error('link gateway folder is not a directory owned by this user')
    if (!existsSync(this.address)) return
    // A socket left by a crash: refuse to steal one another live Workspace answers on; otherwise remove it.
    const live = await new Promise<boolean>((resolve) => {
      const c = createConnection(this.address)
      c.once('connect', () => { c.destroy(); resolve(true) })
      c.once('error', () => resolve(false))
    })
    if (live) throw new Error('another Workspace already answers on this link gateway')
    unlinkSync(this.address)
  }

  private accept(socket: Duplex): void {
    this.sockets.add(socket)
    socket.once('close', () => this.sockets.delete(socket))
    const nonce = randomBytes(18).toString('base64url')
    let held = Buffer.alloc(0)
    let done = false
    const refuse = (why: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      this.opts.onRefused?.(why)
    }
    const timer = setTimeout(() => refuse('timeout'), GATEWAY_HANDSHAKE_MS)
    socket.on('error', () => refuse('socket-error'))
    const onData = (chunk: Buffer) => {
      // Nothing a client sends before its proof may throw out of here (review r1: `null` crashed the main process).
      try {
        if (done) return
        held = Buffer.concat([held, chunk])
        const nl = held.indexOf(0x0a)
        if (nl < 0) { if (held.length > MAX_GATEWAY_LINE) refuse('oversize'); return }
        if (nl > MAX_GATEWAY_LINE) return refuse('oversize')
        const msg = parseProof(held.subarray(0, nl).toString('utf8'))
        if (!msg) return refuse('parse')
        const head = held.subarray(nl + 1)
        if (!same(msg.mac, mac(this.token, 'helper', nonce))) return refuse('bad-proof')
        done = true
        clearTimeout(timer)
        socket.off('data', onData)
        socket.write(`${JSON.stringify({ gw: 1, ok: true, mac: mac(this.token, 'gateway', nonce, msg.cnonce) })}\n`)
        try { this.opts.onConnection({ socket, via: msg.via, head: Buffer.from(head) }) } catch { socket.destroy() }
      } catch {
        refuse('error')
      }
    }
    socket.on('data', onData)
    socket.write(`${JSON.stringify({ gw: 1, nonce })}\n`)
  }

  async stop(): Promise<void> {
    const s = this.server
    this.server = null
    try { rmSync(this.descriptorPath, { force: true }) } catch { /* best effort */ }
    for (const sock of this.sockets) sock.destroy()
    this.acceptor?.stop()
    this.acceptor = null
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()))
    if (this.platform !== 'win32') { try { rmSync(this.address, { force: true }) } catch { /* gone */ } }
  }
}
