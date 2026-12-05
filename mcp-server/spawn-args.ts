/**
 * 449 s2, item 4 (lanes trial, 20 Oct): openClaudePane read only the keys it knew, so `kind: 'codex'` (a natural guess)
 * was dropped without a word and a Claude pane was spawned in its place. Every argument is now accounted for before
 * anything is spawned: `kind` / `provider` naming a provider are read as `agent`; anything else the tool does not take
 * refuses the call, naming it.
 */

const PROVIDERS = ['claude', 'codex', 'antigravity'] as const
const ALIASES = ['kind', 'provider'] as const

export type SpawnArgs = { ok: true; args: Record<string, unknown> } | { ok: false; error: string; code: 'unknown-argument' | 'bad-argument' }

export function spawnArgs(args: Record<string, unknown>, accepted: readonly string[]): SpawnArgs {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) if (v !== undefined && !(ALIASES as readonly string[]).includes(k)) out[k] = v
  for (const alias of ALIASES) {
    const v = args[alias]
    if (v === undefined) continue
    const named = typeof v === 'string' ? v.trim().toLowerCase() : ''
    if (!(PROVIDERS as readonly string[]).includes(named)) return { ok: false, code: 'bad-argument', error: `${alias}: ${JSON.stringify(v).replace(/"/g, "'")} is not an agent: openClaudePane takes agent: 'claude', 'codex' or 'antigravity' (a shell is workspace.openShellPane). Nothing was spawned.` }
    if (out.agent !== undefined && out.agent !== named) return { ok: false, code: 'bad-argument', error: `${alias}: '${named}' disagrees with agent: ${JSON.stringify(out.agent).replace(/"/g, "'")}: pass one of them. Nothing was spawned.` }
    out.agent = named
  }
  const unknown = Object.keys(out).filter((k) => !accepted.includes(k)).sort()
  if (unknown.length) return { ok: false, code: 'unknown-argument', error: `openClaudePane does not take ${unknown.join(', ')}: nothing was spawned. It takes: ${[...accepted].sort().join(', ')}.` }
  return { ok: true, args: out }
}
