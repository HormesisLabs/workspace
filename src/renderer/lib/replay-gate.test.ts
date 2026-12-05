import { describe, it, expect, beforeEach } from 'vitest'
import { acquireHiddenReplaySlot, __resetReplayGate } from './replay-gate'

describe('replay gate — hidden panes stream a couple at a time', () => {
  beforeEach(() => __resetReplayGate())

  it('grants two slots immediately, queues the third until a release', async () => {
    const r1 = await acquireHiddenReplaySlot()
    await acquireHiddenReplaySlot()
    let third: (() => void) | null = null
    const p3 = acquireHiddenReplaySlot().then((r) => {
      third = r
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(third).toBeNull() // gate holds at 2
    r1() // a replay finished
    await p3
    expect(third).not.toBeNull() // the queued pane got its slot
  })

  it('release is idempotent — double-release cannot mint phantom slots', async () => {
    const r1 = await acquireHiddenReplaySlot()
    const r2 = await acquireHiddenReplaySlot()
    r1()
    r1() // second call must be a no-op
    const r3 = await acquireHiddenReplaySlot() // uses the one freed slot
    let fourth = false
    void acquireHiddenReplaySlot().then(() => {
      fourth = true
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(fourth).toBe(false) // still capped at 2 (r2 + r3 held)
    r2()
    r3()
    await new Promise((r) => setTimeout(r, 10))
    expect(fourth).toBe(true)
  })
})
