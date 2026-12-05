import { describe, expect, it } from 'vitest'
import { decodeFrame, encodeFrame, LineReader, MAX_FRAME_BYTES, RateLimiter } from './frames'
import { SIX_WORD_LIST, normalizePairingCode, sixWordsOf } from '../../../shared/link'

const tok = 'a'.repeat(43)
const session = (k: string, extra: Record<string, unknown> = {}) => JSON.stringify({ k, seq: 1, at: 1, tok, ...extra })

describe('529 link frames fail closed', () => {
  it('refuses an unknown field, by name, and never half-reads it', () => {
    const r = decodeFrame(session('ping', { path: '/etc/passwd' }), 'session')
    expect(r).toEqual({ ok: false, reason: 'unknown-field', detail: 'path' })
  })

  it('prototype names are unknown fields too (constructor, toString, __proto__)', () => {
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const line = `{"k":"ping","seq":1,"at":1,"tok":"${tok}","${key}":{"x":1}}`
      expect(decodeFrame(line, 'session'), key).toMatchObject({ ok: false, reason: 'unknown-field', detail: key })
    }
  })

  it('refuses an unknown field nested inside an allowed one', () => {
    const msg = { op: 'op-1', to: { pane: 'p1', gen: 'g1', cwd: '/x' }, from: { name: 'Lena' }, text: 'hi', exp: 9, ep: 1 }
    expect(decodeFrame(session('msg', msg), 'session')).toMatchObject({ ok: false, reason: 'unknown-field', detail: 'to.cwd' })
  })

  it('refuses an oversize line and a too-long field', () => {
    expect(decodeFrame(session('ping', {}).padEnd(MAX_FRAME_BYTES + 10, ' '), 'session')).toMatchObject({ ok: false, reason: 'oversize' })
    const msg = { op: 'op-1', to: { pane: 'p1', gen: 'g1' }, from: { name: 'Lena' }, text: 'x'.repeat(32_001), exp: 9, ep: 1 }
    expect(decodeFrame(session('msg', msg), 'session')).toMatchObject({ ok: false, reason: 'bad-field' })
  })

  it('refuses a frame without the session token after authentication, and a session kind before it', () => {
    expect(decodeFrame(JSON.stringify({ k: 'ping', seq: 1, at: 1 }), 'session')).toMatchObject({ ok: false, reason: 'missing-field', detail: 'tok' })
    expect(decodeFrame(session('ping'), 'handshake')).toMatchObject({ ok: false, reason: 'wrong-phase' })
    expect(decodeFrame(JSON.stringify({ k: 'hello', seq: 1, at: 1 }), 'session')).toMatchObject({ ok: false, reason: 'wrong-phase' })
    expect(decodeFrame(session('shell'), 'session')).toMatchObject({ ok: false, reason: 'unknown-kind' })
  })

  it('the encoder refuses to send what the reader would refuse', () => {
    expect(() => encodeFrame({ k: 'ping', seq: 1, at: 1, tok, extra: 1 }, 'session')).toThrow(/unknown-field/)
  })

  it('a CR before the LF (a Windows hop) never changes a frame; CR/LF inside text stays escaped', () => {
    const lines: string[] = []
    const r = new LineReader((l) => lines.push(l), () => lines.push('OVERSIZE'))
    const line = encodeFrame({ k: 'bye', seq: 2, at: 3, tok, reason: 'local' }, 'session')
    expect(line.endsWith('\n') && !line.slice(0, -1).includes('\n') && !line.includes('\r')).toBe(true)
    r.push(Buffer.from(`${line.slice(0, -1)}\r\n`))
    expect(lines).toEqual([line.slice(0, -1)])
    const body = encodeFrame({ k: 'tail', seq: 3, at: 3, tok, op: 'o1', text: 'a\r\nb', state: 'ok' }, 'session')
    expect(body.match(/\n/g)).toHaveLength(1)
  })

  it('drops a line over the bound whole, then reads the next one', () => {
    const lines: string[] = []
    let over = 0
    const r = new LineReader((l) => lines.push(l), () => over++)
    r.push(Buffer.alloc(MAX_FRAME_BYTES + 5, 0x61))
    r.push(Buffer.from('tail-of-big\n{"k":"x"}\n'))
    expect(over).toBe(1)
    expect(lines).toEqual(['{"k":"x"}'])
  })

  it('rate-limits each kind on its own bucket', () => {
    const rl = new RateLimiter({ msg: { perMin: 60, burst: 2 } })
    expect([rl.allow('msg', 0), rl.allow('msg', 0), rl.allow('msg', 0)]).toEqual([true, true, false])
    expect(rl.allow('msg', 1_000)).toBe(true)
    expect(rl.allow('nope', 0)).toBe(false)
  })
})

describe('529 six words and codes', () => {
  it('has 256 distinct words', () => {
    expect(SIX_WORD_LIST).toHaveLength(256)
    expect(new Set(SIX_WORD_LIST).size).toBe(256)
    expect(sixWordsOf([0, 1, 2, 3, 4, 255])).toEqual(['acid', 'acre', 'alarm', 'album', 'alley', 'zipper'])
  })

  it('normalises what a person types (case, dashes, O/0 and I/L/1)', () => {
    expect(normalizePairingCode('k7m-q2r-9xd')).toBe('K7MQ2R9XD')
    expect(normalizePairingCode('K7M Q2R 9XO')).toBe('K7MQ2R9X0')
    expect(normalizePairingCode('IL1-000-000')).toBe('111000000')
    expect(normalizePairingCode('K7M-Q2R-9X')).toBeNull()
    expect(normalizePairingCode('K7M-Q2R-9XU')).toBeNull()
  })
})
