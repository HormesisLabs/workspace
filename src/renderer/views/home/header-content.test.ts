import { describe, expect, it } from 'vitest'
import { GROUP_CHEVRON_HIT_PX, HEADER_GAP, groupChevronHit, headerPresentation, headerInsets } from './header-content'
import { headerTextScale } from './card-zoom'
import { cardRows, rowsPx, tasksPx, NAME_SCREEN_PX, CARD_TYPE_PX } from './card-layout'
describe('whole-layout content reservations', () => {
  it('keeps project metadata on the title row, width-only, with the row at the band top whatever its height (201)', () => {
    const near = headerPresentation(460, 34, 1, true), tall = headerPresentation(460, 90, 1, true), short = headerPresentation(460, 23, 1, true)
    for (const p of [near, tall, short]) expect(p.metadata).toBe(true)
    expect(new Set([near, tall, short].map(p => p.titleLine)).size).toBe(1)
    expect(near.titleLine).toBeLessThanOrEqual(23)
    expect(near.font, '201c: a project title reads above the item name').toBeGreaterThan(NAME_SCREEN_PX.worker)
    expect(near.icon).toBe(near.font)
    const far = headerPresentation(460, 24, .3, true)
    // 273 r3 (V3): below the 70 % switch a header keeps the metadata row it had AT the switch (frozen, scaled with the map);
    // only a header too narrow for it there (200 × .7 = 140 < 160) goes without it, at every zoom below.
    expect(far.metadata).toBe(headerPresentation(460, 24, .7, true).metadata)
    expect(headerPresentation(200, 24, .3, true).metadata).toBe(false)
    expect(far.icon, 'the icon shows at the title size whenever the title does').toBe(far.font)
    expect(far.font * 1.25).toBeLessThanOrEqual(24)
  })
  it('never lets a group icon floor escape a small header', () => {
    for (const z of [1,.81,.79,.6,.46,.44,.3]) {
      const p = headerPresentation(448,34,z,false)
      expect(p.icon).toBeLessThanOrEqual(34)
      expect(p.font*1.25).toBeLessThanOrEqual(34)
    }
  })
  // 201c: this test used to pin the OPPOSITE ("keeps container titles below the actual compact agent type scale").
  // Founder on judge 9d896b35 (25 Sep): "Groups/ Projects text is too small compared to agents, and agents is too big";
  // the PM ruled that it overrides the old rule. Full ramp checks: type-ramp.test.ts.
  it('keeps container titles ABOVE the one item name at every zoom: project > group > agent', () => {
    for (const z of [.3,.44,.46,.6,.79,1,1.5]) {
      const group=headerPresentation(448,34,z,false), project=headerPresentation(460,30,z,true)
      expect(project.font).toBeGreaterThan(group.font)
      expect(group.font).toBeGreaterThan(CARD_TYPE_PX.name)
    }
  })
  it('clears the measured 3px interior reach of a selected corner mark on both sides', () => {
    for (const z of [1,.81,.79,.6,.46,.44,.3]) {
      const p=headerInsets(z)
      expect(p.left*z).toBeGreaterThanOrEqual(4)
      expect(p.right).toBe(p.left)
      if(z>=.5) expect(p.left).toBe(8)
      expect(p.top).toBe(4);expect(p.bottom).toBe(4)
    }
  })
  it('budgets symmetric task-sheet top and bottom padding in count and row forms', () => {
    expect(tasksPx(1,'count',0,false)).toBe(41)
    expect(tasksPx(1,'rows',2,true)).toBe(117)
  })
  it('reserves metadata once while giving the agent name its own line', () => {
    const budget={tileScreen:1,prominent:true,selected:true,contentPx:120,headerPx:22,tasks:6}
    const rows=cardRows(budget)
    expect(rowsPx(budget,rows)).toBeLessThanOrEqual(120)
    expect(rows.tasks.mode).not.toBe('none')
    expect(NAME_SCREEN_PX.worker).toBeGreaterThan(11.2)
  })
})
// 273 (founder, 1 Oct 19:05; A picked on judge 59c77dae) replaces K12's world-size titles: a title grows on the card
// name's ramp (card-zoom.ts) and still never outgrows its header band.
describe('273: container titles grow on the name’s ramp, never past their band', () => {
  it('a title is its design size × the ramp, capped by the band, and its controls follow it', () => {
    for (const project of [true, false]) {
      const near = headerPresentation(460, 34, 1, project)
      for (const z of [.8, .6, .45, .3, .2, .12]) {
        const p = headerPresentation(460, 34, z, project)
        expect(p.font, `z ${z}`).toBeCloseTo(Math.min(near.font * headerTextScale(z), 34 / 1.25), 9)
        expect(p.control, `z ${z}`).toBeCloseTo(p.font, 9)
        expect(p.titleLine, `z ${z}`).toBeLessThanOrEqual(34)
      }
    }
  })
})
describe("the collapse chevron's hit never covers the group's title (Cards D r2; verifier C on 210, founder zoom .219)", () => {
  // A group header row as HomeActivityMap draws it: the container's first 42 px less the header insets.
  const row = (z: number) => { const i = headerInsets(z); return { left: 100 + i.left, top: 50 + i.top, right: 600 - i.right, bottom: 50 + 42 - i.bottom } }
  const zooms = [3, 2, 1.25, 1, .8, .6, .45, .3, .219, .2, .12]
  it('clicking the title text never lands on the chevron: its hit ends short of where the text starts, at every zoom', () => {
    for (const z of zooms) {
      const r = row(z), plan = headerPresentation(r.right - r.left, r.bottom - r.top, z, false), hit = groupChevronHit(r, plan, z)
      const textLeft = r.left + plan.control + HEADER_GAP + plan.icon + HEADER_GAP
      expect(hit.right, `z ${z}`).toBeLessThanOrEqual(textLeft - 2 / z + 1e-9)
    }
  })
  it('it stays clickable: the hit always holds the drawn glyph, centred on slot 1', () => {
    for (const z of zooms) {
      const r = row(z), plan = headerPresentation(r.right - r.left, r.bottom - r.top, z, false), hit = groupChevronHit(r, plan, z), cx = r.left + plan.control / 2
      expect(hit.left, `z ${z}`).toBeLessThanOrEqual(cx - plan.font / 2 + 1e-9)
      expect(hit.right, `z ${z}`).toBeGreaterThanOrEqual(cx + plan.font / 2 - 1e-9)
      expect((hit.left + hit.right) / 2).toBeCloseTo(cx, 9)
    }
  })
  it(`where the title leaves room it is the full ${GROUP_CHEVRON_HIT_PX} px screen square (WCAG 2.5.8), or the glyph where that is larger`, () => {
    // 209 r3: with the type ramp a group title is 15 world px, so at z 2 the glyph (30 screen px) outgrows the 24 px square.
    for (const z of [2, 1.25, 1]) {
      const r = row(z), plan = headerPresentation(r.right - r.left, r.bottom - r.top, z, false), hit = groupChevronHit(r, plan, z), side = Math.max(GROUP_CHEVRON_HIT_PX, plan.font * z)
      expect((hit.right - hit.left) * z, `z ${z}`).toBeCloseTo(side, 9)
      expect((hit.bottom - hit.top) * z).toBeCloseTo(side, 9)
    }
  })
})
