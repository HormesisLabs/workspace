import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

// Guard: one agent-to-agent rule, word for word, wherever an agent reads it —
// the handbook, the always-on MCP instructions, the bundled skill and the MCP
// tool prose (queueInput, agents.list). An agent that reads two of them must
// never be told two different things (verifier finding, handbook r2/r3).
const instructionsPath = '../../../mcp-server/instructions'
const { SERVER_INSTRUCTIONS }: { SERVER_INSTRUCTIONS: string } = await import(instructionsPath)

const ROOT = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
/** Source text as an agent reads it: JS string escapes undone, whitespace collapsed. */
const flat = (text: string) => text.replace(/\\(['"])/g, '$1').replace(/\s+/g, ' ')

const CHANNEL_RULE = [
  'A lead may queueInput the agents it spawned or delegated to (the first brief, follow-ups, verdict relays).',
  "Do not type into an established agent you do not own (your lead, a sibling, another lead's worker) unless the user explicitly directs it for that pane.",
] as const

const server = read('mcp-server/server.ts')
function toolDescription(name: string): string {
  const start = server.indexOf(`name: '${name}'`)
  expect(start, name).toBeGreaterThan(-1)
  return server.slice(start, server.indexOf('inputSchema', start))
}

const handbookFiles = ['everyone', 'lead', 'worker', 'checker', 'monitor'].map((r) => `resources/agent-handbook/${r}.md`)

describe('agent channels guard: the same rule everywhere', () => {
  it.each([
    ['handbook (everyone.md)', () => read('resources/agent-handbook/everyone.md')],
    ['MCP server instructions', () => SERVER_INSTRUCTIONS],
    ['skill: Channels', () => { const s = read('resources/skill/SKILL.md'); return s.slice(s.indexOf('**7. Channels.**'), s.indexOf('*Report back:*')) }],
    ['skill: queueInput reference', () => { const s = read('resources/skill/SKILL.md'); const i = s.indexOf('- **`workspace.agents.queueInput('); return s.slice(i, s.indexOf('\n', i)) }],
    ['tool prose: workspace.agents.queueInput', () => toolDescription('workspace.agents.queueInput')],
    ['tool prose: workspace.agents.list', () => toolDescription('workspace.agents.list')],
  ])('%s states the rule word for word', (_where, text) => {
    const t = flat(text())
    for (const sentence of CHANNEL_RULE) expect(t).toContain(sentence)
  })

  it.each([
    ...handbookFiles.map((f): [string, () => string] => [f, () => read(f)]),
    ['MCP server instructions', () => SERVER_INSTRUCTIONS],
    ['resources/skill/SKILL.md', () => read('resources/skill/SKILL.md')],
    ['mcp-server/server.ts', () => server],
  ])('%s never forbids typing into established agents without the ownership qualifier', (_where, text) => {
    const t = flat(text())
    const unqualified = [...t.matchAll(/\b(?:type|typing|queue|queueing)\s+(?:in)?to\s+(?:an?\s+|their\s+)?established\s+(?:agent|pane)s?\b(?!\s+(?:you|they)\s+do(?:\s+not|n't)\s+own)/gi)]
      .map((m) => t.slice(Math.max(0, m.index! - 60), m.index! + m[0].length + 40))
    const replies = [...t.matchAll(/\breplies to established agents\b(?!\s+you do not own)/gi)].map((m) => t.slice(m.index!, m.index! + 80))
    expect([...unqualified, ...replies]).toEqual([])
  })
})
