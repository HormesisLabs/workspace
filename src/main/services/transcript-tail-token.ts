import { statSync } from 'fs'
import { open, stat } from 'fs/promises'
import { setImmediate as yieldToEventLoop } from 'timers/promises'
import { isAbsolute } from 'path'

/** r3 G3: how much of a transcript is read from the release offset on. The woken entry is written within seconds of
 *  the release, so it sits near the start of this window however much the turn writes after it. */
export const TRANSCRIPT_SCAN_BYTES = 8 * 1024 * 1024

/**
 * 277: is this transcript entry one the MODEL saw, carrying `token`? Two shapes, measured on 2.1.285/2.1.286
 * (tmp/next191/277-hook-messaging/verifier/fixtures):
 *  - the woken turn: `user`, content starting `<task-notification>` (the hook's stderr inside a system reminder);
 *  - a release Claude queued into a running turn: `attachment` { type: 'queued_command', prompt } — handed to the model
 *    mid-turn.
 * 327: and a PostToolUse/Stop hook's context as the model got it: `attachment` { type: 'hook_additional_context',
 * hookEvent, content: string[] } (measured on 2.1.285–2.1.287, 277 verifier-r4 transcripts: 10 PostToolUse, 1 Stop).
 * Claude's own bookkeeping (`queue-operation` enqueue/remove, `hook_success`, `hook_system_message`) also holds the
 * text, but says only that it was queued: never a receipt (277 r2 F3).
 */
export function isModelFacingReceipt(entry: unknown, token: string): boolean {
  if (!token || !entry || typeof entry !== 'object') return false
  const e = entry as { type?: unknown; message?: { content?: unknown }; attachment?: { type?: unknown; prompt?: unknown; content?: unknown } }
  if (e.type === 'attachment') {
    const a = e.attachment
    if (a?.type === 'hook_additional_context') {
      const parts = Array.isArray(a.content) ? a.content : [a.content]
      return parts.some((p) => typeof p === 'string' && p.includes(token))
    }
    return a?.type === 'queued_command' && typeof a.prompt === 'string' && a.prompt.includes(token)
  }
  if (e.type !== 'user') return false
  const c = e.message?.content
  const text = typeof c === 'string' ? c
    : Array.isArray(c) ? c.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n')
      : ''
  return text.startsWith('<task-notification>') && text.includes(token)
}

/** r3 G3: the transcript's size now (the offset a release records), or 0 when it cannot be read — a new session's
 *  transcript may not exist until the woken entry itself is written. Only an absolute `.jsonl` path is read. */
export function transcriptSize(path: string): number {
  if (!isAbsolute(path) || !path.endsWith('.jsonl')) return 0
  try { return statSync(path).size } catch { return 0 }
}

/**
 * 277: does this Claude transcript show, from byte `from` on, that the model received the delivery marked `token`
 * (see isModelFacingReceipt)? r3 G3: `from` is the size recorded at the release, so the woken entry is found however
 * much was written after it (r2 read only the last 256 KB). A file shorter than `from` was rewritten: read from 0.
 * Only an absolute `.jsonl` path is read (it comes from the hook payload); any failure reads as "not there".
 */
interface ReceiptCursor {
  floor: number
  offset: number
  size: number
  mtime: number
  ino: number
  touched: number
  carry: Buffer
  skip: boolean
  receipts: Array<{ at: number; entry: unknown }>
}
const cursors = new Map<string, ReceiptCursor>()
const reading = new Map<string, Promise<unknown>>()
const CHUNK_BYTES = 64 * 1024
const CURSOR_TTL_MS = 60_000

/** File-scoped serialized cursors: every poll consumes only appended bytes.
 * Partial JSON/UTF-8 stays as bytes until its newline arrives. Only complete,
 * model-facing records are retained; queue bookkeeping can never acknowledge. */
export function transcriptHasSince(path: string, token: string, from: number): Promise<boolean> {
  if (!token || !isAbsolute(path) || !path.endsWith('.jsonl') || !Number.isFinite(from) || from < 0) return Promise.resolve(false)
  const previous = reading.get(path) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(() => readReceipt(path, token, from))
  reading.set(path, next)
  void next.finally(() => { if (reading.get(path) === next) reading.delete(path) })
  return next
}

async function readReceipt(path: string, token: string, from: number): Promise<boolean> {
  try {
    const st = await stat(path)
    const now = Date.now()
    const mark = from > st.size ? 0 : from
    let c = cursors.get(path)
    if (!c || now - c.touched >= CURSOR_TTL_MS || c.ino !== st.ino || st.size < c.size
      || (st.size === c.size && st.mtimeMs !== c.mtime) || mark < c.floor || mark > c.offset) {
      const start = mark > 0 ? mark - 1 : 0
      c = { floor: mark, offset: start, size: 0, mtime: 0, ino: st.ino, touched: now,
        carry: Buffer.alloc(0), skip: mark > 0, receipts: [] }
    }
    cursors.delete(path)
    cursors.set(path, c)
    // Pending readers own their cursor locally even if an idle entry is evicted.
    for (const [key, value] of cursors) if (now - value.touched >= CURSOR_TTL_MS) cursors.delete(key)
    while (cursors.size > 128) cursors.delete(cursors.keys().next().value!)
    c.touched = now
    const end = Math.min(st.size, mark + TRANSCRIPT_SCAN_BYTES)
    if (c.offset < end) {
      const file = await open(path, 'r')
      try {
        const opened = await file.stat()
        if (opened.ino !== st.ino || opened.size < st.size) throw new Error('transcript replaced during open')
        while (c.offset < end) {
          const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, end - c.offset))
          const { bytesRead } = await file.read(buf, 0, buf.length, c.offset)
          if (!bytesRead) break
          const start = c.offset - c.carry.length
          const text = Buffer.concat([c.carry, buf.subarray(0, bytesRead)])
          c.offset += bytesRead
          let at = 0
          for (let nl = text.indexOf(10, at); nl >= 0; nl = text.indexOf(10, at)) {
            if (c.skip) c.skip = false
            else {
              try {
                const line = text.subarray(at, nl).toString('utf8')
                // Skip ordinary transcript traffic before parsing. Escaped JSON
                // strings still need parsing, since they may encode these markers.
                const candidate = line.includes('queued_command') || line.includes('hook_additional_context')
                  || line.includes('<task-notification>') || line.includes('\\u')
                const entry = candidate ? JSON.parse(line) : null
                if ((entry?.type === 'user' && isModelFacingReceipt(entry, '<task-notification>')) || (entry?.type === 'attachment'
                  && ['queued_command', 'hook_additional_context'].includes(entry.attachment?.type))) {
                  c.receipts.push({ at: start + at, entry })
                }
              } catch { /* incomplete or non-JSON line is not evidence */ }
            }
            at = nl + 1
          }
          c.carry = Buffer.from(text.subarray(at))
          // A record larger than the original bounded scan cannot prove receipt.
          if (c.carry.length >= TRANSCRIPT_SCAN_BYTES) { c.carry = Buffer.alloc(0); c.skip = true }
          await yieldToEventLoop()
        }
      } finally { await file.close() }
    }
    const floor = Math.max(c.floor, c.offset - TRANSCRIPT_SCAN_BYTES)
    c.receipts = c.receipts.filter(r => r.at >= floor)
    c.floor = floor
    c.size = st.size; c.mtime = st.mtimeMs
    return c.receipts.some(r => r.at >= mark && r.at < end && isModelFacingReceipt(r.entry, token))
  } catch {
    cursors.delete(path)
    return false
  }
}
