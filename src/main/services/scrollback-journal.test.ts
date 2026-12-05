import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'fs'
import { join } from 'path'

/**
 * Scrollback journal: atomic writes (temp + rename), cap/trim, read tail,
 * drop. Electron's `app.getPath` is mocked to a temp dir so the on-disk
 * journal can be inspected directly.
 */

const { BASE } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  return { BASE: path.join(os.tmpdir(), `hw-journal-test-${process.pid}`) }
})

vi.mock('electron', () => ({ app: { getPath: () => BASE } }))

/** Counts whole-file reads. `vi.spyOn` cannot patch an ESM namespace, so the
 *  module is wrapped instead — every other export passes straight through. */
const slurps = vi.hoisted(() => ({ count: 0 }))
/** Holds the next `open` until released, so a test can act while a flush is
 *  provably mid-write rather than hoping a few microtask turns line up. */
const openGate = vi.hoisted(() => ({
  hold: null as null | { entered: () => void; release: Promise<void> },
}))
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return {
    ...actual,
    default: actual,
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      slurps.count++
      return actual.readFile(...args)
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const hold = openGate.hold
      if (hold) {
        openGate.hold = null
        hold.entered()
        await hold.release
      }
      return actual.open(...args)
    },
  }
})

/** The cap is a live setting now. This lets a test move it mid-run, which is
 *  exactly what the human does from the settings panel. */
let scrollbackMB = 16
vi.mock('./settings', () => ({
  getPerformancePrefsSync: () => ({
    liveAgentBudget: 0,
    idleSuspendMinutes: 0,
    scrollbackMB,
  }),
}))

/** What the journal logged (`[scrollback] rewrite pane=…`). */
const logged = vi.hoisted(() => [] as string[])
vi.mock('./logger', () => ({ getLogger: () => ({ info: (line: string) => logged.push(line), warn: () => {}, error: () => {} }) }))

const SCROLLBACK_DIR = join(BASE, 'scrollback')

type Journal = typeof import('./scrollback-journal')
let j: Journal

beforeEach(async () => {
  scrollbackMB = 16
  rmSync(BASE, { recursive: true, force: true })
  vi.resetModules()
  j = await import('./scrollback-journal')
})

afterAll(() => {
  rmSync(BASE, { recursive: true, force: true })
})

describe('scrollback journal', () => {
  it('drains output appended while the final flush is already writing', async () => {
    j.appendScrollback('quit-drain', 'baseline')
    await j.flushAll()
    j.appendScrollback('quit-drain', '-first')
    const pending = j.flushAll()
    // Let the warmed entry capture its snapshot and start asynchronous IO.
    await Promise.resolve()
    await Promise.resolve()
    j.appendScrollback('quit-drain', '-last')
    await pending
    expect(readFileSync(join(SCROLLBACK_DIR, 'quit-drain.log'), 'utf8')).toBe('baseline-first-last')
  })

  it('appends + flushes the exact content to disk', async () => {
    j.appendScrollback('pane-1', 'hello ')
    j.appendScrollback('pane-1', 'world')
    await j.flushAll()
    const file = join(SCROLLBACK_DIR, 'pane-1.log')
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('hello world')
    expect(await j.readScrollback('pane-1')).toBe('hello world')
  })

  // Flushes append only the bytes added since the last one — a tick costs
  // O(new bytes), not O(journal). Rewriting the whole buffer every 2 s was
  // 490 ms of synchronous utf8 encoding on the main thread across 80 real
  // journals, which is what made typing stall. These guard the delta bookkeeping:
  // an off-by-one there duplicates or drops output rather than failing loudly.
  it('flushing repeatedly appends the delta without duplicating history', async () => {
    const file = join(SCROLLBACK_DIR, 'pane-delta.log')
    j.appendScrollback('pane-delta', 'one')
    await j.flushAll()
    j.appendScrollback('pane-delta', '-two')
    await j.flushAll()
    j.appendScrollback('pane-delta', '-three')
    await j.flushAll()
    expect(readFileSync(file, 'utf8')).toBe('one-two-three')
    expect(await j.readScrollback('pane-delta')).toBe('one-two-three')
  })

  /** Arm the gate: resolves `entered` when the next flush reaches its write,
   *  which then waits for `release()`. */
  function holdNextWrite(): { entered: Promise<void>; release: () => void } {
    let entered!: () => void
    let release!: () => void
    const enteredP = new Promise<void>((r) => (entered = r))
    const releaseP = new Promise<void>((r) => (release = r))
    openGate.hold = { entered, release: releaseP }
    return { entered: enteredP, release }
  }

  // The append path writes a delta kept APART from the buffer. Slicing the
  // buffer for it flattened the whole V8 rope every tick — a full copy of a
  // 32 MB two-byte journal per busy pane per 2 s, the main-loop stall behind
  // typing lag. Keeping a second copy of the delta means every path that makes
  // disk match the buffer must also empty it, or the next tick re-appends bytes
  // already on disk.
  it('a quit flush empties the pending delta, so an aborted quit does not duplicate output', async () => {
    const file = join(SCROLLBACK_DIR, 'pane-quit.log')
    j.appendScrollback('pane-quit', 'history')
    await j.flushAll()
    j.appendScrollback('pane-quit', '-before-quit')
    j.flushAllSync()
    expect(readFileSync(file, 'utf8')).toBe('history-before-quit')
    j.appendScrollback('pane-quit', '-after-abort')
    await j.flushAll()
    expect(readFileSync(file, 'utf8')).toBe('history-before-quit-after-abort')
  })

  it('a trim that lands during a full rewrite forces another rewrite instead of a stale append', async () => {
    scrollbackMB = 1
    const cap = j.journalBytesForTest()
    const file = join(SCROLLBACK_DIR, 'pane-trim-rewrite.log')
    j.appendScrollback('pane-trim-rewrite', 'A'.repeat(cap))
    const gate = holdNextWrite()
    const inFlight = j.flushAll() // first flush of a new pane: a full rewrite
    await gate.entered
    // Past cap + slack while the rewrite is mid-write: every offset moves.
    j.appendScrollback('pane-trim-rewrite', 'B'.repeat(300 * 1024))
    j.appendScrollback('pane-trim-rewrite', 'Z')
    gate.release()
    await inFlight
    await j.flushAll()
    const expected = await j.readScrollback('pane-trim-rewrite')
    expect(expected.endsWith('B'.repeat(300 * 1024) + 'Z')).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(expected)
  })

  it('a trim that lands during a delta append forces a rewrite that keeps every byte', async () => {
    scrollbackMB = 1
    const cap = j.journalBytesForTest()
    const file = join(SCROLLBACK_DIR, 'pane-trim-append.log')
    j.appendScrollback('pane-trim-append', 'A'.repeat(cap - 16))
    await j.flushAll()
    j.appendScrollback('pane-trim-append', 'delta')
    const gate = holdNextWrite()
    const inFlight = j.flushAll() // append path
    await gate.entered
    j.appendScrollback('pane-trim-append', 'C'.repeat(300 * 1024))
    gate.release()
    await inFlight
    await j.flushAll()
    const expected = await j.readScrollback('pane-trim-append')
    expect(expected.endsWith('delta' + 'C'.repeat(300 * 1024))).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(expected)
  })

  it('output appended during a delta append lands exactly once on the next tick', async () => {
    const file = join(SCROLLBACK_DIR, 'pane-overlap.log')
    j.appendScrollback('pane-overlap', 'base')
    await j.flushAll()
    j.appendScrollback('pane-overlap', '-1')
    const gate = holdNextWrite()
    const inFlight = j.flushAll()
    await gate.entered
    j.appendScrollback('pane-overlap', '-2')
    gate.release()
    await inFlight
    await j.flushAll()
    expect(readFileSync(file, 'utf8')).toBe('base-1-2')
  })

  // Journals are UTF-8 bytes in blocks, not strings: agent TUIs are full of
  // multi-byte glyphs, and every byte-offset cut (trim, capped read, block
  // edge) must land on a character boundary or the replay shows U+FFFD.
  it('keeps multi-byte output intact across blocks, trims and compaction', async () => {
    scrollbackMB = 1
    const cap = j.journalBytesForTest()
    const file = join(SCROLLBACK_DIR, 'pane-utf8.log')
    const line = '╭─ ⏺ résumé \u{1F600} done ─╮\r\n' // 1-, 2-, 3- and 4-byte characters
    let written = ''
    for (let i = 0; i < 6000; i++) {
      const chunk = `${i} ${line}`
      written += chunk
      j.appendScrollback('pane-utf8', chunk)
      if (i % 1500 === 0) await j.flushAll()
    }
    j.appendScrollback('pane-utf8', 'END')
    written += 'END'
    await j.flushAll()
    const held = await j.readScrollback('pane-utf8')
    expect(Buffer.byteLength(held)).toBeLessThanOrEqual(cap + j.journalSlack())
    expect(held).not.toContain('\uFFFD')
    expect(written.endsWith(held)).toBe(true) // an exact suffix: nothing lost or reordered
    expect(readFileSync(file, 'utf8')).toBe(held)
  })

  it('a surrogate pair split across two PTY chunks is stored as one character', async () => {
    j.appendScrollback('pane-pair', 'a\uD83D')
    j.appendScrollback('pane-pair', '\uDE00b')
    await j.flushAll()
    expect(await j.readScrollback('pane-pair')).toBe('a\u{1F600}b')
    expect(readFileSync(join(SCROLLBACK_DIR, 'pane-pair.log'), 'utf8')).toBe('a\u{1F600}b')
  })

  it('a byte-capped read starts on a character boundary', async () => {
    j.appendScrollback('pane-capread', 'x' + '⏺'.repeat(100)) // 3 bytes each
    const tail = await j.readScrollback('pane-capread', 10)
    expect(tail).toBe('⏺⏺⏺')
  })

  it('a quit flush during an in-flight async append leaves disk matching memory', async () => {
    const file = join(SCROLLBACK_DIR, 'pane-quit-race.log')
    j.appendScrollback('pane-quit-race', 'base')
    await j.flushAll()
    j.appendScrollback('pane-quit-race', '-async')
    const gate = holdNextWrite()
    const inFlight = j.flushAll() // append path, held before it opens the file
    await gate.entered
    j.appendScrollback('pane-quit-race', '-sync')
    j.flushAllSync() // quit begins, then is aborted
    gate.release()
    await inFlight
    j.appendScrollback('pane-quit-race', '-after')
    await j.flushAll()
    expect(readFileSync(file, 'utf8')).toBe('base-async-sync-after')
  })

  it('a flush with nothing new leaves the journal byte-identical', async () => {
    const file = join(SCROLLBACK_DIR, 'pane-noop.log')
    j.appendScrollback('pane-noop', 'stable')
    await j.flushAll()
    await j.flushAll()
    await j.flushAll()
    expect(readFileSync(file, 'utf8')).toBe('stable')
  })

  it('compacts rather than appends once a trim has moved every byte', async () => {
    // After a front-trim the on-disk prefix no longer matches the buffer, so a
    // delta append would splice new output onto stale history. The next flush
    // must rewrite in full — and the file must still end at the live tail.
    const cap = j.journalBytesForTest()
    const file = join(SCROLLBACK_DIR, 'pane-trim.log')
    j.appendScrollback('pane-trim', 'x'.repeat(1000))
    await j.flushAll() // baseline on disk
    j.appendScrollback('pane-trim', 'y'.repeat(cap + j.journalSlack() * 2))
    j.appendScrollback('pane-trim', 'TAILMARKER')
    await j.flushAll()
    const onDisk = readFileSync(file, 'utf8')
    expect(onDisk).toBe(await j.readScrollback('pane-trim'))
    expect(onDisk.endsWith('TAILMARKER')).toBe(true)
    expect(onDisk.length).toBeLessThanOrEqual(cap + j.journalSlack())
    // The pre-trim baseline must be gone, not stranded at the head.
    expect(onDisk.startsWith('x')).toBe(false)
  })

  it('leaves no .tmp files behind after an atomic flush', async () => {
    j.appendScrollback('pane-2', 'data')
    await j.flushAll()
    const leftovers = readdirSync(SCROLLBACK_DIR).filter((f) => f.includes('.tmp'))
    expect(leftovers).toEqual([])
  })

  it('flushAllSync writes content atomically too', () => {
    j.appendScrollback('pane-3', 'sync-write')
    j.flushAllSync()
    const file = join(SCROLLBACK_DIR, 'pane-3.log')
    expect(readFileSync(file, 'utf8')).toBe('sync-write')
    expect(readdirSync(SCROLLBACK_DIR).filter((f) => f.includes('.tmp'))).toEqual([])
  })

  it('caps the journal at the configured size and keeps the TAIL', async () => {
    // Scaled off the live cap, not a literal: a hard-coded 2 MB here failed the
    // moment the cap was raised, which told us nothing about the invariant it
    // was supposed to protect (trim from the FRONT, never the back).
    const cap = j.journalBytesForTest()
    const over = cap + j.journalSlack() * 2
    j.appendScrollback('pane-4', 'a'.repeat(over))
    j.appendScrollback('pane-4', 'TAILMARKER')
    await j.flushAll()
    const onDisk = readFileSync(join(SCROLLBACK_DIR, 'pane-4.log'), 'utf8')
    expect(onDisk.length).toBeLessThanOrEqual(cap + j.journalSlack())
    expect(onDisk.length).toBeLessThan(over)
    // The most recent bytes survive; the oldest are dropped.
    expect(onDisk.endsWith('TAILMARKER')).toBe(true)
  })

  it('the trim slack scales with the cap: cap/8, never under 256 KB', () => {
    const MB = 1024 * 1024
    expect(j.journalSlack(1 * MB)).toBe(256 * 1024)
    expect(j.journalSlack(2 * MB)).toBe(256 * 1024)
    expect(j.journalSlack(4 * MB)).toBe(512 * 1024)
    expect(j.journalSlack(16 * MB)).toBe(2 * MB) // the default cap: was 256 KB, 64x amplification
    expect(j.journalSlack(128 * MB)).toBe(16 * MB)
    expect(j.journalSlack()).toBe(j.journalSlack(j.journalBytesForTest()))
  })

  it('a pane at the cap rewrites its journal once per cap/8 of output, and the log names the pane', async () => {
    // 13 Oct: one Codex pane at the 16 MB cap wrote 896 MB in 56 rewrites for ~14 MB of output (64x). Same shape at
    // an 8 MB cap: fill it, then 8 MB more in 64 KB chunks with a flush after each, as the 2 s ticks would.
    scrollbackMB = 8
    const cap = 8 * 1024 * 1024, chunk = 'z'.repeat(64 * 1024)
    j.appendScrollback('pane-busy', 'a'.repeat(cap))
    await j.flushAll()
    logged.length = 0
    for (let i = 0; i < 128; i++) {
      j.appendScrollback('pane-busy', chunk)
      await j.flushAll()
    }
    const rewrites = logged.length // one line per rewrite of 1 MB or more: all of them at an 8 MB cap
    expect(rewrites).toBeGreaterThanOrEqual(7) // 8 MB / 1 MB slack
    expect(rewrites).toBeLessThanOrEqual(8) // a fixed 256 KB slack rewrote 32 times
    expect(logged[0]).toMatch(/^\[scrollback\] rewrite pane=pane-busy (8|9)\.\dMB v=1$/)
    expect((await j.readScrollback('pane-busy')).endsWith(chunk)).toBe(true)
    expect(readFileSync(join(SCROLLBACK_DIR, 'pane-busy.log'), 'utf8')).toBe(await j.readScrollback('pane-busy'))
  })

  it("small rewrites (a new journal's first flush) are not logged", async () => {
    logged.length = 0
    j.appendScrollback('pane-small', 'hello')
    await j.flushAll()
    expect(logged).toEqual([])
  })

  it('never hands back less than it stored — replay cap === journal cap', () => {
    // A replay cap below the journal cap silently discards history that IS on
    // disk. That was the shape of the regression this file now guards against.
    expect(j.replayBytes()).toBe(j.journalBytesForTest())
  })

  it('defaults to a generous ceiling', () => {
    // The ceiling on how far back the human can ever go. 20 of 38 real journals
    // sat at the old 2 MB cap; measured against claude's own uncapped
    // transcripts, 16 MB keeps 96.4% of real sessions whole.
    expect(j.journalBytesForTest()).toBeGreaterThanOrEqual(16 * 1024 * 1024)
  })

  it('readScrollback replays the full journal (no separate sub-cap)', async () => {
    // Under the 2 MB cap → returned whole.
    j.appendScrollback('pane-5', 'b'.repeat(900_000))
    await j.flushAll()
    const replay = await j.readScrollback('pane-5')
    expect(replay.length).toBe(900_000)
    expect(replay.length).toBeLessThanOrEqual(2 * 1024 * 1024)
  })

  it('a RAISED cap takes effect for new output immediately', async () => {
    scrollbackMB = 2
    const cap2 = 2 * 1024 * 1024
    j.appendScrollback('pane-cap', 'a'.repeat(cap2 + j.journalSlack(cap2) * 2))
    expect((await j.readScrollback('pane-cap')).length).toBeLessThanOrEqual(
      cap2 + j.journalSlack(cap2),
    )
    // The human raises it; the journal is free to grow again at once.
    scrollbackMB = 16
    j.appendScrollback('pane-cap', 'b'.repeat(4 * 1024 * 1024))
    const after = await j.readScrollback('pane-cap')
    expect(after.length).toBeGreaterThan(cap2 + j.journalSlack(cap2))
    expect(after.endsWith('b')).toBe(true)
  })

  it('a LOWERED cap does not delete history the human already has', async () => {
    // Adjusting a number in settings must not be a destructive act. Lowering
    // stops the journal GROWING; what is already retained stays until the next
    // restart, where the warm read applies the new cap and a fresh start is
    // expected.
    const big = 6 * 1024 * 1024
    j.appendScrollback('pane-shrink', 'a'.repeat(big))
    const before = (await j.readScrollback('pane-shrink')).length
    expect(before).toBe(big)

    scrollbackMB = 2 // ...and the human turns it down
    j.appendScrollback('pane-shrink', 'TAIL')
    const after = await j.readScrollback('pane-shrink')
    // Not sliced back to 2 MB: the history survives.
    expect(after.length).toBeGreaterThanOrEqual(before)
    expect(after.endsWith('TAIL')).toBe(true)
  })

  it('applies a lowered cap on the next start, via the warm read', async () => {
    j.appendScrollback('pane-restart', 'a'.repeat(6 * 1024 * 1024))
    await j.flushAll()
    // Simulate a restart: fresh module, smaller cap, journal already on disk.
    scrollbackMB = 2
    vi.resetModules()
    const fresh: Journal = await import('./scrollback-journal')
    const restored = await fresh.readScrollback('pane-restart')
    expect(restored.length).toBeLessThanOrEqual(2 * 1024 * 1024)
  })

  // ── #? the boot crash: a fleet of oversized journals ───────────────────
  //
  // Four crash-looping launches traced to the 2 s flush timer: every entry
  // starts `needsRewrite`, so the first tick after boot re-encoded EVERY pane's
  // whole journal at once. With the cap at 128 MB and 74 live panes that is a
  // single-encode-too-large abort inside V8 — a SIGTRAP, not a catchable error.
  // These three guard the shape of the fix rather than the symptom.

  it('warm read pulls only the cap off disk, not the whole file', async () => {
    // A journal far bigger than the cap — the state a lowered setting leaves.
    scrollbackMB = 16
    j.appendScrollback('pane-huge', 'H'.repeat(20 * 1024 * 1024) + 'TAIL')
    await j.flushAll()
    const onDisk = readFileSync(join(SCROLLBACK_DIR, 'pane-huge.log'), 'utf8').length

    scrollbackMB = 2
    vi.resetModules()
    // The whole point is WHAT gets allocated, not what comes back: slurping the
    // file and slicing afterwards returns the same tail while transiently
    // holding the entire journal — 74 panes' worth of that is the crash.
    slurps.count = 0
    const fresh: Journal = await import('./scrollback-journal')
    const restored = await fresh.readScrollback('pane-huge')
    expect(slurps.count).toBe(0)
    // Bounded by the CAP, regardless of how much sits in the file.
    expect(restored.length).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(restored.endsWith('TAIL')).toBe(true)
    expect(onDisk).toBeGreaterThan(4 * 1024 * 1024) // the file really was bigger
  })

  it('the first flush after a restart appends — it does not rewrite the journal', async () => {
    j.appendScrollback('pane-boot', 'OLD-HISTORY')
    await j.flushAll()
    const inoBefore = statSync(join(SCROLLBACK_DIR, 'pane-boot.log')).ino

    // Restart with the journal already on disk, then emit one new byte.
    vi.resetModules()
    const fresh: Journal = await import('./scrollback-journal')
    await fresh.readScrollback('pane-boot') // awaits the warm read
    fresh.appendScrollback('pane-boot', '-NEW')
    await fresh.flushAll()

    const file = join(SCROLLBACK_DIR, 'pane-boot.log')
    expect(readFileSync(file, 'utf8')).toBe('OLD-HISTORY-NEW')
    // temp+rename gives the journal a NEW inode; an append keeps it. Same inode
    // is the proof that the boot tick did not re-encode the whole journal.
    expect(statSync(file).ino).toBe(inoBefore)
  })

  it('writes a snapshot larger than one encode chunk without corrupting it', async () => {
    // Straddle the 4 MB chunk boundary with a surrogate PAIR: split naively,
    // each half encodes to U+FFFD and the character is destroyed.
    const CHUNK = 4 * 1024 * 1024
    const emoji = '\u{1F600}' // two UTF-16 code units
    const head = 'x'.repeat(CHUNK - 1)
    j.appendScrollback('pane-chunk', head + emoji + 'y'.repeat(1024))
    await j.flushAll()

    const written = readFileSync(join(SCROLLBACK_DIR, 'pane-chunk.log'), 'utf8')
    expect(written.length).toBe(head.length + emoji.length + 1024)
    expect(written.slice(CHUNK - 1, CHUNK + 1)).toBe(emoji)
    expect(written).not.toContain('\uFFFD')
    expect(await j.readScrollback('pane-chunk')).toBe(written)
  })

  it('dropScrollback removes the file and clears the buffer', async () => {
    j.appendScrollback('pane-6', 'temp')
    await j.flushAll()
    const file = join(SCROLLBACK_DIR, 'pane-6.log')
    expect(existsSync(file)).toBe(true)
    j.dropScrollback('pane-6')
    expect(existsSync(file)).toBe(false)
    expect(await j.readScrollback('pane-6')).toBe('')
  })

  it('returns empty for an unknown pane', async () => {
    expect(await j.readScrollback('never-existed')).toBe('')
  })
})
