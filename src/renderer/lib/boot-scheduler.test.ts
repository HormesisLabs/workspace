import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * The boot pool is module-level state (queue + active count), so every test
 * needs a pristine copy. Import it fresh under fake timers so MODULE_LOADED_AT
 * lands on the mocked clock and every task we schedule is treated as part of
 * the boot restore.
 */
async function freshScheduler() {
  vi.resetModules()
  return await import('./boot-scheduler')
}

const MAX_CONCURRENT = 4
const SETTLE_TIMEOUT_MS = 12_000

describe('boot-scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not launch an 80-pane fleet on first output or during a sustained resume reprint', async () => {
    const { scheduleBootTask } = await freshScheduler()
    const ran: number[] = []
    const tokens = Array.from({ length: 80 }, (_, i) => scheduleBootTask(() => ran.push(i)))
    vi.advanceTimersByTime(1)
    // Even queued shells can print; only running tasks count as activity.
    for (const token of tokens) token.output()
    expect(ran).toHaveLength(4)
    for (let tick = 0; tick < 40; tick++) {
      vi.advanceTimersByTime(500)
      for (let i = 0; i < 4; i++) tokens[i].output()
      expect(ran).toHaveLength(4)
    }
    vi.advanceTimersByTime(999)
    expect(ran).toHaveLength(4)
    vi.advanceTimersByTime(1)
    expect(ran).toHaveLength(8)
  })

  it('does not treat a short shell echo followed by silence as instant startup completion', async () => {
    const { scheduleBootTask } = await freshScheduler()
    const ran: number[] = []
    const tokens = Array.from({ length: 8 }, (_, i) => scheduleBootTask(() => ran.push(i)))
    vi.advanceTimersByTime(1)
    tokens.forEach(t => t.output())
    vi.advanceTimersByTime(1500)
    expect(ran).toHaveLength(4)
    vi.advanceTimersByTime(1500)
    expect(ran).toHaveLength(8)
  })

  it('runs at most MAX_CONCURRENT tasks at once and drains as they settle', async () => {
    const { scheduleBootTask } = await freshScheduler()
    const ran: number[] = []
    const tokens = Array.from({ length: 10 }, (_, i) =>
      scheduleBootTask(() => ran.push(i)),
    )

    vi.advanceTimersByTime(1)
    expect(ran).toHaveLength(MAX_CONCURRENT)

    // Settle them one at a time; each frees exactly one slot.
    for (let i = 0; i < 10; i++) {
      tokens[i].settled()
      vi.advanceTimersByTime(1)
    }
    expect(ran).toHaveLength(10)
  })

  it('keeps draining when queued panes report output before their turn', async () => {
    // THE BUG (AK). A restored pane subscribes to its PTY *before* its boot
    // task starts, and the shell it was spawned into prints its prompt on its
    // own schedule — p10k + git status across dozens of repos takes seconds,
    // so those bytes routinely land while the pane is still queued. The pane
    // reads "I produced output" as "my resume is underway" and settles.
    //
    // A settle on a task that never started must not corrupt the accounting:
    // the task holds no slot yet, and it still has a `claude --resume` to fire.
    // Getting this wrong permanently burns a slot per occurrence — four of them
    // and the pool is wedged, so every remaining pane sits at a bare shell
    // prompt forever. Measured on a real workspace: 33 claude panes in the DB,
    // 28 processes alive an hour later.
    const { scheduleBootTask } = await freshScheduler()
    const ran: number[] = []
    const tokens = Array.from({ length: 20 }, (_, i) =>
      scheduleBootTask(() => ran.push(i)),
    )

    vi.advanceTimersByTime(1)
    expect(ran).toHaveLength(MAX_CONCURRENT)

    // The sixteen QUEUED panes see their shell prompt first — this is noise,
    // none of them has fired a resume yet. Order matters: these settles land
    // while the tasks are still in the queue, which is exactly what happens at
    // boot and what a settle-then-start sequence must survive.
    for (let i = MAX_CONCURRENT; i < 20; i++) tokens[i].settled()
    vi.advanceTimersByTime(1)
    expect(ran).toHaveLength(MAX_CONCURRENT) // nothing started on noise alone

    // Now the four real resumes finish and free their slots.
    for (let i = 0; i < MAX_CONCURRENT; i++) tokens[i].settled()
    vi.advanceTimersByTime(1)

    // Give the pool every chance to drain: settle again, then let the failsafe
    // fire. If a pre-start settle burned a slot, this never reaches 20.
    for (let round = 0; round < 20; round++) {
      for (const t of tokens) t.settled()
      vi.advanceTimersByTime(SETTLE_TIMEOUT_MS + 1)
    }

    expect(ran).toHaveLength(20)
  })

  it('does not drop a queued task that settled before it started', async () => {
    // A pre-start settle must leave the task in the queue — dropping it would
    // mean the pane never resumes at all, which is worse than a stalled pool.
    const { scheduleBootTask } = await freshScheduler()
    const ran: number[] = []
    const tokens = Array.from({ length: 6 }, (_, i) =>
      scheduleBootTask(() => ran.push(i)),
    )

    vi.advanceTimersByTime(1)
    expect(ran).toEqual([0, 1, 2, 3])

    tokens[4].settled() // still queued — noise, not progress
    tokens[5].settled()
    for (let i = 0; i < 4; i++) tokens[i].settled()
    vi.advanceTimersByTime(1)

    expect(ran.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('promoting a task that already reported output does not leak its slot', async () => {
    // The visible pane's path: its shell prompt arrives (settle, still queued),
    // then open() measures the pane and promotes it. The promoted run must
    // still be able to release when it finishes.
    const { scheduleBootTask } = await freshScheduler()
    const ran: number[] = []
    const tokens = Array.from({ length: 12 }, (_, i) =>
      scheduleBootTask(() => ran.push(i)),
    )

    vi.advanceTimersByTime(1)
    expect(ran).toHaveLength(MAX_CONCURRENT)

    // Four background panes each see their shell prompt while queued, then get
    // revealed (project switch during boot) and promoted past the cap.
    for (let i = 8; i < 12; i++) {
      tokens[i].settled()
      tokens[i].promote()
    }
    vi.advanceTimersByTime(1)
    expect(ran).toEqual(expect.arrayContaining([8, 9, 10, 11]))

    for (let round = 0; round < 12; round++) {
      for (const t of tokens) t.settled()
      vi.advanceTimersByTime(SETTLE_TIMEOUT_MS + 1)
    }

    expect(ran).toHaveLength(12)
  })

  it('reports whether a settle actually freed a slot', async () => {
    // The pane latches on this: a settle that freed nothing means the boot task
    // has not started yet, so the pane must keep reporting on later output.
    const { scheduleBootTask } = await freshScheduler()
    const tokens = Array.from({ length: 6 }, () => scheduleBootTask(() => {}))
    vi.advanceTimersByTime(1)

    expect(tokens[0].settled()).toBe(true) // running → slot freed
    expect(tokens[0].settled()).toBe(false) // already released
    expect(tokens[5].settled()).toBe(false) // never started → held no slot
  })

  it('revives the most recently used panes first', async () => {
    // Mount order is DB order — arbitrary. What the human wants back first is
    // what they were last working in. Registered deliberately worst-first so a
    // FIFO queue would produce exactly the reverse of the expected result.
    const { scheduleBootTask } = await freshScheduler()
    const ran: string[] = []
    const panes = [
      { id: 'stale', at: 1_000 },
      { id: 'lastWeek', at: 5_000 },
      { id: 'yesterday', at: 9_000 },
      { id: 'thisMorning', at: 20_000 },
      { id: 'justNow', at: 99_000 },
    ]
    const tokens = panes.map((p) =>
      scheduleBootTask(() => ran.push(p.id), { priority: p.at }),
    )
    vi.advanceTimersByTime(1)
    expect(ran).toEqual(['justNow', 'thisMorning', 'yesterday', 'lastWeek'])

    for (const t of tokens) t.settled()
    vi.advanceTimersByTime(1)
    expect(ran[4]).toBe('stale')
  })

  it('puts a pane the human has never opened last, but still runs it', async () => {
    const { scheduleBootTask } = await freshScheduler()
    const ran: string[] = []
    const never = scheduleBootTask(() => ran.push('never-opened'))
    const used = Array.from({ length: 6 }, (_, i) =>
      scheduleBootTask(() => ran.push(`used${i}`), { priority: 1_000 + i }),
    )
    vi.advanceTimersByTime(1)
    expect(ran).not.toContain('never-opened')

    for (const t of [never, ...used]) t.settled()
    vi.advanceTimersByTime(1)
    for (const t of [never, ...used]) t.settled()
    vi.advanceTimersByTime(1)
    expect(ran).toContain('never-opened') // last, never dropped
    expect(ran[ran.length - 1]).toBe('never-opened')
  })

  it('still lets a revealed pane jump the whole queue', async () => {
    // Priority orders the WAIT; it must not outrank the pane on screen.
    const { scheduleBootTask } = await freshScheduler()
    const ran: string[] = []
    Array.from({ length: 8 }, (_, i) =>
      scheduleBootTask(() => ran.push(`hot${i}`), { priority: 90_000 + i }),
    )
    const coldButVisible = scheduleBootTask(() => ran.push('on-screen'), { priority: 1 })
    vi.advanceTimersByTime(1)
    expect(ran).not.toContain('on-screen')
    coldButVisible.promote()
    expect(ran).toContain('on-screen')
  })

  it('runs a post-boot-window task immediately, outside the pool', async () => {
    const { scheduleBootTask } = await freshScheduler()
    const ran: string[] = []
    // Fill every slot so a queued task could not possibly run.
    const boot = Array.from({ length: 8 }, (_, i) =>
      scheduleBootTask(() => ran.push(`boot${i}`)),
    )
    vi.advanceTimersByTime(1)
    expect(ran).toHaveLength(MAX_CONCURRENT)

    // Past the boot window this is a pane the user just asked for.
    vi.advanceTimersByTime(31_000)
    const fresh = scheduleBootTask(() => ran.push('fresh'))
    expect(ran).toContain('fresh')
    expect(fresh.settled()).toBe(true)
    expect(boot).toHaveLength(8)
  })
})
