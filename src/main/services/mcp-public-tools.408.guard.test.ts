import { writeFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { FEATURES } from '../../shared/feature-flags'
import { allFeaturesOn, founderFeatures, offeredBy, publicFeatures, type Offered } from './mcp-tool-list.testutil'

// 408: an agent in the public build is offered no tool of a feature that build has switched off.
// The list is the real one (the bundled server, asked over MCP); the families come from the flag map.
// (a variable path: the MCP server is its own TypeScript project, outside this one's files)
const featuresPath = '../../../mcp-server/tool-features'
const { TOOL_FAMILIES_BY_FEATURE, featureOfTool, PUBLIC_OFF_FEATURES }: {
  TOOL_FAMILIES_BY_FEATURE: Record<string, { match: RegExp[]; keep?: string[] }>
  featureOfTool: (name: string) => string | null
  PUBLIC_OFF_FEATURES: readonly string[]
} = await import(featuresPath)

const PUBLIC = publicFeatures()
const off = Object.keys(PUBLIC).filter((f) => PUBLIC[f] === false)
let everything: Offered
let offered: Offered
let unanswered: Offered

beforeAll(async () => {
  everything = await offeredBy(allFeaturesOn())
  offered = await offeredBy(PUBLIC)
  unanswered = await offeredBy(null)
  if (process.env.HW408_OUTPUT) {
    writeFileSync(process.env.HW408_OUTPUT, JSON.stringify({
      features: PUBLIC,
      all: everything.tools.length,
      count: offered.tools.length,
      hidden: everything.tools.map((t) => t.name).filter((n) => !offered.tools.some((t) => t.name === n)).sort(),
      names: offered.tools.map((t) => t.name).sort(),
    }, null, 2))
  }
}, 120_000)

describe('the public MCP tool list (408)', () => {
  it('every flag says which tools it owns, and no entry names a flag that is gone', () => {
    expect(Object.keys(TOOL_FAMILIES_BY_FEATURE).sort()).toEqual(Object.keys(FEATURES).sort())
  })

  it('the public build has features off (or this guard checks nothing)', () => {
    expect(off).toEqual(expect.arrayContaining(['fleet', 'founderTools', 'tasks', 'daily', 'agentGraphs', 'projectPulse']))
  })

  it('every tool, with every flag on, is a list of distinct names', () => {
    expect(everything.tools.length).toBeGreaterThan(100)
    expect(new Set(everything.tools.map((t) => t.name)).size).toBe(everything.tools.length)
  })

  // RC F3 (Codex #6): before, a failed /api/features advertised everything (185 tools, the founder-only ones included).
  it('with no answer from the app the PUBLIC defaults decide: exactly the public list', () => {
    expect(unanswered.tools.map((t) => t.name)).toEqual(offered.tools.map((t) => t.name))
    expect(unanswered.tools.length).toBeLessThan(everything.tools.length)
  })

  it('the MCP server\'s copy of the public defaults is the public flags', () => {
    expect([...PUBLIC_OFF_FEATURES].sort()).toEqual(off.sort())
  })

  it('no tool of a switched-off feature is offered', () => {
    const leaked = offered.tools.map((t) => t.name).filter((n) => { const f = featureOfTool(n); return f !== null && PUBLIC[f] === false })
    expect(leaked).toEqual([])
  })

  it('every family of a switched-off feature still matches a real tool (a stale pattern hides nothing)', () => {
    const names = everything.tools.map((t) => t.name)
    for (const f of off) for (const re of TOOL_FAMILIES_BY_FEATURE[f]!.match) expect(names.some((n) => re.test(n)), `${f}: ${re}`).toBe(true)
  })

  it('only tools of switched-off features are hidden, and every tool no flag owns stays', () => {
    const shown = new Set(offered.tools.map((t) => t.name))
    for (const { name } of everything.tools) {
      const f = featureOfTool(name)
      expect(shown.has(name), name).toBe(f === null || PUBLIC[f] !== false)
    }
    expect(shown.has('workspace.tasks.escalate')).toBe(true)
    expect(shown.has('workspace.memory')).toBe(true)
  })
})

// 408 r2: both real builds' lists are pinned, each from the bundled server under that build's own flags.
// "Every flag on" is not a build: `fleet`, `tasks` and `daily` are off in the founder build too.
// The pins are what each build does NOT offer, so an ordinary new tool needs no edit here, and a new tool of an
// off family (hidden by its pattern) fails here until it is written down.
const HIDDEN_IN_BOTH = [
  'workspace.daily.add',
  'workspace.tasks.add', 'workspace.tasks.complete', 'workspace.tasks.delete', 'workspace.tasks.list', 'workspace.tasks.move', 'workspace.tasks.search',
]
const HIDDEN_IN_PUBLIC_ONLY = [
  'workspace.graph.archive', 'workspace.graph.archived', 'workspace.graph.associate', 'workspace.graph.cleanupStale', 'workspace.graph.create',
  'workspace.graph.decide', 'workspace.graph.list', 'workspace.graph.obligations', 'workspace.graph.open', 'workspace.graph.recover',
  'workspace.graph.resume', 'workspace.graph.run', 'workspace.graph.status', 'workspace.graph.stop', 'workspace.graph.supervision',
  'workspace.graph.templates', 'workspace.graph.unarchive', 'workspace.graph.validate',
  'workspace.layout.tileFleet',
  // G1 A2 (357): agents from project files are founder-only.
  'workspace.permaAgents.list', 'workspace.permaAgents.runNow', 'workspace.permaAgents.template', 'workspace.permaAgents.validate',
  // 529: the Workspace link ships in founder builds only.
  'workspace.link.connect', 'workspace.link.list', 'workspace.link.pair', 'workspace.link.peers', 'workspace.link.receipt', 'workspace.link.revoke', 'workspace.link.selectProjects',
  'workspace.railway.getStatus', 'workspace.railway.link', 'workspace.railway.listDeployments', 'workspace.railway.listProjects',
  'workspace.resources.laneCopy',
  'workspace.secrets.railwaySet',
  'workspace.threads.ack', 'workspace.threads.list', 'workspace.threads.update',
]

describe('the two builds\' MCP tool lists are pinned (408 r2)', () => {
  const FOUNDER = founderFeatures()
  let founder: Offered
  beforeAll(async () => { founder = await offeredBy(FOUNDER) }, 120_000)
  const hiddenFrom = (list: Offered) => everything.tools.map((t) => t.name).filter((n) => !list.tools.some((t) => t.name === n)).sort()

  it('the founder flags are the founder build\'s, not every flag on', () => {
    expect(FOUNDER).toMatchObject({ founderTools: true, agentGraphs: true, projectPulse: true, officialProviderMarks: true, fleet: false, tasks: false, daily: false, licensing: false })
    expect(PUBLIC).toMatchObject({ founderTools: false, agentGraphs: false, projectPulse: false, fleet: false, tasks: false, daily: false })
  })

  it('the founder build is offered everything but the tasks and daily tools (tileFleet included, as before 408)', () => {
    expect(hiddenFrom(founder)).toEqual([...HIDDEN_IN_BOTH].sort())
    expect(founder.tools.some((t) => t.name === 'workspace.layout.tileFleet')).toBe(true)
  })

  it('the public build is offered exactly the founder list minus the founder-only tools', () => {
    expect(hiddenFrom(offered)).toEqual([...HIDDEN_IN_BOTH, ...HIDDEN_IN_PUBLIC_ONLY].sort())
    expect(offered.tools.map((t) => t.name)).toEqual(founder.tools.map((t) => t.name).filter((n) => !HIDDEN_IN_PUBLIC_ONLY.includes(n)))
  })

  it('a tool both builds are offered reads the same in both', () => {
    for (const t of offered.tools) expect(founder.tools.find((u) => u.name === t.name), t.name).toEqual(t)
  })
})
