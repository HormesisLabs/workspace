import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { FEATURES } from './feature-flags'

/**
 * Project Pulse (360) ships in founder builds only (PM, 7 Oct 2026): FEATURES.projectPulse is off in the public build
 * and founder-build.mjs flips it on with founderTools. Off, nothing of Pulse may run or show: no service timers, no
 * /api/pulse routes, no `workspace.threads.*` tools, no `thread` links, no lane feed, no IPC answers, no view kind.
 * This guard pins every entry point to the flag, so a new one cannot ship ungated to the public build.
 */
const read = (p: string) => readFileSync(resolve(p), 'utf8')

describe('Project Pulse is founder-only (360 r3)', () => {
  it('the public build has it off (a tree with founderTools off is the public one)', () => {
    if (!FEATURES.founderTools) expect(FEATURES.projectPulse, 'public build: projectPulse must stay false').toBe(false)
  })

  it('founder-build.mjs turns it on', () => {
    const script = read('scripts/founder-build.mjs')
    const flip = /nextFlags = nextFlags\.replace\(\/(.*projectPulse.*)\/([a-z]*)\s*,\s*'\$1true\$2'\)/.exec(script)
    expect(flip, 'founder-build.mjs no longer flips projectPulse').not.toBeNull()
    const re = new RegExp(flip![1]!, flip![2])
    const publicFlags = read('src/shared/feature-flags.ts').replace(/(\n\s*projectPulse:\s*)true(,)/, '$1false$2')
    expect(publicFlags.replace(re, '$1true$2')).toMatch(/\n\s*projectPulse:\s*true,/)
  })

  it('every main-process entry point checks the flag', () => {
    expect(read('src/main/services/pulse/host.ts')).toMatch(/export function startPulse\(\): void \{\n\s*if \(!pulseEnabled\(\)/)
    const api = read('src/main/services/api-server.ts')
    expect(api).toMatch(/if \(FEATURES\.projectPulse\) installPulseApi\(/)
    expect(api).toMatch(/function linkPulseThread\([^)]*\)[^{]*\{\n\s*if \(!FEATURES\.projectPulse/)
    expect(api).toMatch(/linkThread: [^\n]*if \(FEATURES\.projectPulse\) pulse\(\)\.link/)
    expect(api).toMatch(/\.\.\.\(FEATURES\.projectPulse\s*\?\s*\[\{\s*kind: 'project-pulse'/)
    expect(read('src/main/services/lanes/host.ts')).toMatch(/if \(FEATURES\.projectPulse\) void import\('\.\.\/pulse\/host'\)/)
    const ipc = read('src/main/ipc/handlers.ts')
    for (const ch of ['PULSE_LIST', 'PULSE_SET_STATE', 'PULSE_NUDGE', 'PULSE_INTERRUPT', 'PULSE_ACK'])
      expect(ipc, `${ch} answers while Pulse is off`).toMatch(new RegExp(`ipcMain\\.handle\\(IPC\\.${ch},[^\\n]*\\n\\s*(?://[^\\n]*\\n\\s*)?if \\(!FEATURES\\.projectPulse\\)`))
  })

  it('the MCP server hides workspace.threads.* while it is off', async () => {
    // 408: ownership moved to mcp-server/tool-features.ts, by family; the offered list itself is checked by
    // src/main/services/mcp-public-tools.408.guard.test.ts.
    const path = '../../mcp-server/tool-features'
    // (a variable path: the MCP server is its own TypeScript project, outside this one's files)
    const { toolsOfDisabledFeatures }: { toolsOfDisabledFeatures: (names: string[], features: Record<string, boolean>) => Set<string> } = await import(path)
    const threads = ['workspace.threads.ack', 'workspace.threads.list', 'workspace.threads.update']
    for (const name of threads) expect(read('mcp-server/server.ts')).toContain(`name: '${name}'`)
    expect([...toolsOfDisabledFeatures([...threads, 'workspace.toast'], { projectPulse: false })].sort()).toEqual(threads)
    expect([...toolsOfDisabledFeatures(threads, { projectPulse: true })]).toEqual([])
    // RC F3: the flags come from currentFeatures() (the app's, else the public defaults), and dispatch checks them too.
    expect(read('mcp-server/server.ts')).toMatch(/return toolsOfDisabledFeatures\(tools\.map\(\(t\) => t\.name\), await currentFeatures\(\)\)/)
    expect(read('mcp-server/server.ts')).toMatch(/const refused = await refusedTool\(name\)/)
  })
})
