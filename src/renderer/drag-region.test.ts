import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import { DRAG_SAFE_CONTROL } from './layouts/sidebarSlots'
import { DRAG_GUTTER, GRAB_MIN } from './lib/dragRegion'

/**
 * Window-drag surface guard — SOURCE-TEXT half.
 *
 * index.css opts every `button` / `[role=button]` inside `.draggable-region`
 * out of dragging so clicks reach it. That opt-out covers the element's whole
 * BOX, not the glyph you see — so an oversized control silently eats the drag
 * strip around it. That is exactly how the sidebar's collapsed rail stopped
 * being draggable: a 32px button holding a 20px logo, centred in a 40px rail,
 * left ~4px of draggable window on each side.
 *
 * The invariant: a control inside a drag region is exactly as large as its hit
 * area needs to be. Anything that stretches (`w-full`, `flex-1`) claims the
 * whole strip.
 *
 * ── WHY THIS FILE DID NOT CATCH #105 ─────────────────────────────────────────
 * It asserted the wrong shape of thing, in two ways, and both are worth stating
 * because the fix for each is different.
 *
 * 1. It reads ONE LINE at a time and only for a literal `<button` on the same
 *    line as `draggable-region`. Every control that ate the drag surface in
 *    #105 was a descendant several lines and several elements away. Widened
 *    below: the whole JSX subtree under a drag region is now scanned.
 *
 * 2. More fundamentally — and this is the part no source-text test can fix —
 *    #105 was GEOMETRY, not markup. Every control in the tab strip obeys rule 1
 *    perfectly; each is sized to its glyph. The strip still ended up with 3.5px
 *    of drag above the tabs and, once the tabs filled it, 36px in total split
 *    into eighteen 2px slivers. No amount of reading the source reveals that.
 *    A guard for "is there anywhere left to grab" has to run the app and
 *    measure — that half lives in tests/e2e/drag-region.spec.ts, and it is the
 *    one that would have failed on the bug this file was written for.
 *
 * So: this file guards the RULES (which classes, which selectors), the e2e spec
 * guards the RESULT (how many pixels survive). Keep both.
 */

const RENDERER = __dirname

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full))
      continue
    }
    if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$/.test(entry)) continue
    out.push(full)
  }
  return out
}

/** Classes that make an element consume space it doesn't need. */
const STRETCHY = /\b(w-full|w-screen|flex-1|grow(?!-0))\b/

describe('DRAG_SAFE_CONTROL', () => {
  it('is sized to a hit area, not stretched', () => {
    expect(DRAG_SAFE_CONTROL).not.toMatch(STRETCHY)
    expect(DRAG_SAFE_CONTROL).toMatch(/\bw-\d\b/) // an explicit, small width
  })
})

describe('DRAG_GUTTER', () => {
  it('is a fixed reservation the tab list cannot eat', () => {
    // The whole point is that it survives a saturated strip. If it can shrink
    // or flex, sixteen tabs reclaim it and we are back to #105.
    expect(DRAG_GUTTER).not.toMatch(STRETCHY)
    expect(DRAG_GUTTER).toMatch(/\bflex-shrink-0\b/)
    expect(DRAG_GUTTER).toMatch(/\bw-\d/)
  })

  it('is wide enough to hit without aiming', () => {
    // Tailwind's w-N is N * 4px.
    const [, n] = DRAG_GUTTER.match(/\bw-(\d+)\b/) ?? []
    expect(Number(n) * 4).toBeGreaterThanOrEqual(GRAB_MIN - 4)
  })

  it('is actually mounted in the tab strip, outside the scroller', () => {
    const src = readFileSync(join(RENDERER, 'components/terminal/TerminalTabs.tsx'), 'utf8')
    expect(src).toContain('DRAG_GUTTER')
    // `overflow-x-auto` marks the scrolling tab list. The gutter must come
    // after that element closes — inside it, tabs would scroll it away.
    const gutterAt = src.indexOf('data-drag-gutter')
    const scrollerAt = src.indexOf('overflow-x-auto')
    expect(gutterAt).toBeGreaterThan(-1)
    expect(gutterAt).toBeGreaterThan(scrollerAt)
  })
})

/**
 * Roles that describe an AREA rather than a widget. Putting one of these in
 * index.css's no-drag list opts out however much of the window that area
 * covers — the blast radius is the layout, not a control. `[role="region"]`
 * shipped in that list on the strength of "catch any future widget"; a pane
 * carries it, and the day a pane lands inside a drag region the whole pane
 * goes dead. Widget roles only.
 */
const CONTAINER_ROLES = [
  'region',
  'group',
  'toolbar',
  'tablist',
  'navigation',
  'main',
  'banner',
  'complementary',
  'contentinfo',
  'form',
  'search',
  'list',
  'listbox',
  'grid',
  'table',
  'tabpanel',
  'dialog',
  'document',
  'application',
  'presentation',
  'none',
  'generic',
]

describe('the no-drag opt-out list', () => {
  const css = readFileSync(join(RENDERER, 'index.css'), 'utf8')
  const block = css.slice(css.indexOf('.draggable-region button'))
  const roles = Array.from(block.slice(0, block.indexOf('}')).matchAll(/\[role="([^"]+)"\]/g)).map(
    (m) => m[1],
  )

  it('names some roles at all', () => {
    // Guard the guard — if the selector block moves, the checks below would
    // silently pass on an empty list.
    expect(roles.length).toBeGreaterThan(0)
  })

  it('contains only interactive widget roles', () => {
    const offenders = roles.filter((r) => CONTAINER_ROLES.includes(r))
    expect(
      offenders,
      'a container/landmark role in the no-drag list kills dragging across its whole area, not over a control',
    ).toEqual([])
  })
})

describe('drag regions keep their draggable surface', () => {
  it('has no stretchy interactive element inside a .draggable-region subtree', () => {
    // A container that is BOTH the drag region and a button would be entirely
    // un-draggable — the opt-out would cover the whole strip. So would a
    // stretchy control nested anywhere beneath it, which is what the old
    // same-line check could not see.
    const offenders: string[] = []
    for (const file of sourceFiles(RENDERER)) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!line.includes('draggable-region')) return
        if (/<button|role="button"/.test(line)) {
          offenders.push(`${relative(RENDERER, file)}:${i + 1}: ${line.trim().slice(0, 100)}`)
        }
        // Walk forward through the drag region's subtree by brace/indent
        // proximity — a coarse but honest window: the ~40 lines that follow
        // the opening tag are where its children live in this codebase.
        for (let j = i + 1; j < Math.min(i + 40, lines.length); j++) {
          const l = lines[j]
          if (l.includes('draggable-region')) break
          if (!/<button|role="button"/.test(l) && !/className=/.test(l)) continue
          if (!/<button|role="button"/.test(l)) continue
          // The className may be on this line or the next few.
          const cls = lines.slice(j, Math.min(j + 6, lines.length)).join(' ')
          const m = cls.match(/className=[{"`]([^"`}]*)/)
          if (m && STRETCHY.test(m[1])) {
            offenders.push(`${relative(RENDERER, file)}:${j + 1}: ${l.trim().slice(0, 100)}`)
          }
        }
      })
    }
    expect(
      offenders,
      'a control in a drag region must be sized to its hit area, and the region must not itself be a button',
    ).toEqual([])
  })

  /**
   * A drag strip that renders TEXT must also suppress selection. Without it a
   * press-and-drag beginning on the label starts a text selection instead of a
   * window drag — so the strip drags everywhere except across its own title,
   * which is exactly the part of a title bar people reach for. Reported as
   * "the part near the Hormesis Workspace title isn't draggable".
   *
   * `aria-hidden` strips are exempt: they are pure spacers with nothing to
   * select.
   */
  it('every drag region suppresses text selection', () => {
    const offenders: string[] = []
    for (const file of sourceFiles(RENDERER)) {
      const text = readFileSync(file, 'utf8')
      text.split('\n').forEach((line, i) => {
        // className usages only — prose in comments names the class too, and
        // flagging those would train people to silence the guard.
        if (!line.includes('draggable-region') || !line.includes('className')) return
        if (line.includes('select-none') || line.includes('aria-hidden')) return
        offenders.push(`${relative(RENDERER, file)}:${i + 1}`)
      })
    }
    expect(
      offenders,
      'a .draggable-region containing text must also carry select-none, or a drag starting on the label becomes a text selection',
    ).toEqual([])
  })

  it('detects the pattern it bans', () => {
    // Guard the guard — a regex that matches nothing protects nothing.
    expect(STRETCHY.test('w-8 h-8 flex')).toBe(false)
    expect(STRETCHY.test('w-full h-11 flex')).toBe(true)
    expect(STRETCHY.test('flex-1 min-w-0')).toBe(true)
    expect(STRETCHY.test('flex-shrink-0 w-3')).toBe(false)
    expect(CONTAINER_ROLES).toContain('region')
    expect(CONTAINER_ROLES).not.toContain('button')
    expect(CONTAINER_ROLES).not.toContain('tab')
  })
})
