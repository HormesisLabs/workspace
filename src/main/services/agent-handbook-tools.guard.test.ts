import { readFileSync } from 'fs'
import { resolve } from 'path'
import { beforeAll, describe, expect, it } from 'vitest'
import { HANDBOOK_ROLES, firstBriefBlock, type SpawnRole } from '../../shared/agent-handbook'
import { CLAUDE_HW_SPAWN_PROMPT } from '../../shared/claude'
import { handbookDir, loadHandbook } from './agent-handbook'
import { autoLaneLine } from './lanes/auto-lane-line'
import { allFeaturesOn, offeredBy, publicFeatures, type OfferedTool } from './mcp-tool-list.testutil'

// N5 (359) guard: every tool the agents' instructions name is a tool the MCP server really offers, every argument a
// call example names is in that tool's schema, a call example that names arguments names every required one, and a
// tool a public build does not offer is named only beside "when your build lists it". Read on what the bundled
// server answers over MCP (mcp-tool-list.testutil), never on the tool array's source text.
// Surfaces: the handbook (what workspace.guide returns and first briefs carry), the server instructions, the spawn
// system prompt, the automatic-lane line typed into an isolated worker, the source of the other typed lines, and the
// bundled skill.

const instructionsPath = '../../../mcp-server/instructions'
const { SERVER_INSTRUCTIONS }: { SERVER_INSTRUCTIONS: string } = await import(instructionsPath)
const ROOT = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
const files = loadHandbook(handbookDir(ROOT))

interface Schema { properties?: Record<string, unknown>; required?: string[] }
interface Tools { all: Map<string, Schema>; publicNames: Set<string> }
type Strictness = 'full' | 'names'
interface Surface { name: string; text: string; strict: Strictness; unit: 'line' | 'whole' }

/** Lines that say the tool is not in every build. */
const QUALIFIED = /\byour build (lists|offers)\b/i

const handbookSurfaces = (): Surface[] => [
  ...HANDBOOK_ROLES.map((r): Surface => ({ name: `resources/agent-handbook/${r}.md`, text: files.roles[r], strict: 'full', unit: 'line' })),
  { name: 'resources/agent-handbook/README.md', text: files.index, strict: 'full', unit: 'line' },
]

const surfaces = (): Surface[] => [
  ...handbookSurfaces(),
  { name: 'MCP server instructions', text: SERVER_INSTRUCTIONS, strict: 'full', unit: 'line' },
  { name: 'spawn system prompt', text: CLAUDE_HW_SPAWN_PROMPT, strict: 'full', unit: 'whole' },
  { name: 'first-brief role block', text: (['lead', 'worker', 'checker', 'monitor', 'secretary'] as SpawnRole[]).map((r) => firstBriefBlock(files, r)).join('\n'), strict: 'full', unit: 'line' },
  { name: 'automatic-lane line', text: autoLaneLine('auto/x-1a2b3c4d', 'hw/x-1a2b3c4d'), strict: 'full', unit: 'whole' },
  // The other typed lines are built in these files: names and argument names are checked on their source.
  ...['src/main/services/brief-cover.ts', 'src/main/services/worker-trees/plan.ts', 'src/main/services/lanes/events.ts', 'src/shared/task-id.ts']
    .map((p): Surface => ({ name: p, text: read(p), strict: 'names', unit: 'whole' })),
  { name: 'resources/skill/SKILL.md', text: read('resources/skill/SKILL.md'), strict: 'names', unit: 'whole' },
]

/** Top-level keys of an object literal's body: `id, branch: 'x', file|data, role?` → [['id'], ['branch'], ['file', 'data'], ['role']]. */
function topLevelKeys(body: string): string[][] {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let cur = ''
  for (const ch of body) {
    if (quote) { if (ch === quote) quote = ''; cur += ch; continue }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; cur += ch; continue }
    if ('{[('.includes(ch)) depth++
    if ('}])'.includes(ch)) depth--
    if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
  }
  parts.push(cur)
  return parts.flatMap((p) => {
    const m = /^\s*([A-Za-z_]\w*(?:\|[A-Za-z_]\w*)*)\??\s*(?::|$)/.exec(p)
    return m ? [m[1].split('|')] : []
  })
}

/** The `{ … }` right after `(` at `from`, or null. */
function callBody(text: string, from: number): string | null {
  const m = /^\(\s*\{/.exec(text.slice(from))
  if (!m) return null
  let depth = 0
  for (let i = from + m[0].length - 1; i < text.length; i++) {
    if (text[i] === '{') depth++
    if (text[i] === '}' && --depth === 0) return text.slice(from + m[0].length, i)
  }
  return null
}

/** Every problem with the tools a text names. */
export function toolProblems(surface: Surface, tools: Tools): string[] {
  const names = [...tools.all.keys()]
  const namespaces = [...new Set(names.filter((n) => n.split('.').length >= 3).map((n) => n.split('.')[1]))]
  const isFamily = (n: string) => names.some((t) => t.startsWith(`${n}.`))
  const units = surface.unit === 'line' ? surface.text.split('\n') : [surface.text]
  const out: string[] = []
  const full = new RegExp(String.raw`(?<![\w./-])workspace\.[A-Za-z]+(?:\.[A-Za-z]+)*`, 'g')
  const short = new RegExp(String.raw`(?<![\w./-])(?:${namespaces.join('|')})\.[a-z][A-Za-z]*\b`, 'g')
  for (const unit of units) {
    const hits = [...unit.matchAll(full)].map((m) => ({ name: m[0], at: m.index! + m[0].length }))
    if (surface.strict === 'full') {
      for (const m of unit.matchAll(short)) hits.push({ name: `workspace.${m[0]}`, at: m.index! + m[0].length })
    }
    for (const { name, at } of hits) {
      const schema = tools.all.get(name)
      if (!schema) {
        if (!isFamily(name)) out.push(`${surface.name}: names ${name}, which the MCP server does not offer`)
        else if (surface.strict === 'full' && !names.some((t) => t.startsWith(`${name}.`) && tools.publicNames.has(t)) && !QUALIFIED.test(unit)) {
          out.push(`${surface.name}: names ${name}.*, which a public build does not offer, without "when your build lists it"`)
        }
        continue
      }
      if (surface.strict === 'full' && !tools.publicNames.has(name) && !QUALIFIED.test(unit)) {
        out.push(`${surface.name}: names ${name}, which a public build does not offer, without "when your build lists it"`)
      }
      const body = callBody(unit, at)
      if (body === null) continue
      const keys = topLevelKeys(body)
      const props = Object.keys(schema.properties ?? {})
      for (const alts of keys) for (const k of alts) if (!props.includes(k)) out.push(`${surface.name}: ${name}({ ${k} }) is not an argument of ${name}`)
      if (surface.strict === 'full' && keys.length) {
        for (const req of schema.required ?? []) if (!keys.some((alts) => alts.includes(req))) out.push(`${surface.name}: ${name}({ ${keys.map((a) => a.join('|')).join(', ')} }) leaves out its required \`${req}\``)
      }
    }
  }
  return [...new Set(out)]
}

// N5 r1 (review FAIL): an escalate is the channel for asks, but not a guarantee. The project's attention rules can put
// it on the board, in a digest or on mute, a worker's goes to its owner first, and one without a real ask is
// suppressed; the result's `surfaced` says which (api-server.ts /api/tasks/escalate, escalate-learned.489.test.ts).
describe('asks go to tasks.escalate, and its `surfaced` is read, never assumed (N5 r1)', () => {
  const escalateTexts = (): Array<[string, string]> => [
    ['resources/agent-handbook/everyone.md', files.roles.everyone],
    ['MCP server instructions', SERVER_INSTRUCTIONS],
    ['toast tool description', (() => { const s = read('mcp-server/server.ts'); const i = s.indexOf("name: 'workspace.toast'"); return s.slice(i, s.indexOf('inputSchema', i)) })()],
    ['resources/skill/SKILL.md', read('resources/skill/SKILL.md')],
  ]
  it.each(escalateTexts())('%s: no promise that an escalate reaches the human; says to check `surfaced`', (_name, text) => {
    const flat = text.replace(/\s+/g, ' ')
    expect(flat).toContain('tasks.escalate')
    expect(flat).not.toMatch(/sure to reach|always reaches|guaranteed to reach|the one channel that reaches/i)
    expect(flat).toMatch(/`?surfaced`?/)
  })
})

describe('agent instructions name only tools the server offers (N5)', () => {
  let tools: Tools
  beforeAll(async () => {
    const [all, pub] = await Promise.all([offeredBy(allFeaturesOn()), offeredBy(publicFeatures())])
    tools = {
      all: new Map(all.tools.map((t: OfferedTool) => [t.name, (t.inputSchema ?? {}) as Schema])),
      publicNames: new Set(pub.tools.map((t) => t.name)),
    }
  }, 120_000)

  it('reads the real tool lists and every surface (an empty one would pass vacuously)', () => {
    expect(tools.all.size).toBeGreaterThan(150)
    expect(tools.publicNames.size).toBeGreaterThan(100)
    expect(tools.publicNames.size).toBeLessThan(tools.all.size)
    for (const s of surfaces()) expect(s.text.length, s.name).toBeGreaterThan(200)
  })

  it('catches what it is for (a rule that matches nothing would pass vacuously)', () => {
    const at = (text: string): Surface => ({ name: 'probe', text, strict: 'full', unit: 'line' })
    expect(toolProblems(at('Call `workspace.agents.teleport` now.'), tools)).toEqual(['probe: names workspace.agents.teleport, which the MCP server does not offer'])
    expect(toolProblems(at('Then `lanes.teleport`.'), tools)).toEqual(['probe: names workspace.lanes.teleport, which the MCP server does not offer'])
    expect(toolProblems(at("`workspace.lanes.deliver({ id, branch, report })`"), tools)).toEqual(['probe: workspace.lanes.deliver({ id, branch, report }) leaves out its required `docs`'])
    expect(toolProblems(at('`workspace.lanes.review({ id, verdict, reviewPath, mood })`'), tools)).toEqual(['probe: workspace.lanes.review({ mood }) is not an argument of workspace.lanes.review'])
    expect(toolProblems(at('Copies: `workspace.resources.laneCopy`.'), tools)).toEqual(['probe: names workspace.resources.laneCopy, which a public build does not offer, without "when your build lists it"'])
    expect(toolProblems(at('Graphs: `workspace.graph.*`.'), tools)).toEqual(['probe: names workspace.graph.*, which a public build does not offer, without "when your build lists it"'])
    expect(toolProblems(at('Where your build lists it, `workspace.resources.laneCopy`; `workspace.graph.*` when your build lists them.'), tools)).toEqual([])
    expect(toolProblems(at('`workspace.lanes.deliver({ id, branch, report, docs })`, `workspace.guide({ role?, section? })`, `workspace.surfaces.publish({viewer, title, file|data, key})`'), tools)).toEqual([])
    // A file name is not a tool: `home-layout.css`, `docs/agents.md`.
    expect(toolProblems(at('see home-layout.css and docs/agents.md'), tools)).toEqual([])
  })

  it.each(surfaces().map((s) => [s.name, s] as const))('%s: every tool it names is offered, with real arguments', (_name, surface) => {
    expect(toolProblems(surface, tools)).toEqual([])
  })
})
