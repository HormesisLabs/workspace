import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { installDocVisibility } from './doc-visibility'
import { appCss, chromiumBinary, inChromium, RENDERER } from '../views/home/chromium-page.testutil'

/** 553 cut 4: a hidden window (visibilityState 'hidden', never blur) pauses every CSS animation, and Tailwind's endless
 *  pulse/ping honour Reduce motion. */
let state: DocumentVisibilityState = 'visible'
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
const set = (s: DocumentVisibilityState) => { state = s; document.dispatchEvent(new Event('visibilitychange')) }
let stop: (() => void) | undefined
afterEach(() => { stop?.(); stop = undefined; state = 'visible' })

describe('installDocVisibility', () => {
  it('marks the root while the document is hidden, and only then', () => {
    stop = installDocVisibility()
    const root = document.documentElement
    expect(root.hasAttribute('data-doc-hidden')).toBe(false)
    window.dispatchEvent(new Event('blur')) // a blur is not hidden (PM correction, 31 Oct)
    expect(root.hasAttribute('data-doc-hidden')).toBe(false)
    set('hidden')
    expect(root.hasAttribute('data-doc-hidden')).toBe(true)
    set('visible')
    expect(root.hasAttribute('data-doc-hidden')).toBe(false)
  })

  it('starts hidden when the page loads hidden, and cleans up', () => {
    state = 'hidden'
    stop = installDocVisibility()
    expect(document.documentElement.hasAttribute('data-doc-hidden')).toBe(true)
    stop(); stop = undefined
    expect(document.documentElement.hasAttribute('data-doc-hidden')).toBe(false)
  })

  it('the renderer installs it at boot', () => {
    expect(readFileSync(join(RENDERER, 'main.tsx'), 'utf8')).toMatch(/^installDocVisibility\(\)$/m)
  })
})

describe.skipIf(!chromiumBinary)('553 cut 4 in Chromium, with the app CSS', () => {
  it('pulse and ping stop under Reduce motion (spin keeps turning); a hidden document pauses everything', async () => {
    const markup = '<span class="animate-pulse">a</span><span class="animate-ping">b</span><span class="animate-spin">c</span><div class="graph-node-working">d</div><div class="rp-card" data-arrival=""><span class="rp-timer"></span></div>'
    const css = await appCss(markup)
    const out = inChromium<Record<string, string[]>>([{ width: 400, height: 200, markup, css }], `
      const states = async () => page.evaluate(() => ['animate-pulse', 'animate-ping', 'animate-spin'].map((c) => {
        const a = document.querySelector('.' + c).getAnimations()
        return a.length ? a[0].playState : 'none'
      }))
      await page.setContent('<!doctype html><html><head><style>' + input.css + '</style></head><body>' + input.markup + '</body></html>')
      const normal = await states()
      await page.evaluate(() => document.documentElement.setAttribute('data-doc-hidden', ''))
      const hidden = await states()
      const timer = await page.evaluate(() => document.querySelector('.rp-timer').getAnimations()[0]?.playState ?? 'none')
      await page.evaluate(() => document.documentElement.removeAttribute('data-doc-hidden'))
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const reduced = await states()
      return { normal, hidden, reduced, timer: [timer] }`)[0]
    expect(out.normal, 'motion on: all three run').toEqual(['running', 'running', 'running'])
    expect(out.hidden, 'hidden: all paused').toEqual(['paused', 'paused', 'paused'])
    expect(out.timer, 'hidden: the report countdown keeps time with its timer (Codex r1 P2)').toEqual(['running'])
    expect(out.reduced, 'Reduce motion: pulse and ping hold still; spin turns').toEqual(['none', 'none', 'running'])
  }, 120_000)
})
