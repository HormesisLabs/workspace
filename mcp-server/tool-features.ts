/**
 * Which feature flag owns which MCP tools.
 *
 * A tool of a feature this build has switched off is not advertised (server.ts,
 * ListTools). Ownership is by FAMILY, a pattern on the tool's name, not a list of
 * names: the next `workspace.graph.*` or `…railway…` tool is hidden with its
 * family without anyone remembering to add it here.
 *
 * Every flag of src/shared/feature-flags.ts has an entry (the guard test fails
 * on a missing one), so adding a flag means deciding which tools it owns.
 * A flag with no tools of its own has an empty list.
 *
 * Pure data and functions: this process compiles separately from the app and
 * the guard test imports this file directly.
 */

export interface ToolFamily {
  /** Tool names of this feature. */
  match: RegExp[]
  /** Tools that match but stay advertised while the feature is off. */
  keep?: string[]
}

export const TOOL_FAMILIES_BY_FEATURE: Record<string, ToolFamily> = {
  // 544 owns a provider argument of shared tools; API/PTY creation enforces the flag.
  antigravity: { match: [] },
  // 579 owns no tool: it reads the PTY stream, and agents.list only gains fields when a pane reported.
  programStatus: { match: [] },
  // `workspace.tasks.escalate` survives the tasks flag, falling back to a toast,
  // because it is how an agent says it is blocked on the human. See /api/tasks/escalate.
  tasks: { match: [/^workspace\.tasks\./], keep: ['workspace.tasks.escalate'] },
  daily: { match: [/^workspace\.daily\./] },
  agentGraphs: { match: [/^workspace\.graph\./] },
  projectPulse: { match: [/^workspace\.threads\./] },
  // `fleet` is off in every build today, and the build with the operator's tools was offered
  // `workspace.layout.tileFleet` all along. So that tool goes with `founderTools`, the flag that
  // really tells the two builds apart, and `fleet` owns none. Move the family here when the
  // fleet feature graduates.
  fleet: { match: [] },
  // Settings → Railway, the lane-copy cleanup and Tile fleet are the operator's own tools.
  // G1 A2 (357): agents from project files (.hormesis/agents) are founder-only; the routes refuse runNow and template too.
  founderTools: { match: [/railway/i, /^workspace\.resources\.laneCopy$/, /fleet/i, /^workspace\.permaAgents\./] },
  // No tools of their own: licensing gates spawning, memoryUi only the human's
  // entry points (`workspace.memory` stays), the marks are pictures.
  licensing: { match: [] },
  memoryUi: { match: [] },
  officialProviderMarks: { match: [] },
  // On in every build. Give them a family here before one is ever turned off.
  // 451: the heavy slot is part of the host's health (on in every build).
  hostHealth: { match: [/^workspace\.heavy\./] },
  accounts: { match: [] },
  reports: { match: [] },
  monitors: { match: [] },
  // 529: the Workspace link (founder builds only). queueInput / lastMessage keep working; their `host` answers 404.
  workspaceLink: { match: [/^workspace\.link\./] },
  // 726f: the typed resume after a sign-in recovery is Health's own work in main; no tool of its own.
  loginAutoResume: { match: [] },
  // L1: the idle clock that reads only real work is main's own; no tool of its own.
  idleClockV2: { match: [] },
}

/**
 * RC F3 (Codex #6): the flags that are OFF in the public build's defaults (src/shared/feature-flags.ts as committed;
 * founder-build.mjs flips some at build time). When the app cannot say which flags are on (not up yet, an error, no
 * `features`), the server hides and refuses these, never "advertise everything". In a founder build that hides its
 * own tools only while the app is unreachable, when no tool works anyway. The guard
 * (mcp-public-tools.408.guard.test.ts) keeps this list equal to the public flags.
 */
export const PUBLIC_OFF_FEATURES: readonly string[] = [
  'fleet', 'antigravity', 'programStatus', 'licensing', 'founderTools', 'tasks', 'daily', 'agentGraphs', 'memoryUi',
  'officialProviderMarks', 'projectPulse', 'workspaceLink',
  // Q1 (357): L1's idle clock v2 is off in every build and owns no tool; listed so this copy stays the public flags.
  'idleClockV2',
]
export const PUBLIC_FEATURE_DEFAULTS: Record<string, boolean> = Object.fromEntries(PUBLIC_OFF_FEATURES.map((f) => [f, false]))

/**
 * RC F3 r2 (the agent's probe): the flags to act on, from whatever /api/features answered. Only a real boolean the app
 * sent counts; a flag it left out, or sent as anything else, keeps its public default. So an empty, partial or
 * malformed reply never switches a public-off family on.
 */
export function effectiveFeatures(reply: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = { ...PUBLIC_FEATURE_DEFAULTS }
  if (reply && typeof reply === 'object' && !Array.isArray(reply)) {
    for (const [name, value] of Object.entries(reply as Record<string, unknown>)) if (typeof value === 'boolean') out[name] = value
  }
  return out
}

/** The feature that owns `name`, or null for a tool no flag switches off. */
export function featureOfTool(name: string): string | null {
  for (const [feature, family] of Object.entries(TOOL_FAMILIES_BY_FEATURE)) {
    if (family.keep?.includes(name)) continue
    if (family.match.some((re) => re.test(name))) return feature
  }
  return null
}

/** The tools not to advertise, given the workspace's flags (only an explicit `false` hides). */
export function toolsOfDisabledFeatures(names: string[], features: Record<string, boolean> | undefined): Set<string> {
  const off = new Set<string>()
  for (const name of names) {
    const feature = featureOfTool(name)
    if (feature !== null && features?.[feature] === false) off.add(name)
  }
  return off
}
