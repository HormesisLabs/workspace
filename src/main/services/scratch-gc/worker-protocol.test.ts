import { describe, expect, it } from 'vitest'
import { decode, encode, serve, WorkerClient, type Endpoint } from './worker-protocol'

/** QA-19: the scratch-gc worker's RPC, over an in-memory endpoint pair (the real process is scan-worker.process.test.ts). */

function pair(ops: Record<string, (...a: never[]) => unknown>, opts: { drop?: boolean } = {}) {
  let toWorker: ((m: unknown) => void) | null = null
  let toMain: ((m: unknown) => void) | null = null
  let exit: ((c: number | null) => void) | null = null
  let spawned = 0, killed = 0
  const spawn = (): Endpoint => {
    spawned++
    serve({ post: (m) => setImmediate(() => toMain?.(structuredClone(m))), onMessage: (cb) => { toWorker = cb } }, ops)
    return {
      post: (m) => { if (!opts.drop) setImmediate(() => toWorker?.(structuredClone(m))) },
      onMessage: (cb) => { toMain = cb },
      onExit: (cb) => { exit = cb },
      kill: () => { killed++ },
    }
  }
  return { spawn, exit: (c: number | null) => exit?.(c), counts: () => ({ spawned, killed }) }
}

describe('encode / decode', () => {
  it('round-trips Sets and Maps inside plain data (the open-files probe carries Sets)', () => {
    const v = { open: new Set(['/a', '/b']), unchecked: new Set<string>(), m: new Map([['k', new Set([1])]]), list: [{ x: 1 }], s: 'x', n: null }
    expect(decode(structuredClone(encode(v)))).toEqual(v)
  })
})

describe('WorkerClient + serve', () => {
  it('runs ops in the worker and returns their values; a throw or an unknown op rejects with the message', async () => {
    const p = pair({ add: (a: number, b: number) => a + b, probe: async () => ({ open: new Set(['/x']) }), boom: () => { throw new Error('rm refused') } })
    const c = new WorkerClient(p.spawn, { timeoutMs: 1000, idleMs: 60_000 })
    expect(await c.request('add', [2, 3])).toBe(5)
    expect(await c.request('probe', [])).toEqual({ open: new Set(['/x']) })
    await expect(c.request('boom', [])).rejects.toThrow('rm refused')
    await expect(c.request('nope', [])).rejects.toThrow('unknown op nope')
    expect(p.counts().spawned).toBe(1) // one worker for all of it
    c.stop()
  })

  it('a request with no answer times out; a worker that exits rejects what is pending and is restarted on the next request', async () => {
    const silent = pair({}, { drop: true })
    const c = new WorkerClient(silent.spawn, { timeoutMs: 30, idleMs: 60_000 })
    await expect(c.request('listDirs', [])).rejects.toThrow(/listDirs timed out after 30 ms/)
    c.stop()
    const p = pair({ slow: () => new Promise(() => {}), ok: () => 'ok' })
    const d = new WorkerClient(p.spawn, { timeoutMs: 5000, idleMs: 60_000 })
    const pending = d.request('slow', [])
    await new Promise((r) => setImmediate(r))
    p.exit(1)
    await expect(pending).rejects.toThrow(/worker exited \(1\)/)
    expect(await d.request('ok', [])).toBe('ok')
    expect(p.counts().spawned).toBe(2)
    d.stop()
  })

  it('stops the worker after idleMs with nothing pending; a spawn that throws rejects (fail closed, no fallback)', async () => {
    const p = pair({ ok: () => 1 })
    const c = new WorkerClient(p.spawn, { timeoutMs: 1000, idleMs: 20 })
    await c.request('ok', [])
    expect(c.running).toBe(true)
    await new Promise((r) => setTimeout(r, 60))
    expect(c.running).toBe(false); expect(p.counts().killed).toBe(1)
    const broken = new WorkerClient(() => { throw new Error('utilityProcess not ready') }, { timeoutMs: 1000, idleMs: 20 })
    await expect(broken.request('listDirs', [])).rejects.toThrow(/scratch-gc worker unavailable: utilityProcess not ready/)
  })
})
