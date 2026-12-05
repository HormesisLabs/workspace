import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { createPublicKey, verify as cryptoVerify } from 'crypto'
import { app } from 'electron'
import { getLogger } from './logger'
import type { LicenseFailureReason, LicenseStatus } from '../../shared/license'

/**
 * Licensing + 7-day trial for the direct-sale model (one-time purchase,
 * sold via hormesislabs.com — see docs/DECISION-LICENSE-PRICING-2026-07.md).
 *
 * Design constraints, in order:
 *   1. OFFLINE-FIRST, NO PHONE-HOME. A license key is an Ed25519-signed
 *      payload verified against the public key embedded below. Activation
 *      is pasting a string; validation never touches the network. A paid
 *      local-first cockpit that dials home to ask permission would betray
 *      the product's whole thesis.
 *   2. Honest gate, not hostage-taking. Trial expiry blocks SPAWNING NEW
 *      AI-agent panes only (policy enforced by callers via getLicenseStatus)
 *      — existing panes, scrollback, shells, ssh, and the Tools shelf keep
 *      working. The gate sits exactly on the value being sold.
 *   3. Honest-user security level. The signature stops key forgery/sharing
 *      of edited payloads; the trial clock is a plain local file. Someone
 *      who edits app internals to dodge €79 was never a customer — we don't
 *      run an obfuscation arms race (same posture as Sublime).
 *
 * Key format (issued by the hormesislabs.com signer — the SAME shape the
 * server must produce): `HW1.<b64url(payloadJson)>.<b64url(signature)>`
 * (dot separators — base64url's alphabet includes `-`/`_`, so a dash
 * separator would be ambiguous; same reasoning as JWT.)
 *   payload = { v: 1, product: 'hormesis-workspace', email, plan: 'one-time',
 *               issuedAt: ISO, updatesUntil: ISO }
 * `updatesUntil` gates auto-UPDATE eligibility (1 year included), never
 * whether the app runs — a purchased version runs forever.
 */

const logger = getLogger('license')

const TRIAL_DAYS = 7
export const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000

/** Ed25519 public verification key (SPKI/PEM). Generated 2026-07-18; the
 *  private half lives ONLY in the hormesislabs.com signer env — never in
 *  this repo. Rotating keys = new app release with both keys accepted. */
const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAg+/deIadqy6ze4OP3OkA8Pi9hSBqltIcZM8qbBcb+ic=
-----END PUBLIC KEY-----`

export interface LicensePayload {
  v: 1
  product: 'hormesis-workspace'
  email: string
  plan: 'one-time'
  issuedAt: string
  updatesUntil: string
}

/** The status shape is defined in `shared/` so main, preload and the renderer
 *  all read one definition instead of three hand-copied ones. */
export type { LicenseStatus } from '../../shared/license'

interface StoreShape {
  firstRunAt: string
  licenseKey?: string
}

function storePath(): string {
  return join(app.getPath('userData'), 'license.json')
}

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

/** Parse + cryptographically verify a key. Returns the payload or null.
 *  Exported for tests; `pem` injectable so tests can use their own pair. */
export function verifyLicenseKey(
  key: string,
  pem: string = LICENSE_PUBLIC_KEY_PEM,
): LicensePayload | null {
  try {
    const m = key.trim().match(/^HW1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/)
    if (!m) return null
    const payloadBuf = b64urlDecode(m[1])
    const sig = b64urlDecode(m[2])
    const ok = cryptoVerify(null, payloadBuf, createPublicKey(pem), sig)
    if (!ok) return null
    const payload = JSON.parse(payloadBuf.toString('utf8')) as LicensePayload
    if (payload.v !== 1 || payload.product !== 'hormesis-workspace') return null
    if (typeof payload.email !== 'string' || !payload.email) return null
    return payload
  } catch {
    return null
  }
}

/**
 * Say WHY a key was rejected — for the activation form's error line only.
 *
 * This is a diagnostic, not a second gate. `verifyLicenseKey` above remains
 * the sole authority on whether a key is good; this function is only ever
 * called on keys that function has ALREADY rejected, and it returns a reason
 * string — it can neither return a payload nor grant anything. Read it that
 * way when auditing: no branch here can make an invalid key valid.
 *
 * It re-walks the same steps to find the first one that fails, so a customer
 * whose paste lost a character is told that, instead of a flat "invalid".
 */
export function classifyKeyFailure(
  key: string,
  pem: string = LICENSE_PUBLIC_KEY_PEM,
): LicenseFailureReason {
  const trimmed = key.trim()
  if (!trimmed) return 'empty'
  const m = trimmed.match(/^HW1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/)
  if (!m) return 'malformed'
  let payloadBuf: Buffer
  let sig: Buffer
  try {
    payloadBuf = b64urlDecode(m[1])
    sig = b64urlDecode(m[2])
  } catch {
    return 'malformed'
  }
  // Signature before payload: an unsigned payload's contents are not evidence
  // of anything, so "this key is for another product" must never be said
  // about a string nobody signed.
  try {
    if (!cryptoVerify(null, payloadBuf, createPublicKey(pem), sig)) return 'signature'
  } catch {
    return 'signature'
  }
  try {
    const payload = JSON.parse(payloadBuf.toString('utf8')) as LicensePayload
    if (payload.product !== 'hormesis-workspace') return 'product'
    if (payload.v !== 1) return 'version'
    if (typeof payload.email !== 'string' || !payload.email) return 'payload'
    return 'payload'
  } catch {
    return 'malformed'
  }
}

function readStore(): StoreShape {
  const p = storePath()
  try {
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<StoreShape>
      if (typeof parsed.firstRunAt === 'string') {
        return { firstRunAt: parsed.firstRunAt, licenseKey: parsed.licenseKey }
      }
    }
  } catch (err) {
    logger.warn(`license store unreadable, resetting: ${err}`)
  }
  // First run (or corrupt store): start the trial clock now.
  const fresh: StoreShape = { firstRunAt: new Date().toISOString() }
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(fresh, null, 2), 'utf8')
  } catch (err) {
    logger.warn(`license store write failed: ${err}`)
  }
  return fresh
}

function writeStore(s: StoreShape): void {
  try {
    writeFileSync(storePath(), JSON.stringify(s, null, 2), 'utf8')
  } catch (err) {
    logger.warn(`license store write failed: ${err}`)
  }
}

/** Pure status computation — exported for tests. */
export function computeStatus(
  store: StoreShape,
  now: number,
  pem?: string,
): LicenseStatus {
  if (store.licenseKey) {
    const payload = verifyLicenseKey(store.licenseKey, pem)
    if (payload) {
      return {
        state: 'licensed',
        trialDaysLeft: 0,
        email: payload.email,
        updatesUntil: payload.updatesUntil,
        updatesLapsed: Date.parse(payload.updatesUntil) < now,
      }
    }
    // Stored key no longer verifies (corrupt/foreign) — fall through to trial
    // math rather than bricking; the Settings pane shows the invalid state.
  }
  const started = Date.parse(store.firstRunAt)
  const elapsed = now - (Number.isFinite(started) ? started : now)
  const left = TRIAL_MS - elapsed
  if (left > 0) {
    return { state: 'trial', trialDaysLeft: Math.max(1, Math.ceil(left / 86_400_000)) }
  }
  return { state: 'expired', trialDaysLeft: 0 }
}

export function getLicenseStatus(): LicenseStatus {
  return computeStatus(readStore(), Date.now())
}

/** Validate + persist a pasted key. Returns the new status, or an error with
 *  a machine-readable `reason` the renderer turns into a sentence (the copy
 *  lives in shared/license.ts, next to the rest of the surface). */
export function activateLicense(
  key: string,
): { ok: true; status: LicenseStatus } | { ok: false; error: string; reason: LicenseFailureReason } {
  const payload = verifyLicenseKey(key)
  if (!payload) {
    const reason = classifyKeyFailure(key)
    logger.info(`license activation rejected: ${reason}`)
    return { ok: false, error: 'Invalid license key', reason }
  }
  const store = readStore()
  writeStore({ ...store, licenseKey: key.trim() })
  logger.info(`license activated for ${payload.email}`)
  return { ok: true, status: getLicenseStatus() }
}
