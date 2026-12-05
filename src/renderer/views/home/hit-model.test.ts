import { describe, expect, it } from 'vitest'
import { hitConflicts, nested, rectsOverlap, type HitRect } from './hit-model'

const R = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
const project: HitRect = { key: 'P', kind: 'container', rect: R(0, 0, 400, 300), painted: true }
const group: HitRect = { key: 'G', kind: 'container', rect: R(10, 40, 390, 290), parent: 'P', painted: true }
const header: HitRect = { key: 'G#header', kind: 'group-header', rect: R(34, 36, 300, 70), parent: 'G', painted: true }
const projectHeader: HitRect = { key: 'P#header', kind: 'project-header', rect: R(24, -20, 300, 10), parent: 'P', painted: true }
const a: HitRect = { key: 'a', kind: 'member', rect: R(20, 80, 120, 140), parent: 'G', painted: true }
const b: HitRect = { key: 'b', kind: 'member', rect: R(130, 80, 230, 140), parent: 'G', painted: true }

describe('hit model (§6 what you see is what you click)', () => {
  it('overlap is strict interior overlap; touching edges do not count', () => {
    expect(rectsOverlap(R(0, 0, 10, 10), R(10, 0, 20, 10))).toBe(false)
    expect(rectsOverlap(R(0, 0, 10, 10), R(9, 0, 20, 10))).toBe(true)
  })
  it('nesting follows parent links through any depth', () => {
    const byKey = new Map([project, group, header, a].map(r => [r.key, r]))
    expect(nested(a, group, byKey)).toBe(true)
    expect(nested(a, project, byKey)).toBe(true)
    expect(nested(header, project, byKey)).toBe(true)
    expect(nested(a, header, byKey)).toBe(false)
  })
  it('a clean scene has no conflicts: members inside their group, header above them, grip on its own corner', () => {
    const grip: HitRect = { key: 'G#grip', kind: 'grip', rect: R(385, 285, 409, 309), parent: 'G', painted: true }
    expect(hitConflicts([project, projectHeader, group, header, a, b, grip])).toEqual({ unpainted: [], overlaps: [] })
  })
  it('two members sharing pixels, or a member under its header, are reported as overlaps', () => {
    const c: HitRect = { ...b, key: 'c', rect: R(100, 100, 200, 160) }
    const under: HitRect = { ...a, key: 'u', rect: R(40, 50, 90, 90) }
    const { overlaps } = hitConflicts([project, group, header, a, b, c, under])
    expect(overlaps.map(([x, y]) => `${x.key}×${y.key}`).sort()).toEqual(['G#header×u', 'a×c', 'a×u', 'b×c'].sort())
  })
  it('an edge band under a header is not a conflict (headers paint above bands, and take the pointer there)', () => {
    // The project's header strip sits over the top edge of the group's band.
    const band: HitRect = { ...group, rect: R(10, -12, 390, 290) }
    expect(hitConflicts([project, projectHeader, band]).overlaps).toEqual([])
  })
  it('an unpainted member is listed and never counted as hittable', () => {
    const ghost: HitRect = { ...a, key: 'ghost', painted: false, rect: R(20, 80, 120, 140) } // same rect as `a`
    const { unpainted, overlaps } = hitConflicts([project, group, a, ghost])
    expect(unpainted.map(r => r.key)).toEqual(['ghost'])
    expect(overlaps).toEqual([])
  })
})
