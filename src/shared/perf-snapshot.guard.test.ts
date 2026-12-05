import { readdirSync, readFileSync } from 'fs'
import { join, relative } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * 487 guard: a performance snapshot starts only from the founder's click. No timer, no API route, no MCP tool,
 * no second caller. A 30 s trace of a busy renderer costs the founder CPU, so nothing may start one on its own.
 */
const ROOT = process.cwd()
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return []
    const path = join(dir, e.name)
    if (e.isDirectory()) return sources(path)
    return /\.(ts|tsx|mjs|js)$/.test(e.name) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name) ? [path] : []
  })
}
const files = [...sources(join(ROOT, 'src')), ...sources(join(ROOT, 'mcp-server'))]
const using = (re: RegExp) => files.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f)).sort()

describe('performance snapshot starts only from its button (487)', () => {
  it('the request channel is used by the shared module, its host and the preload only', () => {
    expect(using(/PERF_SNAPSHOT_IPC/)).toEqual(['src/main/services/perf-snapshot/host.ts', 'src/preload/index.ts', 'src/shared/perf-snapshot.ts'])
  })

  it('only the IPC handler starts the main service', () => {
    expect(using(/perfSnapshots\(\)\.start\(/)).toEqual(['src/main/services/perf-snapshot/host.ts'])
    expect(using(/new PerfSnapshotService\(/)).toEqual(['src/main/services/perf-snapshot/host.ts'])
    expect(using(/perf-snapshot/).filter((f) => f.startsWith('mcp-server/') || f.endsWith('api-server.ts'))).toEqual([])
  })

  it('only the Health row reaches the preload bridge, and it starts only on click', () => {
    expect(using(/\bperfSnapshot\b/).filter((f) => f.startsWith('src/renderer/'))).toEqual(['src/renderer/components/shared/PerfSnapshot.tsx'])
    const row = readFileSync(join(ROOT, 'src/renderer/components/shared/PerfSnapshot.tsx'), 'utf8')
    expect(row.match(/api\.start\(/g)).toHaveLength(1)
    expect(row.match(/(?<!\.)\bstart\(\)/g)).toHaveLength(1)
    expect(row).toMatch(/onClick=\{\(\) => void start\(\)\}/)
  })
})
