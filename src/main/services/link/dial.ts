import { spawn, type ChildProcess } from 'child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { Duplex } from 'stream'

/**
 * How the dialler reaches the answering machine's `hormesis-link` (529, plan §4 "Transport"). Both transports run
 * the very same helper and carry identical bytes; only the hop differs:
 *   - `ssh`: the founder's own key through his agent (SSH_AUTH_SOCK), agent and X11 forwarding off, every
 *     forwarding cleared, no ControlMaster, BatchMode (never a prompt), the host key PINNED in a per-link
 *     known_hosts file (accept-new only while pairing; the pairing transcript then binds that key). The forced
 *     command in the peer's authorized_keys runs the helper whatever command we ask for.
 *   - `local`: the rig (two instances on one machine): the helper as a child process, pointed at the peer's
 *     gateway descriptor; no sshd, no keys.
 * The user's ~/.ssh/config still applies (aliases, User, IdentityFile); `-o` options on the command line win over it.
 */

export interface DialedTransport {
  stream: Duplex
  via: 'ssh' | 'local'
  /** The SSH host key this dial saw (`<type> <base64>`), once known; null on the local transport. */
  hostKey(): string | null
  /** stderr of ssh or the helper, bounded; for the link log only, never sent anywhere. */
  stderr(): string
  close(): void
}

export const HOST_KEY_ALIAS = 'hormesis-link-peer'

/** `user@host` or `host`, no option-looking or shell-meaningful characters. */
export const SSH_TARGET = /^(?:[A-Za-z0-9._\\-]{1,64}@)?[A-Za-z0-9.-]{1,253}$/

function duplexOf(child: ChildProcess): Duplex {
  // Destroying the wrapper errors both inner streams (AbortError): each needs a listener, or it is uncaught.
  child.stdin!.on('error', () => { /* the hop closed; the reader sees the end */ })
  child.stdout!.on('error', () => { /* the same */ })
  const d = Duplex.from({ readable: child.stdout!, writable: child.stdin! } as unknown as Parameters<typeof Duplex.from>[0])
  d.on('error', () => { /* a killed hop ends the stream early; the Wire reads that as closed */ })
  return d
}

function boundedStderr(child: ChildProcess): () => string {
  let err = ''
  child.stderr?.on('data', (d: Buffer) => { if (err.length < 4000) err += d.toString('utf8').slice(0, 4000 - err.length) })
  return () => err
}

/** The host key algorithms that make ssh use exactly the pinned key's type (so the key it checks is the one we name). */
export function hostKeyAlgorithmsFor(key: string): string {
  const type = key.split(' ')[0]
  return type === 'ssh-rsa' ? 'rsa-sha2-512,rsa-sha2-256,ssh-rsa' : type
}

export function sshArgs(input: { target: string; port?: number; knownHosts: string; emptyKnownHosts: string; pairing: boolean; pinnedHostKey?: string | null }): string[] {
  if (!SSH_TARGET.test(input.target) || input.target.startsWith('-')) throw new Error('not an ssh target (user@host or host)')
  return [
    '-T', '-a', '-x', '-e', 'none',
    '-o', 'BatchMode=yes',
    '-o', `StrictHostKeyChecking=${input.pairing ? 'accept-new' : 'yes'}`,
    '-o', `UserKnownHostsFile=${input.knownHosts}`,
    '-o', `GlobalKnownHostsFile=${input.emptyKnownHosts}`,
    // One fixed alias names the peer in its own known_hosts file, whatever ~/.ssh/config resolves the target to.
    '-o', `HostKeyAlias=${HOST_KEY_ALIAS}`,
    '-o', 'UpdateHostKeys=no',
    ...(input.pinnedHostKey ? ['-o', `HostKeyAlgorithms=${hostKeyAlgorithmsFor(input.pinnedHostKey)}`] : []),
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'ClearAllForwardings=yes',
    '-o', 'PermitLocalCommand=no', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-o', 'ConnectTimeout=10',
    '-o', 'RequestTTY=no', '-o', 'LogLevel=ERROR',
    ...(input.port ? ['-p', String(input.port)] : []),
    '--', input.target, 'hormesis-link',
  ]
}

/** The first host key line ssh wrote into this dial's known_hosts (`<type> <base64>`), or null. */
export function hostKeyIn(file: string): string | null {
  if (!existsSync(file)) return null
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length >= 3 && !line.startsWith('#')) return `${parts[1]} ${parts[2]}`
  }
  return null
}

export function dialSsh(input: { target: string; port?: number; dir: string; knownHostsName: string; pinnedHostKey: string | null; pairing: boolean; sshBinary?: string; env?: NodeJS.ProcessEnv }): DialedTransport {
  const khDir = join(input.dir, 'known_hosts')
  mkdirSync(khDir, { recursive: true, mode: 0o700 })
  const knownHosts = join(khDir, input.knownHostsName)
  const emptyKnownHosts = join(khDir, 'empty')
  if (!existsSync(emptyKnownHosts)) writeFileSync(emptyKnownHosts, '', { mode: 0o600 })
  if (!input.pairing) {
    if (!input.pinnedHostKey) throw new Error('no pinned host key for this link: pair again over ssh')
    // The pin is ours, rewritten from the link record on every dial: ssh compares against exactly it.
    writeFileSync(knownHosts, `${HOST_KEY_ALIAS} ${input.pinnedHostKey}\n`, { mode: 0o600 })
  } else {
    writeFileSync(knownHosts, '', { mode: 0o600 })
  }
  const child = spawn(input.sshBinary ?? 'ssh', sshArgs({ target: input.target, port: input.port, knownHosts, emptyKnownHosts, pairing: input.pairing, pinnedHostKey: input.pairing ? null : input.pinnedHostKey }), {
    stdio: ['pipe', 'pipe', 'pipe'], env: input.env ?? process.env, windowsHide: true,
  })
  const stderr = boundedStderr(child)
  return {
    stream: duplexOf(child),
    via: 'ssh',
    hostKey: () => hostKeyIn(knownHosts),
    stderr,
    close: () => { try { child.kill() } catch { /* gone */ } },
  }
}

/**
 * The rig's transport: run the helper ourselves against the peer's gateway descriptor. The child gets a clean
 * environment (no SSH_* of a founder working over ssh, which would make the helper say `via: ssh`).
 */
export function dialLocal(input: { descriptor: string; helper: string; execPath?: string }): DialedTransport {
  const child = spawn(input.execPath ?? process.execPath, [input.helper, '--descriptor', input.descriptor], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ELECTRON_RUN_AS_NODE: '1', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    windowsHide: true,
  })
  const stderr = boundedStderr(child)
  return { stream: duplexOf(child), via: 'local', hostKey: () => null, stderr, close: () => { try { child.kill() } catch { /* gone */ } } }
}
