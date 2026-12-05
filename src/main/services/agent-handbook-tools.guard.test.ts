import { existsSync, readFileSync, readdirSync } from 'fs'
import { resolve } from 'path'
import { beforeAll, describe, expect, it } from 'vitest'
import { HANDBOOK_ROLES, firstBriefBlock, type SpawnRole } from '../../shared/agent-handbook'
import { CLAUDE_HW_SPAWN_PROMPT } from '../../shared/claude'
import { handbookDir, loadHandbook } from './agent-handbook'
import { autoLaneLine } from './lanes/auto-lane-line'
import { allFeaturesOn, offeredBy, publicFeatures, type Offered, type OfferedTool } from './mcp-tool-list.testutil'

// N5 (359) guard: every tool the agents' instructions name is a tool the MCP server really offers, every argument a
// call example names is in that tool's schema, a call example that names arguments names every required one, and a
// tool a public build does not offer is named only beside "when your build lists it". Read on what the bundled
// server answers over MCP (mcp-tool-list.testutil), never on the tool array's source text.
// Surfaces: the handbook (what workspace.guide returns and first briefs carry), the server instructions, the spawn
// system prompt, the automatic-lane line typed into an isolated worker, the source of the other typed lines, the
// bundled skill, and every tool description the public server sends.
// N5b (RC public 1.0.6 FAIL): what a PUBLIC user's agent receives (the skill Connect installs, claude-skill-sync.ts, and
// the public server's tool descriptions) is held to the public tool set whatever its argument strictness, and the
// qualifier must sit at the spot that names the tool: the same paragraph or list item (or a heading it sits under) in
// the skill, the same sentence in a description. A qualifier elsewhere in the long skill excuses nothing.

// mcp-server/ is outside the app's tsconfig projects: load it at run time, as mcp-public-tools.408.guard does.
const featuresPath = '../../../mcp-server/tool-features'
const { toolsOfDisabledFeatures }: { toolsOfDisabledFeatures: (names: string[], features: Record<string, boolean> | undefined) => Set<string> } = await import(featuresPath)
const instructionsPath = '../../../mcp-server/instructions'
const { SERVER_INSTRUCTIONS }: { SERVER_INSTRUCTIONS: string } = await import(instructionsPath)
const ROOT = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
const files = loadHandbook(handbookDir(ROOT))

interface Schema { properties?: Record<string, unknown>; required?: string[] }
interface Tools { all: Map<string, Schema>; publicNames: Set<string> }
type Strictness = 'full' | 'names'
/** Where a qualifier must be to excuse a hidden tool: the same line, the whole text, the same markdown block (or a
 * heading above it), or the same sentence. */
type Unit = 'line' | 'whole' | 'markdown' | 'sentence'
interface Surface { name: string; text: string; strict: Strictness; unit: Unit; publicUser?: boolean }

/** Lines that say the tool is not in every build. */
const QUALIFIED = /\byour build (lists|offers)\b/i

const handbookSurfaces = (): Surface[] => [
  ...HANDBOOK_ROLES.map((r): Surface => ({ name: `resources/agent-handbook/${r}.md`, text: files.roles[r], strict: 'full', unit: 'line' })),
  { name: 'resources/agent-handbook/README.md', text: files.index, strict: 'full', unit: 'line' },
]

const surfaces = (): Surface[] => [
  ...handbookSurfaces(),
  { name: 'MCP server instructions', text: SERVER_INSTRUCTIONS, strict: 'full', unit: 'sentence' },
  { name: 'spawn system prompt', text: CLAUDE_HW_SPAWN_PROMPT, strict: 'full', unit: 'whole' },
  { name: 'first-brief role block', text: (['lead', 'worker', 'checker', 'monitor', 'secretary'] as SpawnRole[]).map((r) => firstBriefBlock(files, r)).join('\n'), strict: 'full', unit: 'line' },
  { name: 'automatic-lane line', text: autoLaneLine('auto/x-1a2b3c4d', 'hw/x-1a2b3c4d'), strict: 'full', unit: 'whole' },
  // The other typed lines are built in these files: names and argument names are checked on their source.
  ...['src/main/services/brief-cover.ts', 'src/main/services/worker-trees/plan.ts', 'src/main/services/lanes/events.ts', 'src/shared/task-id.ts']
    .map((p): Surface => ({ name: p, text: read(p), strict: 'names', unit: 'whole' })),
  // A public user's agent gets these bytes on Connect (claude-skill-sync.ts): argument lists stay loose (examples name
  // a few arguments), but every hidden tool needs its qualifier at that spot.
  { name: 'resources/skill/SKILL.md', text: read('resources/skill/SKILL.md'), strict: 'names', unit: 'markdown', publicUser: true },
]

/** Every `description` string in a tool's input schema, nested ones included. */
function descriptionsOf(schema: unknown): string[] {
  if (!schema || typeof schema !== 'object') return []
  return Object.entries(schema as Record<string, unknown>).flatMap(([k, v]) => (k === 'description' && typeof v === 'string' ? [v] : descriptionsOf(v)))
}

/** One spot of a text and the headings it sits under (markdown only). */
interface Spot { text: string; scope: string }

/** Markdown blocks: a paragraph, a list item with its continuation lines, a heading, or one line of a code fence. */
function markdownSpots(text: string): Spot[] {
  const out: Spot[] = []
  const headings: Array<{ level: number; text: string }> = []
  let block: string[] = []
  let fenced = false
  const scope = () => headings.map((h) => h.text).join('\n')
  const flush = () => { if (block.length) out.push({ text: block.join('\n'), scope: scope() }); block = [] }
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { flush(); fenced = !fenced; continue }
    if (fenced) { out.push({ text: line, scope: scope() }); continue }
    const h = /^(#{1,6})\s/.exec(line)
    if (h) {
      flush()
      while (headings.length && headings[headings.length - 1]!.level >= h[1]!.length) headings.pop()
      headings.push({ level: h[1]!.length, text: line })
      out.push({ text: line, scope: scope() })
      continue
    }
    if (!line.trim()) { flush(); continue }
    if (/^\s*(?:[-*]|\d+\.)\s/.test(line)) flush()
    block.push(line)
  }
  flush()
  return out
}

function spotsOf(surface: Surface): Spot[] {
  if (surface.unit === 'whole') return [{ text: surface.text, scope: '' }]
  if (surface.unit === 'markdown') return markdownSpots(surface.text)
  if (surface.unit === 'line') return surface.text.split('\n').map((text) => ({ text, scope: '' }))
  // Sentences, per paragraph; a paragraph that opens with a CAPS label sentence ("GRAPHS (only when your build lists
  // the `workspace.graph.*` tools).") scopes the sentences under it, as a heading does.
  return surface.text.split(/\n\s*\n/).flatMap((para) => {
    const sentences = para.split(/\n|(?<!\be\.g\.)(?<!\bi\.e\.)(?<=[.!?])\s+(?=[A-Z`(*'"])/).filter((t) => t.trim())
    const label = sentences[0] && /^\s*[A-Z]{3,}[A-Z ]*\b/.test(sentences[0]) ? sentences[0] : ''
    return sentences.map((text) => ({ text, scope: label }))
  })
}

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

// T-ED59J9 (Codex r1 item 2, Ravi): a qualifier covers only what it names. "when your build lists `workspace.graph.*`"
// (or "the graph tools") covers that family, "lists `workspace.tasks.list`" that tool, and "lists it/them" the tools
// named in its own sentence (or heading line). A heading that qualifies Railway does not excuse a graph call under it,
// and a qualifier in the next sentence about another tool excuses nothing.
const SENTENCE_BREAK = /(?<!\be\.g\.)(?<!\bi\.e\.)(?<=[.!?])\s+(?=[A-Z`(*'"])/g
function sentenceAt(text: string, at: number): string {
  const flat = text.replace(/\n/g, ' ')
  let start = 0
  for (const m of flat.matchAll(SENTENCE_BREAK)) {
    if (m.index! >= at) return flat.slice(start, m.index!)
    start = m.index! + m[0].length
  }
  return flat.slice(start)
}
/** Does a qualifier in `sentence` cover `name` (a tool, or a family like `workspace.tasks`)? */
function qualifierCovers(sentence: string, name: string, namedHere: boolean): boolean {
  for (const q of sentence.matchAll(/\byour build (?:lists|offers)\b([^;:),]{0,140})/gi)) {
    const obj = q[1]!
    if (/^\s*(?:it|them)\b/i.test(obj)) { if (namedHere) return true; continue }
    const family = name.split('.').slice(0, 2).join('.')
    for (const t of obj.matchAll(/`?(?:workspace\.)?([a-z][A-Za-z]*)\.(\*|[a-z][A-Za-z]*)`?|`\.([a-z][A-Za-z]*)`|\bthe ([a-z][A-Za-z]*) tools?\b/g)) {
      if (t[4]) { const fam = `workspace.${t[4] === 'graph' || t[4] === 'graphs' ? 'graph' : t[4]}`; if (fam === family || fam === name) return true; continue }
      if (t[3]) { if (name.endsWith(`.${t[3]}`)) return true; continue }
      const tokFamily = `workspace.${t[1]}`
      if (t[2] === '*') { if (tokFamily === family || tokFamily === name) return true; continue }
      const tok = `${tokFamily}.${t[2]}`
      if (tok === name || (name === tokFamily)) return true
    }
  }
  return false
}

/** Every problem with the tools a text names. */
export function toolProblems(surface: Surface, tools: Tools): string[] {
  const names = [...tools.all.keys()]
  const namespaces = [...new Set(names.filter((n) => n.split('.').length >= 3).map((n) => n.split('.')[1]))]
  const isFamily = (n: string) => names.some((t) => t.startsWith(`${n}.`))
  const bySegment = new Map<string, string[]>()
  for (const n of names) { const seg = n.split('.').pop()!; bySegment.set(seg, [...(bySegment.get(seg) ?? []), n]) }
  const checkPublic = surface.strict === 'full' || surface.publicUser === true
  const out: string[] = []
  const full = new RegExp(String.raw`(?<![\w./-])workspace\.[A-Za-z]+(?:\.[A-Za-z]+)*`, 'g')
  const short = new RegExp(String.raw`(?<![\w./-])(?:${namespaces.join('|')})\.[a-z][A-Za-z]*\b`, 'g')
  for (const spot of spotsOf(surface)) {
    const unit = spot.text
    const scopeLines = spot.scope.split('\n').filter((l) => l.trim())
    const isQualified = (name: string, at: number): boolean => {
      const here = sentenceAt(unit, Math.max(0, at - 1))
      if (QUALIFIED.test(here) && qualifierCovers(here, name, true)) return true
      return scopeLines.some((h) => QUALIFIED.test(h) && qualifierCovers(h, name, h.includes(name) || h.includes(`${name.split('.').slice(1).join('.')}`)))
    }
    const hits = [...unit.matchAll(full)].map((m) => ({ name: m[0], at: m.index! + m[0].length }))
    if (checkPublic) {
      for (const m of unit.matchAll(short)) hits.push({ name: `workspace.${m[0]}`, at: m.index! + m[0].length })
      // N5c (RC delta FAIL): short and method spellings count too. `.railwaySet` after a listed name takes that
      // name's namespace ("workspace.secrets.exec, .writeEnv, .railwaySet"); a bare `railwaySet(` / `templates({` is
      // the one tool with that last segment, or, when several share it, the one in the namespace named just before.
      // N5d (RC delta 2 FAIL): so is a dotted `.railwaySet(` alone in its sentence, when exactly one tool owns it.
      const named = (before: number) => [...hits].filter((h) => h.at <= before).sort((a, b) => b.at - a.at)[0]?.name.split('.')[1]
      const resolve = (seg: string, before: number, bareOk: boolean): string | undefined => {
        const ns = named(before)
        if (ns && tools.all.has(`workspace.${ns}.${seg}`)) return `workspace.${ns}.${seg}`
        const owners = bySegment.get(seg) ?? []
        return bareOk && owners.length === 1 ? owners[0] : undefined
      }
      const extra: typeof hits = []
      for (const m of unit.matchAll(/(?<![\w./$-])\.([a-z][A-Za-z]*)\b(?!\.\w)/g)) {
        const name = resolve(m[1]!, m.index!, true)
        if (name) extra.push({ name, at: m.index! + m[0].length })
      }
      for (const m of unit.matchAll(/(?<![\w./$-])([a-z][A-Za-z]*)(?=\()/g)) {
        const name = resolve(m[1]!, m.index!, true)
        if (name) extra.push({ name, at: m.index! + m[0].length })
      }
      hits.push(...extra)
    }
    for (const { name, at } of hits) {
      const schema = tools.all.get(name)
      if (!schema) {
        if (!isFamily(name)) out.push(`${surface.name}: names ${name}, which the MCP server does not offer`)
        // A wildcard family with any member a public build hides needs its qualifier (`workspace.tasks.*` hides the
        // board even though `tasks.escalate` stays); the exact public member, named on its own, needs none.
        else if (checkPublic && names.some((t) => t.startsWith(`${name}.`) && !tools.publicNames.has(t)) && !isQualified(name, at)) {
          const some = names.some((t) => t.startsWith(`${name}.`) && tools.publicNames.has(t))
          out.push(`${surface.name}: names ${name}.*, which a public build does not ${some ? 'fully ' : ''}offer, without "when your build lists it"`)
        }
        continue
      }
      if (checkPublic && !tools.publicNames.has(name) && !isQualified(name, at)) {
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

// N5d (RC delta 2 FAIL): a public build drops a lane's gate command at create and never runs a stored one
// (lanes/routes.ts dropGate, lanes/host.ts gateCommand; gate-public.g1.test.ts). A promise that the lane's shell gate
// runs is a behaviour, not a tool name: it needs "where your build runs lane gate commands" at that spot.
// N5e (RC delta 3 FAIL): a lane with no gate is not gated (lanes/machine.ts:209): delivery checks the SHA only
// (lanes/service.ts:729), so "checks the patch applies", "a delivery that does not apply … is a rebase" and "no green
// gate result" refusals are lane-gate promises too.
// Each needs its own qualifier: an apply check happens only on a lane WITH a gate, in a build that runs one.
const LANE_PROMISES: Array<{ what: string; promise: RegExp; qualified: RegExp[] }> = [
  { what: 'a lane gate run', promise: /\bruns? (?:the|its|the lane's) gate\b|\b(?:plus|and) the gate result\b|do not re-run the gate|`gate` is a shell command|Shell command run on a clone/i,
    qualified: [/where your build runs lane gate commands/i] },
  { what: 'a patch apply check', promise: /\bchecks? (?:that )?the patch applies\b|\bapplies the patch on a clone\b|\b(?:delivery|patch) that does not apply\b/i,
    qualified: [/\bwith a gate\b/i, /where your build runs lane gate commands/i] },
  { what: 'a gate-pending refusal', promise: /\bno green (?:gate )?result\b/i, qualified: [/\bgated delivery\b|\bwith a gate\b/i] },
]
function gatePromises(surface: Surface): string[] {
  return spotsOf(surface).flatMap((s) => LANE_PROMISES
    .filter((b) => b.promise.test(s.text) && !b.qualified.every((q) => q.test(s.text) || q.test(s.scope)))
    .map((b) => `${surface.name}: promises ${b.what} without its qualifier: ${s.text.trim().slice(0, 100)}`))
}
const publicDocs = (): Surface[] => [
  { name: 'resources/skill/SKILL.md', text: read('resources/skill/SKILL.md'), strict: 'names', unit: 'markdown', publicUser: true },
  ...HANDBOOK_ROLES.map((r): Surface => ({ name: `resources/agent-handbook/${r}.md`, text: files.roles[r], strict: 'names', unit: 'line', publicUser: true })),
  // N5e: every Markdown page of the public overlay, found by walking it (a fixed list missed four of seven).
  ...['README.public.md', ...markdownUnder('scripts/public-overlay')]
    .filter((p) => existsSync(resolve(ROOT, p))).map((p): Surface => ({ name: p, text: read(p), strict: 'names', unit: 'markdown', publicUser: true })),
]
function markdownUnder(dir: string): string[] {
  if (!existsSync(resolve(ROOT, dir))) return []
  return readdirSync(resolve(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? markdownUnder(rel) : e.name.endsWith('.md') ? [rel] : []
  }).sort()
}

describe('agent instructions name only tools the server offers (N5)', () => {
  let tools: Tools
  let pub: Offered
  beforeAll(async () => {
    const [all, offeredPublic] = await Promise.all([offeredBy(allFeaturesOn()), offeredBy(publicFeatures())])
    pub = offeredPublic
    tools = {
      all: new Map(all.tools.map((t: OfferedTool) => [t.name, (t.inputSchema ?? {}) as Schema])),
      publicNames: new Set(pub.tools.map((t) => t.name)),
    }
  }, 120_000)

  it('reads the real tool lists and every surface (an empty one would pass vacuously)', () => {
    expect(tools.all.size).toBeGreaterThan(150)
    expect(tools.publicNames.size).toBeGreaterThan(100)
    expect(tools.publicNames.size).toBeLessThan(tools.all.size)
    // The public set the guard checks against is the server's own filter (mcp-server/tool-features.ts), as served.
    const hidden = toolsOfDisabledFeatures([...tools.all.keys()], publicFeatures())
    expect([...tools.publicNames].sort()).toEqual([...tools.all.keys()].filter((n) => !hidden.has(n)).sort())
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
    // N5b: the skill's own line, which the RC review failed, held to the public set at its spot (RED on 02d7bc523).
    const skill = (text: string): Surface => ({ name: 'skill', text, strict: 'names', unit: 'markdown', publicUser: true })
    const codexLine = '- *Every review/lane/rig copy must be managed:* use `workspace.resources.laneCopy`\n  (APFS clone), or immediately register your own copy with `resources.registerScratch`.'
    expect(toolProblems(skill(codexLine), tools)).toEqual(['skill: names workspace.resources.laneCopy, which a public build does not offer, without "when your build lists it"'])
    // …a qualifier in another paragraph or list item does not excuse it; one in the same item, or a heading above, does.
    expect(toolProblems(skill(`Use laneCopy only when your build lists it.\n\n${codexLine}`), tools)).toHaveLength(1)
    expect(toolProblems(skill(`- Copies: when your build lists it.\n${codexLine}`), tools)).toHaveLength(1)
    // T-ED59J9: a qualifier binds to what it names: "it" in a later sentence, or a heading naming no tool, covers nothing.
    expect(toolProblems(skill(`${codexLine}\n  Only where your build lists it.`), tools)).toHaveLength(1)
    expect(toolProblems(skill(`${codexLine.replace('`workspace.resources.laneCopy`', '`workspace.resources.laneCopy` (where your build lists it)')}`), tools)).toEqual([])
    expect(toolProblems(skill(`## Copies (when your build lists them)\n\n${codexLine}`), tools)).toHaveLength(1)
    expect(toolProblems(skill(`## Copies (when your build lists \`workspace.resources.laneCopy\`)\n\n${codexLine}`), tools)).toEqual([])
    expect(toolProblems(skill(`## Copies (when your build lists them)\n\n## Next\n\n${codexLine}`), tools)).toHaveLength(1)
    expect(toolProblems(skill('```\nworkspace.graph.status({ runId })\n```'), tools)).toEqual(['skill: names workspace.graph.status, which a public build does not offer, without "when your build lists it"'])
    // A description: the qualifier must be in the same sentence.
    const desc = (text: string): Surface => ({ name: 'desc', text, strict: 'names', unit: 'sentence', publicUser: true })
    expect(toolProblems(desc('Pass `account` to workspace.graph.run. This works when your build lists it.'), tools)).toHaveLength(1)
    expect(toolProblems(desc('Pass `account` (e.g. to workspace.graph.run, when your build lists it). Then wait.'), tools)).toEqual([])
    expect(toolProblems(desc('GRAPHS (only when your build lists the `workspace.graph.*` tools). Build one with `workspace.graph.create`.\n\nCOORDINATING. Then follow it with `workspace.graph.status`.'), tools)).toEqual(['desc: names workspace.graph.status, which a public build does not offer, without "when your build lists it"'])
    // N5c: the exact shipped spellings the RC delta review quoted (SKILL.md:718, server.ts:616), RED on 42a8bb644.
    const railway = ['skill: names workspace.secrets.railwaySet, which a public build does not offer, without "when your build lists it"']
    expect(toolProblems(skill('- Then use it by NAME only: **`workspace.secrets.exec({ name | names, command })`** (env of one command; `$NAME` inside it; output redacted to `[secret:NAME]`), **`writeEnv({ name })`** (a git-ignored `.env`), **`railwaySet({ name })`** (stdin). **`list`** shows names and use, never values; **`rotate`** / **`revoke`** by name.'), tools)).toEqual(railway)
    expect(toolProblems(desc('You get a message when it is set, and from then on you use it by NAME only (workspace.secrets.exec, .writeEnv, .railwaySet). You never see the value.'), tools)).toEqual(['desc: names workspace.secrets.railwaySet, which a public build does not offer, without "when your build lists it"'])
    expect(toolProblems(skill('Call `secrets.railwaySet` next.'), tools)).toEqual(railway)
    // N5d: the dotted method alone in its sentence, the RC delta 2 review's exact case (RED on ac6474e15).
    expect(toolProblems(desc('Use workspace.secrets.exec first. Then call `.railwaySet({ name })`.'), tools)).toEqual(['desc: names workspace.secrets.railwaySet, which a public build does not offer, without "when your build lists it"'])
    expect(toolProblems(skill('Use workspace.secrets.exec first.\n\nThen call `.railwaySet({ name })`.'), tools)).toEqual(railway)
    expect(toolProblems(skill('Then `templates()`.'), tools)).toEqual(['skill: names workspace.graph.templates, which a public build does not offer, without "when your build lists it"'])
    // …and not a file extension, a property, a JS call that is no tool, or a segment several tools share with no namespace before it.
    expect(toolProblems(skill('See `notes.md`, `.hormesis/graphs/<id>.json`, `r.list(`, `JSON.stringify(x)`, `push(x)`, and `status(` in prose.'), tools)).toEqual([])
    expect(toolProblems(skill('Ambiguous alone: `.list()`, `.status`, `.open({ id })`; a property: `r.railwaySet`; an extension: `.json`.'), tools)).toEqual([])
  })

  it('a lane gate run is promised only beside "where your build runs lane gate commands" (N5d)', () => {
    // The shipped lines the RC delta 2 review quoted (SKILL.md:256/:261, server.ts:719/:733, worker.md:23), RED on ac6474e15.
    const at = (text: string, unit: Unit): Surface => ({ name: 'probe', text, strict: 'names', unit, publicUser: true })
    expect(gatePromises(at("- *Owner:* … The harness\n  verifies the SHA against the file, runs the lane's gate on a clone of the base\n  and briefs the reviewer with the pointers and the gate result.", 'markdown'))).toHaveLength(1)
    expect(gatePromises(at('owner\'s transcript; do not re-run the gate (its result is in the brief).', 'markdown'))).toHaveLength(1)
    expect(gatePromises(at('Shell command run on a clone with the patch applied. Empty = no gate.', 'sentence'))).toHaveLength(1)
    expect(gatePromises(at('Never a bare DELIVERED line for laned work: this call runs the gate on a clone of the base and briefs the reviewer with the pointers and the gate result.', 'sentence'))).toHaveLength(1)
    expect(gatePromises(at('deliver with `workspace.lanes.deliver({ id, patch, sha, report, docs })`, never a bare "delivered" line; it runs the gate and briefs the reviewer.', 'line'))).toHaveLength(1)
    // …and not the merge check every build runs, a gate result as a field, or a qualified promise.
    expect(gatePromises(at('the gate first checks that it merges on the base branch\'s CURRENT tip. One lane\'s record (state, gate result).', 'sentence'))).toEqual([])
    expect(gatePromises(at('it briefs the reviewer and runs the gate where your build runs lane gate commands.', 'line'))).toEqual([])
    // N5e: the RC delta 3 review's lines (server.ts:733, SKILL.md:256 on a9b69ca6a), RED there.
    expect(gatePromises(at("Never a bare DELIVERED line for laned work: this call checks the patch applies on a clone of the base, runs the lane's gate there where your build runs lane gate commands, and briefs the reviewer with the pointers and the result.", 'sentence'))).toHaveLength(1)
    expect(gatePromises(at('Refused for the lane\'s author, for any other state, and when the current delivery has no green gate result (gate-pending).', 'sentence'))).toHaveLength(1)
    expect(gatePromises(at('On a lane with a gate, where your build runs lane gate commands, it first applies the patch on a clone of the base and runs the gate there.', 'sentence'))).toEqual([])
    expect(gatePromises(at('this call checks the patch applies on a clone of the base. Then it briefs the reviewer.', 'sentence'))).toHaveLength(1)
    expect(gatePromises(at("- *Owner:* … The harness\n  verifies the SHA against the file, checks the patch applies on a clone of the base.", 'markdown'))).toHaveLength(1)
    const problems = [
      ...publicDocs().flatMap(gatePromises),
      ...pub.tools.flatMap((t) => gatePromises({ name: `public ${t.name}`, text: [t.description ?? '', ...descriptionsOf(t.inputSchema)].join('\n'), strict: 'names', unit: 'sentence', publicUser: true })),
      ...gatePromises({ name: 'public server instructions', text: pub.instructions, strict: 'full', unit: 'sentence' }),
    ]
    expect(problems).toEqual([])
  })

  // N5e: the overlay is walked, not listed (a fixed list read 3 of 7 pages). The public snapshot drops
  // scripts/public-overlay/ (public-snapshot-allowlist.txt) after landing it at the root, so this runs in the source tree only.
  it.skipIf(!existsSync(resolve(ROOT, 'scripts/public-overlay')))('every public overlay page is checked: an inserted gate promise is caught on each (N5e)', () => {
    const pages = publicDocs().filter((d) => d.name.startsWith('scripts/public-overlay/'))
    expect(pages.map((d) => d.name)).toEqual(markdownUnder('scripts/public-overlay'))
    expect(pages.length).toBeGreaterThan(0)
    for (const page of pages) {
      // Codex's read-time mutation of the privacy guide, on every page through the guard's own selection.
      expect(gatePromises({ ...page, text: `${page.text}\n\nThe lane runs the gate on a clone with the patch applied.\n` }).length, page.name).toBe(gatePromises(page).length + 1)
    }
  })
  // T-ED59J9 (Codex r1 item 2; the agent's two probes): RED on acb6f41dd, where any qualifier in the block or heading chain
  // excused every hidden tool in it, and a wildcard family passed when one member was public.
  it('a qualifier covers only the tool or family it names; a wildcard family with hidden members needs one (T-ED59J9)', () => {
    const md = (text: string): Surface => ({ name: 'probe', text, strict: 'names', unit: 'markdown', publicUser: true })
    // A wildcard family whose board tools are hidden, though `tasks.escalate` is public…
    expect(toolProblems(md('Manage the kanban with `workspace.tasks.*`.'), tools)).toEqual(['probe: names workspace.tasks.*, which a public build does not fully offer, without "when your build lists it"'])
    // …while the exact public member needs nothing.
    expect(toolProblems(md('Hand a blocker to the human with `workspace.tasks.escalate`.'), tools)).toEqual([])
    expect(toolProblems(md('When your build lists `workspace.tasks.*`, manage the kanban with them.'), tools)).toEqual([])
    // A qualifier in the next sentence, about another tool, excuses nothing (one markdown paragraph).
    expect(toolProblems(md('Use `workspace.graph.status`. Use `workspace.threads.update` when your build lists it.'), tools)).toEqual(['probe: names workspace.graph.status, which a public build does not offer, without "when your build lists it"'])
    expect(toolProblems(md('Archive runs with `workspace.graph.archive`. Then `workspace.threads.update`, when your build lists it.'), tools)).toEqual(['probe: names workspace.graph.archive, which a public build does not offer, without "when your build lists it"'])
    // A heading that qualifies Railway does not cover a graph call under it; one that qualifies graphs does.
    expect(toolProblems(md('### Git & Railway (Railway when your build lists `workspace.railway.*`)\n\n- Archive finished runs with `workspace.graph.archive`.'), tools)).toEqual(['probe: names workspace.graph.archive, which a public build does not offer, without "when your build lists it"'])
    expect(toolProblems(md('### Git & Railway (Railway when your build lists `workspace.railway.*`)\n\n- `workspace.railway.listProjects` lists them.'), tools)).toEqual([])
    expect(toolProblems(md('### Graphs (when your build lists `workspace.graph.*`)\n\n- Archive finished runs with `workspace.graph.archive`.'), tools)).toEqual([])
    // The same binding in descriptions and served instructions (sentences), and for a named tool.
    expect(toolProblems(md('Use `workspace.graph.status` and `workspace.graph.list` when your build lists them.'), tools)).toEqual([])
    expect(toolProblems(md('When your build lists `workspace.threads.update`, call `workspace.graph.open`.'), tools)).toEqual(['probe: names workspace.graph.open, which a public build does not offer, without "when your build lists it"'])
  })

  it('every tool description and the instructions the PUBLIC server sends name hidden tools only beside "when your build lists it" (N5b)', () => {
    expect(pub.tools.length).toBeGreaterThan(100)
    const problems = [
      ...pub.tools.flatMap((t) => toolProblems({ name: `public ${t.name}`, text: [t.description ?? '', ...descriptionsOf(t.inputSchema)].join('\n'), strict: 'names', unit: 'sentence', publicUser: true }, tools)),
      ...toolProblems({ name: 'public server instructions', text: pub.instructions, strict: 'full', unit: 'sentence' }, tools),
    ]
    expect(problems).toEqual([])
  })

  it.each(surfaces().map((s) => [s.name, s] as const))('%s: every tool it names is offered, with real arguments', (_name, surface) => {
    expect(toolProblems(surface, tools)).toEqual([])
  })
})
