import { beforeAll, describe, expect, it } from 'vitest'
import { founderFeatures, offeredBy, publicFeatures, type Offered } from './mcp-tool-list.testutil'

// Q1 (357): RC F3's public boundary on the founder line. The MCP server now refuses, at dispatch, a tool whose feature
// the app reports off (`refusedTool`: `featureOfTool(name)` owns it and that flag is `false`), and falls back to the
// public defaults when the app gives no answer. In the founder build the app answers with the founder flags, so neither
// may hide or refuse anything the founder build offered before. The offered list itself is pinned in
// mcp-public-tools.408.guard.test.ts (unchanged by Q1).
const featuresPath = '../../../mcp-server/tool-features'
const { featureOfTool, PUBLIC_OFF_FEATURES }: {
  featureOfTool: (name: string) => string | null
  PUBLIC_OFF_FEATURES: readonly string[]
} = await import(featuresPath)

const FOUNDER = founderFeatures()
let founder: Offered

beforeAll(async () => { founder = await offeredBy(FOUNDER) }, 120_000)

describe('Q1: RC F3 changes nothing the founder build offers', () => {
  it('every flag F3 guards that the founder build switches on stays on', () => {
    const PUBLIC = publicFeatures()
    const flippedOn = PUBLIC_OFF_FEATURES.filter((f) => FOUNDER[f] === true)
    // founder-build.mjs turns these on; the public build ships them off.
    expect(flippedOn).toEqual(expect.arrayContaining(['founderTools', 'agentGraphs', 'projectPulse', 'officialProviderMarks', 'workspaceLink']))
    expect(PUBLIC.antigravity).toBe(true)
    for (const f of flippedOn) expect(PUBLIC[f], f).toBe(false)
    // What stays off in the founder build is off there already (its tools were never offered to the founder).
    for (const f of PUBLIC_OFF_FEATURES.filter((x) => !flippedOn.includes(x))) expect(FOUNDER[f], f).toBe(false)
  })

  it('no tool the founder build is offered is refused at dispatch under the founder flags', () => {
    expect(founder.tools.length).toBeGreaterThan(150)
    const refused = founder.tools.map((t) => t.name).filter((name) => {
      const owner = featureOfTool(name)
      return owner !== null && FOUNDER[owner] === false
    })
    expect(refused).toEqual([])
  })
})
