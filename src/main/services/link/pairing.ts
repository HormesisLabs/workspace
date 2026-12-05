import { randomInt } from 'crypto'
import * as opaque from '@serenity-kit/opaque'
import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH, formatPairingCode, normalizePairingCode, sixWordsOf } from '../../../shared/link'
import { hmac, hmacBytes, sameMac, transcriptHash, verifySignature, type LinkIdentity } from './identity'

/**
 * Pairing (529, plan §4 "Pairing"; brief §1 item 1).
 *
 * PAKE: OPAQUE (RFC 9807) through `@serenity-kit/opaque` 1.1.0, a WebAssembly build of opaque-ke (NCC Group audit,
 * 2021) with its own whitebox review (7ASecurity, OTF Red Team Lab). No hand-rolled fallback: without the library
 * there is no pairing. The ANSWERER (the machine that shows the code) registers the code with a fresh server setup
 * kept only in memory, then plays the OPAQUE server; the DIALLER (where the human typed the code) plays the client.
 * A wrong code fails the client's `finishLogin`; each `startLogin` the answerer runs spends one of 3 attempts, so a
 * code is dead after 3 tries, at 10 minutes, or after one success, whichever comes first.
 *
 * Both sides then prove the same transcript under the OPAQUE session key (a MAC each way) and sign it with their
 * link key: it binds both link keys and fingerprints, both roles, the protocol version, both nonces and the SSH host
 * key the dialler saw. The six words both humans compare come from that key and transcript.
 */

export const PAIRING_CODE_TTL_MS = 10 * 60_000
export const PAIRING_ATTEMPTS = 3

export function generatePairingCode(): string {
  let s = ''
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) s += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)]
  return s
}

interface Offer {
  code: string
  serverSetup: string
  record: string
  attemptsLeft: number
  expiresAt: number
  used: boolean
}

export type OfferRefusal = 'no-offer' | 'expired' | 'used' | 'attempts'

/** The answerer's live code. One at a time: a new offer replaces the last. Never written to disk. */
export class PairingOffers {
  private offer: Offer | null = null
  constructor(private readonly now: () => number = Date.now) {}

  async create(code = generatePairingCode()): Promise<{ code: string; display: string; expiresAt: number }> {
    await opaque.ready
    const serverSetup = opaque.server.createSetup()
    const reg = opaque.client.startRegistration({ password: code })
    const res = opaque.server.createRegistrationResponse({ serverSetup, userIdentifier: 'hw-link-pair', registrationRequest: reg.registrationRequest })
    const fin = opaque.client.finishRegistration({ clientRegistrationState: reg.clientRegistrationState, registrationResponse: res.registrationResponse, password: code })
    const expiresAt = this.now() + PAIRING_CODE_TTL_MS
    this.offer = { code, serverSetup, record: fin.registrationRecord, attemptsLeft: PAIRING_ATTEMPTS, expiresAt, used: false }
    return { code, display: formatPairingCode(code), expiresAt }
  }

  status(): { live: boolean; expiresAt: number | null; attemptsLeft: number; refusal?: OfferRefusal } {
    const r = this.refusal()
    return { live: !r, expiresAt: this.offer?.expiresAt ?? null, attemptsLeft: this.offer?.attemptsLeft ?? 0, ...(r ? { refusal: r } : {}) }
  }

  cancel(): void { this.offer = null }

  private refusal(): OfferRefusal | null {
    const o = this.offer
    if (!o) return 'no-offer'
    if (o.used) return 'used'
    if (this.now() >= o.expiresAt) return 'expired'
    if (o.attemptsLeft <= 0) return 'attempts'
    return null
  }

  /** OPAQUE server step 1 for a dialler's `pake-1`. Spends one attempt BEFORE any work, so a failing try still counts. */
  async start(startLoginRequest: string): Promise<{ ok: true; loginResponse: string; serverLoginState: string } | { ok: false; code: OfferRefusal | 'bad-request' }> {
    const r = this.refusal()
    if (r) return { ok: false, code: r }
    const o = this.offer!
    o.attemptsLeft -= 1
    await opaque.ready
    try {
      const s = opaque.server.startLogin({ serverSetup: o.serverSetup, userIdentifier: 'hw-link-pair', registrationRecord: o.record, startLoginRequest })
      return { ok: true, loginResponse: s.loginResponse, serverLoginState: s.serverLoginState }
    } catch {
      return { ok: false, code: 'bad-request' }
    }
  }

  /** OPAQUE server step 2. A success uses the code up; a failure leaves the attempts already spent. */
  async finish(serverLoginState: string, finishLoginRequest: string): Promise<{ ok: true; sessionKey: string } | { ok: false; code: OfferRefusal | 'wrong-code' }> {
    const r = this.refusal()
    if (r && r !== 'attempts') return { ok: false, code: r }
    await opaque.ready
    try {
      const { sessionKey } = opaque.server.finishLogin({ serverLoginState, finishLoginRequest })
      if (!sessionKey) return { ok: false, code: 'wrong-code' }
      this.offer!.used = true
      return { ok: true, sessionKey }
    } catch {
      return { ok: false, code: 'wrong-code' }
    }
  }
}

/** The dialler's side of OPAQUE. */
export async function clientStart(rawCode: string): Promise<{ ok: true; code: string; state: string; request: string } | { ok: false; code: 'bad-code' }> {
  const code = normalizePairingCode(rawCode)
  if (!code) return { ok: false, code: 'bad-code' }
  await opaque.ready
  const s = opaque.client.startLogin({ password: code })
  return { ok: true, code, state: s.clientLoginState, request: s.startLoginRequest }
}

export async function clientFinish(code: string, state: string, loginResponse: string): Promise<{ ok: true; sessionKey: string; finishLoginRequest: string } | { ok: false; code: 'wrong-code' }> {
  await opaque.ready
  try {
    const r = opaque.client.finishLogin({ clientLoginState: state, loginResponse, password: code })
    if (!r) return { ok: false, code: 'wrong-code' }
    return { ok: true, sessionKey: r.sessionKey, finishLoginRequest: r.finishLoginRequest }
  } catch {
    return { ok: false, code: 'wrong-code' }
  }
}

export interface PairSide {
  ws: string
  fp: string
  pub: string
  name: string
  nonce: string
}

/** What the pairing transcript binds. `hostKey` is the SSH host key the dialler's ssh saw (null on the local pipe). */
export interface PairTranscript {
  v: number
  dial: PairSide
  answer: PairSide
  hostKey: string | null
  via: 'ssh' | 'local'
}

export const pairTranscript = (t: PairTranscript): Buffer => transcriptHash('hw-link-pair-v1', t)

export function pairProof(sessionKey: string, role: 'dial' | 'answer', t: Buffer, me: LinkIdentity): { mac: string; sig: string } {
  return { mac: hmac(sessionKey, `pair-${role}`, t), sig: me.sign(Buffer.concat([Buffer.from(`pair-${role}\0`), t])) }
}

export function checkPairProof(sessionKey: string, role: 'dial' | 'answer', t: Buffer, peerPub: string, proof: { mac: string; sig: string }): 'ok' | 'bad-mac' | 'bad-signature' {
  if (!sameMac(proof.mac, hmac(sessionKey, `pair-${role}`, t))) return 'bad-mac'
  if (!verifySignature(peerPub, Buffer.concat([Buffer.from(`pair-${role}\0`), t]), proof.sig)) return 'bad-signature'
  return 'ok'
}

/** The six words both screens show. Equal only when both sides hold the same OPAQUE key and transcript. */
export function pairWords(sessionKey: string, t: Buffer): string[] {
  return sixWordsOf(hmacBytes(sessionKey, 'pair-words', t))
}
