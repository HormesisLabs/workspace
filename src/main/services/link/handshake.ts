import { LINK_PROTOCOL_VERSION } from '../../../shared/link'
import type { Frame } from './frames'
import { fingerprintOf, randomToken, transcriptHash, verifySignature, workspaceIdOf, type LinkIdentity } from './identity'
import { checkPairProof, clientFinish, clientStart, pairProof, pairTranscript, pairWords, PAIRING_CODE_TTL_MS, type PairingOffers, type PairSide } from './pairing'
import type { LinkRecord } from './store'
import { LinkRefusal, type Wire } from './wire'

/**
 * The two handshakes of a link connection (529, plan §4, §9 points 1, 3, 8). Each returns a result or throws a
 * LinkRefusal with a named code; any refusal closes the connection and pins nothing.
 *
 *   pair  hello → hello-ok → pake-1 → pake-2 → pake-3 → pake-ok → (both humans) confirm ⇄ confirm
 *   open  hello → hello-ok(sig) → auth(sig) → auth-ok(token, session id)
 *
 * `open` proves both pinned keys over a fresh transcript (both nonces, both workspace ids and fingerprints, the
 * resume id, the SSH host key, the hop), so a replayed handshake fails on the nonce it never signed.
 */

export const STEP_MS = 30_000
export const CONFIRM_MS = PAIRING_CODE_TTL_MS

export interface PeerHello { v: number; ws: string; fp: string; pub: string; name: string; nonce: string }

function selfConsistent(h: PeerHello): boolean {
  return fingerprintOf(h.pub) === h.fp && workspaceIdOf(h.fp) === h.ws
}

function helloOf(f: Frame): PeerHello {
  return { v: Number(f.v), ws: String(f.ws), fp: String(f.fp), pub: String(f.pub), name: String(f.name), nonce: String(f.nonce) }
}

function sideOf(me: LinkIdentity, name: string, nonce: string): PairSide {
  return { ws: me.workspaceId, fp: me.fingerprint, pub: me.publicKey, name, nonce }
}

/** What both humans see and answer: the same six words on both screens, or a refusal. */
export interface PairPrompt {
  role: 'dial' | 'answer'
  peer: PeerHello
  words: string[]
  hostKey: string | null
  via: 'ssh' | 'local'
}

export interface PairResult { peer: PeerHello; hostKey: string | null; words: string[] }

export async function dialPair(wire: Wire, input: { me: LinkIdentity; myName: string; code: string; via: 'ssh' | 'local'; hostKey: () => string | null; isLinked: (ws: string) => boolean; confirm: (p: PairPrompt) => Promise<boolean> }): Promise<PairResult> {
  const start = await clientStart(input.code)
  if (!start.ok) throw new LinkRefusal('bad-code')
  const nonce = randomToken(18)
  // The host key is known once ssh finished key exchange, i.e. once anything came back; it is sent in pake-3's
  // transcript, so the hello carries what is known now and the transcript what was seen.
  wire.send('hello', { v: LINK_PROTOCOL_VERSION, role: 'dial', purpose: 'pair', ws: input.me.workspaceId, fp: input.me.fingerprint, pub: input.me.publicKey, name: input.myName, nonce })
  const okFrame = await wire.next(['hello-ok'], STEP_MS)
  const peer = helloOf(okFrame)
  if (peer.v !== LINK_PROTOCOL_VERSION) throw new LinkRefusal('update-needed')
  if (!selfConsistent(peer)) throw new LinkRefusal('bad-identity')
  if (peer.ws === input.me.workspaceId) throw new LinkRefusal('self')
  if (input.isLinked(peer.ws)) throw new LinkRefusal('already-linked')
  const hostKey = input.via === 'ssh' ? input.hostKey() : null
  if (input.via === 'ssh' && !hostKey) throw new LinkRefusal('host-key-unknown')
  wire.send('pake-1', { req: start.request })
  const p2 = await wire.next(['pake-2'], STEP_MS)
  const fin = await clientFinish(start.code, start.state, String(p2.res))
  if (!fin.ok) { wire.send('pake-fail', { code: 'wrong-code' }); throw new LinkRefusal('wrong-code') }
  const t = pairTranscript({ v: LINK_PROTOCOL_VERSION, dial: sideOf(input.me, input.myName, nonce), answer: { ws: peer.ws, fp: peer.fp, pub: peer.pub, name: peer.name, nonce: peer.nonce }, hostKey, via: input.via })
  wire.send('pake-3', { fin: fin.finishLoginRequest, ...pairProof(fin.sessionKey, 'dial', t, input.me) })
  const ok = await wire.next(['pake-ok'], STEP_MS)
  const check = checkPairProof(fin.sessionKey, 'answer', t, peer.pub, { mac: String(ok.mac), sig: String(ok.sig) })
  if (check !== 'ok') throw new LinkRefusal(check)
  const words = pairWords(fin.sessionKey, t)
  await bothConfirm(wire, input.confirm({ role: 'dial', peer, words, hostKey, via: input.via }))
  return { peer, hostKey, words }
}

export async function answerPair(wire: Wire, hello: Frame, input: { me: LinkIdentity; myName: string; via: 'ssh' | 'local'; offers: PairingOffers; ownHostKeys: () => Promise<string[] | null>; isLinked: (ws: string) => boolean; confirm: (p: PairPrompt) => Promise<boolean> }): Promise<PairResult> {
  const peer = helloOf(hello)
  if (peer.v !== LINK_PROTOCOL_VERSION) throw refuse(wire, 'update-needed')
  if (!selfConsistent(peer)) throw refuse(wire, 'bad-identity')
  if (peer.ws === input.me.workspaceId) throw refuse(wire, 'self')
  if (input.isLinked(peer.ws)) throw refuse(wire, 'already-linked')
  const status = input.offers.status()
  if (!status.live) throw refuse(wire, status.refusal ?? 'no-offer')
  const nonce = randomToken(18)
  wire.send('hello-ok', { v: LINK_PROTOCOL_VERSION, ws: input.me.workspaceId, fp: input.me.fingerprint, pub: input.me.publicKey, name: input.myName, nonce })
  const p1 = await wire.next(['pake-1'], STEP_MS)
  const started = await input.offers.start(String(p1.req))
  if (!started.ok) throw refuse(wire, started.code)
  wire.send('pake-2', { res: started.loginResponse })
  const p3 = await wire.next(['pake-3', 'pake-fail'], STEP_MS)
  if (p3.k === 'pake-fail') throw new LinkRefusal('wrong-code')
  const finished = await input.offers.finish(started.serverLoginState, String(p3.fin))
  if (!finished.ok) throw refuse(wire, finished.code)
  // pake-3 carries no host key of its own: the transcript the dialler signed names it, so we try each of ours.
  let hostKey: string | null = null
  let t: Buffer | null = null
  const candidates: Array<string | null> = input.via === 'ssh' ? (await input.ownHostKeys()) ?? [] : [null]
  if (input.via === 'ssh' && !candidates.length) throw refuse(wire, 'host-key-unverified')
  for (const hk of candidates) {
    const tt = pairTranscript({ v: LINK_PROTOCOL_VERSION, dial: { ws: peer.ws, fp: peer.fp, pub: peer.pub, name: peer.name, nonce: peer.nonce }, answer: sideOf(input.me, input.myName, nonce), hostKey: hk, via: input.via })
    if (checkPairProof(finished.sessionKey, 'dial', tt, peer.pub, { mac: String(p3.mac), sig: String(p3.sig) }) === 'ok') { hostKey = hk; t = tt; break }
  }
  // No match: wrong key, or the dialler's ssh saw a host key that is not this machine's (a man in the middle).
  if (!t) throw refuse(wire, input.via === 'ssh' ? 'host-key-mismatch' : 'bad-mac')
  wire.send('pake-ok', pairProof(finished.sessionKey, 'answer', t, input.me))
  const words = pairWords(finished.sessionKey, t)
  await bothConfirm(wire, input.confirm({ role: 'answer', peer, words, hostKey, via: input.via }))
  return { peer, hostKey, words }
}

/** Each human answers on their own screen; both must say yes. Our answer goes out as soon as it is known. */
async function bothConfirm(wire: Wire, mine: Promise<boolean>): Promise<void> {
  const theirs = wire.next(['confirm'], CONFIRM_MS)
  theirs.catch(() => { /* surfaced below */ })
  const ours = await mine.catch(() => false)
  wire.send('confirm', { ok: ours })
  if (!ours) throw new LinkRefusal('declined-here')
  const f = await theirs
  if (f.ok !== true) throw new LinkRefusal('declined-there')
}

function refuse(wire: Wire, code: string): LinkRefusal {
  try { wire.send('err', { code }) } catch { /* closing */ }
  return new LinkRefusal(code)
}

// ── open: an authenticated session on a paired link ───────────────────────────────────────────────────────────

const openTranscript = (x: { v: number; dial: { ws: string; fp: string; nonce: string; resume: string | null }; answer: { ws: string; fp: string; nonce: string }; hostKey: string | null; via: 'ssh' | 'local' }): Buffer =>
  transcriptHash('hw-link-open-v1', x)

const labelled = (label: string, t: Buffer) => Buffer.concat([Buffer.from(`${label}\0`), t])

export interface OpenResult { link: LinkRecord; token: string; sessionId: string }

export async function dialOpen(wire: Wire, input: { me: LinkIdentity; myName: string; link: LinkRecord; via: 'ssh' | 'local' }): Promise<OpenResult> {
  const nonce = randomToken(18)
  const resume = input.link.lastSessionId ?? null
  // Over ssh the host key is the one pinned at pairing: ssh itself refuses any other (StrictHostKeyChecking=yes).
  const hostKey = input.via === 'ssh' ? input.link.peerHostKey : null
  if (input.via === 'ssh' && !hostKey) throw new LinkRefusal('host-key-unknown')
  wire.send('hello', { v: LINK_PROTOCOL_VERSION, role: 'dial', purpose: 'open', ws: input.me.workspaceId, fp: input.me.fingerprint, pub: input.me.publicKey, name: input.myName, nonce, ...(resume ? { resume } : {}), ...(hostKey ? { hostKey } : {}) })
  const ok = await wire.next(['hello-ok'], STEP_MS)
  const peer = helloOf(ok)
  if (peer.v !== LINK_PROTOCOL_VERSION) throw new LinkRefusal('update-needed')
  const pin = input.link.peer
  if (peer.ws !== pin.workspaceId || peer.fp !== pin.fingerprint || peer.pub !== pin.publicKey) throw new LinkRefusal('identity-changed')
  const t = openTranscript({ v: LINK_PROTOCOL_VERSION, dial: { ws: input.me.workspaceId, fp: input.me.fingerprint, nonce, resume }, answer: { ws: peer.ws, fp: peer.fp, nonce: peer.nonce }, hostKey, via: input.via })
  if (typeof ok.sig !== 'string' || !verifySignature(pin.publicKey, labelled('open-answer', t), ok.sig)) throw new LinkRefusal('bad-signature')
  wire.send('auth', { sig: input.me.sign(labelled('open-dial', t)) })
  const a = await wire.next(['auth-ok'], STEP_MS)
  return { link: input.link, token: String(a.tok), sessionId: String(a.sid) }
}

export type AdmitDecision = { ok: true } | { ok: false; code: 'clone' | 'dial-collision' | 'revoked' }

export async function answerOpen(wire: Wire, hello: Frame, input: {
  me: LinkIdentity
  myName: string
  via: 'ssh' | 'local'
  findLink: (ws: string) => { live: LinkRecord | null; revoked: boolean }
  ownHostKeys: () => Promise<string[] | null>
  /** Clone vs reconnect vs simultaneous dial, decided by the service that knows the live sessions. */
  admit: (link: LinkRecord, resume: string | null, sessionId: string) => AdmitDecision
}): Promise<OpenResult> {
  const peer = helloOf(hello)
  if (peer.v !== LINK_PROTOCOL_VERSION) throw refuse(wire, 'update-needed')
  // Nothing an unauthenticated hello says changes any record here (security review): it is refused, and counted.
  if (!selfConsistent(peer)) throw refuse(wire, 'bad-identity')
  const found = input.findLink(peer.ws)
  if (!found.live) throw refuse(wire, found.revoked ? 'revoked' : 'unknown-peer')
  const link = found.live
  if (peer.fp !== link.peer.fingerprint || peer.pub !== link.peer.publicKey) throw refuse(wire, 'identity-changed')
  const resume = typeof hello.resume === 'string' ? hello.resume : null
  const reported = typeof hello.hostKey === 'string' ? hello.hostKey : null
  const nonce = randomToken(18)
  // Over ssh the dialler names the host key its ssh pinned. It must be one of ours; when ours cannot be read now,
  // it must be the one this machine verified and recorded at pairing; neither = refused (fail closed). Over the
  // local pipe there is none, and a reported one is refused.
  let hk: string | null = null
  if (input.via === 'ssh') {
    if (!reported) throw refuse(wire, 'host-key-unknown')
    const keys = await input.ownHostKeys()
    if (keys ? !keys.includes(reported) : reported !== link.ownHostKey) throw refuse(wire, keys || link.ownHostKey ? 'host-key-mismatch' : 'host-key-unverified')
    hk = reported
  } else if (reported) throw refuse(wire, 'host-key-mismatch')
  const sigFor = (k: string | null) => input.me.sign(labelled('open-answer', openTranscript({ v: LINK_PROTOCOL_VERSION, dial: { ws: peer.ws, fp: peer.fp, nonce: peer.nonce, resume }, answer: { ws: input.me.workspaceId, fp: input.me.fingerprint, nonce }, hostKey: k, via: input.via })))
  wire.send('hello-ok', { v: LINK_PROTOCOL_VERSION, ws: input.me.workspaceId, fp: input.me.fingerprint, pub: input.me.publicKey, name: input.myName, nonce, sig: sigFor(hk) })
  const auth = await wire.next(['auth'], STEP_MS)
  const t = openTranscript({ v: LINK_PROTOCOL_VERSION, dial: { ws: peer.ws, fp: peer.fp, nonce: peer.nonce, resume }, answer: { ws: input.me.workspaceId, fp: input.me.fingerprint, nonce }, hostKey: hk, via: input.via })
  if (!verifySignature(link.peer.publicKey, labelled('open-dial', t), String(auth.sig))) throw refuse(wire, 'bad-signature')
  const sessionId = randomToken(18)
  const admitted = input.admit(link, resume, sessionId)
  if (!admitted.ok) throw refuse(wire, admitted.code)
  const token = randomToken(32)
  wire.send('auth-ok', { tok: token, sid: sessionId })
  return { link, token, sessionId }
}
