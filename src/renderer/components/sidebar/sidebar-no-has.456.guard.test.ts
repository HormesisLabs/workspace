/** 456 s3 guard: no `:has()` that restyles a large subtree. release317's resizable-sidebar.css had
 *  `.sidebar-type:has(.resizable-sidebar-section) > :is(.sb-nav, .sidebar-head)`. With a selector continuing past the
 *  :has() (a combinator into the anchor's children or descendants), Chrome invalidates the anchor's whole subtree on every
 *  DOM change inside it ("allDescendantsMightBeInvalid"): the sidebar, 18,369 elements, restyled at 57–81 ms per tab
 *  change on the 2k-tab rig (tmp/next191/456-top-speed/s3). A :has() in the LAST compound restyles only that element and
 *  is fine. A selector that continues past a :has() is allowed only on the small anchors listed here (element counts from
 *  the same rig); anything else takes a class or data attribute on the parent instead. */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

const renderer = join(__dirname, '../..')
const SMALL_ANCHORS: Record<string, string> = {
  'jd-card': 'a judge card (tens of elements)',
  'throughput-statusbar': 'the status bar (110 elements)',
  'work-panel-row-body': 'one work-panel row',
  'home-map-project-header': 'one Home project header',
  'home-run-card': 'one run card',
  'svg[data-home-gesture=': 'the Home map, only while a resize gesture is held',
  'home-relationship': 'one relationship line',
}

const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n)
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.css') ? [p] : []
})
/** Each top-level selector of every rule, comments and declaration blocks removed. */
function selectors(css: string): string[] {
  const out: string[] = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let depth = 0, start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') { if (depth === 0) out.push(...splitTop(text.slice(start, i))); depth++; start = i + 1 }
    else if (text[i] === '}') { depth = Math.max(0, depth - 1); start = i + 1 }
    else if (text[i] === ';' && depth === 0) start = i + 1
  }
  return out.map((s) => s.trim()).filter((s) => s && !s.startsWith('@'))
}
function splitTop(s: string): string[] {
  const parts: string[] = []; let depth = 0, from = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')') depth--
    else if (s[i] === ',' && depth === 0) { parts.push(s.slice(from, i)); from = i + 1 }
  }
  return [...parts, s.slice(from)]
}
/** For a selector whose last :has() is followed by a combinator, the compound that holds that :has(); else null. */
function continuedAnchor(sel: string): string | null {
  const at = sel.lastIndexOf(':has(')
  if (at < 0) return null
  // The compound holding it runs between the top-level combinators around it (parentheses hide inner ones).
  let depth = 0, start = 0, end = sel.length
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (depth === 0 && /[\s>+~]/.test(c)) { if (i < at) start = i + 1; else { end = i; break } }
  }
  return sel.slice(end).trim() ? sel.slice(start, end) : null
}

it('no :has() restyles a large subtree (the sidebar root never; others only on listed small anchors)', () => {
  const offending: string[] = []
  for (const file of walk(renderer)) {
    for (const sel of selectors(readFileSync(file, 'utf8'))) {
      const anchor = continuedAnchor(sel)
      if (!anchor) continue
      const known = Object.keys(SMALL_ANCHORS).some((k) => anchor.includes(k)) && !anchor.includes('sidebar-type')
      if (!known) offending.push(`${relative(renderer, file)}: ${sel}`)
    }
  }
  expect(offending).toEqual([])
})

it('the check finds the release317 sidebar rule (so it cannot pass vacuously)', () => {
  expect(continuedAnchor('.sidebar-type:has(.resizable-sidebar-section) > :is(.sb-nav, .sidebar-head)')).toBe('.sidebar-type:has(.resizable-sidebar-section)')
  expect(continuedAnchor('.home-work-sidebar-slot:has(.resizable-sidebar-section)')).toBeNull()
  expect(continuedAnchor('.a .b:not(:has(.c)) .d')).toBe('.b:not(:has(.c))')
  expect(continuedAnchor('.a > .notice:has(+ .strip)')).toBeNull()
})
