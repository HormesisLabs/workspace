import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as F from './agent-dialogs.fixtures'
import { PaneScreen } from './claude-screen'
import { START_LINE_MIN, startScreenLineKey } from './codex-start-screens'

/** Every recorded Codex start screen: each `CODEX_*` export of agent-dialogs.fixtures (a new one is picked up by itself) and
 *  pane C's own restricted screen (release348 run 5). */
export function startScreenRecordings(): Array<[string, string]> {
  const c = JSON.parse(readFileSync(join(__dirname, '__fixtures__/codex-0172-restricted-double-redraw.json'), 'utf8')) as { beforeEnter: string; afterEnter: string }
  const fixtures = Object.entries(F).filter(([name, v]) => name.startsWith('CODEX_') && typeof v === 'string') as Array<[string, string]>
  return [...fixtures.sort(([a], [b]) => a.localeCompare(b)), ['C_RESTRICTED_0172', c.beforeEnter]]
}

async function lines(raw: string, cols: number, rows: number): Promise<string[]> {
  const s = new PaneScreen(cols, rows)
  s.feed(raw.includes('\x1b') ? raw : raw.replace(/\r?\n/g, '\r\n'))
  return (await s.read()).lines
}

/** Codex's idle composer screen (pane C after its start, 150 x 40): its line keys are never start-screen evidence. */
export async function idleScreenKeys(): Promise<string[]> {
  const c = JSON.parse(readFileSync(join(__dirname, '__fixtures__/codex-0172-restricted-double-redraw.json'), 'utf8')) as { beforeEnter: string; afterEnter: string }
  return [...new Set((await lines(c.beforeEnter + c.afterEnter, 150, 40)).map(startScreenLineKey).filter(Boolean))]
}

/** The table, derived: every non-blank line of every recording (drawn wide, so no line is wrapped), as startScreenLineKey
 *  reads it, at least START_LINE_MIN long, minus every key that also occurs on Codex's idle composer screen. */
export async function deriveStartScreenTable(): Promise<{ recordings: Array<{ name: string; keys: string[] }>; idle: string[] }> {
  const idle = await idleScreenKeys()
  const recordings: Array<{ name: string; keys: string[] }> = []
  for (const [name, raw] of startScreenRecordings()) {
    const keys = (await lines(raw, 200, 60)).map(startScreenLineKey)
      .filter((k) => k.length >= START_LINE_MIN && !idle.some((i) => i.includes(k)))
    recordings.push({ name, keys: [...new Set(keys)] })
  }
  return { recordings, idle }
}
