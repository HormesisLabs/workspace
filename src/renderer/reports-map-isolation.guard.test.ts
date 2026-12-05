import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * 338 (PM: fast at 772 panes, no per-render work on the map). Reports have
 * their own channel and store; nothing that renders the map may subscribe to
 * them, so a report revision can never re-render a card. The surface mirror
 * (which would have gone through SurfacesHost's counts and the map) is
 * deliberately not built in v1 (Codex review, CODEX-IMPL-REVIEW.md issue 3).
 */

const ROOT = join(__dirname)
const MAP_FILES = ['views/HomeActivityMap.tsx', 'components/surfaces/SurfacesHost.tsx', 'components/surfaces/SurfacesBadge.tsx']
const MAP_DIRS = ['views/home']

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...filesUnder(p))
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('reports never reach the map', () => {
  const files = [...MAP_FILES.map((f) => join(ROOT, f)), ...MAP_DIRS.flatMap((d) => filesUnder(join(ROOT, d)))]
  it.each(files.map((f) => [f.slice(ROOT.length + 1), f]))('%s does not import the reports store or channel', (_rel, file) => {
    const src = readFileSync(file, 'utf8')
    expect(src).not.toMatch(/stores\/reports|components\/reports\/|workspace\.reports|REPORTS_/)
  })

  it('main never mirrors a report revision into surfaces (it would refresh the map counts)', () => {
    const main = readFileSync(join(ROOT, '../main/services/reports/service.ts'), 'utf8') + readFileSync(join(ROOT, '../main/services/reports/host.ts'), 'utf8')
    expect(main).not.toMatch(/surface-service|surface-store|SURFACES_UPDATED/)
  })

  it('no report path asks the founder (a report never sets humanRequest; asks are v2)', () => {
    const main = readFileSync(join(ROOT, '../main/services/reports/service.ts'), 'utf8') + readFileSync(join(ROOT, '../main/services/reports/host.ts'), 'utf8')
    expect(main).not.toMatch(/humanRequest|pushToast/)
  })
})
