import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { JARGON_BAN, activityIconItems, activitySentence, stateWord } from './home-copy'

const views = join(__dirname, '..')
/** Home canvas sources this lane converted. Run-card copy leaves the map with hr-runs and is gated there. */
const CANVAS = ['HomeActivityMap.tsx', 'HomeGroupCounts.tsx', 'HomeOverview.tsx', 'home-work-model.ts', 'home/Badges.tsx', 'home/NeedsYouItem.tsx', 'home/human-actions.ts', 'home/needs-you-data.ts']

describe('Home language', () => {
  it('maps activity counts to icons and a glossary sentence', () => {
    const c = { total: 36, active: 3, idle: 33, unknown: 0 }
    expect(activityIconItems(c)).toEqual([{ icon: 'working', n: 3 }, { icon: 'idle', n: 33 }, { icon: 'no-updates', n: 0 }])
    expect(activitySentence(c, 'Backend')).toBe('Backend: 3 working, 33 idle')
    expect(activitySentence({ total: 0, active: 0, idle: 0, unknown: 0 })).toBe('no agents')
  })
  it('uses glossary words for states (§16.2)', () => {
    expect(['blocked', 'awaiting', 'passed', 'unknown', 'gone'].map(stateWord)).toEqual(['Needs you', 'Needs you', 'Done', 'No updates yet', 'No updates yet'])
  })

  // Grep gate (§18.5): no prose count patterns or banned words in Home canvas sources,
  // except the run-card block that hr-runs removes from the map.
  it.each(CANVAS)('%s has no banned Home jargon', file => {
    let source = readFileSync(join(views, file), 'utf8')
    // Owned by other lanes: run cards and the hidden-runs chip leave the map with hr-runs.
    if (file === 'HomeActivityMap.tsx') source = source.replace(/\n {10}if \(n\.kind === 'run'\) \{[\s\S]*?\n {10}\}\n/, '\n').replace(/`\+\$\{g\.hiddenActiveRuns\} active runs not shown`/, '')
    // Keys and comments are not visible text: the `Unassigned` / `Ungrouped` group keys. Other lanes' visible text is carved out:
    // the "+N active runs not shown" chip (hr-runs) and "Show idle on map" (hr-lod, Addendum 8).
    source = source.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1').replace(/(\?\?|\|\||===) ?'(Unassigned|Ungrouped)'/g, '')
      .replace(/'Show fewer active runs' : `\+\$\{g\.hiddenActiveRuns\} active runs not shown`/, '').replace(/aria-label=\{`Show idle agents in \$\{g\.title\} on map`\}[^\n]*?\{'Show idle on map'\}/, '')
    const hits = JARGON_BAN.filter(re => re.test(source)).map(String)
    expect(hits).toEqual([])
  })
})
