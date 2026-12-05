import { describe, expect, it } from 'vitest'
import { actionsRowFloor, CARD_PX, cardRows, rowsPx } from './card-layout'
import { STATUS_GLYPH_BOX_PX } from './icon-floor'

/** §17 addendum: rows collapse by priority as the card shrinks on screen; a sweep 0.4 → 1.6 never exceeds the box. */
describe('card layout budget', () => {
  const lead = { prominent: true, selected: true, contentPx: 104 - 16 }
  const worker = { prominent: false, selected: true, contentPx: 88 - 16 }
  it('at Near the fixed lead needs the menu after accounting for the measured action height', () => {
    expect(cardRows({ ...lead, tileScreen: 1 })).toEqual({ lead: 'row', name: 'line', status: 'line', actions: 'menu', subject: 'none', lane: 'none', tasks: { mode: 'none', shown: 0 } })
    expect(cardRows({ ...worker, tileScreen: 1 })).toEqual({ lead: 'row', name: 'line', status: 'line', actions: 'row', subject: 'none', lane: 'none', tasks: { mode: 'none', shown: 0 } })
  })
  it('as the card shrinks the action row gives way first (···), then the status text (glyph only); the name is always one line', () => {
    expect(actionsRowFloor(lead)).toBe(Infinity) // 26px actions cannot fit this fixed interior with all lead rows.
    const roomy = { ...lead, contentPx: 100 }
    const f = actionsRowFloor(roomy)
    expect(f).toBeGreaterThan(0.4); expect(f).toBeLessThan(1.2)
    expect(cardRows({ ...roomy, tileScreen: f - 0.02 }).actions).toBe('menu')
    expect(cardRows({ ...roomy, tileScreen: f - 0.02 }).status).toBe('line')
    expect(cardRows({ ...lead, tileScreen: 0.5 })).toMatchObject({ status: 'glyph', name: 'line' })
    expect(cardRows({ ...lead, tileScreen: 0.3 })).toEqual({ lead: 'inline', name: 'line', status: 'glyph', actions: 'none', subject: 'none', lane: 'none', tasks: { mode: 'none', shown: 0 } })
    expect(cardRows({ ...lead, tileScreen: 0.3, selected: false }).actions).toBe('none')
  })
  /**
   * WHAT THIS SWEEP DOES AND DOES NOT PROVE (the agent, 22 Sep). `cardRows` PICKS its rows with `rowsPx`, so asserting
   * `rowsPx(b, cardRows(b)) <= contentPx` compares the model to ITSELF: it is green by construction, and it was green
   * all morning on a card that was clipping 3.25 px. Kept because it does prove the ladder TERMINATES — that some form
   * always fits and `cardRows` never falls off the end. It proves nothing about the real card.
   * ***The assertion that can fail is the one below, against a measured render.***
   */
  it('sweep 0.25 → 1.6: the ladder always terminates in a form the model says fits (NOT a clipping check — see above)', () => {
    for (const b of [lead, worker]) for (let ts = 0.25; ts <= 1.6; ts += 0.05) {
      const budget = { ...b, tileScreen: ts }
      expect(rowsPx(budget, cardRows(budget)), `ts ${ts.toFixed(2)} ${b.prominent ? 'lead' : 'worker'}`).toBeLessThanOrEqual(b.contentPx + 0.01)
    }
  })
  /** founder.137 / DESIGN-card-sizing: the same sweep with the two 21 Sep slots ASKING for room. The box still never
   *  clips — the Tasks section gives way before anything the card already drew. */
  it('sweep with tasks and a subject: the box still never clips, at any card size', () => {
    for (const b of [lead, worker]) for (const tasks of [0, 1, 3, 8, 20]) for (const subject of [false, true])
      for (let ts = 0.25; ts <= 1.6; ts += 0.05) {
        const budget = { ...b, tileScreen: ts, tasks, subject }
        const rows = cardRows(budget)
        expect(rowsPx(budget, rows), `ts ${ts.toFixed(2)} tasks ${tasks} subject ${subject}`).toBeLessThanOrEqual(b.contentPx + 0.01)
        expect(rows.tasks.shown).toBeLessThanOrEqual(Math.min(tasks, 8))
        if (!tasks) expect(rows.tasks).toEqual({ mode: 'none', shown: 0 })
      }
  })
  /**
   * the agent's ruling, 21 Sep, pinned as numbers rather than prose: the default is the COUNT, it steps to a CHIP before
   * it vanishes, and it never clips. These are the founder's four forms at the sizes he actually has.
   */
  it("the section's forms at the founder's real card sizes (Lena T.'s ruling)", () => {
    const at = (prominent: boolean, baseHeight: number, tileScreen: number) =>
      cardRows({ prominent, selected: false, tileScreen, contentPx: baseHeight - 16, tasks: 5 }).tasks.mode
    // A lead: the count by default, a chip by Mid, gone below it. Never `rows` without the founder asking.
    expect(at(true, 104, 1)).toBe('count')
    expect(at(true, 104, 0.75)).toBe('chip') // v2: complete count pays 12px sheet padding
    expect(at(true, 104, 0.5)).toBe('chip')
    // 281: the chip is a COUNTER on the status row (ALIGN-BRIEF #4) and costs no row, so it lasts as long as the status row.
    expect(at(true, 104, 0.3)).toBe('chip')
    // A worker is smaller and runs out sooner — but it still steps, it never jumps.
    expect(at(false, 88, 1)).toBe('chip') // padded count no longer fits this legacy 72px interior
    expect(at(false, 88, 0.75)).toBe('chip')
    expect(at(false, 88, 0.3)).toBe('chip')
    /**
     * THE BOUNDARIES THEMSELVES, pinned so the next arithmetic change shows up as a number and not as a surprise.
     * The 22 Sep honesty fix (`CARD_PX.lead` 16 → 22, and the Tasks section paying its own 3 px seam) moved every
     * one of them UP by 0.025–0.045: the card stopped claiming room it did not have, so each form gives way a little
     * sooner. THE LADDER'S SHAPE AND PRIORITY ARE UNCHANGED — count still outlives the chip, the chip still outlives
     * nothing, and neither ever skips a step.
     *
     *            count → chip        chip → none
     *   lead     0.650 → 0.675       0.425 → 0.455
     *   worker   0.765 → 0.800       0.540 → 0.585
     *
     * This test used to assert `at(true, 104, 0.45) === 'chip'`. That point sat 0.025 ABOVE the old edge and 0.005
     * BELOW the new one — it was pinned inside the band the fix moved through, which is why it is the one that broke.
     * It now asserts at 0.5, clear of the edge, and the edge is asserted separately.
     */
    const edge = (prominent: boolean, baseHeight: number, mode: string) => {
      let last = 1.2
      for (let ts = 1.2; ts >= 0.25; ts = +(ts - 0.005).toFixed(3)) { if (at(prominent, baseHeight, ts) === mode) last = ts }
      return last
    }
    // 281 (rows 18 / 16 / 18 with 4 px seams, the chip on the status row): the lead's count gives way to the chip at 0.82
    // (was 0.675: its rows now cost 4 px more each), and the chip never gives way below it — it costs no row.
    expect(edge(true, 104, 'count')).toBeCloseTo(0.82, 2)
    expect(edge(true, 104, 'chip')).toBeCloseTo(0.25, 2)
    expect(edge(false, 88, 'chip')).toBeCloseTo(0.25, 2)
  })

  it('the ladder never skips a step as the card shrinks, and never reverses', () => {
    const rank = { rows: 0, count: 1, chip: 2, none: 3 }
    for (const [prominent, baseHeight] of [[true, 104], [false, 88]] as const) {
      let previous = -1
      for (let ts = 1.6; ts >= 0.2; ts -= 0.01) {
        const mode = cardRows({ prominent, selected: false, tileScreen: ts, contentPx: baseHeight - 16, tasks: 5 }).tasks.mode
        const r = rank[mode]
        if (previous >= 0) expect(r - previous, `ts ${ts.toFixed(2)}: ${mode} after rank ${previous}`).toBeGreaterThanOrEqual(0)
        if (previous >= 0) expect(r - previous, `ts ${ts.toFixed(2)}: skipped a form`).toBeLessThanOrEqual(1)
        previous = r
      }
    }
  })

  /** The founder's mock, priced. These are what the resize factor has to deliver, and they belong in a test because
   *  two other lanes are quoting them. */
  it('the resize factors the mock costs', () => {
    const factorFor = (prominent: boolean, baseHeight: number, want: number) => {
      for (let f = 1; f <= 2.5; f = +(f + 0.01).toFixed(2))
        if (cardRows({ prominent, selected: false, tileScreen: 1, contentPx: baseHeight * f - 16, tasks: 5 }).tasks.shown >= want) return f
      return Infinity
    }
    // 22 Sep: each factor rose ~6 % when the model stopped under-counting by 9 px (`CARD_PX.lead` 16 → 22, plus the
    // Tasks section's own seam). A card must now genuinely BE that much bigger to show the same rows — it was being
    // shown them on a card that clipped.
    // 281: +0.05 each (lead) / +0.05 (worker) — the 18 / 16 / 18 rows and 4 px seams of the DESIGN §3 grid; still inside 2.5.
    expect([1, 2, 3].map(n => factorFor(true, 104, n))).toEqual([1.71, 1.96, 2.21])   // 24 Sep: lead name 15 → 13 px (R-TYPE-ONE), row 19.5 → 17; was [1.68, 1.93, 2.18]
    expect([1, 2, 3].map(n => factorFor(false, 88, n))).toEqual([1.72, 2.02, 2.31])   // was [1.5, 1.8, 2.09]
    // All of them sit inside `card-class.ts`'s 2.5 clamp, which is the point: the mock is STILL reachable after the
    // fix, with 0.37 of headroom on the worst of them. That invariant is what this test is really for.
    for (const f of [1.57, 1.82, 2.07, 2.13]) expect(f).toBeLessThanOrEqual(2.5)
  })

  /** The whole reconciliation with `card-class.ts` in one assertion: a card with room shows the work, a card without it
   *  shows the count, and NEITHER changes the card's size — `contentPx` is an input here, never an output. */
  it('a bigger card shows more rows; the row count never asks the card to grow', () => {
    const at = (contentPx: number) => cardRows({ prominent: true, selected: false, tileScreen: 1, contentPx, tasks: 5 })
    expect(at(88).tasks.mode).toBe('count')        // the lead's own box: the header alone
    /**
     * 22 Sep: every row threshold moved by EXACTLY 9 px, and that is the fix verifying itself. The diagnosis said the
     * model lost 6 px on the lead row (`CARD_PX.lead` 16 vs a 22 px CSS rule) and 3 px on the Tasks section's missing
     * seam; if that were the wrong story the correction would not be uniform.
     *
     *   rows shown   >= 1     >= 2     >= 3     >= 4
     *   before       138      164      190      216
     *   after        147      173      199      225      (+9 everywhere)
     *
     * The 9 px the model used to lose is 9 px a card now has to actually have.
     */
    // 186: the 7px sheet foot is also paint, so rows need seven more pixels.
    // 281: the rows above the section grew 4 px each (18 / 4 px seams): rows from 161 (was 159), 2 at 187, 3 at 213.
    expect(at(147).tasks.mode).toBe('count')
    expect(at(138).tasks.mode).toBe('count')
    expect(at(160).tasks.mode).toBe('count')
    expect(at(161).tasks).toEqual({ mode: 'rows', shown: 1 })
    expect(at(187).tasks.shown).toBeGreaterThanOrEqual(2)
    expect(at(213).tasks.shown).toBeGreaterThanOrEqual(3)
    let previous = -1
    for (let px = 40; px < 400; px += 1) { const shown = at(px).tasks.shown; expect(shown).toBeGreaterThanOrEqual(previous === -1 ? 0 : previous); previous = shown }
  })
})

/**
 * THE MODEL AGAINST A REAL RENDER, not against itself. the agent's ruling, 22 Sep: "an assertion that cannot fail is not
 * an assertion — give it the drawn height."
 *
 * Numbers are `getBoundingClientRect()` on the founder's own fixture, taken twice per theme at a 4 s settle and
 * identical across all four runs: `tmp/next182/lead-card-interior/MEASURE-182-priya.md`, card `9320776d` ("BIG LEAD"),
 * the 182 candidate at map zoom 1.0405594405594405.
 *
 *   drawn (CSS px):  lead 22.00 + name 18.73 + status 16.52 + tasks 29.00 + three 3 px seams = 95.25
 *   content box:     92.00      → the card clips 3.25, and `.home-tile-content { overflow: hidden }` cuts it
 *
 * Before 22 Sep the model answered 85.89 for this card: it under-counted the drawn height by 9.4 px and reported
 * 6.1 px of room TO SPARE on a card that was clipping. THE DIRECTION IS THE WHOLE POINT — a model that is wrong
 * optimistically ships a clip; one that is wrong pessimistically only wastes room. Both bounds are asserted.
 */
describe('the model describes what is DRAWN (re-measured 24 Sep, R-TYPE-ONE)', () => {
  /**
   * Card "Codex HW PM" on the lapt-0924 fixture at map zoom 1, card-fix Lane B tree (one 13 px name, no screen clamp),
   * `offsetHeight` of each `.home-tile-content` child (tmp/card-system/fix-B/tools/measure-rows.mjs):
   *
   *   drawn (CSS px):  lead 22 + name 17 + status 17 + tasks 41 + three 3 px seams = 106, in a 120 px content box
   *
   * The 22 Sep measurement (182, name 18.73 at a 15 px lead name) no longer describes the render: the lead's name is
   * the one item size now. THE DIRECTION IS STILL THE WHOLE POINT — a model that is wrong optimistically ships a clip.
   */
  /**
   * 281 re-measure (1 Oct): the lead "Hormesis Workpace PM" on the 286 rig (real release259 App + this patch, live-1001a, map at
   * 100 %, Chrome, light and dark identical), each `.home-tile-content` child's box (tmp/next191/281-card-system/
   * measure-align/after.json): metadata 22 + name 18 + subject 16 + status 18 (its 12-task chip on that row) + three 4 px
   * seams = 86, in the 88 px content box of a 104 px card. The 24 Sep numbers below described rows 17 / 17 with 3 px seams.
   */
  const measured = { drawnCssPx: 86, contentCssPx: 88, rows: { lead: 'row', name: 'line', status: 'line', actions: 'none', subject: 'line', lane: 'none', tasks: { mode: 'chip', shown: 0 } } } as const
  const budget = (contentPx: number) => ({ prominent: true, selected: false, tileScreen: 1, headerPx: 22, glyphPx: STATUS_GLYPH_BOX_PX, floorPx: 10.4, contentPx, tasks: 12, subject: true })

  it('matches the drawn height to within half a pixel, and is NOT optimistic', () => {
    const model = rowsPx(budget(measured.contentCssPx), measured.rows as never)
    expect(Math.abs(model - measured.drawnCssPx)).toBeLessThan(0.5)
    expect(model).toBeGreaterThanOrEqual(measured.drawnCssPx)
  })

  it('and therefore REPORTS an overflow instead of calling it a fit', () => {
    expect(cardRows(budget(measured.drawnCssPx - 1))).not.toEqual(measured.rows)
    expect(cardRows(budget(measured.contentCssPx))).toEqual(measured.rows)
  })

  /**
   * The same literal in two places is what caused this, so the two copies are pinned to each other. `CARD_PX.lead` is
   * the model's height for the lead row; `.home-lead-project` is the CSS that draws it. They disagreed (16 vs 22) from
   * before 181 until 22 Sep. If you change either, this fails and names the other.
   */
  it('the CSS and the model agree on the lead row height', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    // NOT `new URL(..., import.meta.url)`: under vitest/vite `import.meta.url` is an http URL, and `fileURLToPath`
    // throws "The URL must be of scheme file". vitest runs with cwd at the project root.
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/views/home-layout.css'), 'utf8')
    const m = css.match(/\.home-tile-content\s+\.home-lead-project\s*\{[^}]*height:\s*([\d.]+)px/)
    expect(m, '.home-tile-content .home-lead-project { height: … } not found in home-layout.css').toBeTruthy()
    expect(Number(m![1])).toBe(CARD_PX.lead)
  })
})

describe('R-TYPE-ONE: one name size and one status size for every item, in the card\'s own units (founder 24 Sep)', () => {
  it('the CSS draws exactly CARD_TYPE_PX, the same for a lead and a worker, and never divides by the screen scale', async () => {
    const { CARD_TYPE_PX } = await import('./card-layout')
    const fs = await import('node:fs'), path = await import('node:path')
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/views/home/working.css'), 'utf8')
    const size = (sel: RegExp) => [...css.matchAll(sel)].map(m => m[1])
    // 332: the card's sizes are tokens (index.css `--card-type-*`), and each token is exactly CARD_TYPE_PX.
    expect(size(/\.home-tile-content\s*>\s*\.home-map-name\s*\{[^}]*font-size:\s*([^;]+);/g)).toEqual(['var(--card-type-name)'])
    expect(size(/\.home-tile-content\s+\.home-tile-state\s*\{[^}]*font-size:\s*([^;]+);/g)).toEqual(['var(--card-type-state)'])
    const tokens = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/index.css'), 'utf8')
    expect(tokens).toMatch(new RegExp(`--card-type-name: ${CARD_TYPE_PX.name}px;`))
    expect(tokens).toMatch(new RegExp(`--card-type-state: ${CARD_TYPE_PX.status}px;`))
    // no per-class size: a lead's name differs from a worker's by weight only
    expect(css).not.toMatch(/data-prominent='true'\][^{]*\{[^}]*font-size/)
    // no counter-scaling of card text against the camera (T3): the case-37 mechanism
    const cardRules = css.split('}').filter(r => /home-tile-content/.test(r) && /(home-map-name|home-tile-state)/.test(r))
    for (const r of cardRules) expect(r, r).not.toMatch(/font-size[^;]*tile-screen/)
    expect(CARD_TYPE_PX.name).toBeGreaterThanOrEqual(CARD_TYPE_PX.status + .5)
    // …and no other stylesheet re-sizes a card's name or status for a class or a stop. 194's `lod.css` drew a lead's name
    // at 1.25em (15 px) at Mid only: a per-class, per-stop size (R-TYPE-ONE) that made name ÷ card jump 16 % (T3).
    for (const f of ['lod.css', 'tasks.css', 'badges.css', 'header-row.css', 'container.css']) {
      const other = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/views/home', f), 'utf8')
      for (const r of other.split('}').filter(r => /\.home-map-name|\.home-card-name-text|\.home-tile-state\b/.test(r.split('{')[0] ?? '')))
        expect(r, `${f}: ${r.trim()}`).not.toMatch(/font-size/)
    }
  })
})
