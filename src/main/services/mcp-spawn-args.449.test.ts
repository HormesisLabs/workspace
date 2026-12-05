import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
// Dynamic import through a variable, as mcp-route.test.ts does: mcp-server/ is its own tsc project.
const modPath = '../../../mcp-server/spawn-args'
const { spawnArgs } = (await import(modPath)) as {
  spawnArgs: (args: Record<string, unknown>, accepted: readonly string[]) => { ok: true; args: Record<string, unknown> } | { ok: false; error: string; code: string }
}

/** 449 s2, item 4 (lanes trial, 20 Oct): openClaudePane read only the keys it knew, so `kind: 'codex'` was dropped
 *  without a word and a CLAUDE pane was spawned. Every argument is now accounted for before anything is spawned. */
const ACCEPTED = ['thread', 'lead', 'role', 'isolate', 'agent', 'projectId', 'cwd', 'title', 'account', 'asChief', 'chiefPaneId', 'group', 'resumeSessionId', 'autoCommand']

describe('449 s2: openClaudePane takes only what it knows', () => {
  it("`kind` / `provider` naming a provider are read as `agent` (the reported `kind: 'codex'`)", () => {
    expect(spawnArgs({ kind: 'codex', title: 'Reviewer' }, ACCEPTED)).toEqual({ ok: true, args: { agent: 'codex', title: 'Reviewer' } })
    expect(spawnArgs({ provider: ' Codex ' }, ACCEPTED)).toEqual({ ok: true, args: { agent: 'codex' } })
    expect(spawnArgs({ kind: 'claude', agent: 'claude' }, ACCEPTED)).toEqual({ ok: true, args: { agent: 'claude' } })
  })

  it('refused, nothing spawned: an alias that disagrees with `agent`, an alias that names no provider, any unknown key', () => {
    expect(spawnArgs({ kind: 'codex', agent: 'claude' }, ACCEPTED)).toEqual({ ok: false, code: 'bad-argument', error: "kind: 'codex' disagrees with agent: 'claude': pass one of them. Nothing was spawned." })
    expect(spawnArgs({ kind: 'shell' }, ACCEPTED)).toEqual({ ok: false, code: 'bad-argument', error: "kind: 'shell' is not an agent: openClaudePane takes agent: 'claude', 'codex' or 'antigravity' (a shell is workspace.openShellPane). Nothing was spawned." })
    const unknown = spawnArgs({ model: 'gpt-5', isolated: true, title: 'x' }, ACCEPTED)
    expect(unknown).toMatchObject({ ok: false, code: 'unknown-argument' })
    if (!unknown.ok) {
      expect(unknown.error).toMatch(/^openClaudePane does not take isolated, model: nothing was spawned\. It takes: /)
      expect(unknown.error).toContain('isolate')
    }
  })

  it('every accepted key passes unchanged; undefined values are ignored', () => {
    const all = Object.fromEntries(ACCEPTED.map((k) => [k, k === 'agent' ? 'codex' : 'v']))
    expect(spawnArgs({ ...all, extra: undefined }, ACCEPTED)).toEqual({ ok: true, args: all })
  })

  it('server.ts checks openClaudePane\'s arguments against its own schema before anything is spawned', () => {
    const server = readFileSync(resolve('mcp-server/server.ts'), 'utf8')
    const at = server.indexOf("case 'workspace.openClaudePane':")
    const body = server.slice(at, server.indexOf("api('/api/panes'", at))
    expect(body).toMatch(/spawnArgs\(/)
    expect(body).toMatch(/acceptedArgs\('workspace\.openClaudePane'/)
  })
})

it('544 preserves an Antigravity alias and initial prompt', () => {
  expect(spawnArgs({ provider: 'antigravity', initialPrompt: 'hi' }, ['agent', 'initialPrompt'])).toEqual({ ok:true, args:{agent:'antigravity', initialPrompt:'hi'} })
})
