import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { handbookDir, loadHandbook } from './agent-handbook'

/** 435 S7: the guidance that tells leads and workers how isolated work flows (isolate → branch delivery → a separate
 *  reviewer → lanes.merge by the integrator or lead, never the author; a checked-out base is the human's merge;
 *  cleanup is the human's and goes to the Trash). The real shipped files, as main loads them. */
const ROOT = resolve(__dirname, '../../..')
const files = loadHandbook(handbookDir(ROOT))
const skill = readFileSync(resolve(ROOT, 'resources/skill/SKILL.md'), 'utf8')
const mcp = readFileSync(resolve(ROOT, 'mcp-server/server.ts'), 'utf8')

describe('435 S7: isolated work is in the guidance', () => {
  it('the lead guide: spawn code workers isolated; a branch lane merges through lanes.merge, never by its author or reviewer', () => {
    const lead = files.roles.lead
    expect(lead).toContain('spawn the worker isolated (`isolate: true`')
    expect(lead).toContain('`workspace.lanes.merge({ id })`, never its author or reviewer')
    expect(lead).toContain('a checked-out base is left ready for the human')
    // 463: isolation alone no longer requires a second model; ordinary production code is T1.
    expect(lead).toContain('| T1 | Ordinary production code | ONE standing reviewer, Codex when available; light gate. |')
    expect(lead).toContain('a second model only at T2/T3')
    expect(lead).toContain('Standing reviewer plus one cross-model reviewer; light gate.')
    // r2 (Quill Z.): the branch flow only when isolation actually succeeded; the default only when it is on.
    expect(lead).toContain("or the project's default when on). Check the reply's `isolation`: only `tree` gets its own worktree and branch; `shared` works as usual.")
  })

  it('the worker guide: deliver the branch, never merge it; a shared worker delivers a patch', () => {
    expect(files.roles.worker).toContain('`workspace.lanes.deliver({ id, branch, report, docs })`')
    expect(files.roles.worker).toContain('never merge it yourself, never into the human\'s checkout')
    expect(files.roles.worker).toContain('If your brief says "shared: <reason>", you are in the shared checkout: deliver a patch as above.')
  })

  it('the checker guide: review the pinned commit, never merge it', () => {
    expect(files.roles.checker).toContain('A branch lane: review the pinned commit')
    expect(files.roles.checker).toContain('never merge it, whatever you are on the lane')
  })

  it('the bundled skill: the whole flow, and cleanup to the Trash by the human only', () => {
    expect(skill).toContain('*Isolated workers (branch lanes):*')
    expect(skill).toContain('`openClaudePane({ isolate: true })`')
    expect(skill).toContain('A SEPARATE reviewer')
    expect(skill).toContain('`workspace.lanes.merge({ id })` — never the\n  author or the reviewer')
    expect(skill).toContain('go to the Trash, never deleted')
    // r2: conditional on the reply's isolation, never an unconditional "never the human's checkout".
    expect(skill).toContain("Check the reply's `isolation` first: only `mode: 'tree'` is its\n  own worktree and branch, and only then does this flow apply.")
    expect(skill).toContain('works in the shared checkout and delivers a patch as above')
    expect(skill).not.toContain('its own worktree and branch, never the human\'s checkout')
  })

  it('openClaudePane\'s isolate description says what isolated work is for and how it ends', () => {
    const at = mcp.indexOf('isolate: {')
    expect(at).toBeGreaterThan(0)
    const desc = mcp.slice(at, mcp.indexOf('},', at))
    expect(desc).toContain('Use it for code work in a git project')
    expect(desc).toContain('workspace.lanes.deliver({ id, branch, report, docs })')
    expect(desc).toContain('a separate reviewer (never the author)')
    expect(desc).toContain('workspace.lanes.merge({ id })')
  })
})
