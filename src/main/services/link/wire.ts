import type { Duplex } from 'stream'
import { timingSafeEqual } from 'crypto'
import { decodeFrame, encodeFrame, FrameCounters, LineReader, RateLimiter, type Frame, type FramePhase } from './frames'

/**
 * One link connection's framing (529): a Duplex in, frames out. Owns the order rules every frame obeys:
 *   - `seq` strictly increases per direction (a repeated or older frame is dropped and counted `replay`);
 *   - before authentication only handshake kinds parse, after it only session kinds (`wrong-phase`);
 *   - after authentication every frame carries the session token (`bad-token`, constant-time compare; 5 strike out);
 *   - a per-kind rate limit (`rate`).
 * Refused frames are counted by reason (FrameCounters) and never reach a handler.
 */

export type WireClose = 'closed' | 'timeout' | 'bad-token' | 'protocol' | 'local' | string

const BAD_TOKEN_STRIKES = 5

export class Wire {
  readonly counters = new FrameCounters()
  private phase: FramePhase = 'handshake'
  private outSeq = 0
  private inSeq = 0
  private token: Buffer | null = null
  private badTokens = 0
  private readonly limiter = new RateLimiter()
  private waiters: Array<{ kinds: string[]; resolve: (f: Frame) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }> = []
  private queue: Frame[] = []
  private handler: ((f: Frame) => void) | null = null
  private closedWith: WireClose | null = null
  private closeListeners: Array<(why: WireClose) => void> = []
  lastInboundAt: number

  constructor(private readonly stream: Duplex, private readonly now: () => number = Date.now, head?: Buffer) {
    this.lastInboundAt = now()
    const reader = new LineReader((line) => this.onLine(line), () => this.counters.refuse('oversize'))
    if (head?.length) reader.push(head)
    stream.on('data', (chunk: Buffer) => {
      // Nothing on the wire may throw out of a socket handler into the main process (review r1).
      try { this.counters.bytesIn += chunk.length; reader.push(chunk) } catch { this.counters.refuse('error'); this.close('protocol') }
    })
    stream.on('end', () => this.close('closed'))
    stream.on('close', () => this.close('closed'))
    stream.on('error', () => this.close('closed'))
  }

  get closed(): boolean { return this.closedWith !== null }
  get closeReason(): WireClose | null { return this.closedWith }

  /** Switch to session framing once authenticated: token required on every frame from here on. */
  enterSession(token: string): void {
    this.phase = 'session'
    this.token = Buffer.from(token, 'base64url')
    this.tokenString = token
    this.holding = false
    const held = this.heldLines
    this.heldLines = []
    for (const l of held) this.onLine(l)
  }
  private tokenString = ''
  /** After `auth-ok` the peer is already in session framing; its next lines wait here for `enterSession`. */
  private holding = false
  private heldLines: string[] = []

  private onLine(line: string): void {
    if (this.closedWith) return
    if (this.holding) {
      if (this.heldLines.length < 64) this.heldLines.push(line)
      else this.counters.refuse('backlog')
      return
    }
    const r = decodeFrame(line, this.phase)
    if (!r.ok) { this.counters.refuse(r.reason); return }
    const f = r.frame
    if (f.seq <= this.inSeq) { this.counters.refuse('replay'); return }
    if (this.phase === 'session') {
      const t = Buffer.from(String(f.tok ?? ''), 'base64url')
      if (!this.token || t.length !== this.token.length || !timingSafeEqual(t, this.token)) {
        this.counters.refuse('bad-token')
        if (++this.badTokens >= BAD_TOKEN_STRIKES) this.close('bad-token')
        return
      }
      if (!this.limiter.allow(f.k, this.now())) { this.counters.refuse('rate'); return }
    }
    this.inSeq = f.seq
    this.lastInboundAt = this.now()
    this.counters.framesIn += 1
    if (this.phase === 'handshake' && f.k === 'auth-ok') this.holding = true
    const w = this.waiters.findIndex((x) => x.kinds.includes(f.k))
    if (w >= 0) {
      const [waiter] = this.waiters.splice(w, 1)
      clearTimeout(waiter.timer)
      waiter.resolve(f)
      return
    }
    if (this.handler) this.handler(f)
    else if (this.queue.length < 64) this.queue.push(f)
    else this.counters.refuse('backlog')
  }

  send(kind: string, fields: Record<string, unknown> = {}): void {
    if (this.closedWith) return
    const frame: Frame = { k: kind, seq: ++this.outSeq, at: this.now(), ...(this.phase === 'session' ? { tok: this.tokenString } : {}), ...fields }
    const line = encodeFrame(frame, this.phase)
    this.counters.framesOut += 1
    this.counters.bytesOut += Buffer.byteLength(line)
    this.stream.write(line)
  }

  /** The next frame of one of `kinds` (handshake sequencing). An `err` frame always answers, as a rejection. */
  next(kinds: string[], timeoutMs: number): Promise<Frame> {
    const want = kinds.includes('err') ? kinds : [...kinds, 'err']
    const queued = this.queue.findIndex((f) => want.includes(f.k))
    if (queued >= 0) {
      const [f] = this.queue.splice(queued, 1)
      return f.k === 'err' && !kinds.includes('err') ? Promise.reject(new LinkRefusal(String(f.code))) : Promise.resolve(f)
    }
    if (this.closedWith) return Promise.reject(new LinkRefusal(this.closedWith === 'closed' ? 'closed' : String(this.closedWith)))
    return new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x.timer !== timer)
        reject(new LinkRefusal('timeout'))
      }, timeoutMs)
      this.waiters.push({
        kinds: want,
        resolve: (f) => (f.k === 'err' && !kinds.includes('err') ? reject(new LinkRefusal(String(f.code))) : resolve(f)),
        reject,
        timer,
      })
    })
  }

  /** Session mode: every frame not awaited goes here. */
  onFrame(handler: (f: Frame) => void): void {
    this.handler = handler
    const q = this.queue
    this.queue = []
    for (const f of q) handler(f)
  }

  onClose(cb: (why: WireClose) => void): void {
    if (this.closedWith) cb(this.closedWith)
    else this.closeListeners.push(cb)
  }

  close(why: WireClose = 'local'): void {
    if (this.closedWith) return
    this.closedWith = why
    for (const w of this.waiters) { clearTimeout(w.timer); w.reject(new LinkRefusal(why === 'closed' ? 'closed' : String(why))) }
    this.waiters = []
    try { this.stream.end() } catch { /* already gone */ }
    setTimeout(() => { try { this.stream.destroy() } catch { /* gone */ } }, 200).unref?.()
    for (const cb of this.closeListeners) cb(why)
    this.closeListeners = []
  }
}

/** A named refusal from the other side or from a check here (`identity-changed`, `wrong-code`, …). */
export class LinkRefusal extends Error {
  constructor(readonly code: string) { super(code) }
}
