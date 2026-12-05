/** N4 (359) follow-up, CI on the public line (StatusBar.accounts510 "2 errors + monitor + notice @1512"): the accounts folded to
 *  their smallest form (90 px) in a 521 px box where a 107 px form fits.
 *
 *  When the saved widths ask for more room than the bar has, `fitStatusBar` scales them (`ratio` < 1) so that the budgets fill
 *  the room exactly. Every state whose forms are within their budgets then needs exactly `room`, and `need(s) <= room` is a
 *  floating-point tie: summed in one order it lands 2e-13 px over on one machine's font metrics and under on another's. Over,
 *  NO state fits, `fit` stays 0 (the most folded state) and the accounts drop to 'min'. N4's held notice room made the founder's
 *  1512 px bar with the monitor over-requested, which exposed it.
 *
 *  This test drives the real `fitStatusBar` with stubbed layout (jsdom has none), at a bar width where the tie lands over:
 *  his saved widths, no notice on the bar (its room held), a monitor, the accounts' forms 1000 / 800 / 600 / 430 / 300 / 200 / 90. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fitStatusBar } from './statusbar-fit'

const HIS = { notice: 360.2109375, monitors: 650.34765625, accounts: 790.34375 }
const ACCOUNTS: Record<string, number> = { '': 1000, '1': 800, '2': 600, '3': 430, '4': 300, '5': 200, min: 90.0625 }
const SLOT = 218.40625, MON = { '': 700, min: 180.5 }, HEALTH = 24.5, COUNTERS = 310.25

function bar(clientWidth: number) {
  document.body.innerHTML = `<footer style="padding-left:0px;padding-right:0px;column-gap:0px">
    <div class="statusbar-lead"></div>
    <div class="statusbar-monitors"><span data-w="mon"></span></div>
    <div class="statusbar-accounts"><span data-w="acct"></span></div>
    <div class="statusbar-health"><span data-w="health"></span></div>
    <div class="statusbar-counters"><span data-w="counters"></span></div></footer>`
  const footer = document.querySelector('footer')!
  for (const [k, v] of Object.entries(HIS)) footer.setAttribute(`data-reserve-${k}`, String(v))
  Object.defineProperty(footer, 'clientWidth', { value: clientWidth })
  Object.defineProperty(footer, 'scrollWidth', { value: clientWidth })
  const w = (e: Element): number => {
    if (e.classList.contains('statusbar-lead')) return e.hasAttribute('data-has-notice') ? SLOT : 0
    switch (e.getAttribute('data-w')) {
      case 'acct': return ACCOUNTS[footer.getAttribute('data-acct') ?? '']
      case 'mon': return MON[(footer.getAttribute('data-mon') ?? '') as '' | 'min']
      case 'health': return HEALTH
      case 'counters': return COUNTERS
      default: return 0
    }
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { const n = w(this); return { left: 0, right: n, width: n, top: 0, bottom: 20, height: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect })
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) { return (w(this) > 0 ? [{}] : []) as unknown as DOMRectList })
  return footer
}

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

describe('fitStatusBar · scaled saved widths fill the bar exactly (a floating-point tie)', () => {
  it('the accounts take the widest form within their scaled budget, not the smallest (bar 1480.328125 px: need is 2e-13 px over room)', () => {
    const footer = bar(1480.328125)
    fitStatusBar(footer)
    // The accounts' budget here is 440.5 px (790 scaled by .50): '3' (430) is the widest form within it.
    expect(footer.getAttribute('data-acct')).toBe('3')
  })

  it.each([1375.984375, 1387.453125, 1422.6875, 1481.6875, 1300, 1512, 1728])('at %s px the accounts never fall to "min" while a wider form fits their budget', (cw) => {
    const footer = bar(cw)
    fitStatusBar(footer)
    const budget = Number(footer.querySelector<HTMLElement>('.statusbar-accounts')!.style.getPropertyValue('--acct-w').replace('px', ''))
    const widest = Object.entries(ACCOUNTS).filter(([, n]) => n <= budget + 0.5).sort((x, y) => y[1] - x[1])[0][0]
    expect(footer.getAttribute('data-acct') ?? '', `budget ${budget}`).toBe(widest)
  })
})
