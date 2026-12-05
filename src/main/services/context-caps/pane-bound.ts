/**
 * What stops with an agent's pane (191): jobs bound to its agent PROCESS,
 * read from its own transcript — background shells, Monitors, crons,
 * scheduled wake-ups and background subagents that were started and never
 * reported finished (`<task-notification>` with their tool-use id). Archiving
 * a pane kills the process, and these with it; a compaction keeps them.
 *
 * An upper bound by construction: a job that ended without a notification
 * still counts. Pure over transcript lines; the reader is separate.
 */
import { closeSync, fstatSync, openSync, readSync } from 'fs'

const MAX_TAIL_BYTES = 32 * 1024 * 1024
const MAX_ITEMS = 8

/** The transcript's last ≤ 32 MB as lines (a partial first line is dropped). */
export function readTranscriptTail(path: string, maxBytes = MAX_TAIL_BYTES): string[] {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - maxBytes)
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    const lines = buf.toString('utf8').split('\n')
    return start > 0 ? lines.slice(1) : lines
  } finally { closeSync(fd) }
}

interface Block { type?: string; id?: string; name?: string; input?: Record<string, unknown>; text?: string; content?: unknown }

const label = (name: string, input: Record<string, unknown>): string | null => {
  const s = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '')
  if (name === 'Bash' && input.run_in_background === true) return `background shell${s(input.description) || s(input.command) ? ` (${s(input.description) || s(input.command)})` : ''}`
  if (name === 'Monitor') return `Monitor${s(input.description) ? ` (${s(input.description)})` : ''}`
  if (name === 'CronCreate') return `cron${s(input.cron) ? ` (${s(input.cron)})` : ''}`
  if (name === 'ScheduleWakeup') return 'scheduled wake-up'
  if ((name === 'Agent' || name === 'Task') && input.run_in_background === true) return `background subagent${s(input.description) ? ` (${s(input.description)})` : ''}`
  return null
}

function notified(text: string, open: Map<string, string>): void {
  if (!text.includes('<task-notification>')) return
  for (const part of text.split('<tool-use-id>').slice(1)) open.delete(part.split('</tool-use-id>')[0].trim())
}

/** Process-bound jobs started and not reported finished, as short labels (grouped, at most 8 lines). */
export function paneBoundJobs(lines: string[]): string[] {
  const open = new Map<string, string>()
  for (const line of lines) {
    if (!line.includes('tool_use') && !line.includes('task-notification')) continue
    let e: { message?: { content?: unknown } }
    try { e = JSON.parse(line) } catch { continue }
    const content = e.message?.content
    if (typeof content === 'string') { notified(content, open); continue }
    if (!Array.isArray(content)) continue
    for (const b of content as Block[]) {
      if (b.type === 'tool_use' && b.id && b.name) { const l = label(b.name, b.input ?? {}); if (l) open.set(b.id, l) }
      else if (b.type === 'text' && typeof b.text === 'string') notified(b.text, open)
      else if (b.type === 'tool_result' && typeof b.content === 'string') notified(b.content, open)
    }
  }
  const counts = new Map<string, number>()
  for (const l of open.values()) counts.set(l, (counts.get(l) ?? 0) + 1)
  const out = [...counts].map(([l, n]) => (n > 1 ? `${n}× ${l}` : l))
  return out.length > MAX_ITEMS ? [...out.slice(0, MAX_ITEMS), `+${out.length - MAX_ITEMS} more`] : out
}
