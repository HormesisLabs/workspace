import { describe, expect, it, vi } from 'vitest'
import { RETAINED_RECOVERY_MAX_MS, RetainedInbox, type RetainedHostPorts } from './retained-inbox-host'
import type { SavedRetained } from './retained-inbox-state'
import type { AgentInteraction } from '../../shared/agent-interactions'

vi.mock('./agent-interactions', () => ({ interactions: () => ({}) }))
vi.mock('./agent-auto-reply', () => ({ autoReplies: () => undefined }))
vi.mock('./agent-receipt', () => ({ transcriptTargetForPane: () => null, watchAgentTranscript: async () => null }))
vi.mock('./pty-manager', () => ({ ptyManager: {}, sanitizePasteBody: (s: string) => s }))
vi.mock('./tab-store', () => ({ tabStore: {} }))

// 669 (founder's app, 20 Nov): 12 messages kept across the 09:07Z restart failed at 09:37:29Z, "dropped: Workspace
// restarted while it waited, and its pane did not come back within 30 min". Their panes had restored ASLEEP (no PTY until a
// reveal or a message wakes it), and the kept message never woke them: it waited for a pane that only it could start. Two of
// those panes (a builder, the HW PM) were queued for a slot a minute after their briefs were dropped.

const row = (over: Partial<SavedRetained> = {}): SavedRetained => ({ seq: 1, paneId: 'pane-a', sessionId: 'pty-old', retainedAt: 1, item: { id: 'm1', text: 'the lead brief', createdAt: 1, interactionId: 'i-1' }, ...over })
const pending = { id: 'i-1', status: 'pending' } as AgentInteraction

function ports(over: Partial<RetainedHostPorts> = {}, rows = [row()]) {
  let t = 0
  const p = {
    list: vi.fn(async (after: number) => rows.filter(r => r.seq > after)),
    remove: vi.fn(async (id: string) => { const i = rows.findIndex(r => r.item.id === id); if (i >= 0) rows.splice(i, 1) }),
    interaction: vi.fn(async () => pending),
    drop: vi.fn(async () => {}),
    paneSession: vi.fn((): ReturnType<RetainedHostPorts['paneSession']> => ({ gone: false })),
    deliver: vi.fn(() => ({ settled: Promise.resolve('settled' as const) })),
    now: () => t,
    ...over,
  }
  return { p, rows, advance: (ms: number) => { t += ms } }
}
const tick = () => new Promise(r => setTimeout(r, 0))

describe('669 · a message kept across a restart wakes its asleep pane, as any message does', () => {
  it('RED on 7486fe00: the asleep pane is woken and gets the message once, on its new session', async () => {
    const wake = vi.fn(() => 'pty-woken')
    const { p, rows } = ports({ wake })
    const host = new RetainedInbox(p)
    await host.recover(); await tick()
    expect(wake).toHaveBeenCalledWith('pane-a', 'pty-old')
    expect(p.deliver).toHaveBeenCalledTimes(1)
    expect(p.deliver).toHaveBeenCalledWith(expect.objectContaining({ item: expect.objectContaining({ id: 'm1' }) }), 'pty-woken', pending)
    expect(rows).toEqual([])
    await host.recover(); await tick()
    expect(p.deliver).toHaveBeenCalledTimes(1)
    expect(p.drop).not.toHaveBeenCalled()
  })

  it('a pane still in the startup queue (no PTY yet, the wake gives none) waits past the old 30 min bound, then gets it once', async () => {
    let session: string | undefined
    const wake = vi.fn(() => null)
    const { p, rows, advance } = ports({ wake, paneSession: vi.fn(() => ({ gone: false, ...(session ? { sessionId: session } : {}) })) })
    const host = new RetainedInbox(p)
    await host.recover()
    advance(2 * RETAINED_RECOVERY_MAX_MS)
    await host.recover()
    expect(p.drop).not.toHaveBeenCalled()
    expect(p.deliver).not.toHaveBeenCalled()
    expect(rows).toHaveLength(1)
    // One wake per message per run: the startup queue starts it; the host does not keep spawning it.
    expect(wake).toHaveBeenCalledTimes(1)
    session = 'pty-new'
    await host.recover(); await host.recover(); await tick()
    expect(p.deliver).toHaveBeenCalledTimes(1)
    expect(vi.mocked(p.deliver).mock.calls[0][1]).toBe('pty-new')
    expect(rows).toEqual([])
  })

  it('a pane that cannot start (its wake refused, a spawn error on the pane) is still dropped at the bound, with why', async () => {
    const wake = vi.fn(() => { throw new Error('asleep pane pane-a could not be woken: the folder is on a drive that is not connected') })
    const { p, rows, advance } = ports({ wake, paneSession: vi.fn(() => ({ gone: false, cannotStart: 'the folder is on a drive that is not connected' })) })
    const host = new RetainedInbox(p)
    await host.recover()
    expect(p.drop).not.toHaveBeenCalled()
    advance(RETAINED_RECOVERY_MAX_MS)
    await host.recover()
    expect(p.drop).toHaveBeenCalledWith('i-1', expect.stringMatching(/^dropped: .*did not come back within 30 min .*drive that is not connected/))
    expect(p.deliver).not.toHaveBeenCalled()
    expect(rows).toEqual([])
  })

  it('a pane that is gone still drops at once; a live pane is never woken', async () => {
    const wake = vi.fn(() => 'never')
    const gone = ports({ wake, paneSession: vi.fn(() => ({ gone: true })) })
    await new RetainedInbox(gone.p).recover()
    expect(gone.p.drop).toHaveBeenCalledWith('i-1', 'dropped: Workspace restarted while it waited, and its pane is gone')
    const live = ports({ wake, paneSession: vi.fn(() => ({ gone: false, sessionId: 'pty-live' })) })
    await new RetainedInbox(live.p).recover(); await tick()
    expect(live.p.deliver).toHaveBeenCalledWith(expect.anything(), 'pty-live', pending)
    expect(wake).not.toHaveBeenCalled()
  })
})
