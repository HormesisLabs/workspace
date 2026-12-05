/**
 * Link frames (529, plan §5 "Frames"): newline-delimited JSON, one frame per line, fail closed.
 *
 * Every kind has a FIELD ALLOWLIST with a type and a bound per field; an unknown kind, an unknown field, a missing
 * or malformed field, or a line over MAX_FRAME_BYTES is refused and counted, never half-read. The encoder writes
 * `\n` only (JSON escapes any CR/LF inside strings), and the reader tolerates a CR before the LF, so a Windows
 * transport that adds one never changes a frame. No frame kind carries a path, a file or a credential.
 */

export const MAX_FRAME_BYTES = 128 * 1024
/** A message body: briefs are pointers, but a hand-typed note can be long. */
export const MAX_MESSAGE_CHARS = 32_000
export const MAX_TAIL_CHARS = 4_000
export const MAX_DIRECTORY_AGENTS = 400

type FieldSpec =
  | { t: 'str'; max: number; opt?: true; re?: RegExp }
  | { t: 'int'; min?: number; max?: number; opt?: true }
  | { t: 'bool'; opt?: true }
  | { t: 'enum'; of: readonly string[]; opt?: true }
  | { t: 'obj'; spec: Record<string, FieldSpec>; opt?: true }
  | { t: 'arr'; of: FieldSpec; max: number; opt?: true }

const ID = /^[A-Za-z0-9._:-]+$/
const B64 = /^[A-Za-z0-9+/=_-]*$/
const str = (max: number, re?: RegExp): FieldSpec => (re ? { t: 'str', max, re } : { t: 'str', max })
const optStr = (max: number, re?: RegExp): FieldSpec => (re ? { t: 'str', max, re, opt: true } : { t: 'str', max, opt: true })
const int = (min = 0, max = Number.MAX_SAFE_INTEGER): FieldSpec => ({ t: 'int', min, max })

/** Fields every frame has. `seq` and `at` on every frame; `tok` on every frame after authentication. */
const ENVELOPE: Record<string, FieldSpec> = {
  k: str(16, /^[a-z0-9-]+$/),
  seq: int(0),
  at: int(0),
}
const SESSION_ENVELOPE: Record<string, FieldSpec> = { ...ENVELOPE, tok: str(64, B64) }

const PEER_HELLO: Record<string, FieldSpec> = {
  v: int(1, 1000),
  ws: str(64, ID),
  fp: str(128, ID),
  pub: str(64, B64),
  name: str(80),
  nonce: str(64, B64),
}

/** Pre-authentication kinds: no `tok` (there is none yet). */
const HANDSHAKE: Record<string, Record<string, FieldSpec>> = {
  hello: { ...PEER_HELLO, role: { t: 'enum', of: ['dial'] }, purpose: { t: 'enum', of: ['pair', 'open'] }, resume: optStr(64, B64), hostKey: optStr(1024) },
  'hello-ok': { ...PEER_HELLO, sig: optStr(128, B64) },
  auth: { sig: str(128, B64) },
  'auth-ok': { tok: str(64, B64), sid: str(64, B64) },
  'pake-1': { req: str(512, B64) },
  'pake-2': { res: str(2048, B64) },
  'pake-3': { fin: str(512, B64), mac: str(64, B64), sig: str(128, B64) },
  'pake-ok': { mac: str(64, B64), sig: str(128, B64) },
  'pake-fail': { code: str(40, ID) },
  confirm: { ok: { t: 'bool' } },
  err: { code: str(40, ID), op: optStr(64, ID) },
}

const PANE_REF: FieldSpec = { t: 'obj', spec: { pane: str(80, ID), gen: str(40, ID) } }

/** Session kinds: carry the session token. */
const SESSION: Record<string, Record<string, FieldSpec>> = {
  ping: {},
  pong: {},
  /** This side's grants to the peer and their epoch; sent at the session's start and on every change. */
  grants: { ep: int(0), presence: { t: 'bool' }, message: { t: 'bool' }, lastMessage: { t: 'bool' } },
  'dir-req': { op: str(64, ID), ep: int(0) },
  dir: {
    op: str(64, ID),
    projects: { t: 'arr', max: 200, of: { t: 'obj', spec: { id: str(80, ID), name: str(120) } } },
    agents: {
      t: 'arr', max: MAX_DIRECTORY_AGENTS, of: {
        t: 'obj', spec: {
          pane: str(80, ID), gen: str(40, ID), name: str(80), role: optStr(80), state: str(24, ID), title: optStr(160), project: str(80, ID),
        },
      },
    },
  },
  msg: {
    op: str(64, ID),
    to: PANE_REF,
    from: { t: 'obj', spec: { pane: optStr(80, ID), name: str(80) } },
    text: str(MAX_MESSAGE_CHARS),
    exp: int(0),
    ep: int(0),
    replyTo: optStr(64, ID),
  },
  rcpt: { op: str(64, ID), state: { t: 'enum', of: ['sent', 'typed', 'parked', 'stale-target', 'expired', 'refused', 'unknown'] }, reason: optStr(200) },
  'rcpt-q': { ops: { t: 'arr', max: 500, of: str(64, ID) } },
  'tail-req': { op: str(64, ID), ep: int(0), to: PANE_REF },
  tail: { op: str(64, ID), text: str(MAX_TAIL_CHARS), state: { t: 'enum', of: ['ok', 'stale-target', 'refused', 'none'] }, at: int(0) },
  'hostkeys-req': { op: str(64, ID) },
  hostkeys: { op: str(64, ID), keys: { t: 'arr', max: 8, of: str(1024) } },
  bye: { reason: str(60, ID) },
  revoked: {},
  err: { code: str(40, ID), op: optStr(64, ID) },
}

export type FrameKind = keyof typeof HANDSHAKE | keyof typeof SESSION
export const HANDSHAKE_KINDS = Object.keys(HANDSHAKE)
export const SESSION_KINDS = Object.keys(SESSION)

export type Frame = { k: string; seq: number; at: number; tok?: string } & Record<string, unknown>

export type FrameRefusal = 'parse' | 'oversize' | 'unknown-kind' | 'unknown-field' | 'bad-field' | 'missing-field' | 'wrong-phase'

export type DecodeResult = { ok: true; frame: Frame } | { ok: false; reason: FrameRefusal; detail?: string }

function checkField(spec: FieldSpec, v: unknown, path: string): string | null {
  switch (spec.t) {
    case 'str':
      if (typeof v !== 'string') return `${path} is not a string`
      if (v.length > spec.max) return `${path} is over ${spec.max} chars`
      if (spec.re && !spec.re.test(v)) return `${path} has characters it may not`
      return null
    case 'int':
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) return `${path} is not an integer`
      if (spec.min !== undefined && v < spec.min) return `${path} is below ${spec.min}`
      if (spec.max !== undefined && v > spec.max) return `${path} is above ${spec.max}`
      return null
    case 'bool':
      return typeof v === 'boolean' ? null : `${path} is not a boolean`
    case 'enum':
      return typeof v === 'string' && spec.of.includes(v) ? null : `${path} is not one of its values`
    case 'arr': {
      if (!Array.isArray(v)) return `${path} is not a list`
      if (v.length > spec.max) return `${path} has over ${spec.max} items`
      for (let i = 0; i < v.length; i++) {
        const e = checkField(spec.of, v[i], `${path}[${i}]`)
        if (e) return e
      }
      return null
    }
    case 'obj':
      return checkObject(spec.spec, v, path)
  }
}

/** Unknown fields are a refusal of their own (`unknown-field:`), told apart from a bad value. */
function checkObject(spec: Record<string, FieldSpec>, v: unknown, path: string): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${path} is not an object`
  const o = v as Record<string, unknown>
  // Own keys only: `in` would let `constructor`, `toString` or `__proto__` through as "allowed" (security review).
  for (const key of Object.keys(o)) if (!Object.prototype.hasOwnProperty.call(spec, key)) return `unknown-field:${path ? `${path}.` : ''}${key}`
  for (const [key, s] of Object.entries(spec)) {
    if (o[key] === undefined || o[key] === null) {
      if (s.opt) continue
      return `missing-field:${path ? `${path}.` : ''}${key}`
    }
    const e = checkField(s, o[key], path ? `${path}.${key}` : key)
    if (e) return e
  }
  return null
}

/** Which kinds a phase accepts: before authentication only handshake kinds, after it only session kinds. */
export type FramePhase = 'handshake' | 'session'

export function decodeFrame(line: string, phase: FramePhase): DecodeResult {
  if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) return { ok: false, reason: 'oversize' }
  let raw: unknown
  try { raw = JSON.parse(line) } catch { return { ok: false, reason: 'parse' } }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'parse' }
  const kind = (raw as { k?: unknown }).k
  if (typeof kind !== 'string') return { ok: false, reason: 'missing-field', detail: 'k' }
  const table = phase === 'handshake' ? HANDSHAKE : SESSION
  const other = phase === 'handshake' ? SESSION : HANDSHAKE
  const body = Object.prototype.hasOwnProperty.call(table, kind) ? table[kind] : undefined
  if (!body) return { ok: false, reason: Object.prototype.hasOwnProperty.call(other, kind) ? 'wrong-phase' : 'unknown-kind', detail: kind }
  const err = checkObject({ ...(phase === 'session' ? SESSION_ENVELOPE : ENVELOPE), ...body }, raw, '')
  if (err) {
    if (err.startsWith('unknown-field:')) return { ok: false, reason: 'unknown-field', detail: err.slice(14) }
    if (err.startsWith('missing-field:')) return { ok: false, reason: 'missing-field', detail: err.slice(14) }
    return { ok: false, reason: 'bad-field', detail: err }
  }
  return { ok: true, frame: raw as Frame }
}

/** One frame → one line. Refuses (throws) a frame its own reader would refuse, so a bug never reaches the wire. */
export function encodeFrame(frame: Frame, phase: FramePhase): string {
  const line = JSON.stringify(frame)
  const check = decodeFrame(line, phase)
  if (!check.ok) throw new Error(`link frame ${frame.k} would be refused (${check.reason}${check.detail ? `: ${check.detail}` : ''})`)
  return `${line}\n`
}

/**
 * Splits a byte stream into lines. A line longer than MAX_FRAME_BYTES is dropped whole (its bytes are skipped up to
 * the next LF) and reported once; memory held never exceeds the bound plus one chunk.
 */
export class LineReader {
  private parts: Buffer[] = []
  private held = 0
  private skipping = false

  constructor(private readonly onLine: (line: string) => void, private readonly onOversize: () => void) {}

  push(chunk: Buffer): void {
    let start = 0
    for (;;) {
      const nl = chunk.indexOf(0x0a, start)
      if (nl < 0) break
      const piece = chunk.subarray(start, nl)
      start = nl + 1
      if (this.skipping) { this.skipping = false; this.parts = []; this.held = 0; continue }
      if (this.held + piece.length > MAX_FRAME_BYTES) { this.parts = []; this.held = 0; this.onOversize(); continue }
      const line = this.held ? Buffer.concat([...this.parts, piece]) : piece
      this.parts = []
      this.held = 0
      let text = line.toString('utf8')
      if (text.endsWith('\r')) text = text.slice(0, -1)
      if (text.length) this.onLine(text)
    }
    const rest = chunk.subarray(start)
    if (!rest.length || this.skipping) return
    if (this.held + rest.length > MAX_FRAME_BYTES) {
      this.parts = []
      this.held = 0
      this.skipping = true
      this.onOversize()
      return
    }
    this.parts.push(Buffer.from(rest))
    this.held += rest.length
  }
}

/** Per-kind token buckets for one connection (plan §9 point 6: a rate limit on every frame kind). */
export const RATE_LIMITS: Record<string, { perMin: number; burst: number }> = {
  grants: { perMin: 12, burst: 4 },
  ping: { perMin: 12, burst: 4 },
  pong: { perMin: 12, burst: 4 },
  'dir-req': { perMin: 12, burst: 4 },
  dir: { perMin: 12, burst: 4 },
  msg: { perMin: 60, burst: 20 },
  rcpt: { perMin: 600, burst: 200 },
  'rcpt-q': { perMin: 12, burst: 4 },
  'tail-req': { perMin: 30, burst: 10 },
  tail: { perMin: 30, burst: 10 },
  'hostkeys-req': { perMin: 6, burst: 2 },
  hostkeys: { perMin: 6, burst: 2 },
  bye: { perMin: 4, burst: 2 },
  revoked: { perMin: 4, burst: 2 },
  err: { perMin: 60, burst: 20 },
}

export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>()
  constructor(private readonly limits = RATE_LIMITS) {}

  allow(kind: string, now: number): boolean {
    const lim = this.limits[kind]
    if (!lim) return false
    const b = this.buckets.get(kind) ?? { tokens: lim.burst, at: now }
    b.tokens = Math.min(lim.burst, b.tokens + ((now - b.at) / 60_000) * lim.perMin)
    b.at = now
    if (b.tokens < 1) { this.buckets.set(kind, b); return false }
    b.tokens -= 1
    this.buckets.set(kind, b)
    return true
  }
}

/** What a connection refused and why, by reason; kept for the link's audit line. */
export class FrameCounters {
  readonly refused: Record<string, number> = {}
  framesIn = 0
  framesOut = 0
  bytesIn = 0
  bytesOut = 0
  refuse(reason: string): void { this.refused[reason] = (this.refused[reason] ?? 0) + 1 }
  total(): number { return Object.values(this.refused).reduce((a, b) => a + b, 0) }
}
