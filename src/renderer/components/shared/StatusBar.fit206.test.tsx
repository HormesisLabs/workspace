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
import { presentAgentNotice } from '../../../shared/agent-notice-presentation'
// Founder surfaces: these render in a founder build (FEATURES.founderTools, flipped on by founder-build.mjs).
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true } }
})


/**
 * 206 (PM ruling on 201): the founder's laptop is narrower than 1800 px, and he asked to SEE the agent count and the
 * fill bar. When the bar is short of room, host health, then emails, give way (the PM's recorded ruling: he asked to
 * see the emails): host health collapses to a dot + hover first, then the account chips to mark + bar + % + agents
 * with the email on hover. The notice, the fleet count and every fill bar stay. Nothing he asked for disappears at
 * ≥ 1280 px.
 *
 * happy-dom has no layout, so the real StatusBar's markup is laid out in headless Chromium with the real CSS, and
 * the real `fitStatusBar` runs in the page (a child process: Playwright does not run inside happy-dom).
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

const WIDTHS = [1280, 1512, 1728]
const GB = 1024 ** 3
const now = Date.now(), reset = Math.floor(now / 1000)
const week = (left: number) => ({ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 70 * 3600, expired: false })
const five = (left: number) => ({ kind: 'five_hour' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: reset + 2 * 3600, expired: false })
const acct = (id: string, email: string, left: number, live: number, working: number, isDefault: boolean) => ({
  // 444: a Workspace-made label, so the chip names the email.
  id, label: 'Default Claude', isDefault, identity: 'verified', fpShort: 'abcd', sameAs: null, email, plan: 'Claude Max',
  quota: { observedAt: now, stale: false, windows: [week(left), five(80)], binding: week(left) }, workers: { live, working },
})
// The founder's bar: two Claude accounts, one Codex home signed in with ChatGPT, 36 panes, 52.png's notice.
const EMAILS = ['alexmo@mail.test', 'moss@example-labs.com']
const CHIPS = { planUsageEnabled: true, chips: [acct('a', EMAILS[0], 57, 23, 5, true), acct('b', EMAILS[1], 79, 11, 2, false)] }
const CODEX = { checkedAt: now, homes: [{ label: 'codex', dir: '~/.codex', login: { kind: 'chatgpt' }, reading: { ok: true, source: 'codex-rollout-undocumented', observedAt: now - 60_000, stale: false, planType: 'pro', limitId: 'codex',
  windows: [{ windowMinutes: 300, usedPercent: 12, resetsAt: reset + 3 * 3600, expired: false }, { windowMinutes: 10080, usedPercent: 38, resetsAt: reset + 4 * 86400, expired: false }] } }] }
const pane = (i: number, state: string, provider = 'claude') => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: 'd1', projectName: 'BirdBite', title: `a${i}`, state, provider, accountProfileId: i % 3 ? 'a' : 'b' })
const PANES = [...Array.from({ length: 7 }, (_, i) => pane(i, 'working')), pane(7, 'blocked'), ...Array.from({ length: 26 }, (_, i) => pane(10 + i, 'idle')), pane(40, 'working', 'codex'), pane(41, 'idle', 'codex')]
const HOST = { level: 'amber', load1: 11.4, cores: 12, freeDisk: 21 * GB, availableMem: 5.1 * GB, reclaimableBytes: 0, deletableBytes: 0, preview: [], lastRun: null, incomplete: false,
  totalMem: 36 * GB, swapUsed: 16 * GB, swapTotal: 18 * GB, memPressure: 'warn', top: [{ name: 'node vitest run src', cpu: 182, rss: 2.3 * GB, where: 'pane “Kip J.”' }] }

async function barMarkup(): Promise<string> {
  ;(window as unknown as { workspace: unknown }).workspace = {
    agentPanes: vi.fn(async () => PANES), accounts: { chips: vi.fn(async () => CHIPS), capacity: vi.fn(async () => ({ accounts: [] })), onChanged: () => () => {} },
    codexUsage: vi.fn(async () => CODEX),
  }
  const finding = { id: 'f1', invariant: 'host-load', code: 'x', severity: 'amber', title: 'Host amber', detail: '', evidence: [], subject: {}, since: now, firstSeenAt: now, lastSeenAt: now, actions: [] }
  workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'amber', counts: { red: 0, amber: 2 }, findings: [finding, { ...finding, id: 'f2' }], host: HOST } as never)
  const shaped = presentAgentNotice({ notice: { kind: 'permission', paneId: 'p-zoe' } as never, title: 'Claude needs approval',
    detail: 'for uid in 914 913 909 906 903; do bash scripts/billing/reconcile-user.sh --uid "$uid" --since 2026-09-01; done',
    agent: { name: 'Zoe D. — Agent', role: 'Agent', provider: 'claude' }, project: 'BirdBite' })!
  notificationCenter.record({ id: 'n-zoe', severity: 'warn', title: shaped.title, detail: shaped.detail, presentation: shaped.presentation, createdAt: now - 23_000, pending: true, attentionKey: 'k-zoe', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' }, 
    source: { tabId: 't-zoe', domainId: 'd1', domainName: 'BirdBite', projectIconDataUrl: null, projectIcon: '📦' } } as never)
  // 275: the agent's request is a needs-you item, so the bar shows it only as the "1 need you" chip. The line still has to fit a
  // long TRANSIENT notice beside every chip — the newest notice, so it is the one the line shows.
  notificationCenter.record({ id: 'n-build', severity: 'info', title: 'Build finished · release259 candidate · 1,211 files verified against the frozen manifest', createdAt: now - 5_000, pending: false } as never)
  const bar = render(<StatusBar />)
  await act(async () => { await new Promise(r => setTimeout(r, 2600)) }) // the pane poll + the account and Codex fetches
  const html = bar.container.innerHTML
  bar.unmount(); workspaceHealthStore.set(EMPTY_HEALTH_REPORT); notificationCenter.reset()
  return html
}

type Chip = { text: string; title: string; mark: boolean; bar: number; left: string; agents: string | null; name: string | null; nameWhole: boolean; clipped: boolean }
type Result = { width: number; mode: string; squeeze: number; overflow: number; children: string[]; accountsClipped: boolean; line: string; lineShown: boolean; needsYou: { shown: boolean; whole: boolean; text: string }; named: boolean
  fleet: { visible: boolean; text: string }; chips: Chip[]; host: { visible: boolean; full: boolean; dot: boolean; title: string }; tallies: boolean; workspace: boolean }

describe.skipIf(!chromium)('status bar under width pressure (206, Chromium)', () => {
  it('keeps the notice, the fleet count, every fill bar and agent count at 1280/1512/1728 px; host health, then emails, give way', async () => {
    const markup = await barMarkup()
    expect(markup).toContain('fleet-chip') // the chip is rendered; whether it SHOWS is the layout's business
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
          // The real fitStatusBar, as the test process compiled it (__name: esbuild's keepNames helper, if any).
          await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + fit })
          results.push({ width, mode, ...(await page.evaluate(() => {
            const f = document.querySelector('footer'), squeeze = window.fitStatusBar(f)
            const shown = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden'
            const whole = (e) => e.scrollWidth <= e.clientWidth + 0.5
            const groups = [...f.querySelectorAll('.account-chips')]
            const chips = [...f.querySelectorAll('.account-chips .account-chip')].map(c => { // 444: the account chips (the fold chip is measured by StatusBar.accounts.444)
              const g = c.closest('.account-chips').getBoundingClientRect(), r = c.getBoundingClientRect()
              const name = c.querySelector('.account-chip-name'), left = c.querySelector('.account-chip-left'), agents = c.querySelector('.account-chip-agents')
              return { text: c.textContent, title: c.getAttribute('title') || '', mark: shown(c.querySelector('[data-provider-mark]')), bar: shown(c.querySelector('.account-chip-bar')) ? c.querySelector('.account-chip-bar').getBoundingClientRect().width : 0,
                left: shown(left) ? left.textContent : '', agents: agents ? (shown(agents) ? agents.textContent : '') : null,
                name: name && shown(name) ? name.textContent : null, nameWhole: !name || !shown(name) || whole(name), clipped: r.right > g.right + 0.5 || r.left < g.left - 0.5 }
            })
            const line = f.querySelector('.statusbar-notice'), need = f.querySelector('[data-needs-you-chip]'), fleet = f.querySelector('.fleet-chip'), host = f.querySelector('.host-chip')
            return { squeeze, overflow: f.scrollWidth - f.clientWidth, children: [...f.children].map(c => (c.className.split(' ')[0] || c.tagName) + '=' + Math.round(c.getBoundingClientRect().width)), accountsClipped: groups.some(g => !whole(g)),
              line: line ? line.textContent : '', lineShown: shown(line), needsYou: { shown: shown(need), whole: !!need && whole(need), text: need ? need.textContent : '' }, named: /Zoe/.test(f.textContent),
              fleet: { visible: shown(fleet), text: fleet ? fleet.textContent : '' }, chips,
              host: { visible: shown(host), full: shown(host && host.querySelector('.host-chip-name')), dot: shown(host && host.querySelector('.host-chip-mark')), title: host ? host.getAttribute('title') : '' },
              tallies: shown(f.querySelector('.throughput-status-tallies')), workspace: [...f.querySelectorAll('button')].some(b => /^Workspace/.test(b.textContent) && shown(b)) }
          })) })
          if (shots) await page.locator('footer').screenshot({ path: shots + '/statusbar-' + width + '-' + mode + '.png', animations: 'disabled' })
        }
      } finally { await browser.close() }
      console.log(JSON.stringify(results))`
    const results = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      input: JSON.stringify({ pages, widths: WIDTHS, exe: chromium, fit: fitStatusBar.toString(), shots: process.env.FIT206_SHOTS ?? null }), encoding: 'utf8', timeout: 150_000, env: hermeticEnv(process.env) })) as Result[]
    expect(results).toHaveLength(WIDTHS.length * 2)
    // The measurements behind the verdicts (kept in the log for the delivery note).
    console.info('FIT206 ' + JSON.stringify(results.filter(r => r.mode === 'dark').map(r => ({ width: r.width, squeeze: r.squeeze, overflow: r.overflow, line: r.line, needsYou: r.needsYou.text, children: r.children, chips: r.chips.map(c => c.name ?? '(hover)') }))))
    for (const r of results) {
      const at = `${r.width}px ${r.mode} (squeeze ${r.squeeze})`
      // Nothing overflows, nothing is clipped.
      expect(r.overflow, `${at}: footer overflow`).toBeLessThanOrEqual(0)
      expect(r.accountsClipped, `${at}: account chips clipped`).toBe(false)
      // 1. 275: the request is the "1 need you" chip, whole, and never named on the bar; the transient line still shows.
      expect(r.needsYou, `${at}: needs-you chip`).toEqual({ shown: true, whole: true, text: '1 need you' })
      expect(r.named, `${at}: no agent name on the bar`).toBe(false)
      expect(r.lineShown, `${at}: "${r.line}"`).toBe(true)
      expect(r.line, `${at}: the transient line`).toMatch(/^Build finished/)
      // 2. The fleet count, and every account's fill bar + agent count.
      expect(r.fleet.visible, `${at}: fleet chip visible`).toBe(true)
      expect(r.fleet.text, `${at}: fleet chip text`).toMatch(/\d+ working.*\d+ need you/) // 557: was "waiting"
      expect(r.chips, `${at}: account chips`).toHaveLength(3)
      for (const c of r.chips) {
        expect(c.clipped, `${at}: ${c.text}`).toBe(false)
        expect(c.mark, `${at}: ${c.text}`).toBe(true)
        // 264: the bar goes at step 5, the agent count at 6 — after the reset text and the name's narrowing.
        if (r.squeeze < 5) expect(c.bar, `${at}: ${c.text}`).toBeGreaterThanOrEqual(20)
        expect(c.left, `${at}: ${c.text}`).toMatch(/\d+%/)
        expect(c.name, `${at}: a name on every chip (264)`).not.toBeNull()
      }
      const [a, b, codex] = r.chips
      if (r.squeeze < 6) expect([a.agents, b.agents], `${at}: agent counts`).toEqual(['23', '11'])
      // 3. The account (264): its short name on the chip, the whole email first in its hover.
      EMAILS.forEach((email, i) => {
        const c = r.chips[i]
        expect(c.title.startsWith(email), `${at}: ${c.title}`).toBe(true)
        expect(email.split('@')[0].startsWith(c.name!.replace(/…$/, '')), `${at}: short name ${c.name}`).toBe(true)
      })
      expect(codex.title, `${at}: Codex hover`).toMatch(/^Codex · ChatGPT login/)
      // 4. Host health: the chip, or — collapsed — a dot; the numbers always in its hover.
      expect(r.host.visible, `${at}: host chip visible`).toBe(true)
      expect(r.host.full || r.host.dot, `${at}: host chip full or dot`).toBe(true)
      expect(r.host.title, `${at}: host hover`).toMatch(/^Host · load 11 on 12 cores.*21 GB free on disk/)
      // The order: host health gives way first (step 1); the account names never do (264).
      expect(r.host.full, `${at}: host full only unsqueezed`).toBe(r.squeeze === 0)
      expect(r.tallies && r.workspace, `${at}: tallies + Workspace pill visible`).toBe(true)
    }
    // Wider never squeezes more — and the order is seen, not just implied: at 1728 px (measured) host health has
    // given way while every email still shows.
    for (const mode of ['dark', 'light']) {
      const levels = WIDTHS.map(w => results.find(r => r.width === w && r.mode === mode)!.squeeze)
      expect(levels, mode).toEqual([...levels].sort((x, y) => y - x))
      expect(levels.some(l => l >= 1), `${mode}: a width where host health gave way`).toBe(true)
    }
  }, 200_000)
})
