import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** 479: every Needs-you row puts its title, meta, buttons and secondary link on the sidebar grid's one text edge. */
const css = (p: string) => readFileSync(join(__dirname, p), 'utf8')
const work = css('work-panel.css')

describe('479 Needs-you alignment', () => {
  it('a decision row uses the sidebar grid columns, not its own 16/44 px pair', () => {
    const rule = work.split('\n').find(l => l.includes("[data-decision] .work-panel-row-body") && l.includes('grid-template-columns'))!
    expect(rule).toContain('var(--sb-col')
    expect(rule).toContain('var(--sb-trail')
    expect(rule).not.toMatch(/\b16px minmax|\b44px;/)
  })
  it('the thumbnail is top-aligned and as wide as the time column', () => {
    const rule = work.split('\n').find(l => l.startsWith('.work-panel .work-panel-thumb {'))!
    expect(rule).toContain('align-self: start')
    expect(rule).toContain('width: var(--sb-trail')
  })
  // N1 polish (founder, card 8a51a4ff: "size of buttons is different, is this purposeful?"): reversed deliberately.
  // "Not a question" was a borderless text verb on the text edge; every secondary action is now the one plain button.
  it('one secondary style: no secondary action has a look of its own, and only .primary is filled', () => {
    const variants = work.split('\n').filter(l => /^\.work-panel \.work-panel-btn\.[\w-]+ \{/.test(l)).map(l => /\.work-panel-btn\.([\w-]+)/.exec(l)![1])
    expect(variants).toEqual(['primary'])
  })
  it('on a Needs-you row the details link is drawn after every button', () => {
    expect(work).toMatch(/\.work-panel-row\[data-needs-you\] \.work-panel-actions \.home-work-details \{ order: 1; \}/)
  })
  it('the pop-out item buttons are the Work rows\' 24 px / 12 px', () => {
    const item = css('../../views/home/needs-you-item.css')
    expect(item).toMatch(/\.needs-you-actions button \{[^}]*height: 24px; font-size: 12px; padding: 0 9px/)
    expect(work).toMatch(/\.work-panel-btn \{[^}]*height: 24px; padding: 0 9px[^}]*font-size: 12px/)
  })
})
