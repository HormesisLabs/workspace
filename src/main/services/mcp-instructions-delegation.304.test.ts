import { describe, expect, it } from 'vitest'
// A runtime import keeps MCP-owned sources in their own TypeScript project (as workspace-guidance.test.ts does).
const instructionsPath = '../../../mcp-server/instructions'
const { SERVER_INSTRUCTIONS }: { SERVER_INSTRUCTIONS: string } = await import(instructionsPath)

// 304 (founder, 3 Oct): the text every agent receives says delegated work goes to visible Workspace panes, never to
// the CLI's built-in subagents — and no longer carves out "a broad search" for them (what the PM did).
describe('MCP server instructions: delegation', () => {
  it('says: delegate to visible panes via openClaudePane or a graph, never the built-in subagents', () => {
    // 363 (7 Oct) moved this into the core every client receives; the wording is shorter there.
    expect(SERVER_INSTRUCTIONS).toContain('Delegate substantial work to visible panes')
    expect(SERVER_INSTRUCTIONS).toContain('`workspace.openClaudePane`')
    expect(SERVER_INSTRUCTIONS).toContain("Never your CLI's built-in subagents")
  })
  it('no longer recommends the built-in subagent for any work', () => {
    expect(SERVER_INSTRUCTIONS).not.toMatch(/Keep the built-in subagent/i)
    expect(SERVER_INSTRUCTIONS).not.toMatch(/subagent for cheap/i)
  })
})
