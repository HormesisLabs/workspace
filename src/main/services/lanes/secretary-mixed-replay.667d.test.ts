/** 667d · the round 3 reviewer's `mixed-replay.ts` (tmp/next191/667c-secretary-finish-review-r3/), as a test: the
 *  production LeadBus over its file-backed digest, the reviewer's own controlled clock (no fake timers), its two
 *  scenarios and its numbers. On 1695cb1c the hand-off arrived at minute 30 and the seventh notice was dropped. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LeadBus, type LeadBusPorts } from './lead-events'
import { newLane } from './machine'
import { fileLeadDigest } from './store'

const minute = 60_000
const start = 1_800_000_000_000
let dir: string | null = null
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null })

function rig() {
  let now = start
  dir = mkdtempSync(join(tmpdir(), 'secretary-replay-'))
  const timers = new Set<{ fn: () => void; due: number }>()
  const ports: LeadBusPorts = {
    now: () => now,
    digest: fileLeadDigest(dir),
    hasSecretary: () => true,
    secretary: async () => ({ status: 'delivered', detail: '' }),
    leadPane: () => ({ name: 'Lead', archived: false, sessionId: 'lead' }),
    send: async () => ({ status: 'delivered', detail: '' }),
    setTimer: (fn, ms) => { const t = { fn, due: now + ms }; timers.add(t); return t },
    clearTimer: (t) => { timers.delete(t as { fn: () => void; due: number }) },
  }
  const lane = (id: string) => newLane({ id, title: id, project: 'project', release: null,
    owner: { paneId: 'owner', sessionId: 'owner', name: 'Owner' }, reviewer: { paneId: 'reviewer', sessionId: 'reviewer', name: 'Reviewer' },
    integrator: { paneId: 'integrator', sessionId: 'integrator', name: 'Integrator' }, lead: { paneId: 'lead', sessionId: 'lead', name: 'Lead' },
    base: '/b', baseSha: null, brief: '/brief', gate: '' }, now)
  const bus = new LeadBus(ports, minute)
  async function advance(to: number) {
    for (;;) {
      const t = [...timers].sort((a, b) => a.due - b.due)[0]
      if (!t || t.due > start + to * minute) break
      now = t.due
      timers.delete(t)
      t.fn()
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    now = start + to * minute
  }
  return { ports, bus, lane, advance, timers, minuteNow: () => (now - start) / minute }
}

it('a failed hand-off reaches a sleeping lead at the end of the normal window while a review FAIL is batched, and takes the batch with it', async () => {
  const r = rig()
  const handoff = '[finished] Ana'
  const at: number[] = [], batchAt: number[] = []
  r.ports.leadPane = () => ({ name: 'Lead', archived: true, sessionId: 'lead' })
  r.ports.send = async (_s, text) => {
    if (text.includes(handoff)) at.push(r.minuteNow())
    if (text.includes('batch FAIL')) batchAt.push(r.minuteNow())
    return { status: 'delivered', detail: 'ok' }
  }
  r.bus.emit(r.lane('batch'), 'failed')
  await r.advance(2)
  r.bus.note('lead', handoff, { lead: true })
  await r.advance(3)
  expect(at).toEqual([3]) // the reviewer's "handoff at end of normal window"
  expect(batchAt).toEqual([3]) // the lead is being woken anyway: the held FAIL goes with it, as with an escalation
  await r.advance(30)
  expect(at).toEqual([3]) // "handoff by batch deadline": once
  expect(batchAt).toEqual([3]) // and the FAIL is not sent again at its old deadline
  expect(r.timers.size).toBe(0)
})

it('seven identical disk notices the Secretary refuses, each failing its first send to the lead: every one arrives on its second attempt', async () => {
  const r = rig()
  const diskNotice = 'Project is over its disk budget'
  r.ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
  for (let occurrence = 1; occurrence <= 7; occurrence++) {
    let attempts = 0, delivered = 0
    r.ports.send = async (_s, text) => {
      if (++attempts === 1) return { status: 'failed', detail: 'transient' }
      if (text.includes(diskNotice)) delivered++
      return { status: 'delivered', detail: 'ok' }
    }
    r.bus.routine('lead', diskNotice)
    await r.advance(30 + occurrence * 10)
    expect({ occurrence, attempts, delivered, pending: r.timers.size }).toEqual({ occurrence, attempts: 2, delivered: 1, pending: 0 })
  }
})

it('a new notice with the words of one still being retried starts its own retries (it is not dropped on the old count)', async () => {
  const r = rig()
  const diskNotice = 'Project is over its disk budget'
  r.ports.secretary = async () => ({ status: 'failed', detail: 'unavailable' })
  let attempts = 0, delivered = 0, failing = true
  r.ports.send = async (_s, text) => { attempts++; if (failing) return { status: 'failed', detail: 'transient' }; if (text.includes(diskNotice)) delivered++; return { status: 'delivered', detail: 'ok' } }
  r.bus.routine('lead', diskNotice)
  await r.advance(27) // the first notice has failed its first send and five retries: one more failure would drop it
  expect(attempts).toBe(6)
  r.bus.routine('lead', diskNotice) // the same words again, a new notice
  await r.advance(40) // two more failures: the old count alone would have dropped it at the first
  expect(delivered).toBe(0)
  failing = false
  await r.advance(60)
  expect(delivered).toBe(1)
})
