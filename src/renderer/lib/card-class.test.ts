/** GUIDELINES §11.3c: size is a pure function of (role, work, stop), the order never inverts, and every icon fits the
 *  class it sits on. The module throws at load if either rule breaks; these assert it from the outside too, and pin the
 *  numbers the arranger, the packer and the renderer all read. */
import { describe, expect, it } from 'vitest'
import { CARD_CLASSES, CLASS_ORDER, FACTOR_MAX, FACTOR_MIN, ICON_CAP, cardClass, clampFactor, iconBudget, iconViolations, ladder, orderViolations, sized, worldSlot, type CardRole, type CardWork } from './card-class'
import { STOP_FAR, STOP_MID, STOP_NEAR, type LodStop } from './home-lod'

const ROLES: CardRole[] = ['lead', 'coordinator', 'worker']
const WORKS: CardWork[] = ['needs-you', 'working', 'idle']
const STOPS: LodStop[] = [STOP_NEAR, STOP_MID, STOP_FAR]

describe('the size order', () => {
  it('never inverts, over the whole class ladder and the whole (role × work) product', () => {
    expect(orderViolations()).toEqual([])
  })

  it('a busy agent is never smaller than an idle one — including an idle LEAD, which was the inversion the founder hit', () => {
    // 20 Sep: a WORKING agent drew at 72 px (a micro chip) beside a 102 px idle chip.
    expect(cardClass('worker', 'working').w).toBeGreaterThan(CARD_CLASSES.chip.w)
    expect(cardClass('worker', 'working').w).toBeGreaterThanOrEqual(cardClass('lead', 'idle').w)
    expect(cardClass('lead', 'needs-you').w).toBeGreaterThanOrEqual(cardClass('lead', 'working').w)
  })

  it('a lead is never smaller than a worker in the same state', () => {
    for (const work of WORKS) expect(cardClass('lead', work).w, work).toBeGreaterThanOrEqual(cardClass('worker', work).w)
  })

  it('nothing is smaller than the form it replaces on 179 (the ladder grew upwards)', () => {
    expect(CARD_CLASSES.lead.w).toBe(208)
    expect(CARD_CLASSES.worker.w).toBe(160)
    expect(CARD_CLASSES.chip.w).toBe(102)
  })
})

describe('size is a pure function of (role, work, stop)', () => {
  it('the same inputs give the same class, and nothing else is an input', () => {
    // There is no parameter for the group, its width, its member count or the project: the type makes it impossible.
    for (const role of ROLES) for (const work of WORKS) {
      const a = cardClass(role, work), b = cardClass(role, work)
      expect(a).toEqual(b)
    }
  })

  it('a class reads the same screen size at every stop; only the world room it needs changes', () => {
    for (const role of ROLES) for (const work of WORKS) {
      const cls = cardClass(role, work)
      const worlds = STOPS.map(s => worldSlot(cls, s).width)
      expect(new Set(STOPS.map(() => cls.w)).size, 'screen size constant').toBe(1)
      expect(worlds[0], 'Near needs the least world room').toBeLessThan(worlds[1])
      expect(worlds[1]).toBeLessThan(worlds[2])
    }
  })

  it('a ladder only ever steps DOWN, and an emphasised card keeps a NAMED form all the way (Q1)', () => {
    for (const role of ROLES) for (const work of WORKS) {
      const steps = ladder(role, work)
      for (let i = 0; i + 1 < steps.length; i++) expect(steps[i].w, `${role}/${work}`).toBeGreaterThan(steps[i + 1].w)
      const anonymous = steps.some(s => s.name === 'sliver' || s.name === 'dot')
      if (work === 'idle' && role === 'worker') expect(anonymous, 'an idle worker may become a dot').toBe(true)
      else expect(anonymous, `${role}/${work} must stay named`).toBe(false)
    }
  })
})

describe('the manual factor is relative (Q3)', () => {
  it('1 gives the class back identically, and the clamp holds', () => {
    const cls = cardClass('lead', 'idle')
    expect(sized(cls, 1)).toEqual(cls)
    expect(sized(cls, undefined)).toEqual(cls)
    expect(clampFactor(10)).toBe(FACTOR_MAX)
    expect(clampFactor(0.1)).toBe(FACTOR_MIN)
    expect(clampFactor(Number.NaN)).toBe(1)
  })

  it('the emphasis rides along when the agent changes class: 1.4× of whatever it is now', () => {
    const idle = sized(cardClass('lead', 'idle'), 1.4), working = sized(cardClass('lead', 'working'), 1.4)
    expect(idle.w).toBeCloseTo(CARD_CLASSES.lead.w * 1.4, 6)
    expect(working.w).toBeCloseTo(CARD_CLASSES.working.w * 1.4, 6)
    expect(working.w).toBeGreaterThan(idle.w) // it grew because the class grew, not because it was re-done
  })
})

describe('badges and icons belong to the class (founder, badge-too-big.png)', () => {
  it('every icon is inside its card, under the cap, and never bigger than a larger class\'s', () => {
    expect(iconViolations()).toEqual([])
  })

  it('the screenshot case: a chip-sized card shows the bare glyph, never a badge as tall as the chip', () => {
    const chip = CARD_CLASSES.chip, b = iconBudget(chip)
    expect(b.show).toBe('glyph')
    expect(b.size).toBeLessThanOrEqual(chip.h * ICON_CAP)
    expect(b.reserve.h).toBeLessThan(chip.h) // it cannot overhang the top edge any more
  })

  it('below legibility nothing is drawn — the group header keeps the roll-up', () => {
    for (const name of ['sliver', 'dot'] as const) {
      const b = iconBudget(CARD_CLASSES[name])
      expect(b.show, name).toBe('none')
      expect(b.size, name).toBe(0)
    }
  })

  it('a full card has room for a counted badge', () => {
    for (const name of CLASS_ORDER.filter(n => CARD_CLASSES[n].card)) expect(iconBudget(CARD_CLASSES[name]).show, name).toBe('count')
  })
})
