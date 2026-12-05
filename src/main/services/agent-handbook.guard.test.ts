import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { beforeAll, describe, expect, it } from 'vitest'
import { HANDBOOK_ROLES, firstBriefBlock, type SpawnRole } from '../../shared/agent-handbook'
import { handbookDir, loadHandbook } from './agent-handbook'
import { offeredBy, publicFeatures, type Offered } from './mcp-tool-list.testutil'

// Guard: what ships to a stranger's agents is generic. No people, private
// projects, machine paths, internal lane/round numbers or a gendered "the human".
// Covers the handbook, the interface guidelines it cites, the always-on MCP
// instructions, the workspace.guide tool prose and every first-brief block.
const instructionsPath = '../../../mcp-server/instructions'
const { SERVER_INSTRUCTIONS }: { SERVER_INSTRUCTIONS: string } = await import(instructionsPath)

const ROOT = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
const files = loadHandbook(handbookDir(ROOT))

const DENYLIST: Array<[string, RegExp]> = [
  ['a founder reference', /\bfounders?\b/i],
  ['a person from the internal fleet', /\b(Lena|Ravi|Quill|Oscar|Martin|Alexis|Moss|Lior|Amira|Daniel|Ada|Ben)\b/],
  ['a private project', /\b(BirdBite|Roboshop|DomOrbit)\b/i],
  ['a company contact', /hormesislabs\.com|@gmail\./i],
  // The scratch directory itself counts, with or without a trailing slash (408 r2).
  ['a machine path', /\/private\/tmp\b|\/(Users|home)\/|~\/Work\b/],
  ['an internal lane folder or rule file', /\btmp\/(next|launch)|LANE-RULES|HEAVY2?\.lock|\bnext1\d\d\b/i],
  ['an internal build or lane number', /\b(founder|hw-|release-?)\d{2,}|\bWS-\d+|\blane \d+|\br\d+\b|#1\d\d\b/i],
  ['a gendered pronoun for the human', /\b(he|him|his|she|her)\b/i],
]

const surfaces: Array<[string, string]> = [
  ...HANDBOOK_ROLES.map((r): [string, string] => [`resources/agent-handbook/${r}.md`, files.roles[r]]),
  ['resources/agent-handbook/README.md', files.index],
  ['docs/GUIDELINES.md', read('docs/GUIDELINES.md')],
  ['MCP server instructions', SERVER_INSTRUCTIONS],
  ['workspace.guide tool prose', (() => {
    const server = read('mcp-server/server.ts')
    const start = server.indexOf("name: 'workspace.guide'")
    return server.slice(start, server.indexOf("name: 'workspace.toast'", start))
  })()],
  ...(['lead', 'worker', 'checker', 'monitor'] as SpawnRole[]).map((r): [string, string] => [`first brief (${r})`, firstBriefBlock(files, r)]),
]

const hitsIn = (text: string): string[] => DENYLIST.flatMap(([what, re]) => {
  const m = re.exec(text)
  return m ? [`${what}: "${m[0]}" in …${text.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\n/g, ' ')}…`] : []
})

describe('agent handbook guard: nothing internal ships to agents', () => {
  it('reads every surface (a surface that went missing would pass vacuously)', () => {
    for (const [name, text] of surfaces) expect(text.length, name).toBeGreaterThan(200)
  })

  it.each(surfaces)('%s carries no internal names, projects, paths or numbers', (_name, text) => {
    expect(hitsIn(text)).toEqual([])
  })
})

// 408: the same denylist on what a PUBLIC build's agent is really sent: the server's instructions and every offered
// tool, its description and its parameters' descriptions, as the bundled server answers over MCP with the public flags.
describe('agent handbook guard: the public MCP tool list (408)', () => {
  let offered: Offered
  beforeAll(async () => { offered = await offeredBy(publicFeatures()) }, 120_000)

  it('the denylist catches what it is for (a pattern that matches nothing would pass vacuously)', () => {
    for (const bad of ['Restricted to /private/tmp.', 'a copy in /private/tmp/x-1', 'only the founder can', 'the queue (WS-027 r8)', 'default ~/Work']) expect(hitsIn(bad), bad).not.toEqual([])
    expect(hitsIn("the system's temporary folder; hand it to the human, who decides")).toEqual([])
  })

  it('lists the real tools and instructions (an empty list would pass vacuously)', () => {
    expect(offered.tools.length).toBeGreaterThan(100)
    expect(offered.instructions).toBe(SERVER_INSTRUCTIONS)
    for (const t of offered.tools) expect((t.description ?? '').length, t.name).toBeGreaterThan(20)
  })

  it('the instructions the server sends carry nothing internal', () => {
    expect(hitsIn(offered.instructions)).toEqual([])
  })

  it('no offered tool description or parameter description carries anything internal', () => {
    const hits = offered.tools.flatMap((t) => hitsIn(`${t.description ?? ''}\n${JSON.stringify(t.inputSchema)}`).map((h) => `${t.name}: ${h}`))
    if (process.env.HW408_WORDING) writeFileSync(process.env.HW408_WORDING, hits.join('\n') + '\n')
    expect(hits).toEqual([])
  })
})
