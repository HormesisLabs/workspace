/** 453 (founder, 22 Oct, founder-screenshot.png, a wide window: "Accounts · 4 · Claude MAX2 2% left" while a Roboshop
 *  headline "Nu pot citi conexiunea read-only (railway: Unauthorized…" took a third of the bar — "I want the accounts to
 *  still expand to showing individually in status bar when we have space"; after r1, "We should have segments
 *  reserved"; after r2, monitors their own reserved place and a resize that makes sense; then "this alignment sucks").
 *  the agent's rulings:
 *   1. the notice gives way first, down to a readable minimum (a name + ~24 characters), before the accounts fold;
 *   2. the chips keep 444's rules (readable name, whole %, the mark, never clipped); the fold chip stays the last
 *      resort, naming the lowest %;
 *   4. 1024 / 1512 / 1920 / 2560 px (and 800, the window's minimum), his 3 Claude + 1 Codex, dark and light, public
 *      and founder builds. At 1920 with a notice and the strip every account shows on its own;
 *   6–8. four segments — notice (from the left gutter), monitors, accounts (centred in theirs), counters (to the right
 *      gutter) — each with a reserved minimum no other can take, one fold ladder for the whole bar (statusbar-fit.ts:
 *      the accounts unfold, the monitor's name, the notice's text, the counters' words); r3 ruling 1: with no notice and no strip the
 *      notice segment is gone and the accounts take its room. Hani F.'s r1 case (a notice at 42 px of a 201 px minimum beside 810 px of accounts) cannot happen.
 *  The real status bar, report strip and Monitors chip, the app's CSS in its order, headless Chromium after the real
 *  fit; each segment's forms measured in the page, the expected state computed here from them. */
import { describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { fitStatusBar } from './statusbar-fit'
import { accountsOf, barMarkup, ladderStates, LEADS, type Lead } from './statusbar-453.testutil'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const build = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const FEATURES = { ...m.FEATURES }
  // Founder builds flip these three (founder-build.mjs); a getter so one file renders both builds.
  for (const k of ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const) Object.defineProperty(FEATURES, k, { get: () => build.founder || m.FEATURES[k], enumerable: true })
  return { ...m, FEATURES }
})

// The brief's four, and 800 (the window's minimum).
const WIDTHS = [800, 1024, 1512, 1920, 2560]
const LADDER = ['', '1', '2', '3', '4', '5', 'f1', 'f2', 'f3', 'min']
const LEVELS = [0, 1, 2, 9, 10]

type Seg = { l: number; r: number }
type Chip = { fold: boolean; word: string; provider: string; name: string; nameW: number; nameCut: boolean; pct: string; pctWhole: boolean; clipped: boolean; mark: boolean; sep: number | null }
type Text = { whole: number; shown: number; atMin: number; p24: number; p30: number; p32: number; p40: number; cut: boolean } | null
type Result = {
  fit: number; level: string | null; acct: string; mon: string; overflow: number; chips: Chip[]; chipSpan: Seg; room: Seg; gap: number
  left: Seg; mons: Seg | null; centre: Seg; right: Seg; rights: number[]; accounts: number[]; monForms: number[]; bothMin: number; leftWhole: number
  title: Text; headline: Text; project: { cut: boolean } | null; stripShown: boolean; leadShown: boolean
}

describe.skipIf(!chromiumBinary)('453: four reserved segments, one fold ladder; the accounts unfold first (Chromium)', () => {
  it('his 3 + 1 at 800 / 1024 / 1512 / 1920 / 2560, his state, a notice + strip, a long notice, none; dark and light; public and founder', async () => {
    const pages: Array<{ lead: Lead; founder: boolean; markup: string; css: string }> = []
    for (const founder of [false, true]) for (const lead of LEADS) {
      const markup = await barMarkup(lead, build, founder)
      expect(markup.includes('rp-strip'), `${lead}: the report strip rendered`).toBe(lead === 'notice + strip')
      expect(markup.includes('statusbar-notice"'), `${lead}: a notice rendered`).toBe(lead === 'notice + strip' || lead === 'long notice')
      expect(markup.includes('monitors-chip'), `${lead}: the Monitors chip rendered`).toBe(lead === 'his state')
      expect(markup.includes('accounts-fold-slot'), `${lead}: the fold chip rendered`).toBe(true)
      pages.push({ lead, founder, markup, css: await appCss(markup) })
    }
    const inputs = pages.flatMap(p => WIDTHS.flatMap(width => (['dark', 'light'] as const).map(mode => ({ width, height: 120, mode, markup: p.markup, css: p.css, fit: fitStatusBar.toString(), LADDER, LEVELS }))))
    const results = inChromium<Result>(inputs, `
      await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return await page.evaluate(({ LADDER, LEVELS }) => {
        const f = document.querySelector('footer'), lead = f.querySelector('.statusbar-lead'), box = f.querySelector('.statusbar-accounts'), mon = f.querySelector('.statusbar-monitors')
        window.fitStatusBar(f)
        const R = (e) => e.getBoundingClientRect()
        const right = []; for (let e = box.nextElementSibling; e; e = e.nextElementSibling) right.push(e)
        const seg = (els) => { const s = els.filter(e => e.getClientRects().length && R(e).width > 0); return s.length ? { l: Math.min(...s.map(e => R(e).left)), r: Math.max(...s.map(e => R(e).right)) } : { l: 0, r: 0 } }
        const cs = getComputedStyle(f), fr = R(f)
        const room = { l: fr.left + f.clientLeft + parseFloat(cs.paddingLeft), r: fr.left + f.clientLeft + f.clientWidth - parseFloat(cs.paddingRight) }
        const state = { fit: Number(f.getAttribute('data-fit')), level: f.getAttribute('data-squeeze'), acct: f.getAttribute('data-acct') ?? '', mon: f.getAttribute('data-mon') ?? '' }
        const shownEl = (e) => !!e && e.getClientRects().length > 0 && R(e).width > 0 && getComputedStyle(e).visibility !== 'hidden'
        const visible = (n) => n.firstElementChild && getComputedStyle(n.firstElementChild).display === 'none' ? n.dataset.short : n.textContent
        const chipEls = [...f.querySelectorAll('.account-chip, .codex-chip')].filter(shownEl)
        const chips = [...f.querySelectorAll('.account-chip')].filter(shownEl).map(c => {
          const r = R(c), cb = R(c.closest('.account-chips') ?? c.closest('.account-chip-slot'))
          const name = c.querySelector('.account-chip-name'), pct = c.querySelector('.account-chip-pct'), mark = c.querySelector('[data-provider-mark]')
          return { fold: c.classList.contains('accounts-fold'), word: c.querySelector('.accounts-fold-word')?.textContent ?? '', provider: mark?.getAttribute('data-provider-mark') ?? '',
            name: shownEl(name) ? visible(name) : '', nameW: shownEl(name) ? R(name).width : 0, nameCut: shownEl(name) && name.scrollWidth > name.clientWidth + 0.5, pct: shownEl(pct) ? pct.innerText.replace(/\\s+/g, ' ').trim() : '',
            pctWhole: shownEl(pct) && pct.scrollWidth <= pct.clientWidth + 0.5 && R(pct).right <= r.right + 0.5,
            clipped: c.scrollWidth > c.clientWidth + 0.5 || r.right > cb.right + 0.5 || r.left < cb.left - 0.5 || r.right > room.r + 0.5, mark: shownEl(mark),
            // The reset when it shows: from the end of "% left" to its "·" (a Range on that glyph).
            sep: (() => {
              const t = [...c.querySelectorAll('.account-chip-time-long, .account-chip-time-short')].find(e => e.getClientRects().length), node = t && t.firstChild
              if (!node || !pct || node.nodeType !== 3 || node.textContent.indexOf('·') < 0) return null
              const g = document.createRange(), k = node.textContent.indexOf('·'); g.setStart(node, k); g.setEnd(node, k + 1)
              return g.getBoundingClientRect().left - R(pct).right
            })() }
        })
        // A text's widths: whole, shown (inside its own box and its item's), and its first N characters (a Range).
        const notice = lead.querySelector(':scope > .statusbar-notice'), strip = lead.querySelector(':scope > .rp-strip')
        const prefix = (el, n) => { const t = el.firstChild; if (!t || t.nodeType !== 3) return 0; const g = document.createRange(); g.setStart(t, 0); g.setEnd(t, Math.min(n, t.length)); return g.getBoundingClientRect().width }
        const text = (el, item) => el && {
          whole: prefix(el, 1e9), shown: Math.max(0, Math.min(R(el).right, R(item).right) - R(el).left), cut: el.scrollWidth > el.clientWidth + 0.5,
          p24: prefix(el, 24), p30: prefix(el, 30), p32: prefix(el, 32), p40: prefix(el, 40), atMin: 0 }
        const title = notice ? text(notice.querySelector('.truncate'), notice) : null
        const headline = strip ? text(strip.querySelector('.rp-strip-t'), strip) : null
        const project = strip ? { cut: (p => p.scrollWidth > p.clientWidth + 0.5)(strip.querySelector('.rp-p')) } : null
        const stripShown = !!strip && shownEl(strip) && R(strip).width > 1
        const left = { l: R(lead).left, r: R(lead).right }, centre = { l: R(box).left, r: R(box).right }, rightSeg = seg(right)
        const mons = mon && mon.hasAttribute('data-mon-w') ? { l: R(mon).left, r: R(mon).right } : null
        // Each segment's forms, measured here (the fit's measuring CSS: the notice segment out of the row, nothing shrinks).
        const was = { lw: lead.getAttribute('data-lead-w'), out: lead.getAttribute('data-lead-strip-out'), aw: box.getAttribute('data-acct-w'), mw: mon.getAttribute('data-mon-w') }
        lead.removeAttribute('data-lead-w'); lead.removeAttribute('data-lead-strip-out'); box.removeAttribute('data-acct-w'); mon.removeAttribute('data-mon-w')
        f.setAttribute('data-seg-measure', '')
        const set = (k, v) => { if (v) f.setAttribute(k, v); else f.removeAttribute(k) }
        const rights = LEVELS.map(n => { set('data-squeeze', n ? String(n) : ''); const s = seg(right); return s.r - s.l })
        const accounts = LADDER.map(a => { set('data-acct', a); const s = seg([...box.children]); return s.r - s.l })
        const monForms = ['', 'min'].map(m => { set('data-mon', m); const s = seg([...mon.children]); return s.r - s.l })
        f.removeAttribute('data-seg-measure')
        // The notice segment's readable minimum (data-lead-measure="min", at least the slot) and whole.
        lead.setAttribute('data-lead-w', ''); lead.setAttribute('data-lead-measure', 'min')
        const bothMin = R(lead).width
        if (title) title.atMin = R(notice.querySelector('.truncate')).width
        if (headline) headline.atMin = R(strip.querySelector('.rp-strip-t')).width
        lead.setAttribute('data-lead-measure', 'whole')
        const leftWhole = R(lead).width
        lead.removeAttribute('data-lead-measure')
        for (const [e, k, v] of [[lead, 'data-lead-w', was.lw], [lead, 'data-lead-strip-out', was.out], [box, 'data-acct-w', was.aw], [mon, 'data-mon-w', was.mw]]) { if (v === null) e.removeAttribute(k); else e.setAttribute(k, v) }
        set('data-squeeze', state.level); set('data-acct', state.acct); set('data-mon', state.mon)
        return { ...state, overflow: f.scrollWidth - f.clientWidth, chips, chipSpan: seg(chipEls.length ? chipEls : [...box.children]), room, gap: parseFloat(cs.columnGap) || 0, left, mons, centre, right: rightSeg, rights, accounts, monForms,
          bothMin, leftWhole, title, headline, project, stripShown, leadShown: lead.getClientRects().length > 0 }
      }, { LADDER: input.LADDER, LEVELS: input.LEVELS })`)
    const rows: string[] = []
    results.forEach((r, i) => {
      const { width, mode } = inputs[i], { lead, founder } = pages[Math.floor(i / (WIDTHS.length * 2))]
      const ACCOUNTS = accountsOf(lead), urgent = ACCOUNTS.reduce((a, b) => (b.pct < a.pct ? b : a))
      const at = `${lead}, ${founder ? 'founder' : 'public'}, ${width}px ${mode} (state ${r.fit}: accounts ${r.acct || '0'}, monitors ${r.mon || 'whole'}, counters ${r.level ?? '0'})`
      const w = (s: Seg) => s.r - s.l
      const segments = (r.leadShown ? 1 : 0) + (r.mons ? 1 : 0) + 2
      const room = r.room.r - r.room.l - (segments - 1) * r.gap
      rows.push(`${at}: notice ${Math.round(w(r.left))} (min ${Math.round(r.bothMin)}) · ${r.mons ? `monitors ${Math.round(w(r.mons))} · ` : ''}accounts ${Math.round(w(r.centre))} (chips ${Math.round(w(r.chipSpan))}, min ${Math.round(r.accounts[r.accounts.length - 1])}) · counters ${Math.round(w(r.right))} (min ${Math.round(r.rights[r.rights.length - 1])}) · ${r.chips.map(c => c.fold ? `[${c.word} · ${c.name} ${c.pct}]` : `[${c.name} ${c.pct}]`).join(' ')}${r.stripShown ? ' · strip in sight' : ''}`)
      const fold = r.chips.filter(c => c.fold), single = r.chips.filter(c => !c.fold)
      // Ruling 2 (444's rules): never a half-visible chip; the mark, a whole % and a readable name on every chip.
      for (const c of r.chips) {
        expect.soft(c.clipped, `${at}: ${c.name} clipped`).toBe(false)
        expect.soft(c.pctWhole, `${at}: ${c.name} % whole ("${c.pct}")`).toBe(true)
        expect.soft(c.mark, `${at}: ${c.name} provider mark`).toBe(true)
        expect.soft(c.name, `${at}: a name on the chip`).not.toBe('')
        if (c.nameCut) expect.soft(c.nameW, `${at}: ${c.name} cut but readable (${c.nameW} px)`).toBeGreaterThanOrEqual(40)
        if (c.name.endsWith('…')) expect.soft(Array.from(c.name).length, `${at}: "${c.name}" keeps 6 characters`).toBeGreaterThanOrEqual(7)
        // Unfolded wide, the reset shows: "2% left · ↻ 48 m", never "left· ↻" (its leading space was dropped).
        if (c.sep !== null) expect.soft(c.sep, `${at}: ${c.name}: a space before the reset's "·"`).toBeGreaterThanOrEqual(2)
      }
      expect.soft(r.overflow, `${at}: overflow`).toBeLessThanOrEqual(0)
      if (fold.length) {
        expect.soft([fold.length, single.length], `${at}: one fold chip, nothing else`).toEqual([1, 0])
        expect.soft(fold[0].word, at).toBe('Accounts · 4')
        expect.soft(fold[0].provider, `${at}: the urgent account's mark`).toBe(urgent.provider)
        expect.soft(urgent.name.startsWith(fold[0].name.replace(/…$/, '')), `${at}: names "${fold[0].name}" for ${urgent.name}`).toBe(true)
        expect.soft(fold[0].pct.replace(/ left$/, ''), `${at}: the lowest %`).toBe(`${urgent.pct}%`)
      } else {
        expect.soft(single.map(c => [c.provider, c.pct.replace(/ left$/, '')]), at).toEqual(ACCOUNTS.map(a => [a.provider, `${a.pct}%`]))
        single.forEach((c, k) => expect.soft(ACCOUNTS[k].name.startsWith(c.name.replace(/…$/, '')), `${at}: "${c.name}" for ${ACCOUNTS[k].name}`).toBe(true))
      }
      // Rulings 6–8: the segments in order, one gap apart, on a fixed grid — the notice from the left gutter, the
      // counters to the right one, the accounts centred in theirs.
      // r3 ruling 1: no notice and no strip, no notice segment (no slot, no gap); the next segment takes the gutter.
      expect.soft(r.leadShown, `${at}: the notice segment there iff a notice or the strip is`).toBe(!!(r.title || r.headline))
      const afterLeft = r.mons ?? r.centre
      if (r.leadShown) {
        expect.soft(r.left.l, `${at}: the notice segment starts at the left gutter`).toBeCloseTo(r.room.l, 0)
        expect.soft(afterLeft.l - r.left.r, `${at}: notice | next`).toBeCloseTo(r.gap, 0)
      } else expect.soft(afterLeft.l, `${at}: no notice: the first segment starts at the left gutter`).toBeCloseTo(r.room.l, 0)
      if (r.mons) expect.soft(r.centre.l - r.mons.r, `${at}: monitors | accounts`).toBeCloseTo(r.gap, 0)
      expect.soft(r.right.l - r.centre.r, `${at}: accounts | counters`).toBeCloseTo(r.gap, 0)
      expect.soft(r.right.r, `${at}: the counters end at the right gutter`).toBeCloseTo(r.room.r, 0)
      expect.soft((r.chipSpan.l - r.centre.l) - (r.centre.r - r.chipSpan.r), `${at}: the accounts centred in their segment`).toBeCloseTo(0, 0)
      // The state shown is the widest one on the ladder that fits, from the forms as measured here (a fresh fit: no
      // hysteresis); the notice's text takes the room the state leaves up to its whole, the accounts' segment the rest.
      const { states, need } = ladderStates(r.accounts, r.monForms, r.rights, r.bothMin, r.leftWhole)
      // (A state that needs the room to within half a pixel may go either way: these forms are measured again here.)
      let lo = 0, hi = 0
      states.forEach((s, j) => { if (need(s) <= room - 0.5) lo = j; if (need(s) <= room + 0.5) hi = j })
      const want = r.fit >= lo && r.fit <= hi ? r.fit : hi
      const [a, m, l, lv] = states[want]
      expect.soft(r.fit, `${at}: the widest state that fits (needs ${states.map(s => Math.round(need(s))).join('/')} in ${Math.round(room)})`).toBe(want)
      expect.soft([r.acct, r.mon, Number(r.level ?? 0)], `${at}: that state's forms`).toEqual([LADDER[a], r.mons && m ? 'min' : '', LEVELS[lv]])
      const extra = Math.max(0, room - need(states[want])), text = l ? 0 : Math.min(extra, r.leftWhole - r.bothMin)
      const minimumsFit = room >= need(states[0]) - 0.5
      if (minimumsFit) { if (r.leadShown) expect.soft(w(r.left), `${at}: the notice segment's width`).toBeCloseTo((l ? r.leftWhole : r.bothMin) + text, 0) }
      else expect.soft(want, `${at}: below its minimum only beside every other segment at its own`).toBe(0)
      if (r.mons) expect.soft(w(r.mons), `${at}: the monitors exactly their form`).toBeCloseTo(r.monForms[m], 0)
      expect.soft(w(r.right), `${at}: the counters exactly their form`).toBeCloseTo(r.rights[lv], 0)
      if (minimumsFit) expect.soft(w(r.centre), `${at}: the accounts' segment: their step and the room left`).toBeCloseTo(r.accounts[a] + extra - text, 0)
      // The minimum: a name + ~24 characters of the notice (30–40 characters of its title, whole when shorter), the
      // strip's project whole and ~24 characters of its headline (24–32); the notice shows it whenever the bar has it.
      if (r.title) {
        expect.soft(r.title.atMin, `${at}: the notice's minimum shows ≥ 30 characters (or all)`).toBeGreaterThanOrEqual(Math.min(r.title.whole, r.title.p30) - 1)
        expect.soft(r.title.atMin, `${at}: the notice's minimum is about a name + 24 characters, not more than 40`).toBeLessThanOrEqual(r.title.p40 + 1)
        if (minimumsFit) expect.soft(r.title.shown, `${at}: the notice shows its minimum (${r.title.shown} px of ${r.title.atMin})`).toBeGreaterThanOrEqual(Math.min(r.title.whole, r.title.atMin) - 1)
      }
      if (r.headline && r.project) {
        expect.soft(r.headline.atMin, `${at}: the strip's minimum shows ≥ 24 characters of the headline (or all)`).toBeGreaterThanOrEqual(Math.min(r.headline.whole, r.headline.p24) - 1)
        expect.soft(r.headline.atMin, `${at}: the strip's minimum is about 24 characters, not more than 32`).toBeLessThanOrEqual(r.headline.p32 + 1)
        // The strip in sight exactly when the notice segment has room for both minimums.
        expect.soft(r.stripShown, `${at}: the strip in sight iff the notice segment (${w(r.left)}) holds both minimums (${r.bothMin})`).toBe(w(r.left) >= r.bothMin - 0.5)
        if (r.stripShown) {
          expect.soft(r.project.cut, `${at}: the strip's project whole`).toBe(false)
          expect.soft(r.headline.shown, `${at}: the strip shows its minimum`).toBeGreaterThanOrEqual(Math.min(r.headline.whole, r.headline.atMin) - 1)
          // Only text is cut, with "…"; the notice holds no empty room while the headline is cut.
          if (r.headline.cut && r.title) expect.soft(r.title.cut || r.title.shown >= r.title.whole - 1, `${at}: the notice holds no empty room while the headline is cut`).toBe(true)
        }
      }
    })
    // A wider bar is never further down the ladder: the state, the accounts' step, the counters' form and the strip.
    for (const p of pages) for (const mode of ['dark', 'light'] as const) {
      const at = `${p.lead}, ${p.founder ? 'founder' : 'public'}, ${mode}`
      const series = WIDTHS.map(width => results[inputs.findIndex(x => x.width === width && x.mode === mode && x.markup === p.markup)])
      const fits = series.map(r => r.fit), steps = series.map(r => LADDER.indexOf(r.acct)), levels = series.map(r => LEVELS.indexOf(Number(r.level ?? 0))), strips = series.map(r => r.stripShown ? 1 : 0)
      expect.soft(fits, `${at}: the state over ${WIDTHS.join('/')}`).toEqual([...fits].sort((x, y) => x - y))
      expect.soft(steps, `${at}: the accounts' step`).toEqual([...steps].sort((x, y) => y - x))
      expect.soft(levels, `${at}: the counters' form`).toEqual([...levels].sort((x, y) => y - x))
      expect.soft(strips, `${at}: the strip in sight`).toEqual([...strips].sort((x, y) => x - y))
    }
    // HW's vitest hides console output: the budgets go to a file when asked for.
    if (process.env.UNFOLD453_OUT) writeFileSync(process.env.UNFOLD453_OUT, rows.join('\n') + '\n')
    // Ruling 4: at 1920 (and wider) with a notice and the strip, and in his state, every account on its own chip at
    // full; the strip readable, "Role filled" whole.
    results.forEach((r, i) => {
      const { width, mode } = inputs[i], { lead, founder } = pages[Math.floor(i / (WIDTHS.length * 2))]
      if ((lead !== 'notice + strip' && lead !== 'his state') || width < 1920) return
      const at = `${lead}, ${founder ? 'founder' : 'public'}, ${width}px ${mode}`
      expect(r.chips.some(c => c.fold), `${at}: not folded`).toBe(false)
      expect(r.chips.map(c => c.provider), `${at}: four chips`).toEqual(accountsOf(lead).map(a => a.provider))
      expect(r.acct, `${at}: the chips at full`).toBe('')
      expect(r.chips.some(c => c.sep !== null), `${at}: the reset showing`).toBe(true)
      if (lead !== 'notice + strip') return
      expect(r.stripShown, `${at}: the strip in sight`).toBe(true)
      expect(r.title && r.title.cut, `${at}: "Role filled" whole`).toBe(false)
    })
  }, 400_000)
})
