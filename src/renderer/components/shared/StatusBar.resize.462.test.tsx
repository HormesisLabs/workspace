import { describe, expect, it, vi } from 'vitest'
import { installStatusBarResize } from './statusbar-resize'
import { fitStatusBar } from './statusbar-fit'
import { barMarkup } from './statusbar-453.testutil'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const build = vi.hoisted(() => ({ founder: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  const FEATURES = { ...m.FEATURES }
  for (const k of ['founderTools', 'officialProviderMarks', 'agentGraphs'] as const) Object.defineProperty(FEATURES, k, { get: () => build.founder || m.FEATURES[k], enumerable: true })
  return { ...m, FEATURES }
})

describe.skipIf(!chromiumBinary)('462 status segment reservations', () => {
  it('reserves requested room, clamps to readable minima and preserves overlays at 1024/1512/1920', async () => {
    const markup = await barMarkup('his state', build, true, true)
    const css = await appCss(markup)
    const results = inChromium<{ handles: number; min: number; reserved: number; measured: number; overflow: number; stable: boolean }>([1024, 1512, 1920].map(width => ({ width, markup, css, fit: fitStatusBar.toString() })), `
      await page.setContent('<style>' + input.css + '</style>' + input.markup)
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return page.evaluate(() => {
        const f = document.querySelector('footer'), m = f.querySelector('.statusbar-monitors')
        window.fitStatusBar(f)
        const min = Number(m.dataset.segmentMin)
        f.dataset.reserveMonitors = String(min + 80)
        window.fitStatusBar(f)
        const measured = m.getBoundingClientRect().width
        const state = f.dataset.fit
        window.fitStatusBar(f)
        return { handles: f.querySelectorAll('[data-status-resize]').length, min, reserved: min + 80, measured, overflow: f.scrollWidth - f.clientWidth, stable: state === f.dataset.fit }
      })`)
    for (const result of results) {
      expect(result.handles).toBe(5)
      expect(result.min).toBeGreaterThan(50)
      expect(result.measured).toBeCloseTo(result.reserved, 0)
      expect(result.overflow).toBeLessThanOrEqual(1)
      expect(result.stable).toBe(true)
    }
  }, 30000)
  it('real pointer drag, Escape, reload, narrow-window restoration and automatic reset', async () => {
    const markup = await barMarkup('his state', build, true)
    const css = await appCss(markup)
    const capture = process.env.HW_462_CAPTURE || ''
    const results = inChromium<{ delta: number; stable: number; cancelled: boolean; restored: boolean; minimum: boolean; reset: boolean }>([1024, 1512, 1920].map(width => ({ width, height: 160, markup, css, capture, fit: fitStatusBar.toString(), install: installStatusBarResize.toString() })), `
      await page.route('http://lane462.test/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html data-theme="dark"><style>' + input.css + '</style><body style="margin:0;background:rgb(var(--bg))"><div style="position:fixed;bottom:0;left:0;right:0">' + input.markup + '</div></body></html>' }))
      await page.goto('http://lane462.test/')
      const mount = async () => {
        await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit + '; window.install = ' + input.install })
        await page.evaluate(() => { window.dispose = window.install(document.querySelector('footer'), window.fitStatusBar) })
      }
      await mount()
      if (input.capture) await page.screenshot({ path: input.capture + '/status-before-' + input.width + '.png' })
      const segment = page.locator('.statusbar-monitors'), handle = page.locator('[data-status-resize="monitors"]')
      const initial = (await segment.boundingBox()).width
      const h = await handle.boundingBox()
      await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down()
      for (let step = 0; step <= 24; step++) {
        await page.mouse.move(h.x + h.width / 2 + 64 * step / 24, h.y + h.height / 2)
        if (input.capture && input.width === 1512) await page.screenshot({ path: input.capture + '/status-drag-' + String(step).padStart(2, '0') + '.png' })
      }
      const preview = (await segment.boundingBox()).width
      await page.mouse.up()
      const final = (await segment.boundingBox()).width
      if (input.capture) await page.screenshot({ path: input.capture + '/status-after-' + input.width + '.png' })
      const h2 = await handle.boundingBox()
      await page.mouse.move(h2.x + 4, h2.y + h2.height / 2); await page.mouse.down(); await page.mouse.move(h2.x + 44, h2.y + h2.height / 2); await page.keyboard.press('Escape'); await page.mouse.up()
      const cancelled = Math.abs((await segment.boundingBox()).width - final) < 1
      await page.reload(); await mount()
      const restored = Math.abs((await segment.boundingBox()).width - final) < 1
      await page.setViewportSize({ width: 760, height: 160 })
      await page.evaluate(() => window.fitStatusBar(document.querySelector('footer')))
      const minimum = await page.evaluate(() => [...document.querySelectorAll('[data-segment-min]')].every(e => e.getBoundingClientRect().width + 1 >= Number(e.dataset.segmentMin)))
      await page.setViewportSize({ width: input.width, height: 160 })
      await page.evaluate(() => window.fitStatusBar(document.querySelector('footer')))
      await handle.dblclick()
      const reset = await page.evaluate(() => !document.querySelector('footer').hasAttribute('data-reserve-monitors') && !JSON.parse(localStorage.getItem('workspace.statusbar.reservations.v1')).monitors)
      return { delta: preview - initial, stable: final - preview, cancelled, restored, minimum, reset }
    `)
    for (const result of results) {
      expect(result.delta).toBeCloseTo(64, 0)
      expect(result.stable).toBeCloseTo(0, 0)
      expect(result.cancelled).toBe(true)
      expect(result.restored).toBe(true)
      expect(result.minimum).toBe(true)
      expect(result.reset).toBe(true)
    }
  }, 30000)

  // N4 (359, PM: "the bar's layout must not depend on the dock"): a saved notice width is held while no notice shows (a
  // docked agent's own notice is not repeated on the bar), at one notice's slot or more; every other absent segment takes no room.
  it('all five reservations use measured minima, with absent segments taking no room but a saved notice held', async () => {
    const variants: Array<{ markup: string; css: string }> = []
    for (const lead of ['his state', 'long notice'] as const) {
      const markup = await barMarkup(lead as 'his state' | 'long notice', build, true)
      variants.push({ markup, css: await appCss(markup) })
    }
    const results = inChromium<Array<{ name: string; error: number; low: boolean; empty: boolean }>>(variants.flatMap(v => [1024, 1512, 1920].map(width => ({ ...v, width, fit: fitStatusBar.toString() }))), `
      await page.setContent('<style>' + input.css + '</style>' + input.markup)
      await page.addScriptTag({ content: 'var __name = (f) => f; window.fitStatusBar = ' + input.fit })
      return page.evaluate(() => {
        const f = document.querySelector('footer'), names = ['notice', 'monitors', 'accounts', 'health', 'counters'], selectors = ['.statusbar-lead', '.statusbar-monitors', '.statusbar-accounts', '.statusbar-health', '.statusbar-counters']
        window.fitStatusBar(f)
        return names.map((name, i) => {
          const el = f.querySelector(selectors[i]), min = Number(el.dataset.segmentMin)
          f.setAttribute('data-reserve-' + name, String(min + 32)); window.fitStatusBar(f)
          // 510: the accounts' saved width is a floor (they unfold into blank room); every other one is exact.
          const w = el.getBoundingClientRect().width, error = !min ? 0 : name === 'accounts' ? Math.max(0, min + 32 - w) : Math.abs(w - min - 32)
          f.setAttribute('data-reserve-' + name, '1'); window.fitStatusBar(f)
          const held = name === 'notice' && Math.abs(el.getBoundingClientRect().width - Number(el.dataset.segmentMin)) < 1 && Number(el.dataset.segmentMin) > 0
          const low = el.getBoundingClientRect().width + 1 >= min, empty = !!min || el.getBoundingClientRect().width === 0 || held
          f.removeAttribute('data-reserve-' + name); window.fitStatusBar(f)
          return { name, error, low, empty }
        })
      })`)
    for (const group of results) for (const result of group) {
      expect(result.error, result.name).toBeLessThan(1)
      expect(result.low, result.name).toBe(true)
      expect(result.empty, result.name).toBe(true)
    }
  }, 30000)

})
