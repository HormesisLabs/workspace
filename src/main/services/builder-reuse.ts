/**
 * 652 item 4 (founder, 18 Nov: "keep contexts warm for builders working on the same issues/features"): when a lead opens
 * a builder for work in an area an existing asleep or idle builder of the same project already worked on, the reply
 * suggests that builder (`reuse`), so the lead can resume or brief it instead of starting cold. A suggestion only: the
 * new pane still opens, nothing is reused automatically. Pure; `builder-reuse-host.ts` reads the panes and lanes.
 *
 * The area is the lane family: a lane number (`644`, `652`) in the new pane's title, role or the lane folders its brief
 * points to (`tmp/nextNNN/644-…/`), matched against the numbers in the lanes a candidate owned and in its title.
 */
export interface ReuseCandidate {
  paneId: string
  name: string
  projectId: string | null
  /** asleep: no live agent (suspended or archived); idle: at its prompt; busy: anything else. */
  state: 'asleep' | 'idle' | 'busy'
  lead: boolean
  /** The conversation to resume (asleep panes wake with it). */
  resumeSessionId: string | null
  /** Text naming its work: its title and the lanes it owned (ids, titles, brief paths). */
  work: string[]
  lastActivityAt: number
}

export interface ReuseSuggestion { paneId: string; name: string; resumeSessionId?: string; state: 'asleep' | 'idle'; lanes: string[]; why: string }

/** Lane numbers in a text: exactly 3 digits standing alone or at the head of a lane name (`644-limit`, `auto/652-keep`,
 *  `640/park`). Never part of a sha, a version, a time or a year. */
export function laneNumbers(text: string | null | undefined): string[] {
  if (!text) return []
  const out = new Set<string>()
  for (const m of text.matchAll(/(?<![\w.#:-])(\d{3})(?=$|[\s/_)(,;-]|\.(?!\d))/g)) out.add(m[1])
  return [...out]
}

/** The lane family of a new pane: numbers in its title and role, and in the lane folders its brief points to. */
export function spawnKeys(spawn: { title?: string | null; role?: string | null; brief?: string | null }): string[] {
  const folders = [...(spawn.brief ?? '').slice(0, 4000).matchAll(/tmp\/next\d+\/(\d{3})-[\w-]+/g)].map((m) => m[1])
  return [...new Set([...laneNumbers(spawn.title), ...laneNumbers(spawn.role), ...folders])]
}

export function suggestReuse(spawn: { projectId: string | null; keys: string[]; exclude: string[] }, candidates: ReuseCandidate[]): ReuseSuggestion | null {
  if (!spawn.keys.length) return null
  const keys = new Set(spawn.keys)
  let best: { c: ReuseCandidate; lanes: string[] } | null = null
  for (const c of candidates) {
    if (c.lead || c.state === 'busy' || spawn.exclude.includes(c.paneId) || (c.projectId ?? null) !== (spawn.projectId ?? null)) continue
    const lanes = [...new Set(c.work.flatMap(laneNumbers))].filter((n) => keys.has(n))
    if (!lanes.length) continue
    if (!best || c.lastActivityAt > best.c.lastActivityAt) best = { c, lanes }
  }
  if (!best) return null
  const { c, lanes } = best
  const how = c.resumeSessionId
    ? `resume it with workspace.openClaudePane({ resumeSessionId: '${c.resumeSessionId}' })${c.state === 'idle' ? ' or brief it with workspace.agents.queueInput' : ''}`
    : 'brief it with workspace.agents.queueInput'
  return {
    paneId: c.paneId, name: c.name, state: c.state as 'asleep' | 'idle', lanes,
    ...(c.resumeSessionId ? { resumeSessionId: c.resumeSessionId } : {}),
    why: `${c.name} (${c.state}) already worked on lane ${lanes.join(', ')}: its context is warm. To use it, ${how}, and close this new pane if it is not needed.`,
  }
}
