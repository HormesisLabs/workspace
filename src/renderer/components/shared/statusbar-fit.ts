/**
 * 206 (PM ruling, as recorded): when the status bar is short of room, parts give way — measured, not a width
 * threshold. 264 (founder: the chips stopped saying WHICH account): the account's name is the LAST to give way, and the
 * bar stays on one line. 444 (founder: "ar… 100%", a Codex chip cut mid-number, an account out of sight): the accounts
 * give way on their own ladder (`data-acct`, AccountChips.css), and no chip shrinks or hides its overflow:
 *   ''    whole: name · bar · % left · reset · agents
 *   1–5   the reset shortens ("↻ 6 d 2 h" → "↻ 6d"), the reset goes, the name narrows, the bar goes, the agents go
 *   f1    two or more accounts: they fold into ONE chip, "Accounts · N" · the most urgent account's mark, name and %
 *         (AccountsFold.tsx; click lists them all)
 *   f2    "Accounts · N" gives way to "+N" after the urgent account; the name narrows
 *   f3    "93% left" → "93%"
 *   min   the minimum, never less: the mark, the name's first 6 characters + "…" and the % (one account: its own chip)
 *
 * 453 (founder, 22 Oct: "I want the accounts to still expand to showing individually in status bar when we have space",
 * then "We should have segments reserved"; r3: "monitoring stuff should have proper works … and reserved space and
 * somehow the behavior of the status bar on resize should make sense", then "this alignment sucks"; the agent's rulings
 * 1, 6, 7 and 8): the bar is a fixed grid of four SEGMENTS, each with a reserved minimum no other segment can take,
 * each folding only inside its own room:
 *   notice    (`.statusbar-lead`) starts at the left gutter: a genuine notice and the report strip, nothing else. Its
 *             reservation is the notice's title to a name + ~24 characters and the strip's first item to its project
 *             + ~24 characters of headline (`data-lead-measure`), and a notice never less than one notice's slot
 *             (`--hw-status-lead-slot`), so one notice replacing another moves nothing. With no notice and no strip the
 *             segment is gone (`data-lead-empty`, the agent's r3 ruling 1: the reservation holds only while a notice
 *             exists) and its room goes to the accounts. N4 (359, founder: the bar moved when he docked an agent, whose
 *             own notice the bar then hides): a SAVED notice width is held, blank, with no notice, at one notice's slot
 *             or more, so a notice coming or going moves nothing
 *   monitors  (`.statusbar-monitors`, MonitorsChip): "Monitors · 1 failing", then the failing monitor's name
 *             (`data-mon="min"` without it); absent when there are no monitors
 *   accounts  (`.statusbar-accounts`): the ladder above, `min` reserved; the chips sit centred in their segment, which
 *             takes the room no other segment uses
 *   counters  everything after them — fleet, archive, host, health, tallies, needs-you, bell — ending at the right
 *             gutter: its minimum is its narrowest form (`data-squeeze` 10: as 9, and the fleet chip's "working" /
 *             "waiting" and the archive's "archived" go too; 9: the tallies, the fleet chip and the host chip without
 *             their words — the host chip keeps any amber/red reading — the health pill without its label; 2: only the
 *             health label back; 1: everything whole but the tallies at zero (485 A7: a zero goes before any word, and a
 *             dot without its word is never the first step); 0: everything whole)
 * ONE FOLD LADDER for the whole bar, from every segment at its minimum (state 0) to everything whole. Widening goes up
 * it in this order, narrowing comes down it in exactly the reverse one, one state at a time:
 *   1. the accounts unfold, step by step (min → f3 → f2 → f1 → 5 → … → whole)
 *   2. the Monitors chip gets its monitor's name
 *   3. the notice's text grows to its whole (the notice, then the strip)
 *   4. the counters get their words (10 → 9: the fleet's "working" / "waiting" and "archived"; → 2 → 1 → 0)
 * The state shown is the widest one whose measured width fits — a function of the width alone, so a width never shows
 * two states — and a wider state is taken only once it fits with HYSTERESIS px to spare, so a bar dragged across a
 * threshold never flickers between two forms. Room a state cannot use goes to the notice's text up to its whole, then
 * to the accounts' segment. Only a bar too narrow for every minimum gives the notice segment less than its own: the
 * strip goes out of sight first (`data-lead-strip-out`), then the notice's text is cut. Every form is measured, never
 * a width threshold. The state is on the footer (`data-fit`, out of `data-fit-n`).
 *
 * 462: the right-hand group now has a separate Health segment (Host + Workspace), followed by Counters.
 * Saved reservations are measured floors and caps for the selected forms; absent segments take no space. 510 (founder,
 * 26 Oct: "why are they compacted when we have space for all of them!?" — his saved accounts width, 790 px, held five
 * accounts folded in a 2560 px bar): the accounts' saved width is a floor only; they unfold into room no other segment
 * uses (his 453 wish), and fold back in the same order when it is not there. When a
 * window cannot hold the requested extra room, only that extra is reduced proportionally, keeping every measured
 * minimum. The saved requests remain unchanged, so widening restores them. The same ordered fold ladder applies.
 * Presence attributes replace relational CSS selectors to avoid sidebar/status ancestor invalidation on tab changes.
 *
 * Self-contained (no imports, no closures outside it) so the Chromium layout tests run this very function in the page.
 * Returns the counters' level.
 */
export function fitStatusBar(footer: HTMLElement): number {
  const LEVELS = [0, 1, 2, 9, 10]
  const HYSTERESIS = 4
  const box = footer.querySelector<HTMLElement>('.statusbar-accounts')
  const mon = footer.querySelector<HTMLElement>('.statusbar-monitors')
  const lead = footer.querySelector<HTMLElement>('.statusbar-lead')
  const health = footer.querySelector<HTMLElement>('.statusbar-health')
  const counters = footer.querySelector<HTMLElement>('.statusbar-counters')
  const groups = [lead, mon, box, health, counters]
  const names = ['notice', 'monitors', 'accounts', 'health', 'counters']
  for (const group of groups) { group?.removeAttribute('data-segment-w'); group?.removeAttribute('data-segment-empty') }
  const setAttr = (k: string, v: string) => { if (v) footer.setAttribute(k, v); else footer.removeAttribute(k) }
  const width = (e: Element | null) => (e ? e.getBoundingClientRect().width : 0)
  // From the first shown in-flow element's left to the last one's right. An overlay a segment renders (the Monitors
  // popover, fixed) takes no room in the row, so it is never part of a segment's width (Hani F.'s r3 review).
  const inFlow = (e: Element) => { const p = getComputedStyle(e).position; return p !== 'fixed' && p !== 'absolute' }
  const span = (els: Element[]) => {
    const shown = els.filter((e) => e.getClientRects().length > 0 && inFlow(e))
    const rects = shown.map((e) => e.getBoundingClientRect())
    return !rects.length ? 0 : Math.max(...rects.map(r => r.right)) - Math.min(...rects.map(r => r.left))
  }
  const right: Element[] = []
  for (let e = box?.nextElementSibling ?? null; e; e = e.nextElementSibling) right.push(e)
  const strip = lead?.querySelector<HTMLElement>(':scope > .rp-strip') ?? null
  lead?.toggleAttribute('data-has-strip', !!strip)
  lead?.toggleAttribute('data-has-notice', !!lead.querySelector(':scope > .statusbar-notice'))
  footer.toggleAttribute('data-has-accounts-fold', !!box?.querySelector('.accounts-fold-slot'))
  box?.removeAttribute('data-acct-w'); mon?.removeAttribute('data-mon-w'); lead?.removeAttribute('data-lead-w'); lead?.removeAttribute('data-lead-strip-out'); lead?.removeAttribute('data-lead-empty')
  // Each segment's forms, at their own width (`data-seg-measure`: the notice segment out of the row, nothing shrinks).
  const ladder = ['', '1', '2', '3', '4', '5', ...(box?.querySelector('.accounts-fold-slot') ? ['f1', 'f2', 'f3'] : []), 'min']
  let rights: number[], accounts: number[], mons: number[]
  const healths: number[] = [], counts: number[] = []
  footer.setAttribute('data-seg-measure', '')
  try {
    rights = LEVELS.map((n) => { setAttr('data-squeeze', n ? String(n) : ''); healths.push(health ? span(Array.from(health.children)) : 0); counts.push(counters ? span(Array.from(counters.children)) : 0); return span(right) })
    accounts = ladder.map((s) => { setAttr('data-acct', s); return box ? span(Array.from(box.children)) : 0 })
    mons = ['', 'min'].map((s) => { setAttr('data-mon', s); return mon ? span(Array.from(mon.children)) : 0 })
  } finally { footer.removeAttribute('data-seg-measure') }
  // No layout at all (jsdom): nothing to fit.
  if (!(rights[0] > 0) && !(accounts[0] > 0)) { setAttr('data-squeeze', ''); setAttr('data-acct', ''); setAttr('data-mon', ''); return 0 }
  // The notice segment at its minimum (the notice and the strip at theirs, at least the slot) and whole.
  let both = 0, whole = 0
  if (lead) {
    lead.setAttribute('data-lead-w', '')
    lead.setAttribute('data-lead-measure', 'min')
    both = width(lead)
    const noticeMin = width(lead.querySelector(':scope > .statusbar-notice')), stripMin = width(strip)
    lead.style.setProperty('--lead-notice-min', `${noticeMin}px`)
    lead.style.setProperty('--lead-strip-min', `${stripMin}px`)
    lead.setAttribute('data-lead-measure', 'whole')
    whole = Math.max(both, width(lead))
    lead.removeAttribute('data-lead-measure')
  }
  // Nothing to show: the segment goes, gap and all — unless the human saved its width (N4 359: then its room is held, blank,
  // so a notice coming or going moves nothing; docking an agent hides that agent's own notice, StatusBar `suppress`).
  const hasLead = !!lead && whole >= 0.5
  const savedLead = Number(footer.getAttribute('data-reserve-notice'))
  const holdLead = !!lead && !hasLead && footer.hasAttribute('data-reserve-notice') && Number.isFinite(savedLead) && savedLead > 0
  if (lead && !hasLead && !holdLead) lead.setAttribute('data-lead-empty', '')
  // Held, its minimum is one notice's slot, as with a notice in it: with or without one the bar divides its room alike.
  if (holdLead) { lead!.setAttribute('data-has-notice', ''); lead!.setAttribute('data-lead-measure', 'min'); both = width(lead); lead!.removeAttribute('data-lead-measure'); lead!.removeAttribute('data-has-notice') }
  // The room: the bar's content box less the gaps between the segments there are.
  const cs = getComputedStyle(footer), gap = parseFloat(cs.columnGap) || 0
  const hasMon = mons[0] > 0, hasRight = rights[0] > 0
  const segments = (hasLead || holdLead ? 1 : 0) + (hasMon ? 1 : 0) + (box ? 1 : 0) + (hasRight ? 1 : 0)
  const room = footer.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - gap * Math.max(0, segments - 1)
  // The ladder, state 0 first: [accounts step, monitors form, notice whole?, counters form].
  const last = (a: unknown[]) => a.length - 1
  const states: Array<[number, number, number, number]> = []
  for (let a = last(ladder); a >= 0; a--) states.push([a, 1, 0, last(LEVELS)])
  if (mons[0] > mons[1]) states.push([0, 0, 0, last(LEVELS)])
  if (whole > both) states.push([0, 0, 1, last(LEVELS)])
  for (let r = last(LEVELS) - 1; r >= 0; r--) states.push([0, 0, 1, r])
  // Health is split out of r4's right-hand group. Its gap is already included in rights/room.
  const minima = [hasLead || holdLead ? both : 0, mons[last(mons)], accounts[last(accounts)], healths[last(LEVELS)], counts[last(LEVELS)]]
  const rightGap = healths[0] > 0 && counts[0] > 0 ? gap : 0
  const available = room - rightGap
  const reservations = names.map((name, i) => {
    const raw = footer.getAttribute(`data-reserve-${name}`), n = Number(raw)
    return raw !== null && Number.isFinite(n) && n > 0 && minima[i] > 0 ? Math.max(minima[i], n) : undefined
  })
  // A smaller window keeps every readable minimum; remember the original request for when room returns.
  const spare = Math.max(0, available - minima.reduce((sum, n) => sum + n, 0))
  const requested = reservations.reduce<number>((sum, n, i) => sum + (n === undefined ? 0 : n - minima[i]), 0)
  const ratio = requested > spare ? spare / requested : 1
  const budgets = reservations.map((n, i) => n === undefined ? undefined : minima[i] + (n - minima[i]) * ratio)
  const natural = ([a, m, l, r]: number[]) => [l ? whole : both, mons[m], accounts[a], healths[r], counts[r]]
  const widths = (state: number[]) => natural(state).map((n, i) => Math.max(n, budgets[i] ?? 0))
  // 510: a saved width caps its segment's form, except the accounts' (a floor: `widths` keeps it, `need` must fit).
  const allowed = (state: number[]) => natural(state).every((n, i) => i === 2 || budgets[i] === undefined || n <= budgets[i]! + 0.5)
  const need = (state: number[]) => health && counters ? widths(state).reduce((sum, n) => sum + n, rightGap) : natural(state).slice(0, 3).reduce((sum, n) => sum + n, rights[state[3]])
  // The widest state that fits; a wider one than the bar showed only with HYSTERESIS px to spare.
  // N4 (359) follow-up: when saved widths ask for more than the bar holds, the scaled budgets fill `room` exactly, so every
  // state within them needs exactly `room` and the sum's rounding decided (2e-13 px over on CI's font metrics): over, no state
  // fit and the accounts fell to 'min' in a box their 107 px form fits. A state fits within TIE px (below the 1/64 px layout unit).
  const TIE = 0.01
  const fits = (s: number[], spare = 0) => allowed(s) && need(s) <= room - spare + TIE
  let fit = 0
  states.forEach((s, j) => { if (fits(s)) fit = j })
  let at = fit
  const prev = Number(footer.getAttribute('data-fit')), same = footer.getAttribute('data-fit-n') === String(states.length)
  if (same && Number.isInteger(prev) && prev < fit && fits(states[prev])) {
    at = prev
    for (let j = prev + 1; j <= fit; j++) if (fits(states[j], HYSTERESIS)) at = j
  }
  const [a, m, l, r] = states[at]
  setAttr('data-squeeze', LEVELS[r] ? String(LEVELS[r]) : ''); setAttr('data-acct', ladder[a]); setAttr('data-mon', hasMon && m ? 'min' : '')
  footer.setAttribute('data-fit', String(at)); footer.setAttribute('data-fit-n', String(states.length))
  // The room the state leaves: the notice's text first (up to its whole), then the accounts' segment.
  let extra = room - need(states[at])
  const allocated = widths(states[at])
  if (extra < 0) { allocated[0] = Math.max(0, allocated[0] + extra); extra = 0 }
  else if (!l && budgets[0] === undefined) { const t = Math.min(extra, whole - both); allocated[0] += t; extra -= t }
  // Automatic accounts keep r4's centred spare room. A reserved account box is its requested width or its form, if wider.
  const flexible = budgets[2] === undefined ? 2 : budgets[4] === undefined ? 4 : budgets.findIndex((n, i) => n === undefined && minima[i] > 0)
  if (flexible >= 0) allocated[flexible] += extra
  if (mon && hasMon) { mon.style.setProperty('--mon-w', `${allocated[1]}px`); mon.setAttribute('data-mon-w', '') }
  if (box) { box.style.setProperty('--acct-w', `${allocated[2]}px`); box.setAttribute('data-acct-w', '') }
  if (hasLead || holdLead) {
    lead!.style.setProperty('--lead-w', `${allocated[0]}px`)
    if (strip && allocated[0] < both - 0.5) lead!.setAttribute('data-lead-strip-out', '')
  }
  groups.forEach((group, i) => {
    if (!group) return
    if (minima[i] <= 0) group.setAttribute('data-segment-empty', '')
    group.dataset.segmentMin = String(minima[i])
    group.dataset.segmentMax = String(minima[i] + Math.max(0, spare - budgets.reduce<number>((sum, n, j) => sum + (j === i || n === undefined ? 0 : n - minima[j]), 0)))
    if (i >= 3) { group.style.setProperty('--segment-w', `${allocated[i]}px`); group.setAttribute('data-segment-w', '') }
    const handle = group.querySelector<HTMLElement>('[data-status-resize]')
    if (handle) {
      handle.setAttribute('aria-valuemin', String(Math.ceil(minima[i])))
      handle.setAttribute('aria-valuemax', String(Math.floor(Number(group.dataset.segmentMax))))
      handle.setAttribute('aria-valuenow', String(Math.round(allocated[i])))
      handle.setAttribute('aria-valuetext', `${Math.round(allocated[i])} pixels${reservations[i] === undefined ? ', automatic' : ', reserved'}`)
    }
  })
  // A sub-pixel sum past the bar comes off spare room, then the notice, as in r4.
  const over = footer.scrollWidth - footer.clientWidth
  if (over > 0 && extra > 0 && flexible >= 0) {
    const group = groups[flexible], variable = ['--lead-w', '--mon-w', '--acct-w', '--segment-w', '--segment-w'][flexible]
    group?.style.setProperty(variable, `${allocated[flexible] - Math.min(over, extra)}px`)
  }
  return LEVELS[r]
}
