import { createHmac, randomBytes } from 'crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'fs'

/**
 * Account identity WITHOUT storing who the account is (§9 layer 3).
 *
 * Claude Code writes the signed-in account's metadata (`oauthAccount.accountUuid`,
 * `.organizationUuid`, email, …) into the `.claude.json` of its config directory.
 * That file holds no tokens; the credentials live in the Keychain /
 * `.credentials.json`, which nothing here opens. The field is undocumented, so
 * readings are labelled as such and an unreadable file is `unknown`, never a guess.
 *
 * Only a fingerprint leaves this module:
 *   fp = base32(HMAC-SHA256(installSecret, "claude|" + accountUuid))[0..10]
 * The install secret is 32 random bytes kept in userData (0600), so a
 * fingerprint cannot be reversed by dictionary or linked across machines. The
 * raw ids and the email are read, hashed and dropped in the same call.
 */

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

function base32(buf: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out
}

export function fingerprint(secret: Buffer, provider: string, stableId: string): string {
  return base32(createHmac('sha256', secret).update(`${provider}|${stableId}`).digest()).slice(0, 10)
}

export type ClaudeIdentity =
  | { state: 'signed-in'; fp: string; orgFp: string | null }
  | { state: 'signed-out' }
  | { state: 'unknown' }

/** From a parsed `.claude.json`: the fingerprinted account, never the raw values. */
export function identityFromClaudeJson(json: unknown, secret: Buffer): ClaudeIdentity {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { state: 'unknown' }
  const account = (json as Record<string, unknown>).oauthAccount
  if (!account || typeof account !== 'object') return { state: 'signed-out' }
  const a = account as Record<string, unknown>
  const id = typeof a.accountUuid === 'string' && a.accountUuid.length >= 8 ? a.accountUuid : null
  if (!id) return { state: 'signed-out' }
  const org = typeof a.organizationUuid === 'string' && a.organizationUuid.length >= 8 ? a.organizationUuid : null
  return { state: 'signed-in', fp: fingerprint(secret, 'claude', id), orgFp: org ? fingerprint(secret, 'claude-org', org) : null }
}

/** What the human calls this account: the email and plan/organisation Claude
 *  Code stores beside the ids. Display only — shown on a card or chip on this
 *  machine, never logged, persisted or sent anywhere by Workspace. Null when
 *  the file has no signed-in account. */
export interface ClaudeDisplayIdentity {
  email: string | null
  plan: string | null
}

export function displayIdentityFromClaudeJson(json: unknown): ClaudeDisplayIdentity | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const account = (json as Record<string, unknown>).oauthAccount
  if (!account || typeof account !== 'object') return null
  const a = account as Record<string, unknown>
  if (typeof a.accountUuid !== 'string' || a.accountUuid.length < 8) return null
  const email = typeof a.emailAddress === 'string' && a.emailAddress.includes('@') ? a.emailAddress.slice(0, 120) : null
  const org = typeof a.organizationName === 'string' && a.organizationName.trim() ? a.organizationName.trim().slice(0, 60) : null
  const billing = typeof a.billingType === 'string' ? a.billingType : null
  const plan = org ?? (billing === 'stripe_subscription' ? 'Claude subscription' : billing ? billing.replace(/_/g, ' ') : null)
  return { email, plan }
}

/** Reads each directory's identity, re-reading a `.claude.json` only when its
 *  mtime or size changed (the file can be megabytes and the chips refresh often). */
export class IdentityReader {
  private cache = new Map<string, { mtimeMs: number; size: number; identity: ClaudeIdentity }>()
  private secret: Buffer | null = null

  constructor(private readonly secretPath: () => string) {}

  private installSecret(): Buffer {
    if (this.secret) return this.secret
    const path = this.secretPath()
    try {
      if (existsSync(path)) {
        const hex = readFileSync(path, 'utf8').trim()
        if (/^[0-9a-f]{64}$/.test(hex)) return (this.secret = Buffer.from(hex, 'hex'))
      }
    } catch {
      /* unreadable: mint a new one below (old fingerprints then read as changed) */
    }
    const fresh = randomBytes(32)
    writeFileSync(path, fresh.toString('hex'), { encoding: 'utf8', mode: 0o600 })
    return (this.secret = fresh)
  }

  read(claudeJsonPath: string): ClaudeIdentity {
    let st: { mtimeMs: number; size: number }
    try {
      st = statSync(claudeJsonPath)
    } catch {
      return { state: 'signed-out' }
    }
    const hit = this.cache.get(claudeJsonPath)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.identity
    let identity: ClaudeIdentity
    try {
      identity = identityFromClaudeJson(JSON.parse(readFileSync(claudeJsonPath, 'utf8')), this.installSecret())
    } catch {
      identity = { state: 'unknown' }
    }
    this.cache.set(claudeJsonPath, { mtimeMs: st.mtimeMs, size: st.size, identity })
    return identity
  }
}
