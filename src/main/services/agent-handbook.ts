import { readFileSync } from 'fs'
import { join } from 'path'
import {
  HANDBOOK_INDEX,
  HANDBOOK_ROLES,
  firstBriefBlock,
  type HandbookFiles,
  type HandbookRole,
  type SpawnRole,
} from '../../shared/agent-handbook'

/**
 * The agent handbook shipped with the app (resources/agent-handbook, bundled in
 * app.asar by electron-builder's `files:`). Electron's fs reads inside the asar,
 * so main serves it: `GET /api/guide` for `workspace.guide`, and the first brief
 * of a pane Workspace spawned.
 */

/** Same relative path in dev (project root) and packaged (app.asar). */
export function handbookDir(appPath: string): string {
  return join(appPath, 'resources', 'agent-handbook')
}

const cache = new Map<string, HandbookFiles>()

/** Reads every file once per directory. Throws when a file is missing: a
 *  packaging regression must be loud, never an empty guide. */
export function loadHandbook(dir: string): HandbookFiles {
  const hit = cache.get(dir)
  if (hit) return hit
  const read = (name: string) => readFileSync(join(dir, name), 'utf8')
  const roles = Object.fromEntries(HANDBOOK_ROLES.map((r) => [r, read(`${r}.md`)])) as Record<HandbookRole, string>
  const files: HandbookFiles = { index: read(HANDBOOK_INDEX), roles }
  cache.set(dir, files)
  return files
}

/**
 * First-brief ledger: a pane Workspace spawned (POST /api/panes) is armed with
 * its role; the first message queued to it carries that role's guide. In
 * memory on purpose: a restart resumes conversations, which already have it.
 */
const MAX_ARMED = 256

export function createFirstBriefLedger(files: () => HandbookFiles) {
  /** 435: `note` is the line the first brief carries above the guide (where the pane works: its own tree, or why it
   *  shares). r2 (Quill Z., F4): it lives IN the armed / taken entry, so it is kept, evicted and put back with the brief
   *  it describes, never on its own. */
  const armed = new Map<string, { role: SpawnRole; note: string | null }>()
  /** Taken but maybe not delivered: the prompt that carried the guide, so `untake` puts the role (and its note) back. */
  const taken = new Map<string, { role: SpawnRole; note: string | null; prompt: string }>()
  const bounded = (m: Map<string, unknown>, key: string) => {
    if (!m.has(key) && m.size >= MAX_ARMED) m.delete(m.keys().next().value!)
  }
  return {
    arm(sessionId: string, role: SpawnRole, note?: string | null): void {
      // Bounded: a pane spawned and never briefed must not accumulate forever.
      bounded(armed, sessionId)
      taken.delete(sessionId)
      armed.set(sessionId, { role, note: note || null })
    },
    /** The prompt with the guide appended, or null when the pane is not armed.
     *  Disarms: call `untake` if the message was then not delivered. */
    take(sessionId: string, prompt: string): { prompt: string; role: SpawnRole } | null {
      const entry = armed.get(sessionId)
      if (!entry) return null
      let block: string
      try {
        block = firstBriefBlock(files(), entry.role)
      } catch {
        return null // an unreadable handbook never costs the brief its delivery
      }
      armed.delete(sessionId)
      const withGuide = `${prompt.replace(/\s+$/, '')}\n\n${entry.note ? `${entry.note}\n\n` : ''}${block}`
      bounded(taken, sessionId)
      taken.set(sessionId, { role: entry.role, note: entry.note, prompt: withGuide })
      return { prompt: withGuide, role: entry.role }
    },
    /** `prompt` (as returned by `take`) was not delivered: owe the guide (and its note) to the next message.
     *  Any other prompt is a no-op, so a later failed message never re-arms a delivered guide. */
    untake(sessionId: string, prompt: string): void {
      const t = taken.get(sessionId)
      if (!t || t.prompt !== prompt) return
      taken.delete(sessionId)
      if (!armed.has(sessionId)) armed.set(sessionId, { role: t.role, note: t.note })
    },
    armedRole(sessionId: string): SpawnRole | undefined {
      return armed.get(sessionId)?.role
    },
  }
}
export type FirstBriefLedger = ReturnType<typeof createFirstBriefLedger>
