import { app } from 'electron'
import { appendFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { getLogger } from './logger'
import { fsyncDir, fsyncFile } from './durable-fs'

const logger = getLogger('pane-archive')

/**
 * userData/pane-archive/archive.jsonl: one JSON line per archive event, each with its reason. A batch is ONE append
 * (508): the founder-scale tier pass promoted 1,161 panes with an open/append/close each, 57 % of a 177 ms main-thread
 * block and the dock's worst key on release324.
 */
export function appendArchiveEvents(events: ReadonlyArray<Record<string, unknown>>): void {
  if (!events.length) return
  const at = Date.now()
  try {
    const dir = join(app.getPath('userData'), 'pane-archive')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'archive.jsonl'), events.map((event) => `${JSON.stringify({ at, ...event })}\n`).join(''), { mode: 0o600 })
  } catch (err) {
    logger.warn(`archive log write failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 630: explicit archive only. Fail closed before releasing a PTY; unlike advisory
 * archive events, losing this write would lose the only full copy of some messages. */
export function preserveArchiveInbox(paneId: string, messages: readonly unknown[], root = app.getPath('userData')): string {
  const dir = join(root, 'pane-archive')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'undelivered.jsonl')
  appendFileSync(file, `${JSON.stringify({ at: Date.now(), paneId, messages })}\n`, { mode: 0o600 })
  fsyncFile(file)
  fsyncDir(dir)
  return file
}
