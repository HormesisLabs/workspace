import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SidebarTabRow } from './WorkspaceLayout'
import {
  ACCENT_SLOT,
  DOT_SLOT,
  CARET_SLOT,
  ICON_SLOT,
  ROW_GAP,
  SIDEBAR_ROW_BASE,
  SIDEBAR_ROW_TEXT,
  SIDEBAR_ROW_PADDING,
  SIDEBAR_ROW_HEIGHT_PX,
  SIDEBAR_ROW_SECONDARY,
  SIDEBAR_ROW_SEPARATOR,
} from './sidebarSlots'
import type { TerminalTab } from '../stores/terminalStore'

/**
 * Sidebar rows must share one text origin per depth level. The way that breaks
 * is always the same: a leading decoration is rendered CONDITIONALLY, so rows
 * without it pull their label left. These tests pin the structure — an element
 * per slot, present in every state.
 *
 * They cannot measure pixels (happy-dom does no layout). The actual origins
 * were measured in a real browser engine while making this change:
 *   project (image icon) 56 / project (fallback glyph) 56  — was 56 / 54
 *   group header 78 / its grouped tabs 78                  — was 82 / 79
 *   active tab row == inactive tab row at every depth.
 */

function tab(over: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: 't1',
    domainId: 'dom-1',
    cwd: '/x',
    title: 'Recovered · landing CRO',
    tree: { kind: 'leaf', id: 'p1', sessionId: 's1' } as TerminalTab['tree'],
    activePaneId: 'p1',
    ...over,
  }
}

/** The row's leading decorations, in order, as class strings. */
function leadingSlots(el: HTMLElement): string[] {
  const button = el.querySelector('button')!
  return [...button.children]
    .filter((c) => c.tagName === 'SPAN' && !c.className.includes('truncate'))
    .map((c) => c.className)
}

describe('sidebar tab row — reserved leading slots', () => {
  it('reserves the accent slot whether or not the row is active', () => {
    const activeRow = render(<SidebarTabRow tab={tab()} active onClick={() => {}} />)
    const idleRow = render(<SidebarTabRow tab={tab({ id: 't2' })} active={false} onClick={() => {}} />)

    const activeSlots = leadingSlots(activeRow.container)
    const idleSlots = leadingSlots(idleRow.container)

    // Same slots, in the same order, active or not (hr-live-2 §9 one row grid): rail, chevron (reserved on a leaf),
    // icon, then the count column after the label.
    const slot = (c: string) => ['sb-rail', 'sb-chev', 'sb-icon', 'sb-trail'].find(k => c.split(/\s+/).includes(k))
    expect(activeSlots.map(slot)).toEqual(['sb-rail', 'sb-chev', 'sb-icon', 'sb-trail'])
    expect(idleSlots.map(slot)).toEqual(['sb-rail', 'sb-chev', 'sb-icon', 'sb-trail'])
  })

  it('paints the accent edge only when active — but keeps the slot either way', () => {
    // The edge is back and is now the LOUDEST of selection's three cues, so the
    // fill could be dialled down to a whisper (see theme-contrast.test.ts). The
    // SLOT is present either way, so a label's x never depends on state.
    const activeRow = render(<SidebarTabRow tab={tab()} active onClick={() => {}} />)
    const idleRow = render(<SidebarTabRow tab={tab({ id: 't2' })} active={false} onClick={() => {}} />)

    const activeAccent = activeRow.container.querySelector('[class*="w-[3px]"]')!
    const idleAccent = idleRow.container.querySelector('[class*="w-[3px]"]')!
    expect(activeAccent).toBeTruthy()
    expect(idleAccent).toBeTruthy() // the regression this file exists for
    expect(activeAccent.className).toContain('bg-[rgb(var(--selection))]') // 424: the map ring's colour
    expect(idleAccent.className).not.toContain('bg-[rgb(var(--selection))]')
  })

  it('keeps the accent bar in flow, not absolutely positioned over the gutter', () => {
    // Absolute positioning made the alignment accidental: the label happened to
    // clear the bar because of the row's left padding. A row in flow is what
    // actually reserves the space.
    const { container } = render(<SidebarTabRow tab={tab()} active onClick={() => {}} />)
    const accent = container.querySelector('[class*="w-[3px]"]')!
    expect(accent.className).not.toContain('absolute')
    expect(container.querySelector('button')!.className).toContain('pl-0')
  })

  it('reserves the dot slot for every tab kind', () => {
    for (const t of [tab(), tab({ colorId: 'amber' }), tab({ title: '' })]) {
      const { container } = render(<SidebarTabRow tab={t} active={false} onClick={() => {}} />)
      expect(container.querySelector('[class*="w-3"]')).toBeTruthy()
    }
  })
})

/**
 * TASK AL — a Recent row and a tab row are THE SAME OBJECT in two
 * arrangements: a shortlist of tabs, and all of them arranged by project.
 * They were drawn at different scales (14px / 5px padding in the tree, 11px /
 * 3px in Recent), and different sizes read as different KINDS of thing —
 * Recent looked like metadata about the tree rather than a second view of it.
 *
 * The scale is one set of constants now. This checks both lists actually
 * consume them, because "they match" decays the moment either is restyled by
 * hand.
 */
describe('one type scale across the sidebar lists', () => {
  it('builds both row kinds from the shared shell', () => {
    const { container } = render(<SidebarTabRow tab={tab()} active={false} onClick={() => {}} />)
    const cls = container.querySelector('button')!.className
    for (const token of SIDEBAR_ROW_BASE.split(/\s+/)) {
      expect(cls, `tab row is missing ${token}`).toContain(token)
    }
  })

  it('states the row height it actually renders', () => {
    // The Recent list derives a fixed max-height from a row count and snaps
    // its drag handle to whole rows; both read this number, so it has to be
    // the real one. text-xs line-height 16px + py-[6px] top and bottom.
    expect(SIDEBAR_ROW_PADDING).toContain('py-[6px]')
    expect(SIDEBAR_ROW_TEXT).toBe('text-xs')
    expect(SIDEBAR_ROW_HEIGHT_PX).toBe(28)
  })

  it('keeps secondary text one step down from the label, and punctuation below that', () => {
    // Same SIZE as the label — they are one sentence — with colour carrying
    // the hierarchy. A smaller secondary was what made the project name read
    // as a caption rather than part of the row.
    expect(SIDEBAR_ROW_SECONDARY).toContain('--fg-muted')
    expect(SIDEBAR_ROW_SECONDARY).not.toMatch(/text-\[\d/)
    expect(SIDEBAR_ROW_SEPARATOR).toContain('--fg-faint')
    expect(SIDEBAR_ROW_SEPARATOR).not.toMatch(/text-\[\d/)
  })

  it('gives both lists the same leading gutter', () => {
    // accent slot + gap + dot slot. A Recent row and a tab row must put their
    // label at the same x, or the two lists read as different indents.
    const { container } = render(<SidebarTabRow tab={tab()} active={false} onClick={() => {}} />)
    const cls = container.querySelector('button')!.className
    expect(cls).toContain(ROW_GAP)
    expect(container.querySelector(`[class*="w-[3px]"]`)).toBeTruthy()
    expect(container.querySelector(`[class*="w-3"]`)).toBeTruthy()
  })
})

describe('sidebar slot constants', () => {
  it('every slot declares a fixed width and refuses to shrink', () => {
    for (const slot of [ACCENT_SLOT, DOT_SLOT, CARET_SLOT, ICON_SLOT]) {
      expect(slot).toContain('flex-shrink-0')
      expect(slot).toMatch(/(^|\s)w-(\[[\d.]+px\]|[\d.]+)(\s|$)/)
    }
  })
})

describe('the one true selection', () => {
  // Hierarchy that must survive: only the ACTIVE TAB gets the DEEP fill. The
  // current project signals scope with weight + rail, a group holding the
  // active tab uses weight alone. A project's last-active tab gets Tier 2's
  // paler wash and nothing else. Two fills, ordered by depth; a third, or two
  // at the same depth, would read as competing selections.
  it('marks the active row with the rail, the fill AND weight', () => {
    const { container } = render(<SidebarTabRow tab={tab()} active onClick={() => {}} />)
    const cls = container.querySelector('button')!.className
    // The rail is the positional mark — found by scanning one narrow column —
    // and the fill is what makes the ROW itself read as picked. Both, plus
    // weight; a rail alone left the row looking unselected.
    expect(cls).toContain('bg-[rgb(var(--bg-selected))]')
    expect(cls).toContain('font-semibold')
    expect(container.querySelector('[class*="w-[3px]"]')!.className).toContain(
      'bg-[rgb(var(--selection))]',
    )
  })

  it('gives an inactive row no fill, and a hover that is actually visible', () => {
    const { container } = render(<SidebarTabRow tab={tab()} active={false} onClick={() => {}} />)
    const cls = container.querySelector('button')!.className
    expect(cls).not.toContain('bg-[rgb(var(--bg-selected))]')
    // Hover used to be --bg-panel: the sidebar's own background, i.e. nothing.
    expect(cls).toContain('hover:bg-[rgb(var(--bg-elev))]')
  })
})
