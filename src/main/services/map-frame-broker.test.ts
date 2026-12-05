/**
 * P-V1: main forwards `workspace.layout.frame` to the map and returns the map's own answer. The route block is the
 * REAL one from api-server.ts (transpiled, like judge-pick-route.test.ts), over the real broker.
 */
import { readFileSync } from 'fs'
import { resolve } from 'path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { createFrameBroker, registerMapFrameHandlers } from './map-frame-broker'
import { IPC } from '../../shared/ipc-channels'
import { parseFrameRequest, type FrameRequest, type FrameResult } from '../../shared/map-frame'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const okResult: FrameResult = { ok: true, durationMs: 900, camera: { x: 1, y: 2, zoom: .6 }, subject: { kind: 'group', key: 'risk::Leads' }, focus: true }
const request = (body: Record<string, unknown> = {}): FrameRequest => { const p = parseFrameRequest(body); if (!p.ok) throw new Error(p.error); return p.request }

describe('createFrameBroker', () => {
  it('returns the map\'s answer for its own requestId; late or foreign answers are ignored', async () => {
    const sent: { requestId: string; request: FrameRequest }[] = []
    const b = createFrameBroker({ send: p => { sent.push(p); return 1 }, timeoutMs: 1000 })
    const pending = b.request(request({ group: 'Leads', focus: true }))
    expect(sent).toHaveLength(1); expect(sent[0].request).toMatchObject({ group: 'Leads', focus: true })
    b.resolve('someone-else', { ok: false, status: 404, error: 'x' })
    b.resolve(sent[0].requestId, okResult)
    b.resolve(sent[0].requestId, { ok: false, status: 404, error: 'second window' })
    expect(await pending).toEqual(okResult)
    expect(b.pending()).toBe(0)
  })
  it('no map answers → 409 "not showing" after the timeout; no window at all → 409 at once', async () => {
    vi.useFakeTimers()
    try {
      const b = createFrameBroker({ send: () => 1, timeoutMs: 1500 })
      const pending = b.request(request())
      await vi.advanceTimersByTimeAsync(1499); expect(b.pending()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(await pending).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/not showing/) })
    } finally { vi.useRealTimers() }
    const none = createFrameBroker({ send: () => 0, timeoutMs: 60_000 })
    expect(await none.request(request())).toMatchObject({ ok: false, status: 409 })
    expect(none.pending()).toBe(0)
  })
})

describe('IPC: the preload entry and the map\'s ack', () => {
  it('invoke validates (400 on junk) and goes through the broker; MAP_FRAME_RESULT resolves it', async () => {
    const on = new Map<string, (...a: unknown[]) => unknown>(), handle = new Map<string, (...a: unknown[]) => unknown>()
    const ipc = { on: (c: string, f: never) => on.set(c, f), handle: (c: string, f: never) => handle.set(c, f) }
    let sent: { requestId: string } | undefined
    const b = createFrameBroker({ send: p => { sent = p; return 1 } })
    registerMapFrameHandlers(ipc as never, () => b)
    expect(await handle.get(IPC.MAP_FRAME_REQUEST)!({}, { zoom: 'closer' })).toMatchObject({ ok: false, status: 400 })
    const pending = handle.get(IPC.MAP_FRAME_REQUEST)!({}, { paneId: 'p-1', zoom: 'near' }) as Promise<FrameResult>
    on.get(IPC.MAP_FRAME_RESULT)!({}, { requestId: sent!.requestId, result: okResult })
    expect(await pending).toEqual(okResult)
  })
})

describe('POST /api/layout/frame (the real route block)', () => {
  const route = (broker: ReturnType<typeof createFrameBroker>) => {
    const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
    const start = source.indexOf("app.post('/api/layout/frame'")
    const end = source.indexOf('\n  })\n', start) + '\n  })\n'.length
    expect(start).toBeGreaterThan(0)
    const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    let handler!: (req: unknown, res: unknown) => Promise<void>
    // eslint-disable-next-line no-new-func
    new Function('app', 'requireAuth', 'parseFrameRequest', 'mapFrameBroker', js)({ post: (_p: string, _a: unknown, h: typeof handler) => { handler = h } }, () => {}, parseFrameRequest, () => broker)
    return async (body: unknown) => {
      let status = 200, out: unknown
      const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
      await handler({ body }, res)
      return { status, body: out as Record<string, unknown> }
    }
  }
  it('200 with the map\'s answer; 400 on a bad body; the map\'s 404 / 409 pass through with candidates', async () => {
    const answers: FrameResult[] = [okResult, { ok: false, status: 409, error: 'group "Leads" is in 2 projects; pass projectId', candidates: ['ops', 'risk'] }, { ok: false, status: 404, error: 'pane p-x is not on the map' }]
    const b = createFrameBroker({ send: p => { queueMicrotask(() => b.resolve(p.requestId, answers.shift()!)); return 1 } })
    const post = route(b)
    expect(await post({ group: 'Leads', projectId: 'risk', focus: true })).toEqual({ status: 200, body: okResult })
    expect(await post({ group: 'Leads' })).toEqual({ status: 409, body: { error: 'group "Leads" is in 2 projects; pass projectId', candidates: ['ops', 'risk'] } })
    expect(await post({ paneId: 'p-x' })).toEqual({ status: 404, body: { error: 'pane p-x is not on the map' } })
    expect(await post({ easing: 'bounce' })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/easing/) } })
  })
})
