import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { installApprovalApi } from './approval-routes'
import type { PermissionApprovals, AwaitResult } from './permission-approvals'

// r2 (verifier B): the await route must tell the core when a DECISION could
// not reach the hook, so it is re-offered and otherwise falls back.

type Res = EventEmitter & { writableEnded: boolean; writableFinished: boolean; destroyed: boolean; json: ReturnType<typeof vi.fn> }
function res(over: Partial<Res> = {}): Res {
  const r = Object.assign(new EventEmitter(), { writableEnded: false, writableFinished: false, destroyed: false, json: vi.fn() }, over) as Res
  r.json.mockImplementation(() => { r.writableEnded = true; return r })
  return r
}
function route(out: AwaitResult) {
  const handlers: Record<string, (req: unknown, res: unknown) => Promise<void>> = {}
  const app = { post: (p: string, _a: unknown, h: never) => { handlers[p] = h }, get: () => {} }
  const core = { wait: vi.fn(() => ({ result: Promise.resolve(out), gone: vi.fn() })), undelivered: vi.fn() }
  installApprovalApi(app as never, (() => {}) as never, { approvals: () => core as unknown as PermissionApprovals, callerSessionId: () => null })
  const call = (r: Res) => handlers['/api/permission-requests/:id/await']({ params: { id: 'ap-1' }, body: { timeoutSec: 1 } }, r)
  return { core, call }
}
const decided: AwaitResult = { status: 'decided', behavior: 'allow' }

describe('await route', () => {
  it('a decision written and finished is not re-offered', async () => {
    const { core, call } = route(decided)
    const r = res(); await call(r)
    r.writableFinished = true; r.emit('close')
    expect(r.json).toHaveBeenCalledWith(decided)
    expect(core.undelivered).not.toHaveBeenCalled()
  })
  it('the hook connection already gone when the decision arrives → undelivered', async () => {
    const { core, call } = route(decided)
    const r = res({ destroyed: true }); await call(r)
    expect(r.json).not.toHaveBeenCalled()
    expect(core.undelivered).toHaveBeenCalledWith('ap-1')
  })
  it('the reply never finishes (socket dropped mid-write) → undelivered', async () => {
    const { core, call } = route(decided)
    const r = res(); await call(r)
    r.emit('close')
    expect(core.undelivered).toHaveBeenCalledWith('ap-1')
  })
  it('a pending or closed reply is never reported (nothing to deliver)', async () => {
    for (const out of [{ status: 'pending' }, { status: 'closed', reason: 'x' }] as AwaitResult[]) {
      const { core, call } = route(out)
      const r = res({ destroyed: true }); await call(r)
      expect(core.undelivered).not.toHaveBeenCalled()
    }
  })
})
