/** 514 guard: renderer code never reads the archive-tier stamp or the main-lead pick off a tab row's leaf. Rows reach the
 *  renderer without them (terminalStore strips them, shared/tab-tiers `withoutTiers`); the only copy is
 *  stores/archiveTierStore, fed by main's tiers channel. A leaf read would always see "not tiered, not a lead", silently.
 *  `archivedTierAt` may not appear in renderer source at all; `.mainLead` only on a Home agent (`a.mainLead`) or the store's
 *  view (`s.mainLead`, `state.mainLead`, `tier.mainLead`). */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

const renderer = __dirname
const isSource = (p: string) => /\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.(ts|tsx)$/.test(p) && !/\.cases\.tsx$|\.fixtures?\.ts$|[\\/]__fixtures__[\\/]/.test(p)
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n)
  return statSync(p).isDirectory() ? walk(p) : isSource(p) ? [p] : []
})
/** A `.mainLead` read on anything but a Home agent or the store's view, or a destructured `mainLead` out of a leaf/node. */
const LEAF_MAIN_LEAD = /\b(?!(?:a|s|state|tier)\b)[A-Za-z_$][\w$]*\s*[?!]?\.\s*mainLead\b|\{[^}]*\bmainLead\b[^}]*\}\s*=\s*(?:leaf|node|l|n)\b/

export function tierReadsIn(files: Record<string, string>): string[] {
  const out: string[] = []
  for (const [file, text] of Object.entries(files)) {
    text.split('\n').forEach((line, i) => {
      if (/archivedTierAt/.test(line) || LEAF_MAIN_LEAD.test(line)) out.push(`${file}:${i + 1}: ${line.trim()}`)
    })
  }
  return out
}

it('the patterns catch the reads 514 removed and pass a Home agent read', () => {
  expect(tierReadsIn({
    'a.ts': '  return agents.every((l) => !!l.archived?.archivedTierAt)',
    'b.ts': '    const mainLeadIds = new Set(allLeaves.filter(l => l.mainLead).map(l => l.id))',
    'c.ts': '        ...(leaf.mainLead ? { mainLead: true } : {}),',
    'd.ts': '  const named = leads.find(a => a.mainLead)',
    'e.ts': '  const mainLead = useArchiveTierStore(s => s.mainLead), lead = tier.mainLead[leaf.id]',
    'f.ts': '  /** written on `LeafNode.mainLead` */',
  }).map((r) => r.split(':')[0])).toEqual(['a.ts', 'b.ts', 'c.ts', 'f.ts'])
})

it('no renderer source reads archivedTierAt or a leaf mainLead (the stamps live in archiveTierStore)', () => {
  const files = Object.fromEntries(walk(renderer).map((p) => [relative(renderer, p), readFileSync(p, 'utf8')]))
  expect(tierReadsIn(files)).toEqual([])
})
