/**
 * QA-19: the scratch-gc worker's wire protocol — a request/response RPC over any message endpoint (an Electron
 * utilityProcess, a Node child process, or an in-memory pair in tests). Pure: no electron, no fs.
 *
 * Values cross as structured data; `Set`s (the open-files probe) are tagged and rebuilt. A request that gets no answer
 * within its timeout, or whose worker exits, REJECTS — the caller then treats the step as failed (fail closed). Nothing
 * heavy ever falls back onto the calling (main) thread.
 */

export interface Endpoint {
  post(msg: unknown): void
  onMessage(cb: (msg: unknown) => void): void
  onExit(cb: (code: number | null) => void): void
  kill(): void
}

interface Request { t: 'req'; id: number; op: string; args: unknown[] }
interface Response { t: 'res'; id: number; ok: boolean; value?: unknown; error?: string }
/** 373: "stopping": the worker ends the commands it started (sent just before the kill at quit). */
interface Stop { t: 'stop' }

export function encode(v: unknown): unknown {
  if (v instanceof Set) return { __set: [...v].map(encode) }
  if (v instanceof Map) return { __map: [...v].map(([k, x]) => [encode(k), encode(x)]) }
  if (Array.isArray(v)) return v.map(encode)
  if (v && typeof v === 'object') { const o: Record<string, unknown> = {}; for (const [k, x] of Object.entries(v)) o[k] = encode(x); return o }
  return v
}

export function decode(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decode)
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (Array.isArray(o.__set) && Object.keys(o).length === 1) return new Set(o.__set.map(decode))
    if (Array.isArray(o.__map) && Object.keys(o).length === 1) return new Map((o.__map as Array<[unknown, unknown]>).map(([k, x]) => [decode(k), decode(x)]))
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(o)) out[k] = decode(x)
    return out
  }
  return v
}

/** The worker side: answer every request by running the named op (async); unknown ops and throws become errors. */
export function serve(endpoint: Pick<Endpoint, 'post' | 'onMessage'>, ops: Record<string, (...args: never[]) => unknown>, opts: { onStop?: () => void } = {}): void {
  endpoint.onMessage((raw) => {
    if ((raw as Stop | null)?.t === 'stop') { opts.onStop?.(); return }
    const m = raw as Request
    if (!m || m.t !== 'req') return
    const fn = ops[m.op] as ((...a: unknown[]) => unknown) | undefined
    void (async () => {
      try {
        if (!fn) throw new Error(`unknown op ${m.op}`)
        const value = await fn(...(decode(m.args) as unknown[]))
        endpoint.post({ t: 'res', id: m.id, ok: true, value: encode(value) } satisfies Response)
      } catch (err) {
        endpoint.post({ t: 'res', id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Response)
      }
    })()
  })
}

/**
 * The main-thread side. Starts the worker on first use (`spawn`), stops it after `idleMs` with nothing pending (the
 * janitor runs hourly; a resident process would be memory for nothing), and restarts it on the next request.
 */
export class WorkerClient {
  private ep: Endpoint | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private idle: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly spawn: () => Endpoint, private readonly opts: { timeoutMs: number; idleMs: number }) {}

  request<T>(op: string, args: unknown[], timeoutMs = this.opts.timeoutMs): Promise<T> {
    let ep: Endpoint
    try { ep = this.endpoint() } catch (err) { return Promise.reject(new Error(`scratch-gc worker unavailable: ${err instanceof Error ? err.message : String(err)}`)) }
    if (this.idle) { clearTimeout(this.idle); this.idle = null }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.settle(id, new Error(`scratch-gc worker: ${op} timed out after ${timeoutMs} ms`)), timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      try { ep.post({ t: 'req', id, op, args: encode(args) as unknown[] } satisfies Request) } catch (err) { this.settle(id, err instanceof Error ? err : new Error(String(err))) }
    })
  }

  /** Stop the worker now (app quit). Pending requests reject. 373: it is told first, so it ends the commands it
   *  started (a SIGTERM alone does the same, in case the message is not read before the kill). */
  stop(): void {
    const ep = this.ep
    this.ep = null
    for (const id of [...this.pending.keys()]) this.settle(id, new Error('scratch-gc worker stopped'))
    if (this.idle) { clearTimeout(this.idle); this.idle = null }
    try { ep?.post({ t: 'stop' } satisfies Stop) } catch { /* already gone */ }
    try { ep?.kill() } catch { /* already gone */ }
  }

  get running(): boolean { return this.ep !== null }

  private endpoint(): Endpoint {
    if (this.ep) return this.ep
    const ep = this.spawn()
    ep.onMessage((raw) => {
      const m = raw as Response
      if (!m || m.t !== 'res') return
      if (m.ok) this.settle(m.id, null, decode(m.value))
      else this.settle(m.id, new Error(m.error ?? 'scratch-gc worker error'))
    })
    ep.onExit((code) => {
      if (this.ep !== ep) return
      this.ep = null
      for (const id of [...this.pending.keys()]) this.settle(id, new Error(`scratch-gc worker exited (${code})`))
    })
    this.ep = ep
    return ep
  }

  private settle(id: number, err: Error | null, value?: unknown): void {
    const p = this.pending.get(id)
    if (!p) return
    this.pending.delete(id)
    clearTimeout(p.timer)
    if (err) p.reject(err)
    else p.resolve(value)
    if (this.pending.size === 0 && this.ep && !this.idle) {
      this.idle = setTimeout(() => { this.idle = null; if (this.pending.size === 0) this.stop() }, this.opts.idleMs)
      this.idle.unref?.()
    }
  }
}
