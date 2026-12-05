import { execFile } from 'child_process'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

/**
 * This machine's own SSH host keys (`<type> <base64>`), for the answering side of pairing: over ssh, the host key
 * the dialler saw must be one of these, or a man in the middle answered its ssh (plan §4: the handshake binds the
 * SSH host-key fingerprint). Read from sshd's public key files (macOS /etc/ssh, Windows %ProgramData%\ssh), else
 * from the local sshd itself with ssh-keyscan. Null when neither works: pairing over ssh then fails closed.
 */
export function hostKeyDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') return [join(env.ProgramData || 'C:\\ProgramData', 'ssh')]
  return ['/etc/ssh', '/etc']
}

export function parseHostKeyLines(text: string): string[] {
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 2 || line.startsWith('#')) continue
    // A .pub file is `<type> <key> [comment]`; ssh-keyscan prints `<host> <type> <key>`.
    const [type, key] = /^(ssh-|ecdsa-|sk-)/.test(parts[0]) ? [parts[0], parts[1]] : [parts[1], parts[2]]
    if (type && key && /^(ssh-|ecdsa-|sk-)/.test(type) && /^[A-Za-z0-9+/=]+$/.test(key)) out.push(`${type} ${key}`)
  }
  return out
}

export function readHostKeyFiles(dirs: string[]): string[] {
  const keys: string[] = []
  for (const dir of dirs) {
    let names: string[] = []
    try { names = readdirSync(dir) } catch { continue }
    for (const n of names) {
      if (!/^ssh_host_.*_key\.pub$/.test(n)) continue
      try { keys.push(...parseHostKeyLines(readFileSync(join(dir, n), 'utf8'))) } catch { /* unreadable: try the next */ }
    }
  }
  return [...new Set(keys)]
}

export function scanLocalHostKeys(port = 22, keyscan = 'ssh-keyscan'): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(keyscan, ['-T', '3', '-p', String(port), '127.0.0.1'], { timeout: 6000, windowsHide: true }, (err, stdout) => {
      resolve(err && !stdout ? [] : parseHostKeyLines(String(stdout)))
    })
  })
}

export async function ownHostKeys(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<string[] | null> {
  const files = readHostKeyFiles(hostKeyDirs(platform, env))
  if (files.length) return files
  const scanned = await scanLocalHostKeys()
  return scanned.length ? scanned : null
}
