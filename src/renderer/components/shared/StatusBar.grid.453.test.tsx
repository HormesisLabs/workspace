/** 453 r3 (founder, founder-screenshot-2-alignment.png: "this alignment sucks" — a health sentence leading the bar, a
 *  monitor's raw railway error mid-bar, items at random gaps; and on r2's card: "monitoring stuff should have proper
 *  works … reserved space and somehow the behavior of the status bar on resize should make sense"). the agent's Rulings
 *  7 and 8, in headless Chromium on the real bar, the app's CSS and the real fit:
 *   - his exact state (host overloaded at 16 GB free, a failing Roboshop monitor, an account at 0 %): no sentence on
 *     the bar — the Host chip says "16 GB" in red at every width, the Monitors chip "Monitors · 1 failing", the raw
 *     error only in its popover — and, with no notice, no notice segment (r3 ruling 1: the accounts take its room;
 *     a notice still keeps one slot);
 *   - a fixed grid: one gap between every two items, one text size, one baseline, one icon size;
 *   - resize: 2560 → 760 → 2560 goes down the one fold ladder and back up it in reverse, a width never shows two
 *     states, a refit at the same width changes nothing, and a wider state comes back only HYSTERESIS px past the
 *     width it went at (no flicker when the window is dragged across a threshold). */
import { describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { fitStatusBar } from './statusbar-fit'
import { barMarkup, ladderStates, MONITOR_ERROR, type Lead } from './statusbar-453.testutil'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const build = vi.hoisted(() => ({ founder: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const FEATURES = { ...m.FEATURES }
  for (const k of ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const) Object.defineProperty(FEATURES, k, { get: () => build.founder || m.FEATURES[k], enumerable: true })
  return { ...m, FEATURES }
})

const LADDER = ['', '1', '2', '3', '4', '5', 'f1', 'f2', 'f3', 'min']
const LEVELS = [0, 1, 2, 9, 10]
const HYSTERESIS = 4
const PAGE = `
  await page.setContent('<!doctype html><html data-theme="' + input.mode + '"><head><style>' + input.css + '</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">' + input.markup + '</div></body></html>')
  await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })`
// In the page: the bar's state, its forms (the fit's measuring CSS) and every segment's box.
const PROBE = `
  window.__probe = ({ LADDER, LEVELS }) => {
    const f = document.querySelector('footer'), lead = f.querySelector('.statusbar-lead'), box = f.querySelector('.statusbar-accounts'), mon = f.querySelector('.statusbar-monitors')
    const R = (e) => e.getBoundingClientRect(), shown = (e) => e.getClientRects().length > 0 && R(e).width > 0
    const right = []; for (let e = box.nextElementSibling; e; e = e.nextElementSibling) right.push(e)
    const seg = (els) => { const s = els.filter(shown); return s.length ? Math.max(...s.map(e => R(e).right)) - Math.min(...s.map(e => R(e).left)) : 0 }
    const cs = getComputedStyle(f), gap = parseFloat(cs.columnGap) || 0
    const state = [f.getAttribute('data-fit'), f.getAttribute('data-squeeze'), f.getAttribute('data-acct'), f.getAttribute('data-mon')]
    const geometry = [lead, mon, box, ...right].map(e => shown(e) ? Math.round(R(e).left * 10) / 10 + '+' + Math.round(R(e).width * 10) / 10 : '-').join(' ')
    const was = [lead.getAttribute('data-lead-w'), lead.getAttribute('data-lead-strip-out'), box.getAttribute('data-acct-w'), mon.getAttribute('data-mon-w')]
    lead.removeAttribute('data-lead-w'); lead.removeAttribute('data-lead-strip-out'); box.removeAttribute('data-acct-w'); mon.removeAttribute('data-mon-w')
    const set = (k, v) => { if (v) f.setAttribute(k, v); else f.removeAttribute(k) }
    f.setAttribute('data-seg-measure', '')
    const rights = LEVELS.map(n => { set('data-squeeze', n ? String(n) : ''); return seg(right) })
    const accounts = LADDER.map(a => { set('data-acct', a); return seg([...box.children]) })
    const monForms = ['', 'min'].map(m => { set('data-mon', m); return seg([...mon.children]) })
    f.removeAttribute('data-seg-measure')
    lead.setAttribute('data-lead-w', ''); lead.setAttribute('data-lead-measure', 'min'); const both = R(lead).width
    lead.setAttribute('data-lead-measure', 'whole'); const whole = R(lead).width; lead.removeAttribute('data-lead-measure')
    ;[[lead, 'data-lead-w', was[0]], [lead, 'data-lead-strip-out', was[1]], [box, 'data-acct-w', was[2]], [mon, 'data-mon-w', was[3]]].forEach(([e, k, v]) => { if (v === null) e.removeAttribute(k); else e.setAttribute(k, v) })
    set('data-squeeze', state[1]); set('data-acct', state[2]); set('data-mon', state[3])
    const segments = (whole >= 0.5 ? 1 : 0) + (monForms[0] > 0 ? 1 : 0) + 1 + (rights[0] > 0 ? 1 : 0)
    const room = f.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - gap * (segments - 1)
    return { fit: Number(state[0]), acct: state[2] ?? '', level: Number(state[1] ?? 0), mon: state[3] ?? '', geometry, rights, accounts, monForms, both, whole, room }
  }`

type Probe = { fit: number; acct: string; level: number; mon: string; geometry: string; rights: number[]; accounts: number[]; monForms: number[]; both: number; whole: number; room: number }

describe.skipIf(!chromiumBinary)('453 r3: his state, a fixed grid, a resize that makes sense (Chromium)', () => {
  it('his exact state (host overloaded, a failing monitor, an account at 0 %): chips, not sentences; one gap, size, baseline and icon size', async () => {
    const pages: Array<{ founder: boolean; markup: string; css: string }> = []
    for (const founder of [false, true]) {
      const markup = await barMarkup('his state', build, founder)
      pages.push({ founder, markup, css: await appCss(markup) })
    }
    const WIDTHS = [1024, 1512, 1920, 2560]
    const inputs = pages.flatMap(p => WIDTHS.flatMap(width => (['dark', 'light'] as const).map(mode => ({ width, height: 120, mode, markup: p.markup, css: p.css, fit: fitStatusBar.toString() }))))
    type Grid = { text: string; title: string; notice: boolean; monitors: string; host: string; hostLevel: string; zero: boolean; gaps: Array<[string, number]>; sizes: string[]; tops: number[]; icons: string[]; noticeW: number; leadShown: boolean; firstL: number; gutter: number; slot: number; ch24: number; gap: number }
    const results = inChromium<Grid>(inputs, PAGE + `
      return await page.evaluate(() => {
        const f = document.querySelector('footer'); window.fitStatusBar(f)
        const R = (e) => e.getBoundingClientRect(), shown = (e) => !!e && e.getClientRects().length > 0 && R(e).width > 0 && getComputedStyle(e).visibility !== 'hidden'
        const gap = parseFloat(getComputedStyle(f).columnGap)
        // The items of each segment, left to right: the counters' children and the tallies, the chips, the monitors.
        const items = []
        const box = f.querySelector('.statusbar-accounts')
        for (let e = box.nextElementSibling; e; e = e.nextElementSibling) {
          if (!shown(e)) continue
          if (e.classList.contains('throughput-status-tallies')) items.push(['counters', [...e.children].filter(shown)])
        }
        const counters = []; for (let e = box.nextElementSibling; e; e = e.nextElementSibling) if (shown(e)) counters.push(e)
        items.push(['counters', counters])
        items.push(['accounts', [...f.querySelectorAll('.statusbar-accounts .account-chip, .statusbar-accounts .codex-chip')].filter(shown)])
        const gaps = []
        for (const [name, els] of items) for (let i = 1; i < els.length; i++) gaps.push([name + ' ' + i, R(els[i]).left - R(els[i - 1]).right])
        // Every visible text: its size and its line box's top (one baseline: one size, centred alike).
        const sizes = [], tops = []
        const walk = document.createTreeWalker(f, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          if (!n.textContent.trim() || !shown(n.parentElement)) continue
          const g = document.createRange(); g.selectNodeContents(n); const rr = g.getBoundingClientRect(); if (!rr.width) continue
          sizes.push(getComputedStyle(n.parentElement).fontSize + ' ' + n.textContent.trim().slice(0, 16)); tops.push(rr.top)
        }
        // 485 A v2: an icon's BOX, without the scale a counter's glyph is drawn at its ink size with (home-icons.css --hi-optical).
        const iconBox = s => { const c = getComputedStyle(s); return c.scale && c.scale !== 'none' ? { width: parseFloat(c.width), height: parseFloat(c.height) } : R(s) }
        const icons = [...f.querySelectorAll('svg')].filter(s => shown(s) && !s.classList.contains('fleet-chip-spark')).map(s => Math.round(iconBox(s).width) + 'x' + Math.round(iconBox(s).height) + ' ' + (s.getAttribute('class') || s.parentElement.className || 'svg'))
        const disk = f.querySelector('.host-chip [data-part="disk"]'), lead = f.querySelector('.statusbar-lead')
        const chips = [...f.querySelectorAll('.account-chip')].filter(shown).map(c => c.innerText)
        return { text: f.innerText, title: [...f.querySelectorAll('[title]')].map(e => e.getAttribute('title')).join(' | '), notice: !!f.querySelector('.statusbar-notice'),
          monitors: shown(f.querySelector('.monitors-chip')) ? f.querySelector('.monitors-chip').innerText.replace(/\\s+/g, ' ').trim() : '',
          host: shown(disk) ? disk.innerText : '', hostLevel: disk ? disk.parentElement.getAttribute('data-level') : '', zero: chips.some(t => /\\b0%/.test(t)),
          gaps, sizes, tops, icons, noticeW: R(lead).width, ch24: (() => { const t = document.createElement('span'); t.textContent = '0'.repeat(24); f.append(t); const w = R(t).width; t.remove(); return w })(), leadShown: lead.getClientRects().length > 0,
          firstL: R(f.querySelector('.statusbar-monitors')).left, gutter: R(f).left + parseFloat(getComputedStyle(f).paddingLeft),
          // A short notice's slot: the segment's minimum with a 2-character notice in it.
          slot: (() => { const n = document.createElement('button'); n.className = 'statusbar-notice flex items-center gap-1.5'; n.innerHTML = '<span class="w-1.5 h-1.5 rounded-full"></span><span class="truncate">Hi</span><span>1m</span>'; lead.prepend(n); window.fitStatusBar(f); const was = lead.getAttribute('data-lead-empty'); lead.removeAttribute('data-lead-empty'); lead.setAttribute('data-lead-w', ''); lead.setAttribute('data-lead-measure', 'min'); const w = R(lead).width; lead.removeAttribute('data-lead-measure'); n.remove(); if (was !== null) lead.setAttribute('data-lead-empty', was); return w })(), gap }
      })`)
    results.forEach((r, i) => {
      const { width, mode } = inputs[i], at = `his state, ${pages[Math.floor(i / (WIDTHS.length * 2))].founder ? 'founder' : 'public'}, ${width}px ${mode}`
      // Chips, not sentences: no health notice, no raw monitor error anywhere on the bar (its text or its hovers).
      expect.soft(r.notice, `${at}: no notice (the health sentence is the Host chip's)`).toBe(false)
      for (const s of ['Workspace Health', 'Host overloaded', 'railway', MONITOR_ERROR.slice(0, 20)]) expect.soft(r.text.includes(s) || r.title.includes(s), `${at}: "${s}" not on the bar`).toBe(false)
      expect.soft(r.monitors, `${at}: the Monitors chip`).toMatch(/^Monitors · 1 failing( · Roboshop · DB read-only)?$/)
      expect.soft([r.host, r.hostLevel], `${at}: the Host chip says the disk, in red`).toEqual(['16 GB', 'red'])
      expect.soft(r.zero, `${at}: the account at 0 % shows it`).toBe(true)
      // No notice: no notice segment, no slot, no gap — the Monitors chip takes the left gutter (ruling 1).
      expect.soft([r.leadShown, r.noticeW], `${at}: no notice segment`).toEqual([false, 0])
      expect.soft(r.firstL, `${at}: the first segment at the left gutter`).toBeCloseTo(r.gutter, 0)
      // A notice, however short, keeps one slot: a notice's readable minimum, ~24 characters and more.
      expect.soft(r.slot, `${at}: a short notice's slot holds ~24 characters (${r.ch24} px) and more`).toBeGreaterThan(r.ch24)
      // One gap between every two items: the bar's own 8 px (a variable another stylesheet also set made it 4).
      expect.soft(r.gap, `${at}: the bar's gap`).toBe(8)
      for (const [k, g] of r.gaps) expect.soft(g, `${at}: gap ${k}`).toBeCloseTo(r.gap, 0)
      // One text size, one baseline, one icon size.
      for (const s of r.sizes) expect.soft(s.split(' ')[0], `${at}: text size of "${s.slice(5)}"`).toBe('11px')
      expect.soft(Math.max(...r.tops) - Math.min(...r.tops), `${at}: one baseline (text tops ${Math.min(...r.tops)}–${Math.max(...r.tops)})`).toBeLessThanOrEqual(1)
      for (const s of r.icons) expect.soft(s.split(' ')[0], `${at}: icon ${s}`).toBe('12x12')
    })
  }, 300_000)

  // Hani F.'s r3 review: the Monitors popover is a fixed overlay rendered inside the monitors segment; opening it at a
  // fixed width must not move a segment or fold an account (it counted as 460 px of the segment and folded the accounts
  // at 1512). The real popover: the chip clicked in the fixture.
  it('opening, refitting, resizing with and closing the Monitors popover moves nothing on the bar', async () => {
    build.founder = false
    const open = await barMarkup('his state', build, false, true), closed = await barMarkup('his state', build, false)
    expect(open.includes('monitors-pop'), 'the real popover rendered').toBe(true)
    expect(closed.includes('monitors-pop'), 'closed: no popover').toBe(false)
    const css = await appCss(open)
    const WIDTHS = [1024, 1512, 1920]
    const inputs = WIDTHS.flatMap(width => [open, closed].map(markup => ({ width, height: 600, mode: 'dark', markup, css, fit: fitStatusBar.toString() })))
    type Bar = { pop: string; states: Record<string, string> }
    const results = inChromium<Bar>(inputs, PAGE + `
      const read = () => page.evaluate(() => {
        const f = document.querySelector('footer'), R = (e) => e.getBoundingClientRect(), r1 = (n) => Math.round(n * 10) / 10
        const box = f.querySelector('.statusbar-accounts'), after = []; for (let e = box.nextElementSibling; e; e = e.nextElementSibling) if (e.getClientRects().length) after.push(e)
        const seg = (e) => e && e.getClientRects().length ? r1(R(e).left) + '+' + r1(R(e).width) : '-'
        return [f.getAttribute('data-fit'), f.getAttribute('data-acct') ?? '', f.getAttribute('data-mon') ?? '', f.getAttribute('data-squeeze') ?? '',
          seg(f.querySelector('.statusbar-lead')), seg(f.querySelector('.statusbar-monitors')), seg(box), r1(Math.min(...after.map(e => R(e).left))) + '-' + r1(Math.max(...after.map(e => R(e).right)))].join(' | ')
      })
      const fit = () => page.evaluate(() => window.fitStatusBar(document.querySelector('footer')))
      const pop = await page.evaluate(() => { const p = document.querySelector('.monitors-pop'); return p ? getComputedStyle(p).position + ' in ' + p.parentElement.className : '' })
      const states = {}
      await fit(); states.first = await read()
      await fit(); states.refit = await read()
      if (pop) {
        // Resized with it open, and back.
        await page.setViewportSize({ width: input.width + 40, height: 600 }); await fit()
        await page.setViewportSize({ width: input.width, height: 600 }); await fit(); states.resized = await read()
        // Closed (the node gone, as React removes it), refit; opened again, refit.
        await page.evaluate(() => { window.__pop = document.querySelector('.monitors-pop'); window.__pop.remove() }); await fit(); states.closed = await read()
        await page.evaluate(() => { document.querySelector('.statusbar-monitors').append(window.__pop) }); await fit(); states.reopened = await read()
      }
      return { pop, states }`)
    WIDTHS.forEach((width, w) => {
      const o = results[w * 2], c = results[w * 2 + 1], at = `his state, ${width}px`
      expect(o.pop, `${at}: the popover is a fixed overlay inside the monitors segment`).toBe('fixed in statusbar-monitors')
      // The bar never shown with the popover open: the closed bar, fitted fresh, is the reference.
      for (const [k, v] of Object.entries(o.states)) expect.soft(v, `${at}: popover ${k} — the same bar as with it closed`).toBe(c.states.first)
      expect.soft(c.states.refit, `${at}: closed, refit`).toBe(c.states.first)
    })
  }, 300_000)

  it('resize 2560 → 760 → 2560: one ladder down and the same one back up, no flicker, nothing moves at a fixed width', async () => {
    build.founder = true
    const variants: Lead[] = ['his state', 'notice + strip']
    const inputs: Array<{ lead: Lead; width: number; height: number; mode: string; markup: string; css: string; fit: string; LADDER: string[]; LEVELS: number[]; HYSTERESIS: number }> = []
    for (const lead of variants) {
      const markup = await barMarkup(lead, build, true)
      inputs.push({ lead, width: 2560, height: 120, mode: 'dark', markup, css: await appCss(markup), fit: fitStatusBar.toString(), LADDER, LEVELS, HYSTERESIS })
    }
    type Step = { width: number; dir: 'down' | 'up'; probe: Probe; again: string }
    type Sweep = { steps: Step[]; jiggles: Array<{ lost: number; regained: number | null; series: number[]; back: number[] }> }
    const sweeps = inChromium<Sweep>(inputs, PAGE + `
      await page.addScriptTag({ content: ${JSON.stringify(PROBE)} })
      const at = async (width) => { await page.setViewportSize({ width, height: 120 }); return await page.evaluate(() => { const f = document.querySelector('footer'); window.fitStatusBar(f); return f.getAttribute('data-fit') }) }
      const probe = () => page.evaluate((a) => window.__probe(a), { LADDER: input.LADDER, LEVELS: input.LEVELS })
      const steps = []
      const widths = []; for (let w = 2560; w >= 760; w -= 20) widths.push(w)
      for (const [dir, list] of [['down', widths], ['up', [...widths].reverse()]]) for (const width of list) {
        await at(width)
        const p = await probe()
        // A refit at the same width (what a content change or a second observer callback does) changes nothing.
        await page.evaluate(() => window.fitStatusBar(document.querySelector('footer')))
        steps.push({ width, dir, probe: p, again: (await probe()).geometry })
      }
      // Dragged across each threshold one pixel at a time: down through it, then back up.
      const jiggles = []
      const down = steps.filter(s => s.dir === 'down')
      for (let i = 1; i < down.length; i++) {
        if (down[i].probe.fit === down[i - 1].probe.fit) continue
        const top = down[i - 1].width, series = [], back = []
        await at(top + 10); for (let w = top; w >= down[i].width; w--) series.push(Number(await at(w)))
        const before = series[0]; let lost = null
        for (let k = 0; k < series.length; k++) if (lost === null && series[k] < before) lost = top - k
        let regained = null
        for (let w = lost; w <= top + 10; w++) { const s = Number(await at(w)); back.push(s); if (regained === null && w > lost && s === before) regained = w }
        jiggles.push({ lost, regained, series, back })
      }
      return { steps, jiggles }`)
    const lines: string[] = []
    sweeps.forEach((sweep, v) => {
      const lead = variants[v]
      const down = sweep.steps.filter(s => s.dir === 'down'), up = sweep.steps.filter(s => s.dir === 'up')
      for (const s of sweep.steps) {
        const p = s.probe, at = `${lead}, ${s.dir} at ${s.width}px (state ${p.fit})`
        lines.push(`${lead} ${s.dir} ${s.width}: state ${p.fit} · accounts ${p.acct || 'whole'} · monitors ${p.mon || 'whole'} · counters ${p.level} · ${p.geometry}`)
        // Every width shows one state of the ladder: the forms the state says, never a mix outside it.
        const { states } = ladderStates(p.accounts, p.monForms, p.rights, p.both, p.whole)
        const [a, m, , lv] = states[p.fit]
        expect.soft([p.acct, p.mon, p.level], `${at}: the forms of its ladder state`).toEqual([LADDER[a], p.monForms[0] > 0 && m ? 'min' : '', LEVELS[lv]])
        expect.soft(s.again, `${at}: a refit at the same width moves nothing`).toBe(p.geometry)
      }
      // Down the ladder narrowing, up it widening, in exactly the reverse order.
      const fits = (l: Step[]) => l.map(s => s.probe.fit)
      expect.soft(fits(down), `${lead}: narrowing only goes down the ladder`).toEqual([...fits(down)].sort((x, y) => y - x))
      expect.soft(fits(up), `${lead}: widening only goes up it`).toEqual([...fits(up)].sort((x, y) => x - y))
      for (const s of up) {
        const d = down.find(x => x.width === s.width)!, p = s.probe
        const { states, need } = ladderStates(p.accounts, p.monForms, p.rights, p.both, p.whole)
        // The same state as on the way down, or — only inside the hysteresis band — the one below it.
        if (s.probe.fit !== d.probe.fit) {
          expect.soft(s.probe.fit, `${lead} up at ${s.width}px: at most the state the way down showed`).toBeLessThan(d.probe.fit)
          expect.soft(need(states[d.probe.fit]), `${lead} up at ${s.width}px: held back only within ${HYSTERESIS} px of its threshold`).toBeGreaterThan(p.room - HYSTERESIS - 0.5)
        }
      }
      expect.soft(new Set(fits(down)).size, `${lead}: the sweep crosses several states`).toBeGreaterThan(4)
      // No flicker: a state lost at a width comes back only HYSTERESIS px wider.
      for (const j of sweep.jiggles) {
        lines.push(`${lead} threshold: lost at ${j.lost}px, regained at ${j.regained}px · down ${j.series.join(' ')} · up ${j.back.join(' ')}`)
        expect.soft(j.regained, `${lead}: a state lost at ${j.lost}px comes back`).not.toBeNull()
        expect.soft(j.regained! - j.lost, `${lead}: lost at ${j.lost}px, back at ${j.regained}px`).toBeGreaterThanOrEqual(HYSTERESIS)
        // Pixel by pixel: only down the ladder on the way down, only up it on the way back — never back and forth.
        expect.soft(j.series, `${lead}: down through ${j.lost}px`).toEqual([...j.series].sort((x, y) => y - x))
        expect.soft(j.back, `${lead}: back up from ${j.lost}px`).toEqual([...j.back].sort((x, y) => x - y))
      }
    })
    if (process.env.SWEEP453_OUT) writeFileSync(process.env.SWEEP453_OUT, lines.join('\n') + '\n')
  }, 400_000)
})
