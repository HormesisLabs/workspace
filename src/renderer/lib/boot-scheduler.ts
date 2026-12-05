/**
 * Concurrency-gated boot scheduler for restored Claude and Codex panes.
 *
 * The problem: a workspace with dozens of restored Claude tabs. Every pane
 * mounts at boot and wants to fire `claude --resume`, which boots a Node
 * runtime AND reprints its whole transcript. Firing them all at once is an
 * O(all-tabs) CPU workload — they starve each other and some never finish
 * ("even after minutes they haven't all started"). A fixed-interval stagger
 * doesn't help either: it just spreads the same total cost over a long tail
 * and still ends with 50+ processes live at once.
 *
 * The fix is a worker pool. At most MAX_CONCURRENT resumes run at a time. A
 * queued pane starts the moment a slot frees — and a slot frees when a running
 * resume has actually SETTLED (its prompt finished painting), not on a timer.
 * So the machine only ever has a handful of `claude --resume` competing for
 * CPU; the rest wait their turn and stream in one-after-another as fast as the
 * hardware can absorb them. Everything still resumes; nothing is dropped.
 *
 * Wiring:
 *  - The VISIBLE pane(s) run immediately (you're looking at them) and occupy a
 *    slot until they settle.
 *  - Hidden panes queue and are pumped up to MAX_CONCURRENT, NEWEST-USED
 *    FIRST: the queue is ordered by when the human last engaged with each
 *    pane's tab, so the wait falls on the panes they are least likely to open.
 *    Mount order is DB order, which is arbitrary.
 *  - Output calls token.output(), which waits for a quiet interval and a
 *    minimum startup window. First output can be only the shell echo.
 *    Each pane also calls token.settled() when its spawn curtain lifts (prompt
 *    painted / paint gone quiet) — that frees its slot and pulls the next.
 *    A pane can only settle a task it is actually RUNNING. Panes subscribe to
 *    their PTY before their task starts and the shell they were spawned into
 *    prints its prompt on its own schedule, so settle() calls routinely arrive
 *    while a task is still queued. Those report nothing about the resume (it
 *    hasn't been fired yet), hold no slot, and are ignored — settled() returns
 *    false so the caller knows to keep reporting.
 *  - A per-task safety timeout frees the slot even if a pane never reports
 *    settled (a resume that errors or never paints a prompt), so the pool can
 *    never wedge.
 *  - Clicking a queued tab calls token.promote(): it jumps the queue and runs
 *    now, bypassing the cap, because the user is waiting on that exact pane.
 */

/** Max background agent resume reprints competing for CPU at once. */
const MAX_CONCURRENT = 4
/**
 * Failsafe: if a started task never calls settled() (errored resume, no prompt
 * paint, a non-Claude pane), free its slot anyway so the queue keeps draining.
 * Generous enough that a slow-but-healthy resume settles on its own signal
 * first; this only catches the stuck cases.
 */
const SETTLE_TIMEOUT_MS = 12000
const OUTPUT_QUIET_MS = 1000
const MIN_STARTUP_MS = 3000
/**
 * How long after this module loads we still treat a new pane as part of the
 * boot restore. Restored panes all mount within the first moments; anything
 * later is a pane the user just asked for and must start at once.
 */
const BOOT_WINDOW_MS = 30_000
const MODULE_LOADED_AT = Date.now()

interface Task {
  run: () => void
  started: boolean
  released: boolean
  startedAt: number
  quietTimer: ReturnType<typeof setTimeout> | null
  timer: ReturnType<typeof setTimeout> | null
  /** When the human last engaged with this pane's tab. Higher wins. */
  priority: number
}

const queue: Task[] = []
let active = 0
let pumpScheduled = false

function schedulePump(): void {
  if (pumpScheduled) return
  pumpScheduled = true
  // Defer so every pane mounting in the same tick registers first (visible
  // panes claim their slots synchronously) before we start pulling the queue.
  setTimeout(() => {
    pumpScheduled = false
    pump()
  }, 0)
}

/**
 * Pull the pane the human is most likely to want next.
 *
 * Mount order is DB order, which is arbitrary — with 33 panes draining a few at
 * a time, FIFO meant the agent you were working in last night could be near the
 * end of the queue while a pane you have not opened in weeks came up first.
 * Ordering by last human interaction makes the wait land on the panes you are
 * least likely to look at. The pane actually ON SCREEN does not rely on this at
 * all: it is promoted the moment its geometry is measured.
 *
 * Linear scan rather than a heap: the queue is one entry per restored pane
 * (tens), and being able to read this in one pass is worth more here than the
 * asymptotics.
 */
function takeNext(): Task | null {
  let bestAt = -1
  let best = -1
  for (let i = 0; i < queue.length; i++) {
    if (queue[i].started) continue
    if (queue[i].priority > bestAt) {
      bestAt = queue[i].priority
      best = i
    }
  }
  if (best < 0) {
    queue.length = 0
    return null
  }
  return queue.splice(best, 1)[0]
}

function pump(): void {
  while (active < MAX_CONCURRENT) {
    const task = takeNext()
    if (!task) return
    start(task)
  }
}

function start(task: Task): void {
  if (task.started) return
  task.started = true
  task.startedAt = Date.now()
  active++
  task.timer = setTimeout(() => release(task), SETTLE_TIMEOUT_MS)
  try {
    task.run()
  } catch {
    // Trigger failures are swallowed by the caller's own try/catch. The task
    // still holds its slot until settled()/timeout so we don't over-subscribe.
  }
}

/**
 * Free the slot a RUNNING task holds. Returns true iff a slot was actually
 * given back.
 *
 * The `started` guard is load-bearing. A task that hasn't started holds no
 * slot, so there is nothing to release — and marking it released anyway would
 * be a permanent leak: pump() would still pull it out of the queue and start()
 * it (correctly — its resume hasn't fired), but every later release would
 * short-circuit on the stale flag and the slot would never come back. Four of
 * those and the pool is wedged at active === MAX_CONCURRENT with a full queue
 * behind it, which is precisely how panes ended up sitting at a bare shell
 * prompt forever. A pre-start settle is a no-op: the task keeps its place in
 * the queue and its right to release later.
 */
function release(task: Task): boolean {
  if (!task.started || task.released) return false
  task.released = true
  if (task.quietTimer) clearTimeout(task.quietTimer)
  task.quietTimer = null
  if (task.timer) {
    clearTimeout(task.timer)
    task.timer = null
  }
  active = Math.max(0, active - 1)
  pump()
  return true
}

/** Output is evidence of activity, not completion. Debounce the resume reprint
 * rather than letting the shell echo release every queued agent at once. */
function noteOutput(task: Task): void {
  if (!task.started || task.released) return
  // A long transcript can stream beyond the initial watchdog deadline.
  // Continuing output must not open another slot in the middle of that work.
  if (task.timer) clearTimeout(task.timer)
  task.timer = setTimeout(() => release(task), SETTLE_TIMEOUT_MS)
  if (task.quietTimer) clearTimeout(task.quietTimer)
  const delay = Math.max(OUTPUT_QUIET_MS, task.startedAt + MIN_STARTUP_MS - Date.now())
  task.quietTimer = setTimeout(() => release(task), delay)
}

export interface BootToken {
  /** Report output after the auto-command has been dispatched. */
  output(): void
  /** Run this task NOW, bypassing the pool cap — its pane became visible. */
  promote(): void
  /**
   * Explicit readiness signal; free its slot if it holds one. Idempotent.
   * Raw terminal output must use output() instead.
   *
   * Returns true when a slot was actually freed — i.e. the task was running,
   * so the output really was its resume. Returns false when the task hasn't
   * started (the output was the shell prompt it was spawned into, not the
   * resume) or was already released. Callers that latch "I've settled" MUST
   * latch on the return value, not on having made the call, or the task's one
   * chance to release is spent on noise.
   */
  settled(): boolean
}

/**
 * Schedule a boot autocommand. `immediate` (a visible pane) runs it now and
 * holds a slot until it settles; otherwise it queues behind the pool cap.
 */
export function scheduleBootTask(
  fn: () => void,
  opts?: { immediate?: boolean; priority?: number },
): BootToken {
  const task: Task = {
    run: fn,
    started: false,
    released: false,
    startedAt: 0,
    quietTimer: null,
    timer: null,
    // No stamp means the human has never engaged with this pane. It goes last,
    // behind everything they have actually used — but it still goes.
    priority: opts?.priority ?? 0,
  }
  // Past the boot window this is not a restored pane — it is one the user just
  // created (a new tab, workspace.openClaudePane). Those must never queue: with
  // ~56 restored panes draining at 4-at-a-time the wait is minutes, and if the
  // renderer reloads (OOM) the whole queue restarts and a freshly spawned pane
  // starves indefinitely. Observed exactly that: a spawned agent sat showing
  // only a cursor because its `claude` autocommand never fired.
  //
  // The pool exists to stop a boot STAMPEDE. One pane the user is waiting on
  // is not a stampede.
  if (Date.now() - MODULE_LOADED_AT > BOOT_WINDOW_MS) {
    start(task)
    return { promote: () => {}, output: () => noteOutput(task), settled: () => release(task) }
  }
  const token: BootToken = {
    output() { noteOutput(task) },
    promote() {
      if (task.started) return
      const i = queue.indexOf(task)
      if (i >= 0) queue.splice(i, 1)
      start(task)
    },
    settled() {
      return release(task)
    },
  }
  if (opts?.immediate) {
    start(task)
  } else {
    queue.push(task)
    schedulePump()
  }
  return token
}
