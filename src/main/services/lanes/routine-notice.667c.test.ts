/** 667c · routine notices that do not come from a lane (a queued pane started, a parked brief, the disk budget) go to the
 *  project's Secretary through the lead bus; without one, or for a pane that is no lead, the sender keeps its own path. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELIVERY_PLUMBING_EVENTS, isInformationalPlumbing } from '../../../shared/delivery-plumbing'
import { LeadBus, type LeadBusPorts } from './lead-events'
import { routineNoticeTo, type RoutineNoticePorts } from './routine-notice'

const minute = 60_000
let log: string[]
let toSecretary: string[]
let ports: LeadBusPorts
let bus: LeadBus
let notice: RoutineNoticePorts
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  log = []
  toSecretary = []
  ports = {
    now: Date.now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    leadPane: () => ({ sessionId: 's-lead', archived: false, name: 'Lena T.' }),
    hasSecretary: () => true,
    secretary: async (_id, text) => { toSecretary.push(text); return { status: 'delivered', detail: 'ok' } },
    send: async (_s, text) => { log.push(text); return { status: 'delivered', detail: 'ok' } },
  }
  bus = new LeadBus(ports, minute)
  notice = { isLead: (id) => id === 'p-lead', hasSecretary: () => true, bus: () => bus }
})
afterEach(() => vi.useRealTimers())

const DISK = '[Project disk budget] HW: 24.0 GB of 20.0 GB budget on 2026-11-20. Close finished lanes and review rescued cleanup.'

describe('667c · a routine notice from outside the lanes', () => {
  it('goes to the Secretary, whatever its words, and the lead hears of it with its next message', async () => {
    expect(routineNoticeTo(notice, 'p-lead', DISK)).toBe(true)
    await vi.advanceTimersByTimeAsync(minute)
    expect(toSecretary.join('\n')).toContain('24.0 GB of 20.0 GB')
    expect(log).toHaveLength(0)
    bus.note('p-lead', '[finished] Ana Z.: NOT DELIVERED: tests red')
    await vi.advanceTimersByTimeAsync(minute)
    expect(log[0]).toContain('NOT DELIVERED')
    expect(log[0]).toContain('your Secretary took these')
    expect(log[0]).toContain('24.0 GB of 20.0 GB')
  })
  it('a Secretary that cannot take it leaves it to the lead, once', async () => {
    ports.secretary = async () => ({ status: 'failed', detail: 'x' })
    expect(routineNoticeTo(notice, 'p-lead', DISK)).toBe(true)
    await vi.advanceTimersByTimeAsync(70 * minute)
    expect(log.join('\n').split('24.0 GB of 20.0 GB').length - 1).toBe(1)
  })
  it('is not taken, so its sender sends it as before, when there is no Secretary, no bus, or the pane is no lead', () => {
    expect(routineNoticeTo({ ...notice, hasSecretary: () => false }, 'p-lead', DISK)).toBe(false)
    expect(routineNoticeTo({ ...notice, bus: () => null }, 'p-lead', DISK)).toBe(false)
    expect(routineNoticeTo(notice, 'p-worker', DISK)).toBe(false)
    expect(routineNoticeTo(notice, null, DISK)).toBe(false)
    expect(routineNoticeTo(notice, 'p-lead', '  ')).toBe(false)
    expect(routineNoticeTo({ ...notice, hasSecretary: () => { throw new Error('db') } }, 'p-lead', DISK)).toBe(false)
  })
})

describe('667c · which delivery notes are routine', () => {
  it('only the ones that ask nothing of their sender', () => {
    const routine = DELIVERY_PLUMBING_EVENTS.filter(isInformationalPlumbing)
    expect(routine).toEqual(['brief-unconfirmed', 'brief-parked', 'queued-pane-started'])
  })
  it('a note that asks for a resend, a restart or an answer stays its sender\'s', () => {
    for (const e of ['message-not-delivered', 'brief-not-received', 'node-not-started', 'unacknowledged', 'context-update-undelivered', 'resume-no-hook', 'queued-pane-failed'] as const) expect(isInformationalPlumbing(e), e).toBe(false)
  })
})
