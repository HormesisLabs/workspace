import { afterEach, expect, it, vi } from 'vitest'
import { FEATURES } from '../../../shared/feature-flags'
import { GALLERY_CARDS, snapshot } from './card-polish.332.testutil'
import { appCss } from './chromium-page.testutil'
import { writeFileSync, mkdirSync } from 'node:fs'
vi.mock('../../stores/gitStatus', async orig => ({ ...(await orig<object>()), useGitStatus: () => ({ root:'/w/hw',state:'dirty',branch:'main',dirtyCount:6,ahead:2,behind:0,worktree:false }) }))
afterEach(() => { (FEATURES as {antigravity:boolean}).antigravity=false; (FEATURES as {officialProviderMarks:boolean}).officialProviderMarks=false; vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('draws the founder Antigravity glyph from pane kind without a hook activity record', async () => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  vi.stubGlobal('workspace', {})
  const agent = GALLERY_CARDS.find(x=>x[0]==='codex-idle')![2] as any
  const prior = {...agent}
  try {
    agent.kind='antigravity'; agent.title='Antigravity test agent'; delete agent.activity
    ;(FEATURES as {antigravity:boolean}).antigravity=true
    const before=snapshot(1)
    expect(before).toContain('data-provider-mark="antigravity"')
    ;(FEATURES as {officialProviderMarks:boolean}).officialProviderMarks=true
    ;(FEATURES as {antigravity:boolean}).antigravity=true
    const after=snapshot(1)
    expect(after).toContain('data-provider-mark="antigravity"')
    if(process.env.HW544_CAPTURE){
      const out=process.env.HW544_CAPTURE; mkdirSync(out,{recursive:true})
      const css=await appCss(before+after)
      for(const [mode,html] of Object.entries({before,after})) writeFileSync(`${out}/${mode}.html`, '<!doctype html><meta charset="utf-8"><html data-theme="dark"><style>'+css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important}.home-map-shell,.home-work-layout,.home-map-surface{height:auto!important;overflow:visible!important}.home-map-surface>svg{width:900px!important;height:550px!important;overflow:visible!important}.home-minimap,.home-viewport-marker{display:none!important}.home-enter-scale{opacity:1!important}</style><body><div class="hormesis-home" style="width:1600px;height:1100px;position:relative">'+html+'</div></body></html>')
    }
  } finally { Object.assign(agent,prior) }
})
