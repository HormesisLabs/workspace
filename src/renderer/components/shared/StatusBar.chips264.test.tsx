import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { StatusBar } from './StatusBar'
import { fitStatusBar } from './statusbar-fit'
import { notificationCenter } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true } }
})

/**
 * Lane 264 (founder, 30 Sep, 146/148/153.png): the account chips at the founder's real bar — three Claude accounts
 * (one used up, one at 93 % left but burning fast, one with no reading) and one Codex home — laid out in headless
 * Chromium with the real CSS and the real `fitStatusBar`:
 *  - WHICH account: a short name stays on every chip; it is the LAST thing to give way (time text shortens, then goes,
 *    then the bar, then the agent count); the full email leads the hover.
 *  - one line at every width: no chip wraps, nothing overflows or is clipped.
 *  - the % says what it is ("0% left"), and red means actually low — 93 % left is never red.
 *  - the Codex chip shows its agent count; an account with no reading (485 A6: no bar, no "—") says why on its hover.
 * 453: the accounts' step is `data-acct` (444's ladder); what the fit returns is the right segment's level.
 */
const chromium = (() => {
  for (const root of [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!root || !existsSync(root)) continue
    for (const dir of readdirSync(root).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse())
      for (const p of readdirSync(join(root, dir)).filter(d => d.startsWith('chrome-headless-shell'))) {
        const bin = join(root, dir, p, 'chrome-headless-shell'); if (existsSync(bin)) return bin
      }
  }
  return null
})()
const allCss = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? allCss(join(dir, e.name)) : e.name.endsWith('.css') && e.name !== 'index.css' ? [join(dir, e.name)] : [])

// r2 (verifier): 825/850/875 px clipped the % — every width from the app's 800 px minimum through the step transitions.
const WIDTHS = [800, 825, 850, 875, 900, 1000, 1100, 1280, 1512, 1728, 2200]
const LADDER = ['', '1', '2', '3', '4', '5', 'f1', 'f2', 'f3', 'min']
const now = Date.now(), reset = Math.floor(now / 1000)
const week = (left: number, h: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + h * 3600, expired: false })
const acct = (id: string, email: string, left: number | null, h: number, live: number, isDefault: boolean, level?: { level: string; why: string }) => ({
  // 444: a Workspace-made label, so the chip names the email.
  id, label: 'Default Claude', isDefault, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: left === null ? null : { observedAt: now, stale: false, windows: [week(left, h)], binding: week(left, h) }, workers: { live, working: Math.min(live, 2) },
  ...(level ? { capacityLevel: level } : {}),
})
// The founder's four chips (148/153.png, and workspace.accounts.capacity at 19:22 on 30 Sep).
const EMAILS = ['moss@example-labs.com', 'fixture-inbox@sample.invalid', 'alexmo@mail.test']
const NAMES = ['moss', 'fixture-inbox', 'alexmo']
const CHIPS = { planUsageEnabled: true, chips: [
  acct('max2', EMAILS[0], 0, 13.3, 2, false, { level: 'wall', why: 'the week is used up (0 % left)' }),
  acct('b88', EMAILS[1], 93, 146, 27, true, { level: 'tight', why: '104 % of what is left would be used before the reset in 146.0 h' }),
  acct('prev', EMAILS[2], null, 0, 0, false),
] }
const CODEX = { checkedAt: now, homes: [{ label: 'codex', dir: '~/.codex', agentsHere: true, login: { kind: 'email', email: 'moss@example-labs.com' }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
  windows: [{ windowMinutes: 300, usedPercent: 12, resetsAt: reset + 3 * 3600, expired: false }, { windowMinutes: 10080, usedPercent: 66, resetsAt: reset + 4 * 86400, expired: false }] } }] }
const pane = (i: number, state: string, provider = 'claude') => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'HW', title: `a${i}`, state, provider, accountProfileId: 'b88' })
const PANES = [...Array.from({ length: 6 }, (_, i) => pane(i, 'working')), ...Array.from({ length: 23 }, (_, i) => pane(10 + i, 'idle')), pane(40, 'working', 'codex'), pane(41, 'idle', 'codex'), pane(42, 'idle', 'codex')]

async function barMarkup(): Promise<string> {
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => PANES), accounts: { chips: vi.fn(async () => CHIPS), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => CODEX),
  }
  workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now } as never)
  const bar = render(<StatusBar />)
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) })
  const html = bar.container.innerHTML
  bar.unmount(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT); notificationCenter.reset()
  return html
}

type Part = { shown: boolean; text: string; title: string; rects: number }
type Chip = { title: string; tone: string; height: number; clipped: boolean; lines: number; name: Part & { whole: boolean; width: number }; left: Part; time: Part; bar: boolean; agents: Part; fill: string; leftColor: string }
type Result = { width: number; mode: string; squeeze: number; acct: string; folded: boolean; fitted: boolean; overflow: number; footerH: number; chips: Chip[]; alert: string; ok: string; warn: string }

describe.skipIf(!chromium)('account chips at the founder\'s bar (264, Chromium)', () => {
  it('say which account, stay on one line, say "% left", and are red only when actually low', async () => {
    const markup = await barMarkup()
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const theme = (await postcss([tailwind({ content: [{ raw: markup }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
    const own = allCss('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')
    const pages = (['dark', 'light'] as const).map(mode => ({ mode,
      html: `<!doctype html><html data-theme="${mode}"><head><style>${theme}</style><style>${own}</style></head><body style="margin:0;background:rgb(var(--bg));color:rgb(var(--fg));font-family:-apple-system,system-ui,sans-serif"><div id="s">${markup}</div></body></html>` }))
    const script = `import { chromium } from '@playwright/test'
      let input = ''; for await (const c of process.stdin) input += c
      const { pages, widths, exe, fit, shots } = JSON.parse(input), results = []
      const browser = await chromium.launch({ executablePath: exe })
      try {
        const page = await browser.newPage()
        for (const { mode, html } of pages) for (const width of widths) {
          await page.setViewportSize({ width, height: 200 })
          await page.setContent(html)
          await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + fit })
          results.push({ width, mode, ...(await page.evaluate(() => {
            const f = document.querySelector('footer'), squeeze = window.fitStatusBar(f)
            const shown = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden'
            const part = (e) => ({ shown: shown(e), text: e && shown(e) ? e.innerText.replace(/\\s+/g, ' ').trim() : '', title: e ? e.getAttribute('title') || '' : '', rects: e && shown(e) ? e.getClientRects().length : 0 })
            const chips = [...f.querySelectorAll('.account-chips .account-chip')].map(c => { // 444: the account chips (the fold chip is measured by StatusBar.accounts.444)
              const g = c.closest('.account-chips').getBoundingClientRect(), r = c.getBoundingClientRect()
              const name = c.querySelector('.account-chip-name')
              const texts = [...c.querySelectorAll('span')].filter(shown)
              const tops = new Set(texts.filter(s => !s.querySelector('span')).map(s => Math.round(s.getBoundingClientRect().top + s.getBoundingClientRect().height / 2)))
              return { title: c.getAttribute('title') || '', tone: c.getAttribute('data-capacity') || '', height: r.height, clipped: r.right > g.right + 0.5 || r.left < g.left - 0.5 || r.right > f.getBoundingClientRect().right + 0.5
                  || [...c.querySelectorAll('.account-chip-pct, .account-chip-agents')].filter(shown).some(e => e.getBoundingClientRect().right > r.right + 0.5),
                lines: Math.max(1, ...texts.map(s => s.getClientRects().length)) + (tops.size > 1 && Math.max(...tops) - Math.min(...tops) > 4 ? 1 : 0),
                name: { ...part(name), width: name ? name.getBoundingClientRect().width : 0, whole: !name || !shown(name) || name.scrollWidth <= name.clientWidth + 0.5 },
                left: part(c.querySelector('.account-chip-pct')), time: { ...part(c.querySelector('.account-chip-time')), text: [...c.querySelectorAll('.account-chip-time > span')].filter(shown).map(s => s.textContent).join('') },
                bar: shown(c.querySelector('.account-chip-bar')), agents: part(c.querySelector('.account-chip-agents')),
                fill: c.querySelector('.account-chip-fill') ? getComputedStyle(c.querySelector('.account-chip-fill')).backgroundColor : '', leftColor: c.querySelector('.account-chip-pct') ? getComputedStyle(c.querySelector('.account-chip-pct')).color : '' }
            })
            const probe = (v) => { const d = document.createElement('i'); d.style.color = 'rgb(var(' + v + '))'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c }
            const fitted = f.scrollWidth <= f.clientWidth + 0.5 && [...f.querySelectorAll('.account-chips, .account-chip')].every(e => e.scrollWidth <= e.clientWidth + 0.5)
            return { squeeze, acct: f.getAttribute('data-acct') ?? '', folded: /^f|^min/.test(f.getAttribute('data-acct') ?? '') && !!f.querySelector('.accounts-fold-slot'), fitted, overflow: f.scrollWidth - f.clientWidth, footerH: f.getBoundingClientRect().height, chips, alert: probe('--alert'), ok: probe('--ok'), warn: probe('--warn') }
          })) })
          if (shots) await page.locator('footer').screenshot({ path: shots + '/chips264-' + width + '-' + mode + '.png', animations: 'disabled' })
        }
      } finally { await browser.close() }
      console.log(JSON.stringify(results))`
    const results = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      input: JSON.stringify({ pages, widths: WIDTHS, exe: chromium, fit: fitStatusBar.toString(), shots: process.env.CHIPS264_SHOTS ?? null }), encoding: 'utf8', timeout: 150_000, env: hermeticEnv(process.env) })) as Result[]
    expect(results).toHaveLength(WIDTHS.length * 2)
    console.info('CHIPS264 ' + JSON.stringify(results.filter(r => r.mode === 'dark').map(r => ({ width: r.width, squeeze: r.squeeze, overflow: r.overflow, h: r.footerH,
      chips: r.chips.map(c => [c.name.text || '(hover)', c.left.text, c.time.text, c.bar ? 'bar' : '-', c.agents.text, c.tone, c.lines]) }))))
    const tallest = Math.max(...results.map(r => r.footerH))
    for (const r of results) {
      const at = `${r.width}px ${r.mode} (squeeze ${r.squeeze}, accounts ${r.acct || '0'})`
      // One line: the footer keeps one height at every width, no chip wraps, nothing overflows or is clipped.
      expect(r.footerH, `${at}: footer height`).toBe(tallest)
      expect(r.overflow, `${at}: footer overflow`).toBeLessThanOrEqual(0)
      expect(r.chips, `${at}: 3 Claude + 1 Codex chip`).toHaveLength(4)
      // 444: folded, the four are one chip (measured by StatusBar.accounts.444); unfolded, every chip as before.
      if (r.folded) continue
      for (const [i, c] of r.chips.entries()) {
        const who = `${at} chip ${i}`
        expect(c.lines, `${who}: one line`).toBe(1)
        expect(c.height, `${who}: chip height`).toBeLessThanOrEqual(24)
        expect(c.clipped, `${who}: clipped`).toBe(false)
        // WHICH account: a short name on the chip, whole or cut with an ellipsis; the full email leads the hover.
        expect(c.name.shown, `${who}: a name on the chip`).toBe(true)
        expect(c.name.rects, `${who}: name on one line`).toBe(1)
        // The order (time → name narrows → bar → agents); the name itself never goes.
        if (!c.bar) expect(c.time.shown, `${who}: time gone before the bar`).toBe(false)
        if (!c.agents.shown) expect(c.bar, `${who}: bar gone before the agents`).toBe(false)
        if (['3', '4', '5'].includes(r.acct)) expect(c.name.width, `${who}: name narrowed at step 3+`).toBeLessThanOrEqual(60)
      }
      const [max2, b88, prev, codex] = r.chips
      EMAILS.forEach((email, i) => {
        expect(r.chips[i].title.startsWith(email), `${at}: hover leads with ${email}: ${r.chips[i].title}`).toBe(true)
        expect(NAMES[i].startsWith(r.chips[i].name.text.replace(/…$/, '')), `${at}: short name "${r.chips[i].name.text}"`).toBe(true)
      })
      expect(codex.title, `${at}: Codex hover`).toMatch(/^Codex · moss@example-labs\.com/)
      // "0%" / "93%" say what they are — on the chip down to the last step, and always in the hover.
      const word = r.acct === 'min' ? '' : ' left'
      expect(max2.left.text, `${at}`).toBe(`0%${word}`)
      expect(b88.left.text, `${at}`).toBe(`93%${word}`)
      expect(codex.left.text, `${at}`).toBe(`34%${word}`)
      expect(b88.title, `${at}`).toMatch(/week: 93% left/)
      // Red only when actually low: the used-up account is red; 93 % left burning fast is amber, never red.
      expect(max2.tone, `${at}`).toBe('wall')
      expect(max2.leftColor, `${at}: 0% left in the alert colour`).toBe(r.alert)
      expect(b88.tone, `${at}`).toBe('watch')
      expect(b88.leftColor, `${at}: 93% left is not red`).not.toBe(r.alert)
      expect(b88.title, `${at}: why it is amber`).toMatch(/would be used before the reset/)
      // 485 A6: no reading → no bar and no "—": the chip is its mark and name, and its hover says why.
      expect([prev.left.shown, prev.bar], `${at}`).toEqual([false, false])
      expect(prev.title, `${at}: why there is no %`).toMatch(/week: no plan reading yet/)
      // The Codex chip counts its agents like the Claude chips.
      if (!['5', 'min'].includes(r.acct)) expect([codex.agents.text, b88.agents.text], `${at}: agent counts, Codex too`).toEqual(['3', '27'])
    }
    // "left" is dropped only in a narrow window, never at ≥ 1100 px.
    for (const r of results) if (r.width >= 1100) expect(['f3', 'min'], `${r.width}px ${r.mode}`).not.toContain(r.acct)
    // The fit never gives up: at every width some step fits (a clipped % would leave fitStatusBar short of STEPS + 1).
    for (const r of results) expect(r.fitted, `${r.width}px ${r.mode}: fitStatusBar found a fitting step`).toBe(true)
    // Wider never squeezes more; at 1512 px (the founder's) every name, bar and agent count shows.
    for (const mode of ['dark', 'light']) {
      // Above the ≤ 800 px media rules (HealthPill.css collapses its label there by itself, so 800 px needs fewer steps).
      // 453: the accounts' step (`data-acct`) and the right segment's level (what the fit returns), each.
      const at = (w: number) => results.find(r => r.width === w && r.mode === mode)!
      const steps = WIDTHS.filter(w => w > 800).map(w => LADDER.indexOf(at(w).acct)), levels = WIDTHS.filter(w => w > 800).map(w => at(w).squeeze)
      expect(steps, `${mode}: accounts`).toEqual([...steps].sort((x, y) => y - x))
      expect(levels, `${mode}: right segment`).toEqual([...levels].sort((x, y) => y - x))
      const founder = results.find(r => r.width === 1512 && r.mode === mode)!
      for (const c of founder.chips) expect([c.name.shown, c.bar, c.agents.shown], `1512 ${mode}: ${c.title.slice(0, 40)}`).toEqual(/week: no plan reading/.test(c.title) ? [true, false, false] : [true, true, true]) // 485 A6: no reading, 0 agents → the name alone
    }
  }, 200_000)
})
