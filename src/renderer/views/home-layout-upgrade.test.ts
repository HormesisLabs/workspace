/** Composition repair regressions (founder.137 C1, C2).
 *  C1: a layout saved by the accepted collapse projection (1d2927c) renders identically after the
 *  A5 upgrade, without rewriting a saved entry. The fixture is Lior's upgrade probe serialized from
 *  that base: six projects with collapsed groups, plain / manual anchors / a dragged collapsed project.
 *  C2 (collapsed run drag) was removed with run cards: runs are not map items since Addendum 12 (see home-run-badges.test.ts). */
import { describe, expect, it } from 'vitest'
import { headerLayoutKey, readLayout, type HomeLayout } from './home-layout'
import { diff, drag, frame, mount, next, overlaps, parentsOf, sixProjects, type Frame, type Scene } from './home-layout-invariants.fixtures'
import { LEGACY_PROJECTION as legacy } from './home-layout-legacy-projection.fixture'

type Variant = { layout: HomeLayout; rects: Record<string, [number, number, number, number]> }
const variants = legacy.variants as unknown as Record<string, Variant>
const upgraded = (v: Variant): Scene => ({ ...sixProjects(), layout: readLayout(JSON.stringify(v.layout)) })
const rects = (f: Frame) => Object.fromEntries([...f.rects].map(([k, r]) => [k, [r.left, r.top, r.right, r.bottom]]))
const moved = (a: Frame, b: Frame) => diff(a, b).changed.map(c => c.key)
// Addendum 12: run cards, run regions and run nodes are no longer drawn; quiet agents the accepted base hid are now members.
const runRect = (key: string) => /^(run|card):|^node:node:\["run-node"/.test(key)
const QUIET_MEMBERS = ['agent:node:["pane","delta-backend-quiet"]'], GROWS_FOR_QUIET = ['group:header:["group","delta::Backend"]']

describe('C1 upgrade keeps saved arrangements', () => {
  it.each(Object.keys(variants))('%s: every accepted-base rect is kept (founder.140: collapsed groups are their header, overlapping projects make way) and no saved entry is rewritten', name => {
    const v = { ...variants[name], rects: Object.fromEntries(Object.entries(variants[name].rects).filter(([k]) => !runRect(k))) }, s = upgraded(variants[name]), saved = JSON.stringify(s.layout)
    const all = rects(mount(s)), got = Object.fromEntries(Object.entries(all).filter(([k]) => !QUIET_MEMBERS.includes(k)))
    expect(Object.keys(all).filter(runRect)).toEqual([])
    expect(Object.keys(got).sort()).toEqual(Object.keys(v.rects).sort())
    const projectOf = (key: string) => key.match(/"(?:project|group)","([^":]+)/)?.[1] ?? parentsOf(s.layout, key)[0]?.match(/"project","([^"]+)"/)?.[1]
    const hit = (a: number[], b: number[]) => Math.min(a[2], b[2]) > Math.max(a[0], b[0]) && Math.min(a[3], b[3]) > Math.max(a[1], b[1])
    const projects = Object.keys(v.rects).filter(k => k.startsWith('project:'))
    // Projects that overlapped another project in the accepted base; only they (and projects they push) may move down.
    const overlapped = new Set(projects.filter(a => projects.some(b => a !== b && hit(v.rects[a], v.rects[b]))).map(projectOf))
    const shift = new Map<string, number>()
    for (const [key, before] of Object.entries(v.rects)) {
      const after = got[key]
      if (key.startsWith('collapsed:') || key.startsWith('project:') || JSON.stringify(after) === JSON.stringify(before)) continue
      const collapsedGroup = key.startsWith('group:') && `collapsed:${key.slice(6)}` in got
      if (collapsedGroup) { expect(after, `${key} is drawn as its header strip`).toEqual(got[`collapsed:${key.slice(6)}`]); continue }
      if (GROWS_FOR_QUIET.includes(key)) { expect(Math.abs(after[0] - before[0]), `${key} keeps its x, and grows for its quiet member`).toBeLessThanOrEqual(2); continue }
      // GAPS 23: a group's drawn box hugs its content (cards + 8, a lead's Mid slot), never its old column — its size is
      // the content's now; its left edge moves by at most the pad change (6 → 8). Cards keep their x and size.
      if (key.startsWith('group:')) { expect(Math.abs(after[0] - before[0]), `${key} keeps its x (± the pad change)`).toBeLessThanOrEqual(2) }
      else {
        // 209 r2 (K13): a card's slot is its class box; the inline-summary reserve saved below it is no longer part of it.
        const reserve = v.layout.positions[key.replace(/^agent:/, '')]?.detailHeight ?? 0
        expect([after[0], after[2] - after[0], after[3] - after[1]], `${key} keeps its x and width; its height drops the saved reserve`).toEqual([before[0], before[2] - before[0], before[3] - before[1] - reserve])
      }
      // The accepted base was captured with run cards above the groups (every six-project column has a run). With those
      // gone (Addendum 12) automatically placed content rises into the freed space, so y may change in either direction.
      shift.set(projectOf(key)!, after[1] - before[1])
    }
    // (Removed with run cards: "only an overlapping base shifts" — content now rises into the space runs occupied.)
    void overlapped; void shift
    const drawn = Object.entries(got).filter(([k]) => k.startsWith('project:'))
    expect(drawn.flatMap(([a, ra], i) => drawn.slice(i + 1).filter(([, rb]) => hit(ra, rb)).map(([b]) => `${a} ∩ ${b}`))).toEqual([])
    // Rendering twice (first measured + settled) reads the legacy offsets; it never writes them.
    // A newly visible quiet member gains its own automatic entry; no saved entry is rewritten.
    const savedPositions = JSON.parse(saved).positions as Record<string, unknown>
    expect(Object.fromEntries(Object.keys(savedPositions).map(k => [k, s.layout.positions[k]]))).toEqual(savedPositions)
    expect(Object.keys(s.layout.positions).filter(k => !(k in savedPositions))).toEqual(['node:["pane","delta-backend-quiet"]'])
    expect(Object.values(s.layout.positions).filter(p => p.projection && (p.projection.x || p.projection.y)).length).toBeGreaterThan(0)
  })

  it('a drag after upgrade moves the dragged subtree by exactly the delta, once (no second offset)', () => {
    const s = upgraded(variants.none), before = mount(s), key = headerLayoutKey('group', 'atlas::Testing')
    const after = frame(drag(s, before.model, key, { x: 40, y: 30 }))
    for (const change of diff(before, after).changed) {
      if (change.key.startsWith('project:')) continue // the atlas project frame grows around its moved group
      expect([change.after!.left - change.before!.left, change.after!.top - change.before!.top], change.key).toEqual([40, 30])
    }
    expect(moved(before, after).filter(k => !k.startsWith('project:')).length).toBe(3) // Testing and its two agents
  })

  it('collapsing a group in another project keeps legacy-projected projects in place', () => {
    const s = upgraded(variants.none), before = mount(s)
    const after = frame(next(s, { options: { collapsedGroups: [...s.options.collapsedGroups!, 'billing::Frontend'] } }))
    // GAPS 23: the band the collapse frees is empty; a project on the next shelf row (forum) closes up — same x, same
    // size, up only. Nothing else moves.
    const closedUp = (k: string) => { const b = before.rects.get(k)!, a = after.rects.get(k)!; return a.left === b.left && a.right === b.right && a.bottom - a.top === b.bottom - b.top && a.top < b.top }
    expect(moved(before, after).filter(k => /atlas|forum/.test(k) && !(k.includes('forum') && closedUp(k)))).toEqual([])
  })

  it('expanding the group a legacy offset made room for returns its project to saved anchors without overlaps', () => {
    const s = upgraded(variants.none); mount(s)
    const after = frame(next(s, { options: { collapsedGroups: ['delta::Testing', 'forum::Backend'] } }))
    const atlas = [...after.rects].filter(([k]) => k.startsWith('group:') && k.includes('atlas::'))
    expect(overlaps(atlas)).toEqual([])
  })
})
