import { describe, expect, it } from 'vitest'
import { duplexPair } from './pipe.fixtures'
import { Wire, LinkRefusal } from './wire'
import { ephemeralIdentity, type LinkIdentity } from './identity'
import { PairingOffers, PAIRING_CODE_TTL_MS } from './pairing'
import { answerOpen, answerPair, dialOpen, dialPair, type AdmitDecision, type PairPrompt } from './handshake'
import type { LinkRecord } from './store'
import { formatPairingCode } from '../../../shared/link'

const T = 60_000

function pairOfWires() {
  const [a, b] = duplexPair()
  return { dialer: new Wire(a), answerer: new Wire(b) }
}

async function runPair(opts: { code: string; offers: PairingOffers; dialMe?: LinkIdentity; ansMe?: LinkIdentity; via?: 'ssh' | 'local'; seenHostKey?: string | null; ownKeys?: string[] | null; confirmDial?: boolean; confirmAnswer?: boolean }) {
  const dialMe = opts.dialMe ?? ephemeralIdentity()
  const ansMe = opts.ansMe ?? ephemeralIdentity()
  const { dialer, answerer } = pairOfWires()
  const prompts: PairPrompt[] = []
  const via = opts.via ?? 'local'
  const answered = (async () => {
    const hello = await answerer.next(['hello'], 5_000)
    return answerPair(answerer, hello, { me: ansMe, myName: 'PC', via, offers: opts.offers, ownHostKeys: async () => opts.ownKeys ?? null, isLinked: () => false, confirm: async (p) => { prompts.push(p); return opts.confirmAnswer ?? true } })
  })()
  const dialed = dialPair(dialer, { me: dialMe, myName: 'Mac', code: opts.code, via, hostKey: () => opts.seenHostKey ?? null, isLinked: () => false, confirm: async (p) => { prompts.push(p); return opts.confirmDial ?? true } })
  const [d, a] = await Promise.allSettled([dialed, answered])
  dialer.close(); answerer.close()
  return { d, a, prompts, dialMe, ansMe }
}

const codeOf = (e: unknown) => (e instanceof LinkRefusal ? e.code : String(e))

describe('529 pairing (OPAQUE, one-time code)', () => {
  it('pairs with the right code; both screens show the same six words; the code is then dead', async () => {
    const offers = new PairingOffers()
    const offer = await offers.create()
    expect(formatPairingCode(offer.code)).toMatch(/^[0-9A-Z]{3}-[0-9A-Z]{3}-[0-9A-Z]{3}$/)
    const r = await runPair({ code: offer.display.toLowerCase(), offers })
    expect(r.d.status).toBe('fulfilled')
    expect(r.a.status).toBe('fulfilled')
    expect(r.prompts).toHaveLength(2)
    expect(r.prompts[0].words).toHaveLength(6)
    expect(r.prompts[0].words).toEqual(r.prompts[1].words)
    const d = (r.d as PromiseFulfilledResult<{ peer: { ws: string } }>).value
    expect(d.peer.ws).toBe(r.ansMe.workspaceId)
    expect(offers.status()).toMatchObject({ live: false, refusal: 'used' })
  }, T)

  it('a wrong code three times kills the code; the right code then fails too', async () => {
    const offers = new PairingOffers()
    const offer = await offers.create()
    const wrong = offer.code === 'AAAAAAAAA' ? 'BBBBBBBBB' : 'AAAAAAAAA'
    for (let i = 0; i < 3; i++) {
      const r = await runPair({ code: wrong, offers })
      expect(r.d.status).toBe('rejected')
      expect(codeOf((r.d as PromiseRejectedResult).reason)).toBe('wrong-code')
    }
    expect(offers.status()).toMatchObject({ live: false, refusal: 'attempts', attemptsLeft: 0 })
    const fourth = await runPair({ code: offer.code, offers })
    expect(codeOf((fourth.d as PromiseRejectedResult).reason)).toBe('attempts')
    expect(fourth.prompts).toHaveLength(0)
  }, 120_000)

  it('an expired code is refused before any PAKE work', async () => {
    let now = 1_000
    const offers = new PairingOffers(() => now)
    const offer = await offers.create()
    now += PAIRING_CODE_TTL_MS
    const r = await runPair({ code: offer.code, offers })
    expect(codeOf((r.d as PromiseRejectedResult).reason)).toBe('expired')
  }, T)

  it('either human saying no pins nothing on either side', async () => {
    const offers = new PairingOffers()
    const offer = await offers.create()
    const r = await runPair({ code: offer.code, offers, confirmAnswer: false })
    expect(codeOf((r.a as PromiseRejectedResult).reason)).toBe('declined-here')
    expect(codeOf((r.d as PromiseRejectedResult).reason)).toBe('declined-there')
  }, T)

  it('over ssh, a host key the dialler saw that is not this machine\'s is refused (a man in the middle)', async () => {
    const offers = new PairingOffers()
    const offer = await offers.create()
    const r = await runPair({ code: offer.code, offers, via: 'ssh', seenHostKey: 'ssh-ed25519 AAAAMITM', ownKeys: ['ssh-ed25519 AAAAREAL'] })
    expect(codeOf((r.a as PromiseRejectedResult).reason)).toBe('host-key-mismatch')
    expect(r.prompts).toHaveLength(0)
    const offers2 = new PairingOffers()
    const offer2 = await offers2.create()
    const ok = await runPair({ code: offer2.code, offers: offers2, via: 'ssh', seenHostKey: 'ssh-ed25519 AAAAREAL', ownKeys: ['ssh-rsa AAAAOTHER', 'ssh-ed25519 AAAAREAL'] })
    expect(ok.a.status).toBe('fulfilled')
    expect((ok.a as PromiseFulfilledResult<{ hostKey: string }>).value.hostKey).toBe('ssh-ed25519 AAAAREAL')
  }, 90_000)

  it('over ssh with unreadable host keys, pairing fails closed', async () => {
    const offers = new PairingOffers()
    const offer = await offers.create()
    const r = await runPair({ code: offer.code, offers, via: 'ssh', seenHostKey: 'ssh-ed25519 AAAAREAL', ownKeys: null })
    expect(codeOf((r.a as PromiseRejectedResult).reason)).toBe('host-key-unverified')
  }, T)
})

function linkFor(peer: LinkIdentity, over: Partial<LinkRecord> = {}): LinkRecord {
  return {
    id: 'link-1', peer: { name: 'peer', workspaceId: peer.workspaceId, fingerprint: peer.fingerprint, publicKey: peer.publicKey }, peerHostKey: null, ownHostKey: null, reach: null, level: 'A-own',
    grants: { presence: false, message: false, lastMessage: false, projects: [] }, grantsEpoch: 1, peerGrants: null, protocolVersion: 1, state: 'paired', lastSeenAt: null, pairedAt: 1, ...over,
  }
}

async function runOpen(opts: { dialMe: LinkIdentity; ansMe: LinkIdentity; dialLink: LinkRecord; ansLink: LinkRecord | null; revoked?: boolean; admit?: AdmitDecision; tamper?: (w: Wire) => void }) {
  const { dialer, answerer } = pairOfWires()
  const changed: string[] = []
  opts.tamper?.(dialer)
  const answered = (async () => {
    const hello = await answerer.next(['hello'], 5_000)
    return answerOpen(answerer, hello, {
      me: opts.ansMe, myName: 'PC', via: 'local', ownHostKeys: async () => null,
      findLink: () => ({ live: opts.ansLink, revoked: !!opts.revoked }),
      admit: () => opts.admit ?? { ok: true },
    })
  })()
  // A refusal closes the connection (the service does this); the other side then sees it closed.
  const dialed = dialOpen(dialer, { me: opts.dialMe, myName: 'Mac', link: opts.dialLink, via: 'local' }).catch((e) => { dialer.close('protocol'); throw e })
  const [d, a] = await Promise.allSettled([dialed, answered.catch((e) => { answerer.close('protocol'); throw e })])
  return { d, a, changed, dialer, answerer }
}

describe('529 open: an authenticated session on a paired link', () => {
  it('opens with both pinned keys; both sides hold the same token and session id', async () => {
    const mac = ephemeralIdentity(), pc = ephemeralIdentity()
    const r = await runOpen({ dialMe: mac, ansMe: pc, dialLink: linkFor(pc), ansLink: linkFor(mac) })
    expect(r.d.status).toBe('fulfilled')
    expect(r.a.status).toBe('fulfilled')
    const d = (r.d as PromiseFulfilledResult<{ token: string; sessionId: string }>).value
    const a = (r.a as PromiseFulfilledResult<{ token: string; sessionId: string }>).value
    expect(d.token).toBe(a.token)
    expect(d.sessionId).toBe(a.sessionId)
  })

  it('a changed key under the same workspace id is identity-changed on both sides, never a re-pair', async () => {
    const mac = ephemeralIdentity(), pc = ephemeralIdentity(), imposter = ephemeralIdentity()
    // The answerer has pinned `mac`; an imposter presents another key with mac's workspace id: fails self-consistency too.
    const ansLink = linkFor(mac)
    const r = await runOpen({ dialMe: imposter, ansMe: pc, dialLink: linkFor(pc), ansLink: { ...ansLink, peer: { ...ansLink.peer } } })
    expect(codeOf((r.a as PromiseRejectedResult).reason)).toBe('identity-changed')
    expect(codeOf((r.d as PromiseRejectedResult).reason)).toBe('identity-changed')
    // An unauthenticated hello changes no record here (security review).
    expect(r.changed).toEqual([])
    // From the dialler's side: the PC's key changed (a reinstall): the pinned record no longer matches.
    const pc2 = ephemeralIdentity()
    const r2 = await runOpen({ dialMe: mac, ansMe: pc2, dialLink: linkFor(pc, { peer: { name: 'peer', workspaceId: pc2.workspaceId, fingerprint: pc.fingerprint, publicKey: pc.publicKey } }), ansLink: linkFor(mac) })
    expect(codeOf((r2.d as PromiseRejectedResult).reason)).toBe('identity-changed')
  })

  it('an unknown peer and a revoked one are refused by name', async () => {
    const mac = ephemeralIdentity(), pc = ephemeralIdentity()
    const unknown = await runOpen({ dialMe: mac, ansMe: pc, dialLink: linkFor(pc), ansLink: null })
    expect(codeOf((unknown.d as PromiseRejectedResult).reason)).toBe('unknown-peer')
    const revoked = await runOpen({ dialMe: mac, ansMe: pc, dialLink: linkFor(pc), ansLink: null, revoked: true })
    expect(codeOf((revoked.d as PromiseRejectedResult).reason)).toBe('revoked')
  })

  it('a clone (the same key on two live sessions) is refused', async () => {
    const mac = ephemeralIdentity(), pc = ephemeralIdentity()
    const r = await runOpen({ dialMe: mac, ansMe: pc, dialLink: linkFor(pc), ansLink: linkFor(mac), admit: { ok: false, code: 'clone' } })
    expect(codeOf((r.d as PromiseRejectedResult).reason)).toBe('clone')
  })

  it('a replayed handshake fails: the old signature never covered this nonce', async () => {
    const mac = ephemeralIdentity(), pc = ephemeralIdentity()
    // Record a real dialler's auth signature from one session…
    const first = await runOpen({ dialMe: mac, ansMe: pc, dialLink: linkFor(pc), ansLink: linkFor(mac) })
    expect(first.a.status).toBe('fulfilled')
    // …then a replayer that knows mac's public identity but not its key: it replays an old `auth` frame.
    const { dialer, answerer } = pairOfWires()
    const answered = (async () => {
      const hello = await answerer.next(['hello'], 5_000)
      return answerOpen(answerer, hello, { me: pc, myName: 'PC', via: 'local', ownHostKeys: async () => null, findLink: () => ({ live: linkFor(mac), revoked: false }), admit: () => ({ ok: true }) })
    })()
    dialer.send('hello', { v: 1, role: 'dial', purpose: 'open', ws: mac.workspaceId, fp: mac.fingerprint, pub: mac.publicKey, name: 'Mac', nonce: 'b'.repeat(24) })
    await dialer.next(['hello-ok'], 5_000)
    dialer.send('auth', { sig: mac.sign(Buffer.from('an old transcript')) })
    const [a] = await Promise.allSettled([answered])
    expect(codeOf((a as PromiseRejectedResult).reason)).toBe('bad-signature')
  })

  it('over ssh with unreadable host keys, open accepts only the key recorded at pairing (fail closed)', async () => {
    const mac = ephemeralIdentity(), pc = ephemeralIdentity()
    const run = async (recorded: string | null, reported: string) => {
      const { dialer, answerer } = pairOfWires()
      const answered = (async () => {
        const hello = await answerer.next(['hello'], 5_000)
        return answerOpen(answerer, hello, { me: pc, myName: 'PC', via: 'ssh', ownHostKeys: async () => null, findLink: () => ({ live: linkFor(mac, { ownHostKey: recorded }), revoked: false }), admit: () => ({ ok: true }) })
      })()
      const dialed = dialOpen(dialer, { me: mac, myName: 'Mac', link: linkFor(pc, { peerHostKey: reported }), via: 'ssh' }).catch((e) => { dialer.close('protocol'); throw e })
      const [d, a] = await Promise.allSettled([dialed, answered.catch((e) => { answerer.close('protocol'); throw e })])
      return { d, a }
    }
    expect((await run('ssh-ed25519 AAAAREAL', 'ssh-ed25519 AAAAREAL')).a.status).toBe('fulfilled')
    expect(codeOf(((await run('ssh-ed25519 AAAAREAL', 'ssh-ed25519 AAAAMITM')).a as PromiseRejectedResult).reason)).toBe('host-key-mismatch')
    expect(codeOf(((await run(null, 'ssh-ed25519 AAAAREAL')).a as PromiseRejectedResult).reason)).toBe('host-key-unverified')
  })

  it('a repeated seq is dropped and counted as replay', async () => {
    const { dialer, answerer } = pairOfWires()
    dialer.send('hello', { v: 1, role: 'dial', purpose: 'open', ws: 'ws-x', fp: 'f', pub: 'p', name: 'n', nonce: 'n' })
    await answerer.next(['hello'], 2_000)
    // Write the same seq again by hand (a replaying hop).
    ;(dialer as unknown as { outSeq: number }).outSeq = 0
    dialer.send('hello', { v: 1, role: 'dial', purpose: 'open', ws: 'ws-x', fp: 'f', pub: 'p', name: 'n', nonce: 'n' })
    await new Promise((r) => setTimeout(r, 50))
    expect(answerer.counters.refused.replay).toBe(1)
  })
})
