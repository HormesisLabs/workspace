/** 720: the queued move says what it waits on in plain words, and a failed try is told to the human. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AccountProfile, AccountSwitchResult } from '../../../shared/accounts'
import { MoveWhenIdleController, type WhenIdleDeps, type WhenIdleNotice, type WhenIdleSnapshot } from './move-when-idle'
import { retryingMoveToast } from './move-notices'

const B = { id: 'max2', label: 'MAX2' } as AccountProfile

function world(snap: Partial<WhenIdleSnapshot>, result?: AccountSwitchResult) {
  const w = { snap: { state: 'idle', draft: false, subagentsRunning: false, armed: [], ...snap } as WhenIdleSnapshot, notices: [] as WhenIdleNotice[], chips: [] as Array<string | undefined> }
  const deps: WhenIdleDeps = {
    findPane: () => ({ paneId: 'p1', sessionId: 's1', title: 'BigLead', accountProfileId: 'default', claudeSessionId: 'c1', dormant: false }),
    resolveAccount: () => B,
    targetProblem: () => null,
    snapshot: async () => w.snap,
    move: async () => result ?? { ok: true, paneId: 'p1', sessionId: 's2', from: 'Default', to: 'MAX2', fromId: 'default', toId: 'max2', copied: 1, notice: '' },
    notifyAgent: () => {},
    notify: (n) => { w.notices.push(n) },
    publish: (list) => { if (list[0]) w.chips.push(`${list[0].status}: ${list[0].waitingOn ?? ''}`) },
    now: () => 1_800_000_000_000,
    log: () => {},
  }
  return { w, ctl: new MoveWhenIdleController(deps) }
}
const ask = (ctl: MoveWhenIdleController) => ctl.queue({ paneId: 'p1', account: 'max2', requestedBy: 'human' })

beforeEach(() => { vi.useRealTimers() })

describe('720: the pending move chip', () => {
  it.each([
    [{ draft: true }, 'unsent typed text'],
    [{ subagentsRunning: true }, 'a subagent is running'],
    [{ state: 'working' as const }, 'the agent is working'],
    [{ state: 'blocked' as const }, 'a prompt on screen needs an answer'],
  ])('%o waits on "%s"', async (snap, words) => {
    const { ctl } = world(snap)
    await ask(ctl)
    expect(ctl.get('p1')?.waitingOn).toBe(words)
  })

  it('a pane stopped at its limit with an empty composer moves at once, and the chip says so while it runs', async () => {
    const { w, ctl } = world({ capacityStop: { kind: 'usage' } })
    const r = await ask(ctl)
    expect(r.ok && !r.queued).toBe(true)
    expect(w.chips).toContain('moving: at its usage limit: moving now')
  })

  it('a pane stopped at its limit with a real draft waits and says why', async () => {
    const { ctl } = world({ capacityStop: { kind: 'usage' }, draft: true })
    await ask(ctl)
    expect(ctl.get('p1')).toMatchObject({ status: 'pending', waitingOn: 'unsent typed text' })
  })

  it('a try that stopped the agent and failed tells the human why', async () => {
    const { w, ctl } = world({}, { ok: false, code: 'released', error: 'not moved: copying the conversation failed (disk full)' })
    await ask(ctl)
    const n = w.notices.find((x) => x.kind === 'retrying')!
    expect(n).toMatchObject({ reason: 'copying the conversation failed (disk full)', retryMinutes: 30 })
    expect(retryingMoveToast(n as Extract<WhenIdleNotice, { kind: 'retrying' }>)).toMatchObject({ severity: 'warn', title: "BigLead couldn't move: copying the conversation failed (disk full)" })
  })
})
