import { expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { GALLERY_CARDS, snapshot } from './card-polish.332.testutil'
import { appCss, inChromium } from './chromium-page.testutil'
vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()),
  useGitStatus: (p: string) => p === '/w/hw' ? { root: '/w/hw', state: 'dirty', branch: 'main', dirtyCount: 6, ahead: 2, behind: 0, worktree: false } : null }))
it('538: queue position and reason reach the real Home card', async () => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  vi.stubGlobal('workspace', {})
  const agent = GALLERY_CARDS.find(([id]) => id === 'codex-working')![2]
  const saved = { ...agent }
  try {
    Object.assign(agent, { state: 'queued', availability: 'launch-deferred', budget: { live: 60, budget: 60 } })
    const before = snapshot(1)
    Object.assign(agent, { budget: { live: 60, budget: 60, position: 3, priority: 'reviewer' } })
    const after = snapshot(1)
    expect(after).toContain('Queued · 3rd · reviewer priority')
    if (!process.env.QUEUE_538_CAPTURE) return
    const out = resolve(process.env.QUEUE_538_CAPTURE)
    mkdirSync(out, { recursive: true })
    const css = await appCss(before + after)
    const result = inChromium([{ html: before, css, out, name: 'before' }, { html: after, css, out, name: 'after' }], `
      await page.setViewportSize({ width: 2400, height: 1800 })
      await page.setContent('<html data-theme="dark"><head><style>'+input.css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}.home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important}.home-map-surface>svg{width:900px!important;height:550px!important;overflow:visible!important}.home-minimap,.home-viewport-marker{display:none!important}.home-enter-scale{opacity:1!important}</style></head><body style="margin:0;background:rgb(var(--bg))"><div class="hormesis-home" style="width:2400px;height:1800px;position:relative">'+input.html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      const card = page.locator('g.home-agent-tile').filter({ hasText: 'Queued ·' }).first()
      await card.screenshot({ path: input.out + '/' + input.name + '.png' })
      await page.screenshot({ path: input.out + '/' + input.name + '-map.png', clip: { x: 0, y: 0, width: 1600, height: 1100 } })
      return await card.evaluate(e => { const t = [...e.querySelectorAll('*')].filter(n => n.textContent?.startsWith('Queued')) .at(-1) || e; const s = getComputedStyle(t); return { text: e.textContent, fontFamily: s.fontFamily, fontSize: s.fontSize, fontWeight: s.fontWeight, color: s.color, textTransform: s.textTransform, fontsReady: document.fonts.status } })
    `)
    writeFileSync(out + '/measure.json', JSON.stringify(result, null, 2))
  } finally {
    for (const key of Object.keys(agent)) delete (agent as any)[key]
    Object.assign(agent, saved)
    vi.restoreAllMocks(); vi.unstubAllGlobals()
  }
})
