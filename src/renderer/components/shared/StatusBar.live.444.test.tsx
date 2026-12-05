/** 444 r2 (Hani F.'s final review of r1, adopted: hana-live.444): the REAL mounted StatusBar — React, its observers, the
 *  real fit and the app's CSS — in headless Chromium, with 1 / 2 / 4 / 6 synthetic accounts (long labels and emails, one
 *  without a reading), driven by keyboard and resized from 800 to 1512 px and back.
 *   - at 800 px every shown account chip carries a name, and the bar does not overflow;
 *   - ruling 1: the fold chip's popover, open when a wider bar unfolds the accounts (its chip hidden), closes and the
 *     focus goes to the first account chip shown — never a dialog off-screen; folding again does not reopen it. The same
 *     for an account chip's own popover when a narrower bar folds it away: the focus goes to the fold chip. */
import { describe, expect, it } from 'vitest'
import { build } from 'esbuild'
import { writeFileSync } from 'node:fs'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

// The page's entry: synthetic accounts and a stub workspace API, the real StatusBar.
const ENTRY = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { StatusBar } from './StatusBar'
import { notificationCenter } from '../../stores/notificationCenter'
import { workspaceHealthStore } from '../../stores/workspaceHealth'
import { EMPTY_HEALTH_REPORT } from '../../../shared/workspace-health'
const input = window.reviewInput, now = Date.now(), GB = 1024 ** 3
const chips = Array.from({ length: input.count }, (_, i) => ({ id: 'synthetic-' + i, label: i === 0 ? 'Lowest synthetic account with a long descriptive name' : 'Synthetic account ' + i,
  email: 'synthetic-' + i + '-' + 'long'.repeat(12) + '@example.invalid', identity: 'verified', fpShort: 'fp' + i, sameAs: null, isDefault: i === 0, workers: { live: 3, working: 2 },
  quota: i === input.count - 1 && input.unknown ? null : { observedAt: now, stale: false, windows: [{ kind: 'seven_day', leftPercent: i === 0 ? 2 : 80, usedPercent: i === 0 ? 98 : 20, resetsAt: Math.floor(now / 1000) + 80000, expired: false }], binding: null } }))
const panes = ['blocked', 'awaiting', 'working', 'monitoring', 'idle', 'starting', 'gone'].map((state, i) => ({ sessionId: 's' + i, tabId: 't' + i, paneId: 'p' + i, projectId: 'synthetic', projectName: 'Synthetic', title: 'Synthetic agent ' + i, state, provider: 'claude', accountProfileId: 'synthetic-0' }))
window.workspace = { agentPanes: async () => panes, accounts: { chips: async () => ({ planUsageEnabled: true, chips }), capacity: async () => ({ accounts: [] }), onChanged: () => () => {} },
  codexUsage: async () => ({ checkedAt: now, homes: [] }), archive: { counts: async () => ({ total: 3, pty: { level: 'ok', used: 10, limit: 100 } }) },
  judge: { list: async () => ({ cards: [{ id: 'synthetic-card', key: null, version: 1, title: 'Synthetic decision', question: 'Synthetic?', choices: ['Approve', 'Reject'], state: 'pending', artifacts: [], createdAt: new Date(now).toISOString(), provenance: {} }] }), onUpdated: () => () => {} } }
workspaceHealthStore.set({ ...EMPTY_HEALTH_REPORT, evaluatedAt: now, status: 'amber', counts: { red: 0, amber: 1 }, findings: [{ id: 'synthetic-f', invariant: 'host-load', code: 'x', severity: 'amber', title: 'Host amber', detail: '', evidence: [], subject: {}, since: now, firstSeenAt: now, lastSeenAt: now, actions: [] }],
  host: { level: 'amber', load1: 11, cores: 12, freeDisk: 21 * GB, availableMem: 5 * GB, totalMem: 36 * GB, swapUsed: 0, swapTotal: 0, memPressure: 'ok', top: [], preview: [], lastRun: null, incomplete: false, reclaimableBytes: 0, deletableBytes: 0 } })
notificationCenter.record({ id: 'synthetic-notice', severity: 'warn', title: 'Synthetic agent needs your answer', pending: true, createdAt: now - 20000, attentionKey: 'synthetic-k', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } })
for (const [i, kind] of [[0, 'permission'], [1, 'question']]) notificationCenter.record({ id: 'ask-p' + i, attentionKey: 'ask-p' + i, severity: 'warn', title: 'Synthetic question', pending: true, createdAt: now - 30000,
  source: { paneId: 'p' + i, tabId: 't' + i, domainId: 'synthetic' }, intendedResponder: { kind: 'human', basis: kind, reason: 'r' }, agentNotice: { kind, paneId: 'p' + i, sessionId: 's' + i } })
createRoot(document.getElementById('root')).render(React.createElement(StatusBar))
`

type Sample = { overflow: number; chips: Array<{ name: string; fold: boolean }> }
type Out = { count: number; errors: string[]; narrow: Sample; unfolded: { dialog: boolean; focus: string; refolded: boolean } | null; folded: { dialog: boolean; focus: string } | null }

describe.skipIf(!chromiumBinary)('444 r2: the live status bar on resize (Chromium)', () => {
  it('1 / 2 / 4 / 6 accounts: names at 800 px; a popover whose chip the fit hides closes, its focus to a shown chip', async () => {
    const built = await build({ stdin: { contents: ENTRY, resolveDir: __dirname, loader: 'tsx', sourcefile: 'live-444-entry.tsx' }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' } })
    const js = built.outputFiles[0].text, css = await appCss(js)
    const out = inChromium<Out>([1, 2, 4, 6].map(count => ({ count, unknown: count === 6, width: 800, height: 600, js, css })), `
      const errors = []; page.on('pageerror', e => errors.push(String(e)))
      await page.setContent('<html><head><style>' + input.css + '</style></head><body style="margin:0"><div id="root" style="position:fixed;bottom:0;width:100%"></div></body></html>')
      await page.evaluate(i => { window.reviewInput = i }, { count: input.count, unknown: input.unknown })
      await page.addScriptTag({ content: input.js })
      await page.waitForTimeout(2800)
      const sample = () => page.evaluate(() => {
        const f = document.querySelector('footer'), show = e => !!e && e.getClientRects().length > 0
        return { overflow: f.scrollWidth - f.clientWidth, chips: [...f.querySelectorAll('.account-chip')].filter(show).map(c => ({ name: show(c.querySelector('.account-chip-name')) ? c.querySelector('.account-chip-name').textContent : '', fold: c.classList.contains('accounts-fold') })) }
      })
      // Where the focus is: a shown account chip (fold or not), the bar, or elsewhere.
      const focus = () => page.evaluate(() => { const a = document.activeElement; if (!a) return 'none'; if (a.classList.contains('accounts-fold')) return 'fold chip'; if (a.classList.contains('account-chip')) return a.getClientRects().length ? 'account chip' : 'hidden chip'; return a.tagName === 'FOOTER' ? 'bar' : a.getAttribute('role') || a.tagName })
      const dialog = () => page.evaluate(() => !!document.querySelector('.account-panel'))
      const narrow = await sample(); let unfolded = null, folded = null
      if (await page.locator('.accounts-fold').isVisible()) {
        // The fold chip's popover by keyboard at 800, then a wider bar unfolds the accounts.
        await page.locator('.accounts-fold').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(60)
        await page.setViewportSize({ width: 1512, height: 600 }); await page.waitForTimeout(80)
        await page.setViewportSize({ width: 1513, height: 600 }); await page.waitForTimeout(80)
        unfolded = { dialog: await dialog(), focus: await focus(), refolded: false }
        await page.setViewportSize({ width: 800, height: 600 }); await page.waitForTimeout(80)
        unfolded.refolded = await dialog()
        // An account chip's own popover at 1512, then a narrower bar folds it away.
        await page.setViewportSize({ width: 1512, height: 600 }); await page.waitForTimeout(80)
        if (await page.locator('.account-chips .account-chip').first().isVisible()) {
          await page.locator('.account-chips .account-chip').first().focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(60)
          await page.setViewportSize({ width: 800, height: 600 }); await page.waitForTimeout(80)
          folded = { dialog: await dialog(), focus: await focus() }
        }
      }
      return { count: input.count, errors, narrow, unfolded, folded }
    `)
    // HW's vitest hides console output: the samples go to a file when asked for.
    if (process.env.LIVE444_OUT) writeFileSync(process.env.LIVE444_OUT, JSON.stringify(out, null, 2))
    for (const r of out) {
      expect.soft(r.errors, `${r.count} accounts: browser errors`).toEqual([])
      for (const c of r.narrow.chips) expect.soft(c.name, `${r.count} accounts at 800: a name on the chip`).not.toBe('')
      expect.soft(r.narrow.overflow, `${r.count} accounts at 800: overflow`).toBeLessThanOrEqual(0)
      if (r.count > 1) expect.soft(r.unfolded, `${r.count} accounts: folded at 800`).not.toBeNull()
      if (r.unfolded) {
        expect.soft(r.unfolded.dialog, `${r.count} accounts: unfolded, the fold popover is closed`).toBe(false)
        expect.soft(r.unfolded.focus, `${r.count} accounts: unfolded, the focus on a shown account chip`).toBe('account chip')
        expect.soft(r.unfolded.refolded, `${r.count} accounts: folding again does not reopen it`).toBe(false)
      }
      if (r.folded) {
        expect.soft(r.folded.dialog, `${r.count} accounts: folded, the chip's popover is closed`).toBe(false)
        expect.soft(r.folded.focus, `${r.count} accounts: folded, the focus on the fold chip`).toBe('fold chip')
      }
    }
  }, 120_000)
})
