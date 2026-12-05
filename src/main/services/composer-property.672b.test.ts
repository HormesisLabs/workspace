import { describe, it, expect } from 'vitest'
import { ComposerTracker } from './composer-state'
import { composerKeyOf, composerOpsOf } from './human-input-keys'

/**
 * 672b r3/r4 (PM, 26–27 Nov: "a property-style test that no sequence of human keys followed by redraws can produce a write
 * while human text exists"; r4: "extend the property generator with stalled echoes, recall and late completions").
 * Asymmetric safety: Workspace WRITES only on positive proof that the composer is empty.
 *
 * The model, seeded and replayable:
 * - The TRUE composer is what the agent's composer holds once it has processed every key the human pressed: Workspace's
 *   typing lands after all of them, so any text there would be written beside.
 * - The human presses real key bytes of every class at any time (typing, `@`, space, Backspace, Ctrl-U, Ctrl-A, End, Up,
 *   Down, Enter, Esc). Enter after `@word` picks a completion (`@word` gains `file.ts `) instead of sending.
 * - The agent processes keys LATE (in order, in batches), draws frames only sometimes (coalescing), repaints, and in a
 *   third of the sequences STALLS: it may sit on keys and draws for many minutes (r4).
 * - The mirror parses chunks late. Turn boundaries (Stop) come after a send AND at random moments (an unrelated turn).
 * - Time passes in small steps and in 6-minute idle windows that do NOT drain the agent first (r4: the review's stalled
 *   echo across the idle release).
 * - A frame reads 'empty' only when its composer is truly empty (the faint placeholder), else 'text'.
 * WRITES, as pty-manager makes them: automatic when the tracker's hold is 'none'; the founder's Deliver now click when it
 * is 'none' or 'quiet' (never 'blocked' or 'draft'); and both only if the LAST-MOMENT check passes: the mirror has parsed
 * everything and shows the empty composer. A write while the true composer holds text is a failure.
 */
type Frame = { content: string; cursor: number; esc?: boolean }
const view = {
  signature: (f: Frame) => `${f.content}@${f.cursor}`,
  reading: (f: Frame) => (f.content === '' ? 'empty' as const : 'text' as const),
}
type HumanKey = 'type-a' | 'type-at' | 'type-space' | 'backspace' | 'ctrl-u' | 'ctrl-a' | 'end' | 'up' | 'down' | 'enter' | 'esc'
/** The bytes each key sends: the tracker is fed exactly what pty-manager feeds it (class + replayed edits). */
const BYTES: Record<HumanKey, string> = {
  'type-a': 'a', 'type-at': '@', 'type-space': ' ', backspace: '\x7f', 'ctrl-u': '\x15', 'ctrl-a': '\x01', end: '\x1b[F', up: '\x1b[A', down: '\x1b[B', enter: '\r', esc: '\x1b',
}
const KEYS = Object.keys(BYTES) as HumanKey[]
const RECALL_RELEASE = 300_000
const HISTORY = 'previous prompt'

function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

/** Apply one key to a composer state (the agent's own editing rules, simplified). Returns whether a send happened. */
function apply(prev: Frame, k: HumanKey | 'workspace-delivery'): { next: Frame; sent: boolean } {
  const f: Frame = { content: prev.content, cursor: prev.cursor }
  // Workspace's own paste + Enter (only ever into an empty composer: the test fails otherwise): sent, and an armed Esc is
  // consumed by the pasted text.
  if (k === 'workspace-delivery') return { next: { content: '', cursor: 0 }, sent: true }
  const insert = (ch: string): Frame => ({ content: f.content.slice(0, f.cursor) + ch + f.content.slice(f.cursor), cursor: f.cursor + ch.length })
  switch (k) {
    case 'esc': return { next: { ...f, esc: true }, sent: false }
    case 'type-a': return { next: insert('a'), sent: false }
    case 'type-at': return { next: insert('@'), sent: false }
    case 'type-space': return { next: insert(' '), sent: false }
    case 'backspace': return { next: f.cursor === 0 ? f : { content: f.content.slice(0, f.cursor - 1) + f.content.slice(f.cursor), cursor: f.cursor - 1 }, sent: false }
    case 'ctrl-u': return { next: { content: '', cursor: 0 }, sent: false }
    case 'ctrl-a': return { next: { ...f, cursor: 0 }, sent: false }
    case 'end': return { next: { ...f, cursor: f.content.length }, sent: false }
    case 'up': return { next: f.content === '' ? { content: HISTORY, cursor: HISTORY.length } : f, sent: false }
    case 'down': return { next: f.content === HISTORY ? { content: '', cursor: 0 } : f, sent: false }
    case 'enter': {
      // Codex's backtrack: Esc then Enter on an empty composer brings the previous message back.
      if (f.content === '') return { next: prev.esc ? { content: HISTORY, cursor: HISTORY.length } : f, sent: false }
      // A completion popup is open after `@word` with the cursor at the end: Enter PICKS it (review R3: no send).
      if (f.cursor === f.content.length && /@[^ ]*$/.test(f.content)) return { next: insert('file.ts '), sent: false }
      return { next: { content: '', cursor: 0 }, sent: true }
    }
  }
}

function run(seed: number, steps: number): string | null {
  const r = rng(seed)
  const t = new ComposerTracker<Frame>(view)
  const stalls = r() < 0.33 // r4: this agent may sit on keys and frames for many minutes
  let now = 1_000_000
  let truth: Frame = { content: '', cursor: 0 }      // after every key the human pressed
  let agent: Frame = { content: '', cursor: 0 }      // after the keys the agent has processed
  const queue: Array<HumanKey | 'workspace-delivery'> = [] // written to the agent, not yet processed
  let fed = 0, parsed = 0
  let screen: Frame = { content: '', cursor: 0 }     // the mirror, as parsed so far
  const chunks: Frame[] = []                         // received, not yet parsed
  let dirtySince: number | null = null               // the agent changed without drawing since
  let boundaryDue = false
  const log: string[] = []
  const draw = () => { chunks.push({ ...agent }); fed++; dirtySince = null; log.push(`draw ${JSON.stringify(agent)}`) }
  const parse = () => { while (chunks.length) { screen = chunks.shift()!; parsed++; t.parsed(parsed, now, () => screen) } }
  /** The last-moment check: every chunk parsed, and the composer on screen is the empty placeholder. */
  const screenAllows = () => chunks.length === 0 && view.reading(screen) === 'empty'
  /** A write, if the rules allow one now; a failure if the true composer holds text. */
  const tryWrite = (how: 'auto' | 'click'): string | null => {
    const hold = t.hold()
    const allowed = how === 'auto' ? hold === 'none' : hold === 'none' || hold === 'quiet'
    if (!allowed || !screenAllows()) return null
    if (truth.content !== '') return `seed ${seed}: a ${how} write while the composer holds ${JSON.stringify(truth.content)}\n${log.slice(-80).join('\n')}`
    log.push(`${how} write`)
    truth = apply(truth, 'workspace-delivery').next
    queue.push('workspace-delivery')
    t.markClean() // Workspace's own submitted delivery
    return null
  }
  for (let i = 0; i < steps; i++) {
    const x = r()
    if (x < 0.38) {
      const k = KEYS[Math.floor(r() * KEYS.length)]
      truth = apply(truth, k).next
      queue.push(k)
      t.key(composerKeyOf(BYTES[k])!, now, fed, parsed, () => screen, composerOpsOf(BYTES[k]))
      log.push(`key ${k}`)
    } else if (x < 0.6 && queue.length && !(stalls && r() < 0.6)) {
      // The agent processes 1..n keys, then draws or (coalescing) does not.
      const n = 1 + Math.floor(r() * queue.length)
      for (let j = 0; j < n; j++) { const res = apply(agent, queue.shift()!); if (res.sent) boundaryDue = true; agent = res.next }
      if (r() < 0.6) draw(); else if (dirtySince === null) dirtySince = now
    } else if (x < 0.66) {
      draw() // a repaint (identical or not)
    } else if (x < 0.78) {
      parse()
    } else if (x < 0.83) {
      // A turn boundary: after a processed send, or an unrelated turn's Stop at any moment (review R3).
      if (boundaryDue || r() < 0.5) { boundaryDue = false; t.confirmSend(now); log.push('boundary') }
    } else if (x < 0.86) {
      const f = tryWrite('click'); if (f) return f
    } else if (x < 0.89) {
      now += 360_000; log.push('idle 6 min') // r4: the idle window, WITHOUT draining the agent first
    } else {
      now += Math.floor(r() * 2500)
    }
    // A live agent draws within 50 s of a change; a stalling one may not.
    if (!stalls && dirtySince !== null && now - dirtySince > 50_000) draw()
    t.settle(now, { behind: chunks.length > 0, snap: () => screen }, RECALL_RELEASE)
    const f = tryWrite('auto'); if (f) return `step ${i}: ${f}`
  }
  // The long quiet end: the agent catches up and draws, time passes past every countdown, Workspace tries to write.
  while (queue.length) { const res = apply(agent, queue.shift()!); agent = res.next }
  draw(); parse()
  for (let m = 0; m < 8; m++) {
    now += 60_000
    t.settle(now, { behind: false, snap: () => screen }, RECALL_RELEASE)
    const f = tryWrite(m % 2 ? 'click' : 'auto'); if (f) return `quiet end: ${f}`
  }
  return null
}

describe('672b r3 · property: no human-key sequence with late, coalesced or repeated redraws lets Workspace type over text', () => {
  it('3,000 seeded sequences of 80 steps: never a write while the true composer holds text', () => {
    const failures: string[] = []
    for (let seed = 1; seed <= 3000 && failures.length < 3; seed++) { const f = run(seed, 80); if (f) failures.push(f) }
    expect(failures).toEqual([])
  })

  it('17,000 more seeded sequences of 150 steps: never a write while the true composer holds text', () => {
    const failures: string[] = []
    for (let seed = 3001; seed <= 20_000 && failures.length < 3; seed++) { const f = run(seed, 150); if (f) failures.push(f) }
    expect(failures).toEqual([])
  }, 60_000)

  it('it still gets there: in most sequences an empty composer is eventually written into (the property is not vacuous)', () => {
    let released = 0
    for (let seed = 1; seed <= 500; seed++) {
      const r = rng(seed); const t = new ComposerTracker<Frame>(view)
      // A plain session: the human types a line, sees it, deletes it, the agent draws the empty composer.
      let now = 0, fed = 0, parsed = 0
      const frames: Frame[] = [{ content: '', cursor: 0 }]
      const show = (f: Frame) => { fed++; parsed++; frames.push(f); t.parsed(parsed, now, () => f) }
      const n = 1 + Math.floor(r() * 5)
      let c = ''
      for (let i = 0; i < n; i++) { t.key('insert', now, fed, parsed, () => frames.at(-1)!); c += 'a'; now += 50; show({ content: c, cursor: c.length }) }
      for (let i = 0; i < n; i++) { t.key('noInsert', now, fed, parsed, () => frames.at(-1)!); c = c.slice(1); now += 50; show({ content: c, cursor: c.length }) }
      now += 2_000
      t.settle(now, { behind: false, snap: () => frames.at(-1)! }, RECALL_RELEASE)
      if (t.hold() === 'none') released++
    }
    expect(released).toBe(500)
  })
})
