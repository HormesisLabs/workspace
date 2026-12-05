import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
import { issueWriteAuthority, ptyWrite, unfencedRefusals, UnfencedWriteError, type WritePass } from './pty-write'

/**
 * 672b r9 (review R8, the agent: "x-resurrected", "x-nested", "expired-token-reused"): a write capability is minted per
 * fenced write, bound to its target and that target's run, and valid only while ITS section is open. This file holds the
 * authority itself (no pty-manager here), so it can mint and attack it directly. Every case runs under vitest (refusals
 * THROW) and with production settings (VITEST off, NODE_ENV=production: refusals return false and write nothing).
 */
const W = issueWriteAuthority({ generation: (t) => (t as { run: object }).run, isReply: (d) => /^\x1b\]7501;/.test(d) })
const target = () => { const writes: string[] = []; return { run: {}, writes, pty: { write: (d: string) => { writes.push(d) } } } }
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

type Mode = 'vitest' | 'production'
const env = { VITEST: process.env.VITEST, NODE_ENV: process.env.NODE_ENV }
function inMode(mode: Mode): void {
  if (mode === 'production') { process.env.VITEST = ''; process.env.NODE_ENV = 'production' } else { process.env.VITEST = env.VITEST; process.env.NODE_ENV = env.NODE_ENV }
}
afterEach(() => { process.env.VITEST = env.VITEST; process.env.NODE_ENV = env.NODE_ENV })
/** A refused write: it throws under vitest, returns false in production; never writes. */
function refused(mode: Mode, write: () => boolean): void {
  if (mode === 'vitest') expect(write).toThrow(UnfencedWriteError)
  else expect(write()).toBe(false)
}

describe.each(['vitest', 'production'] as Mode[])('672b r9 capability (%s)', (mode) => {
  it('expired: a capability saved and used after its fence ended, even under another live fence', () => {
    const a = target(), b = target()
    let old: WritePass | undefined
    W.underFence(a, (cap) => { old = cap })
    inMode(mode)
    refused(mode, () => ptyWrite(a, 'x-resurrected', old))
    W.underFence(b, () => refused(mode, () => ptyWrite(b, 'expired-token-reused', old)))
    expect([a.writes, b.writes]).toEqual([[], []])
  })

  it('nested: an inner fence\'s capability reused after the inner ends, while the outer is still open', () => {
    const a = target()
    W.underFence(a, (outer) => {
      let inner: WritePass | undefined
      W.underFence(a, (cap) => { inner = cap })
      inMode(mode)
      refused(mode, () => ptyWrite(a, 'x-nested', inner))
      expect(ptyWrite(a, 'outer-own', outer), 'the outer capability is its own section\'s').toBe(true)
    })
    expect(a.writes).toEqual(['outer-own'])
  })

  it('other session: a capability for one pane used on another, inside its own open section', () => {
    const a = target(), b = target()
    W.underFence(a, (cap) => { inMode(mode); refused(mode, () => ptyWrite(b, 'x-other-pane', cap)) })
    expect(b.writes).toEqual([])
  })

  it('another run of the same pane: the PTY respawned under the capability', () => {
    const a = target()
    W.underFence(a, (cap) => { a.run = {}; inMode(mode); refused(mode, () => ptyWrite(a, 'x-new-run', cap)) })
    expect(a.writes).toEqual([])
  })

  it('after a throw: the section ended by an exception revokes the capability', () => {
    const a = target()
    let kept: WritePass | undefined
    expect(() => W.underFence(a, (cap) => { kept = cap; throw new Error('boom') })).toThrow('boom')
    inMode(mode)
    refused(mode, () => ptyWrite(a, 'x-after-throw', kept))
    expect(a.writes).toEqual([])
  })

  it('across an await: an async section ends at its first await, and the capability with it', async () => {
    const a = target()
    let error: unknown
    let result: boolean | undefined
    inMode(mode)
    const p = W.underFence(a, async (cap) => { await tick(); try { result = ptyWrite(a, 'x-across-await', cap) } catch (e) { error = e } })
    await p
    if (mode === 'vitest') expect(error).toBeInstanceOf(UnfencedWriteError)
    else expect(result).toBe(false)
    expect(a.writes).toEqual([])
  })

  it('forged passes: a string, a look-alike object, and the terminal-reply exemption on composer text', () => {
    const a = target()
    inMode(mode)
    refused(mode, () => ptyWrite(a, 'x-forged-string', 'human-keys' as unknown as WritePass))
    refused(mode, () => ptyWrite(a, 'x-forged-object', Object.freeze(Object.create(null)) as WritePass))
    refused(mode, () => ptyWrite(a, 'x-reply-text', W.terminalReply))
    expect(a.writes).toEqual([])
  })

  it('controls: a capability inside its own section, the human-keys exemption, and a real terminal reply all write', () => {
    const a = target()
    inMode(mode)
    expect(W.underFence(a, (cap) => ptyWrite(a, 'in-section', cap))).toBe(true)
    expect(ptyWrite(a, 'human', W.humanKeys)).toBe(true)
    expect(ptyWrite(a, '\x1b]7501;state=idle\x07', W.terminalReply)).toBe(true)
    expect(a.writes).toEqual(['in-section', 'human', '\x1b]7501;state=idle\x07'])
  })
})

it('672b r9: the authority is issued once: another module cannot mint capabilities or hold exemptions', () => {
  expect(() => issueWriteAuthority({ generation: () => 0, isReply: () => true })).toThrow(/already issued/)
})

it('672b r9: production refusals are counted (and logged with their stack)', () => {
  const a = target()
  const before = unfencedRefusals()
  process.env.VITEST = ''; process.env.NODE_ENV = 'production'
  expect(ptyWrite(a, 'x-counted', undefined)).toBe(false)
  expect(unfencedRefusals()).toBe(before + 1)
})
