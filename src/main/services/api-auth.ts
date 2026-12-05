import { app } from 'electron'
import { randomBytes } from 'crypto'
import { chmodSync, readFileSync, renameSync, rmSync, statSync } from 'fs'
import { dirname, join } from 'path'
import { fsyncDir } from './durable-fs'
import { exclusiveTemp, noteWorkspaceKey, ownerOnly } from './settings-atomic-write'

/**
 * Bearer-token auth for the local HTTP API on 127.0.0.1:7020.
 *
 * Risk model: the API exposes write endpoints (queue input into PTYs,
 * push toasts) that can be reached by any process on the same machine —
 * including untrusted code (a malicious npm postinstall, a stray script
 * running under your user). Loopback alone isn't enough.
 *
 * The mitigation is dead simple: generate a random 256-bit token at
 * first start, store it at `userData/api-key` with 0600 perms, and
 * require it in an `Authorization: Bearer <token>` header on every
 * write endpoint. Reads stay open (just project metadata).
 *
 * Trusted clients (our MCP server, the install hooks we generate)
 * read the same file or receive the token via env. Untrusted local
 * processes can't read the file because of the perms, and even if
 * they could, the token isn't in any URL or env they can sniff.
 */

let cachedKey: string | null = null

function keyPath(): string {
  return join(app.getPath('userData'), 'api-key')
}

/**
 * RC F1 (Codex #1): a key file an earlier version left readable by others (0644) is made owner-only before its value is
 * handed to anyone. The value stays: every MCP entry and running server that holds it keeps working. True only when the
 * file itself is owner-only now. RC F1 r2 (REVIEW-RC-FIX-F1-CODEX 1): when its mode can't be changed, the value is not
 * kept. Publishing the same value through a new file would leave it readable through any other link to the old one.
 */
function keyFileIsPrivate(p: string): boolean {
  // F1 r3 (REVIEW-RC-FIX-F1-R2-CODEX): Windows shows only the read-only attribute in these bits (a writable file is 0666
  // whatever its ACL) and chmod can't change that, so the check could never pass and the key would change at every
  // launch. The file's privacy there is its ACL: userData sits in the user's own profile, which other users can't read.
  if (process.platform === 'win32') return true
  const mode = statSync(p).mode & 0o777
  if ((mode & 0o077) === 0) return true
  try {
    chmodSync(p, ownerOnly(mode))
  } catch {
    return false // not ours to change
  }
  return (statSync(p).mode & 0o077) === 0
}

/** A key goes to disk through a fresh file made with O_EXCL at 0600, then renamed over `p`: never written into a file that
 *  is there, whose mode (or another link to it) may let others read it (RC F1, Codex #1). */
function publishKey(p: string, value: string): void {
  const tmp = exclusiveTemp(p, value, 0o600)
  try {
    renameSync(tmp, p)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
  fsyncDir(dirname(p))
}

/** Return the API key, generating + persisting one on first call. */
export function getApiKey(): string {
  if (cachedKey) return cachedKey
  const p = keyPath()
  try {
    const raw = readFileSync(p, 'utf8').trim()
    // A value others may have read is never accepted: a new key replaces it (the installers write it into every entry).
    if (raw.length >= 32 && keyFileIsPrivate(p)) {
      cachedKey = raw
      noteWorkspaceKey(raw) // G1b r6: a config holding it is written owner-only (settings-atomic-write)
      return raw
    }
  } catch {
    /* missing or unreadable: a new key */
  }
  const fresh = randomBytes(32).toString('hex')
  try {
    publishKey(p, fresh)
  } catch {
    /* userData is unwritable — degraded mode, key only lives in memory */
  }
  cachedKey = fresh
  noteWorkspaceKey(fresh)
  return fresh
}

/** Path that trusted clients (MCP server, install hooks) read the key from. */
export function getApiKeyPath(): string {
  return keyPath()
}

/** Constant-time string comparison. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let mismatch = 0
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return mismatch === 0
}

/** Extract + validate the bearer token from an Authorization header. */
export function isAuthorized(headerValue: string | undefined): boolean {
  if (!headerValue) return false
  const trimmed = headerValue.trim()
  const m = trimmed.match(/^Bearer\s+(.+)$/)
  if (!m) return false
  return safeEqual(m[1], getApiKey())
}
