/**
 * The agent handbook (resources/agent-handbook/*.md), as data. Pure: main
 * loads the files, `workspace.guide` and first briefs select from them.
 *
 * Each role file is `# <Role>` followed by `##` sections; a section is
 * addressed by its heading, case- and punctuation-insensitively.
 */

export const HANDBOOK_ROLES = ['everyone', 'lead', 'worker', 'checker', 'monitor', 'secretary'] as const
export type HandbookRole = (typeof HANDBOOK_ROLES)[number]
/** The roles a spawned pane can be given (Everyone rides on the MCP instructions). */
export type SpawnRole = Exclude<HandbookRole, 'everyone'>

export const HANDBOOK_INDEX = 'README.md'

export interface HandbookFiles {
  index: string
  roles: Record<HandbookRole, string>
}

export interface HandbookSection {
  heading: string
  text: string
}

export type GuideResult =
  | { ok: true; role: HandbookRole | null; section: string | null; sections: string[]; text: string }
  | { ok: false; error: string; roles?: readonly HandbookRole[]; sections?: string[] }

export function isHandbookRole(value: unknown): value is HandbookRole {
  return typeof value === 'string' && (HANDBOOK_ROLES as readonly string[]).includes(value)
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** The `##` sections of one role file, in order, each with its heading line. */
export function handbookSections(markdown: string): HandbookSection[] {
  const out: HandbookSection[] = []
  let current: HandbookSection | null = null
  for (const line of markdown.split('\n')) {
    const m = /^## +(.+?)\s*$/.exec(line)
    if (m) {
      if (current) out.push(current)
      current = { heading: m[1], text: line }
    } else if (current) {
      current.text += `\n${line}`
    }
  }
  if (current) out.push(current)
  return out.map((s) => ({ ...s, text: s.text.trimEnd() }))
}

/** `workspace.guide({ role?, section? })`: the index, one role, or one section of it. */
export function selectGuide(files: HandbookFiles, query: { role?: unknown; section?: unknown }): GuideResult {
  const role = typeof query.role === 'string' && query.role.trim() ? query.role.trim().toLowerCase() : undefined
  const section = typeof query.section === 'string' && query.section.trim() ? query.section.trim() : undefined
  if (!role) {
    if (section) return { ok: false, error: 'section needs a role', roles: HANDBOOK_ROLES }
    return { ok: true, role: null, section: null, sections: [], text: files.index.trimEnd() }
  }
  if (!isHandbookRole(role)) return { ok: false, error: `unknown role "${role}"`, roles: HANDBOOK_ROLES }
  const markdown = files.roles[role]
  const sections = handbookSections(markdown)
  const headings = sections.map((s) => s.heading)
  if (!section) return { ok: true, role, section: null, sections: headings, text: markdown.trimEnd() }
  const want = slug(section)
  const hit = sections.find((s) => slug(s.heading) === want) ?? sections.find((s) => slug(s.heading).startsWith(want))
  if (!hit) return { ok: false, error: `no section "${section}" in ${role}`, sections: headings }
  return { ok: true, role, section: hit.heading, sections: headings, text: hit.text }
}

/**
 * The handbook role of a pane Workspace spawns. Explicit lead spawns are
 * leads; a role label naming review/verification is a checker, one naming
 * monitoring a monitor; everything else is a worker.
 */
export function roleForSpawn(spawn: { lead?: boolean; group?: string | null; role?: string | null; verifies?: boolean }): SpawnRole {
  if (spawn.verifies) return 'checker'
  const label = slug(spawn.role ?? '')
  // 667: a Secretary is filed under Lead and is not one: its role decides before the group does.
  if (!spawn.lead && /\bsecretary\b/.test(label)) return 'secretary'
  if (spawn.lead || slug(spawn.group ?? '') === 'lead') return 'lead'
  if (/\b(review|reviewer|verify|verifier|verification|checker|check|qa|auditor)\b/.test(label)) return 'checker'
  if (/\b(monitor|watch|watcher|sentinel)\b/.test(label)) return 'monitor'
  return 'worker'
}

/** The block appended to a spawned pane's first brief. */
export function firstBriefBlock(files: HandbookFiles, role: SpawnRole): string {
  return (
    `--- Workspace role guide: ${role} (the task above comes first; this is how to work in Hormesis Workspace) ---\n` +
    `${files.roles[role].trimEnd()}\n\n` +
    `Rules for everyone: workspace.guide({ role: 'everyone' }). Any section again: workspace.guide({ role: '${role}', section: '<heading>' }).`
  )
}
