import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, timingSafeEqual, verify as edVerify, type KeyObject } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'fs'
import { join } from 'path'
import { writeFileAtomic } from './atomic-file'

/**
 * This Workspace's link identity (529, plan §3 "Identity"): one Ed25519 key, minted on first use. Its fingerprint
 * is the identity; `workspaceId` names it in records and decides a simultaneous dial (the lower wins).
 *
 * The private key is kept only as `safeStorage` ciphertext (`Sealer`), like secrets/store.ts: protection at rest,
 * not against code running as this user. No plaintext fallback: without a sealer there is no link. A key that
 * cannot be unsealed (a userData copied to another machine, a reset keychain) is never reused or "repaired": the
 * file is set aside and a NEW identity minted, so every peer sees `identity-changed` and the human pairs again.
 */

export interface Sealer {
  available(): boolean
  seal(plain: string): string
  unseal(sealed: string): string
}

export interface LinkIdentity {
  workspaceId: string
  fingerprint: string
  /** Raw 32-byte public key, base64url. */
  publicKey: string
  createdAt: number
  sign(data: Buffer): string
}

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export function rawPublicKey(key: KeyObject): Buffer {
  const der = key.export({ format: 'der', type: 'spki' }) as Buffer
  return der.subarray(der.length - 32)
}

export function publicKeyFromRaw(raw: Buffer): KeyObject {
  if (raw.length !== 32) throw new Error('an Ed25519 public key is 32 bytes')
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
}

export const b64u = (b: Buffer): string => b.toString('base64url')
export const fromB64u = (s: string): Buffer => Buffer.from(s, 'base64url')

export function fingerprintOf(publicKeyB64u: string): string {
  return createHash('sha256').update(fromB64u(publicKeyB64u)).digest('hex')
}

export function workspaceIdOf(fingerprint: string): string {
  return `ws-${fingerprint.slice(0, 20)}`
}

/** The fingerprint as a person reads it: 16 hex characters in four groups. */
export function shortFingerprint(fingerprint: string): string {
  return fingerprint.slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ')
}

export function verifySignature(publicKeyB64u: string, data: Buffer, sigB64u: string): boolean {
  try {
    return edVerify(null, data, publicKeyFromRaw(fromB64u(publicKeyB64u)), fromB64u(sigB64u))
  } catch {
    return false
  }
}

export function hmac(keyB64u: string, label: string, data: Buffer): string {
  return createHmac('sha256', fromB64u(keyB64u)).update(label).update('\0').update(data).digest('base64url')
}

export function hmacBytes(keyB64u: string, label: string, data: Buffer): Buffer {
  return createHmac('sha256', fromB64u(keyB64u)).update(label).update('\0').update(data).digest()
}

export function sameMac(a: string, b: string): boolean {
  const x = fromB64u(a), y = fromB64u(b)
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}

/** A canonical hash of a handshake transcript: keys sorted at every level, so both sides hash the same bytes. */
export function transcriptHash(label: string, value: unknown): Buffer {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon)
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
    return v ?? null
  }
  return createHash('sha256').update(label).update('\0').update(JSON.stringify(canon(value))).digest()
}

export function randomToken(bytes = 24): string {
  return b64u(randomBytes(bytes))
}

interface IdentityFile {
  v: 1
  publicKey: string
  sealedPrivateKey: string
  createdAt: number
}

export type IdentityLoad =
  | { ok: true; identity: LinkIdentity; minted: boolean; replaced?: string }
  | { ok: false; reason: 'no-sealer' | 'unreadable'; detail: string }

function fromPrivate(priv: KeyObject, createdAt: number): LinkIdentity {
  const publicKey = b64u(rawPublicKey(createPublicKey(priv.export({ format: 'pem', type: 'pkcs8' }) as string)))
  const fingerprint = fingerprintOf(publicKey)
  return { workspaceId: workspaceIdOf(fingerprint), fingerprint, publicKey, createdAt, sign: (data) => b64u(edSign(null, data, priv)) }
}

/**
 * Load this Workspace's identity from `<dir>/identity.json`, minting one when there is none. `replaced` names the
 * set-aside file when an old identity could not be unsealed (a fresh identity was minted in its place).
 */
export function loadOrMintIdentity(dir: string, sealer: Sealer, now: () => number = Date.now): IdentityLoad {
  if (!sealer.available()) return { ok: false, reason: 'no-sealer', detail: 'this system has no protected storage for the link key (safeStorage unavailable)' }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'identity.json')
  let replaced: string | undefined
  if (existsSync(file)) {
    try {
      const f = JSON.parse(readFileSync(file, 'utf8')) as IdentityFile
      const priv = createPrivateKey({ key: fromB64u(sealer.unseal(f.sealedPrivateKey)), format: 'der', type: 'pkcs8' })
      const id = fromPrivate(priv, f.createdAt)
      if (id.publicKey !== f.publicKey) throw new Error('the sealed key does not match its public key')
      return { ok: true, identity: id, minted: false }
    } catch {
      replaced = join(dir, `identity.unusable-${now()}.json`)
      try { renameSync(file, replaced) } catch { return { ok: false, reason: 'unreadable', detail: 'the link key cannot be opened here and could not be set aside' } }
    }
  }
  const { privateKey } = generateKeyPairSync('ed25519')
  const createdAt = now()
  const id = fromPrivate(privateKey, createdAt)
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer
  const body: IdentityFile = { v: 1, publicKey: id.publicKey, sealedPrivateKey: sealer.seal(b64u(pkcs8)), createdAt }
  writeFileAtomic(file, JSON.stringify(body, null, 2))
  return { ok: true, identity: id, minted: true, ...(replaced ? { replaced } : {}) }
}

/** An identity held only in memory (tests, the rig's fixtures). */
export function ephemeralIdentity(now = Date.now()): LinkIdentity {
  return fromPrivate(generateKeyPairSync('ed25519').privateKey, now)
}
