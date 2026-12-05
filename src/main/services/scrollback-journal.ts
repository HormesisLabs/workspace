import { app } from 'electron'
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'fs'
import * as fsp from 'fs/promises'
import { join } from 'path'
import { getPerformancePrefsSync } from './settings'
import { hasSecretsToRedact, journalWithheld, partialSecretSuffix, redactSecrets, whenRedactionReady } from './secrets/redactor'
import { getLogger } from './logger'

/**
 * Per-pane scrollback persistence. Mirrors every byte the PTY emits to a
 * capped on-disk journal keyed by paneId (NOT sessionId — paneIds survive
 * restarts; sessionIds don't). On restore, the renderer can fetch the
 * journal and replay it into xterm before the new live PTY's output
 * starts flowing, so users see their terminal history after a restart.
 *
 * Performance-critical:
 *   - All disk IO is async (fs.promises). The previous version used sync
 *     writeFileSync of the full buffer every 2 s; with N panes that
 *     stacked into multi-second main-process freezes.
 *   - Lazy disk warm-up is async too — appendScrollback never blocks on
 *     a file read, even on the very first byte after boot.
 *   - journalBytes() is the on-disk / in-memory cap (configurable via
 *     performance.scrollbackMB), and therefore the limit on how far back the
 *     human can ever scroll. See its comment for the memory arithmetic.
 *   - replayBytes() is what we hand the renderer, and it EQUALS journalBytes():
 *     anything less would discard history that is sitting on disk. The
 *     renderer keeps the UI responsive by writing it in frame-sized slices,
 *     not by asking for less of it.
 */

/**
 * How much scrollback each pane keeps — the ceiling on how far back the human
 * can EVER go, since nothing below this line can recover what was trimmed.
 *
 * CONFIGURABLE (performance.scrollbackMB, default 16 MB) rather than a
 * constant, because the right value depends on the machine and on how many
 * panes are open: the journal is held in memory per pane in main (as UTF-8
 * bytes off the JS heap — see "Journal storage" below), so the worst case is
 * panes x cap. The cap counts BYTES. The settings UI states that arithmetic for the human's own
 * pane count — the cost is invisible from the label, and at ~35 panes a naked
 * number invites setting 512 and wondering why the app is heavy.
 *
 * See SCROLLBACK_MB_DEFAULT in settings.ts for the measurement behind 16 MB.
 */
function journalBytes(): number {
  return getPerformancePrefsSync().scrollbackMB * 1024 * 1024
}

/** Test seam — the cap is a live setting now, so tests must scale off it
 *  rather than a literal. */
export function journalBytesForTest(): number {
  return journalBytes()
}
// Overshoot allowance before trimming back to the cap — amortizes the
// O(n) slice so it runs once per slack of output, not once per chunk.
/** The smallest slack, for small caps. */
export const JOURNAL_SLACK = 256 * 1024
/**
 * The slack scales with the cap (research scrollback report, 16 Oct): a journal
 * at the cap rewrites its WHOLE file once per slack of new output, so the write
 * amplification is cap / slack. At a fixed 256 KB that was 64x at 16 MB: one
 * Codex pane at the cap wrote 896 MB in 56 rewrites on 13 Oct for ~14 MB of
 * output. cap / 8 makes it 8x at any cap (2 MB at 16 MB). The price: a pane at
 * the cap holds and replays up to cap + slack (18 MB, not 16.25 MB).
 */
export function journalSlack(cap = journalBytes()): number {
  return Math.max(JOURNAL_SLACK, Math.floor(cap / 8))
}
/** A rewrite this big is named in the log with its pane (`[scrollback] rewrite`),
 *  so a burst traces to one pane with one grep; first-flush rewrites of new
 *  journals stay out of it. */
const LOGGED_REWRITE_BYTES = 1024 * 1024
// What we hand the renderer to replay on restart. Previously a 256 KB sub-cap
// that silently truncated restored shell history even though we persisted up
// to the journal cap — so restored panes showed far less than they had. Replay
// the FULL journal; xterm parses it once, lazily, on the pane's first reveal
// (~400 ms worst case at 2 MB), not all panes at boot.
/** What we hand the renderer. EQUAL to the journal cap, always: anything less
 *  would silently discard history that is sitting on disk. */
export function replayBytes(): number {
  return journalBytes()
}
const FLUSH_INTERVAL_MS = 2_000

let journalDir: string | null = null
function getJournalDir(): string {
  if (journalDir) return journalDir
  journalDir = join(app.getPath('userData'), 'scrollback')
  if (!existsSync(journalDir)) mkdirSync(journalDir, { recursive: true })
  return journalDir
}
/**
 * Journal storage: UTF-8 bytes in fixed-size blocks, NOT one JS string.
 *
 * A string journal cost the main process twice. At the 16 MB cap any
 * non-Latin1 glyph (every agent TUI has them: ╭ ⏺ ▔) makes V8 store the whole
 * journal as a TWO-BYTE string — 32 MB per pane on the JS heap, which every
 * garbage collection has to account for. And every front-trim sliced it (a
 * 16 MB copy) and then re-encoded it to UTF-8 for the compaction rewrite
 * (~15 ms of synchronous encode per 16 MB). Blocks fix both: bytes live off the
 * JS heap in Buffers the GC never scans, an append encodes only its own chunk,
 * a trim drops whole blocks without copying, and every write hands libuv
 * views of bytes that are already encoded.
 */
const BLOCK_BYTES = 256 * 1024

interface Entry {
  /** Retained bytes, oldest first. Only `blocks[i][0..used[i])` is content; a
   *  block's used region is never modified after it is written, so a flush can
   *  hold views of it across awaits while appends and trims carry on. */
  blocks: Buffer[]
  used: number[]
  /** Bytes of `blocks[0]` already trimmed away. */
  head: number
  /** Stream offset of the first retained byte. Offsets are absolute across
   *  trims, so "what is on disk" is a number rather than a string index that
   *  every trim invalidates. The end of the journal is `start + size`. */
  start: number
  size: number
  /** A lone high surrogate that ended the last chunk, held back so a character
   *  split across two PTY chunks is encoded whole instead of as two U+FFFDs. */
  carry: string
  /** 306 (F3/F4): output held back from the journal: the tail that could be the start of a stored secret value
   *  (released once the next chunk shows it is not), or (r4) everything, for a pane that used a secret before,
   *  while the secret store has not unlocked. Never written raw: dropped at quit. */
  hold: string
  /** High-water retention for this pane, so lowering the setting freezes the
   *  journal's size instead of deleting history that is already held. */
  retained: number
  /** Stream offset up to which the on-disk journal matches (valid only while
   *  `needsRewrite` is false). A flush appends `[flushedEnd, end)` — O(new
   *  bytes), never O(journal). */
  flushedEnd: number
  /** Forces a full (compacting) rewrite on the next flush. Set for a pane whose
   *  disk state is unknown (first flush), after a front-trim (so the file stays
   *  bounded by the cap), and after a failed write. */
  needsRewrite: boolean
  /** Bumped whenever a flush replaces or extends the file. An async flush that
   *  sees it move across its awaits raced the synchronous quit flush: its write
   *  may have gone to the replaced inode, or its rename may have put an older
   *  snapshot back. Either way disk is suspect, so it schedules a rewrite. */
  epoch: number
  dirty: boolean
  flushing: boolean
  /** Resolves once the initial disk warm-up completes. Subsequent
   *  appends queue against the in-memory blocks without blocking, but
   *  reads await this so the first read returns the persisted state. */
  warm: Promise<void>
  /** Sync mirror of `warm` for the before-quit flush (which can't await):
   *  false until the disk warm-up has merged existing history. */
  warmed: boolean
}

const entries = new Map<string, Entry>()

// Monotonic suffix so concurrent async flushes (and the sync quit-flush)
// never write the same temp file. Paired with rename() this guarantees a
// reader never sees a half-written journal — a crash mid-write leaves the
// previous complete file intact, not a truncated one.
let tmpCounter = 0

function pathFor(paneId: string): string {
  // paneIds are UUIDs but defend against traversal anyway.
  const safe = paneId.replace(/[^a-zA-Z0-9_-]/g, '')
  return join(getJournalDir(), `${safe}.log`)
}

/** Count of leading UTF-8 continuation bytes (0b10xxxxxx) in `buf` from
 *  `from` — a byte-offset cut that lands mid-character skips them so the
 *  retained stream always starts on a character boundary. */
function continuationRun(buf: Buffer, from: number, limit: number): number {
  let n = 0
  while (n < 4 && from + n < limit && (buf[from + n] & 0xc0) === 0x80) n++
  return n
}

/**
 * Read at most the last `maxBytes` of a file, as bytes. Returns an empty buffer
 * when the file is unreadable — a missing journal is a pane with no history,
 * never an error. The cut can land mid-codepoint; the leading continuation
 * bytes of a split character are dropped rather than kept as a stray glyph at
 * the top of the replayed scrollback.
 */
async function readTail(path: string, maxBytes: number): Promise<Buffer> {
  const fh = await fsp.open(path, 'r')
  try {
    const size = (await fh.stat()).size
    if (size <= 0) return Buffer.alloc(0)
    const want = Math.min(size, maxBytes)
    const buf = Buffer.allocUnsafe(want)
    const { bytesRead } = await fh.read(buf, 0, want, size - want)
    const start = want < size ? continuationRun(buf, 0, bytesRead) : 0
    return buf.subarray(start, bytesRead)
  } finally {
    await fh.close()
  }
}

/** Views of the retained bytes in stream range [from, to). Zero-copy. */
function rangeViews(e: Entry, from: number, to: number): Buffer[] {
  const out: Buffer[] = []
  let pos = e.start
  for (let i = 0; i < e.blocks.length && pos < to; i++) {
    const lo = i === 0 ? e.head : 0
    const len = e.used[i] - lo
    const blockEnd = pos + len
    if (blockEnd > from) {
      const a = lo + Math.max(0, from - pos)
      const b = lo + Math.min(len, to - pos)
      if (b > a) out.push(e.blocks[i].subarray(a, b))
    }
    pos = blockEnd
  }
  return out
}

/** Drop the oldest bytes until `size` is at most `target`, then step past any
 *  split character. Whole blocks go without touching their bytes. */
function trimFront(e: Entry, target: number): void {
  let drop = e.size - target
  if (drop <= 0) return
  while (e.blocks.length > 1 && e.used[0] - e.head <= drop) {
    const len = e.used[0] - e.head
    drop -= len
    e.start += len
    e.size -= len
    e.blocks.shift()
    e.used.shift()
    e.head = 0
  }
  e.head += drop
  e.start += drop
  e.size -= drop
  const skip = continuationRun(e.blocks[0], e.head, e.used[0])
  e.head += skip
  e.start += skip
  e.size -= skip
}

function appendBytes(e: Entry, chunk: string): void {
  const n = Buffer.byteLength(chunk, 'utf8')
  if (n === 0) return
  const last = e.blocks.length - 1
  if (last >= 0 && e.blocks[last].length - e.used[last] >= n) {
    e.blocks[last].write(chunk, e.used[last], 'utf8')
    e.used[last] += n
  } else if (n <= BLOCK_BYTES) {
    const block = Buffer.allocUnsafe(BLOCK_BYTES)
    block.write(chunk, 0, 'utf8')
    e.blocks.push(block)
    e.used.push(n)
  } else {
    // Bigger than a block: its own exactly-sized block. Never split a string
    // across blocks — a split could cut a character in two.
    e.blocks.push(Buffer.from(chunk, 'utf8'))
    e.used.push(n)
  }
  e.size += n
}

function getEntry(paneId: string): Entry {
  let e = entries.get(paneId)
  if (e) return e
  // Create the in-memory entry synchronously so appendScrollback can
  // start buffering immediately. The disk read runs in parallel and
  // prepends its contents if any appends already landed.
  e = {
    blocks: [],
    used: [],
    head: 0,
    start: 0,
    size: 0,
    carry: '',
    hold: '',
    retained: 0,
    flushedEnd: 0,
    // Unknown disk state until the warm read lands (and the warm read may trim
    // to a lowered cap), so the first flush rewrites and establishes the
    // baseline every later append is measured from.
    needsRewrite: true,
    epoch: 0,
    dirty: false,
    flushing: false,
    warm: Promise.resolve(),
    warmed: false,
  }
  const entry = e
  entries.set(paneId, entry)
  entry.warm = (async () => {
    try {
      const p = pathFor(paneId)
      if (!existsSync(p)) return
      // Output that already outran the cap before the disk read finished has
      // been front-trimmed: history from disk would sit on the far side of a
      // gap. It is older than everything kept anyway, so leave it out and let
      // the first flush rewrite the journal from what is held.
      if (entry.start > 0) return
      const cap = journalBytes()
      // Read only the LAST `cap` bytes, never the whole file. A journal on disk
      // can be far larger than the current cap — it is compacted lazily, and a
      // lowered setting leaves the old size behind — so `readFile` materialised
      // a string the size of the FILE just to throw all but the tail away. With
      // a fleet of panes that transient cost is what pushed main over: 74 panes
      // × a 130 MB journal is a gigabyte of garbage before a single byte is
      // kept. Reading the tail bounds it by the cap, which is the whole point
      // of having one.
      const tail = await readTail(p, cap)
      if (entry.start > 0) return // trimmed while we read; same gap as above
      // Prepend disk content to anything appended while we were reading. Disk
      // now agrees with the first `tail.length` bytes, so the first flush can
      // APPEND the post-boot bytes instead of rewriting the whole journal. That
      // rewrite is what killed the app: every entry starts needsRewrite, so the
      // first flush tick after boot re-encoded every pane's entire journal at
      // once. Only a partial read leaves the file holding history the entry no
      // longer has — harmless for an append, and compacted by the next trim.
      if (tail.length > 0) {
        entry.blocks.unshift(tail)
        entry.used.unshift(tail.length)
        // `head` belonged to the old first block; the entry has not been
        // trimmed (start === 0), so it is 0 and stays valid for the tail.
        entry.size += tail.length
      }
      entry.flushedEnd = tail.length
      entry.needsRewrite = false
      if (entry.size > cap) {
        trimFront(entry, cap)
        // The on-disk prefix no longer matches; compact on the next flush.
        entry.needsRewrite = true
      }
      // A journal bigger than the cap keeps its untrimmed head on disk until
      // something rewrites it. Deliberately NOT forced here: making every
      // oversized pane rewrite at boot is the storm this fix exists to remove.
      // The first in-memory trim (256 KB of new output away) compacts it.
    } catch {
      /* file gone / unreadable — start fresh */
    } finally {
      entry.warmed = true
    }
  })()
  return entry
}

/** iovecs per writev call — under every platform's IOV_MAX (1024 on macOS). */
const WRITEV_BATCH = 256

/** Write byte views to `path`. `flags`: 'w' truncates, 'a' appends. The bytes
 *  are already encoded, so the main thread only hands libuv pointers. */
async function writeViews(path: string, views: Buffer[], flags: 'w' | 'a'): Promise<void> {
  const fh = await fsp.open(path, flags)
  try {
    for (let i = 0; i < views.length; i += WRITEV_BATCH) {
      const batch = views.slice(i, i + WRITEV_BATCH)
      let pending = batch.reduce((n, b) => n + b.length, 0)
      // writev may write short; resume from where it stopped.
      while (pending > 0) {
        const { bytesWritten } = await fh.writev(batch)
        pending -= bytesWritten
        let skip = bytesWritten
        while (skip > 0 && batch.length) {
          if (batch[0].length <= skip) {
            skip -= batch[0].length
            batch.shift()
          } else {
            batch[0] = batch[0].subarray(skip)
            skip = 0
          }
        }
      }
    }
  } finally {
    await fh.close()
  }
}

/** How many panes may be mid-flush at once. Unbounded, a tick that rewrites
 *  after a trim ran every live pane's write CONCURRENTLY — dozens of journals
 *  in flight. Four keeps the disk busy while the peak stays small. */
const MAX_CONCURRENT_FLUSHES = 4

let flushTimer: ReturnType<typeof setInterval> | null = null
function ensureFlushTimer() {
  if (flushTimer) return
  flushTimer = setInterval(() => {
    void flushDirty()
  }, FLUSH_INTERVAL_MS)
  flushTimer.unref?.()
}

let dirtyFlush: Promise<void> | null = null
function flushDirty(): Promise<void> {
  if (dirtyFlush) return dirtyFlush
  dirtyFlush = flushDirtyBatch().finally(() => { dirtyFlush = null })
  return dirtyFlush
}

async function flushDirtyBatch(): Promise<void> {
  const pending: [string, Entry][] = []
  for (const [id, e] of entries) {
    if (!e.dirty || e.flushing) continue
    pending.push([id, e])
  }
  if (!pending.length) return
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < pending.length) {
      const [id, e] = pending[next++]
      await flushOne(id, e)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENT_FLUSHES, pending.length) }, worker),
  )
}

async function flushOne(paneId: string, e: Entry): Promise<void> {
  // The queue is snapshotted before the workers run, so a tick that overlaps
  // the previous one can reach an entry that has since started flushing.
  if (e.flushing) return
  e.flushing = true
  // Wait for the boot-time warm read to merge existing on-disk history first.
  // Flushing before that renames post-boot bytes over the journal and destroys
  // the prior scrollback the warm read was about to prepend. flushing=true
  // (set above) blocks a second tick meanwhile.
  await e.warm
  // Clear dirty + capture the range BEFORE the write so concurrent appends
  // during the write mark it dirty again for the next tick.
  e.dirty = false
  const start = e.start
  const end = e.start + e.size
  const epoch = e.epoch
  const target = pathFor(paneId)
  const rewrite = e.needsRewrite || e.flushedEnd < start || e.flushedEnd > end
  try {
    if (rewrite) {
      // Atomic write: land the full snapshot in a temp file, then rename over
      // the journal. rename() is atomic within a filesystem, so a crash can
      // never leave the journal torn.
      const tmp = `${target}.${process.pid}.${tmpCounter++}.tmp`
      try {
        await writeViews(tmp, rangeViews(e, start, end), 'w')
        // If the pane was dropped (closePane → dropScrollback) while we were
        // awaiting/writing, don't rename our temp over the just-deleted
        // journal — that would resurrect a closed pane's file. Clean up.
        if (!entries.has(paneId)) {
          await fsp.unlink(tmp).catch(() => {})
          return
        }
        await fsp.rename(tmp, target)
      } catch (err) {
        await fsp.unlink(tmp).catch(() => {})
        throw err
      }
      if (end - start >= LOGGED_REWRITE_BYTES) {
        getLogger('scrollback').info(`[scrollback] rewrite pane=${paneId} ${((end - start) / 1048576).toFixed(1)}MB v=1`)
      }
      const raced = e.epoch !== epoch
      e.epoch++
      if (raced) return suspectDisk(e)
      // Trimmed while we wrote: the trim asked for another compaction, and the
      // file holds the pre-trim range. Leave the flag set.
      if (e.start !== start) return
      e.needsRewrite = false
    } else {
      if (end === e.flushedEnd) return
      await writeViews(target, rangeViews(e, e.flushedEnd, end), 'a')
      // Same race as above: appendFile RECREATES a journal that dropScrollback
      // just unlinked, so undo it rather than leaving a closed pane on disk.
      if (!entries.has(paneId)) {
        await fsp.unlink(target).catch(() => {})
        return
      }
      if (e.epoch !== epoch) return suspectDisk(e)
      e.epoch++
      if (e.start !== start) return // the trim already scheduled a rewrite
    }
    e.flushedEnd = end
  } catch (err) {
    // Mark dirty again so we retry on the next interval. A failed append may
    // have written part of the delta, so the retry must rewrite in full.
    e.dirty = true
    e.needsRewrite = true
    console.warn('[scrollback] flush failed for', paneId, err)
  } finally {
    e.flushing = false
  }
}

function suspectDisk(e: Entry): void {
  e.needsRewrite = true
  e.dirty = true
}

/** While the secret store is locked, at most this much output per withheld pane waits in memory; the oldest goes
 *  first. */
const PENDING_HOLD_MAX = 2 * 1024 * 1024
/** What a withheld pane's replay shows while the secret store stays locked (r4). */
export const JOURNAL_WITHHELD_MARK = '[Workspace: this pane used a secret before; its history is held back until the secret store unlocks]\r\n'
/** How long a withheld pane's replay waits for the boot unlock (normally milliseconds) before showing the mark. */
const WITHHELD_REPLAY_WAIT_MS = 2_000

/** `e.hold + chunk`, redacted, minus a new hold: what may be journaled now ('' = nothing yet). */
function releaseHeld(paneId: string, e: Entry, chunk: string): string {
  let text = e.hold + chunk
  // r4 (F4, PM ruling): only a pane that used a secret before is held, and only while the store is not unlocked.
  if (journalWithheld(paneId)) {
    e.hold = text.length > PENDING_HOLD_MAX ? text.slice(-PENDING_HOLD_MAX) : text
    return ''
  }
  text = redactSecrets(text)
  const keep = partialSecretSuffix(text)
  e.hold = keep ? text.slice(text.length - keep) : ''
  return keep ? text.slice(0, text.length - keep) : text
}

/** Quit: release every hold that is no longer a possible value prefix; a hold that still is (or output still
 *  waiting on the boot unlock) is dropped, never written raw. */
function settleHolds(): void {
  for (const [paneId, e] of entries) {
    if (!e.hold) continue
    if (journalWithheld(paneId)) { e.hold = ''; continue } // never released while locked
    const text = redactSecrets(e.hold)
    e.hold = ''
    const keep = partialSecretSuffix(text)
    const out = keep ? text.slice(0, text.length - keep) : text
    if (out) { appendBytes(e, out); e.dirty = true }
  }
}

export function appendScrollback(paneId: string, chunk: string): void {
  if (!paneId || !chunk) return
  ensureFlushTimer()
  const e = getEntry(paneId)
  if (e.carry) {
    chunk = e.carry + chunk
    e.carry = ''
  }
  const lastCode = chunk.charCodeAt(chunk.length - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    e.carry = chunk.slice(-1)
    chunk = chunk.slice(0, -1)
  }
  // 306: a stored secret value a command printed is not kept (memory or disk). r2: across chunk boundaries too, and
  // nothing is kept unredacted while the store is still unlocking at boot. The live terminal is not touched.
  if (hasSecretsToRedact() || e.hold || journalWithheld(paneId)) {
    chunk = releaseHeld(paneId, e, chunk)
    if (!chunk) return
  }
  appendBytes(e, chunk)
  // Amortize the trim: only once we overshoot the target by a margin, back
  // down to the target — trims (and the compaction rewrite they schedule)
  // happen every ~journalSlack() bytes instead of every chunk.
  // LOWERING the setting must not delete history as a side effect. The trim
  // target is the configured cap OR the size this journal had already reached,
  // whichever is larger — so a reduced cap stops the journal GROWING rather
  // than throwing away what the human already has. The reduction applies
  // properly at the next restart, where the warm read trims to the new cap and
  // a fresh start is expected.
  const target = Math.max(journalBytes(), e.retained)
  if (e.size > target + journalSlack()) {
    trimFront(e, target)
    // Compact on the next flush, so the file stays bounded by the cap.
    e.needsRewrite = true
  }
  e.retained = Math.max(e.retained, Math.min(e.size, target))
  e.dirty = true
}

/**
 * Returns the persisted scrollback — EVERYTHING this pane is holding.
 *
 * Not bounded by the configured cap: the cap governs what is RETAINED, and a
 * read that clipped below it would discard history that is genuinely there.
 * That matters after the human lowers the setting — the journal keeps what it
 * already had (see appendScrollback), and this must hand all of it back rather
 * than re-imposing the smaller number on the way out.
 *
 * This is the one place the journal becomes a string: a pane being opened.
 *
 * `maxBytes` is available for a caller that genuinely wants less. Nothing does
 * today: the first-open path used to, and that cap was the regression this
 * comment now warns against — the latency it aimed at is solved by chunking
 * the write across frames, which loses nothing.
 */
export async function readScrollback(paneId: string, maxBytes?: number): Promise<string> {
  if (!paneId) return ''
  // r4 (F4): a pane that used a secret before is not replayed until the store unlocks (it may still be unlocking).
  if (journalWithheld(paneId) && !(await whenRedactionReady(WITHHELD_REPLAY_WAIT_MS))) return JOURNAL_WITHHELD_MARK
  const e = getEntry(paneId)
  await e.warm
  const end = e.start + e.size
  let from = e.start
  if (maxBytes && maxBytes > 0 && e.size > maxBytes) from = end - maxBytes
  const bytes = Buffer.concat(rangeViews(e, from, end))
  const skip = from > e.start ? continuationRun(bytes, 0, bytes.length) : 0
  return bytes.subarray(skip).toString('utf8')
}

/** When this pane's journal was last written to disk, in ms; 0 when unknown.
 *  The only record of a pane's last output that survives a restart, so the
 *  pane-archive policy reads it at restore. Never throws. */
export function journalLastWriteMs(paneId: string): number {
  try {
    return statSync(pathFor(paneId)).mtimeMs
  } catch {
    return 0
  }
}

export function dropScrollback(paneId: string): void {
  const e = entries.get(paneId)
  if (e) entries.delete(paneId)
  // Best-effort sync unlink — we're not under load here (this runs on
  // explicit pane close, not in the hot append path).
  try {
    const p = pathFor(paneId)
    if (existsSync(p)) unlinkSync(p)
  } catch {
    /* file already gone */
  }
}

/** Force-flush everything to disk. Async path — for graceful shutdowns
 *  where you can await the result. */
export async function flushAll(): Promise<void> {
  settleHolds()
  await flushDirty()
  // An already-running batch may have captured its snapshot before the final
  // output arrived. Drain those newly dirty entries after joining that batch.
  await flushDirty()
}

/** Synchronous flush for the before-quit hook. Electron's before-quit
 *  doesn't reliably await async work, so we accept the brief block to
 *  guarantee in-memory state lands on disk. Only runs once at teardown. */
export function flushAllSync(): void {
  settleHolds()
  // Imported here so the hot append path doesn't pull in the sync API.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { openSync, writevSync, closeSync, renameSync, unlinkSync } =
    require('fs') as typeof import('fs')
  const writeViewsSync = (path: string, views: Buffer[], flags: 'w' | 'a'): void => {
    const fd = openSync(path, flags)
    try {
      for (let i = 0; i < views.length; i += WRITEV_BATCH) {
        const batch = views.slice(i, i + WRITEV_BATCH)
        let pending = batch.reduce((n, b) => n + b.length, 0)
        while (pending > 0) {
          const written = writevSync(fd, batch)
          pending -= written
          let skip = written
          while (skip > 0 && batch.length) {
            if (batch[0].length <= skip) {
              skip -= batch[0].length
              batch.shift()
            } else {
              batch[0] = batch[0].subarray(skip)
              skip = 0
            }
          }
        }
      }
    } finally {
      closeSync(fd)
    }
  }
  for (const [id, e] of entries) {
    if (!e.dirty) continue
    // Skip entries whose warm read hasn't merged the on-disk history yet:
    // writing post-boot bytes only would clobber the journal that still holds
    // the full history. Leaving its file untouched loses at most a few
    // un-warmed post-boot bytes — far better than destroying the history.
    if (!e.warmed) continue
    const target = pathFor(id)
    const start = e.start
    const end = e.start + e.size
    // Append when disk provably holds [.., flushedEnd). Rewrite when it may not
    // — including while an async flush is mid-write: its append could land
    // after ours. A rename replaces the inode that write targets, so the
    // rewrite is the one that stays correct.
    const append = !e.needsRewrite && !e.flushing && e.flushedEnd >= start && e.flushedEnd <= end
    const tmp = `${target}.${process.pid}.sync.tmp`
    try {
      if (append) {
        writeViewsSync(target, rangeViews(e, e.flushedEnd, end), 'a')
      } else {
        writeViewsSync(tmp, rangeViews(e, start, end), 'w')
        renameSync(tmp, target)
      }
      e.epoch++
      e.dirty = false
      // Disk now matches the journal exactly, so a later append (quit aborted)
      // is safe.
      e.flushedEnd = end
      e.needsRewrite = false
    } catch {
      try {
        if (!append) unlinkSync(tmp)
      } catch {
        /* nothing to clean */
      }
    }
  }
}

/**
 * Remove journal files for paneIds not in the active set. Run on boot
 * after tab restoration so we don't grow disk indefinitely as tabs are
 * created and closed.
 */
export function pruneOrphans(activePaneIds: Iterable<string>): { kept: number; removed: number } {
  const dir = getJournalDir()
  const active = new Set(activePaneIds)
  let kept = 0
  let removed = 0
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.log')) continue
      const id = name.slice(0, -4)
      if (active.has(id)) {
        kept++
        continue
      }
      try {
        const p = join(dir, name)
        // Be defensive: don't remove files freshly written (race with
        // another instance, say).
        const st = statSync(p)
        if (Date.now() - st.mtimeMs < 60_000) {
          kept++
          continue
        }
        unlinkSync(p)
        removed++
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* journal dir missing */
  }
  return { kept, removed }
}
