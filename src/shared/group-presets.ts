/**
 * Preset TAB-GROUP identities — the categories a project's agents naturally
 * split into, each with an icon so a glance at the tree reads the structure.
 *
 * NOT a taxonomy anyone is forced into: groups stay free-form strings, and a
 * custom name works exactly as before. These exist so that when a human (via
 * the New group menu) or an AGENT (via workspace.layout.setTabGroup) creates
 * a group, the common cases come pre-named and pre-iconed instead of every
 * project inventing its own spelling of "frontend".
 *
 * Matching is by NAME, case-insensitive — a group literally named "Frontend"
 * wears the icon wherever group headers render, whoever created it and
 * whenever. No stored state, nothing to migrate.
 */

export interface GroupPreset {
  name: string
  /** TEXT-context mnemonic only (MCP tool description, logs). The sidebar
   *  renders stroke glyphs from components/shared/Icons (GroupPresetIcon) —
   *  emoji as functional icons is against DESIGN_PRINCIPLES §7. */
  icon: string
  /** What belongs in it — shown as the pick-list hint, and doubles as agent
   *  guidance in the MCP tool description. */
  hint: string
}

export const GROUP_PRESETS: readonly GroupPreset[] = [
  { name: 'Lead', icon: '👑', hint: 'The orchestrating agent — plans, delegates, reviews' },
  { name: 'Frontend', icon: '🎨', hint: 'UI, components, styling' },
  { name: 'Backend', icon: '⚙️', hint: 'APIs, services, data layer' },
  { name: 'Testing', icon: '🧪', hint: 'Test suites, QA, regression hunts' },
  { name: 'Infra', icon: '🏗️', hint: 'Build, deploy, CI, environments' },
  { name: 'Research', icon: '🔬', hint: 'Spikes, investigations, comparisons' },
  { name: 'Marketing', icon: '📣', hint: 'Copy, launches, content, growth' },
  { name: 'Design', icon: '✏️', hint: 'Mockups, visual identity, UX passes' },
  { name: 'Docs', icon: '📚', hint: 'READMEs, guides, architecture notes' },
  { name: 'Ops', icon: '🚨', hint: 'Incidents, monitoring, maintenance' },
]

/** Canonical spelling for a group name: a case-insensitive preset match
 *  returns the preset's own casing (so an agent passing 'frontend' still
 *  lands in 'Frontend' and wears its glyph); anything else passes through
 *  trimmed. Empty in, empty out. */
export function canonicalGroupName(name: string): string {
  const n = name.trim()
  if (!n) return n
  const lower = n.toLowerCase()
  return GROUP_PRESETS.find((p) => p.name.toLowerCase() === lower)?.name ?? n
}

/** Icon for a group name, or null for custom groups. Case-insensitive. */
export function groupPresetIcon(name: string | null | undefined): string | null {
  if (!name) return null
  const n = name.trim().toLowerCase()
  return GROUP_PRESETS.find((p) => p.name.toLowerCase() === n)?.icon ?? null
}
