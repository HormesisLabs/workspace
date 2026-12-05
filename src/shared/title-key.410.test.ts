import { describe, expect, it } from 'vitest'
import { isRoleGuideTitle } from './title-key'
import { firstBriefBlock } from './agent-handbook'

/** 410 (alpha audit S4): in 2 of 5 runs a lead's card and tab were titled "Hormesis Workspace worker role guide" (area B:
 *  "Hormesis workspace worker guide"): the CLI summarised the role guide appended to the brief, not the brief. */
describe('410 S4 · the role guide\'s name is never a pane title', () => {
  it('the titles the audit saw, with the CLI\'s leading glyphs', () => {
    for (const t of ['Hormesis Workspace worker role guide', 'Hormesis workspace worker guide', '✳ Hormesis Workspace worker role guide', '◐ Workspace lead role guide', 'Workspace checker guide', 'workspace monitor role guide…'])
      expect(isRoleGuideTitle(t), t).toBe(true)
  })
  it('a task that only mentions a guide, or anything else, passes', () => {
    for (const t of ['Write the workspace guide for workers', 'Worker role guide review for lane 12', 'Fix the bakery logo colour', 'Workspace worker role guide audit findings', '', undefined, null])
      expect(isRoleGuideTitle(t), String(t)).toBe(false)
  })
  it('the guide block still says what it is in its first line (what the CLI reads): the predicate is keyed on that name', () => {
    const block = firstBriefBlock({ roles: { worker: 'W', lead: 'L', checker: 'C', monitor: 'M' } } as never, 'worker')
    expect(block.split('\n')[0]).toMatch(/Workspace role guide: worker/)
  })
})
