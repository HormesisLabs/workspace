import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { useDomainStore } from '../../stores/domainStore'
import { HOME_CAMERA_KEY } from '../home-layout'
import { appCss, chromiumBinary, inChromium } from './chromium-page.testutil'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); useDomainStore.setState({domains:[]}) })
it.skipIf(!chromiumBinary)('473 D: ink crown and inverted tag preserve release320 geometry', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.setItem(HOME_CAMERA_KEY, JSON.stringify({x:0,y:0,zoom:1}))
  useDomainStore.setState({domains:[{id:'p',name:'Project',colorId:'sage'} as never]})
  const agents = [{paneId:'lead',sessionId:'lead',title:'Lena T. — Lead',group:'Lead',projectId:'p',state:'idle'}, {paneId:'task-lead',sessionId:'task-lead',title:'Omar A. — Lead: Coordinate release',group:'Lead',projectId:'p',state:'working'}, {paneId:'worker',sessionId:'worker',title:'Ana C. — Agent',group:'Frontend',projectId:'p',state:'working'}]
  const r=render(<HomeActivityMap runs={[]} agents={agents as never} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()} />)
  const html=r.container.innerHTML, css=await appCss(html)
  const [m]=inChromium<any>([{html,css,width:1512}], `
    await page.setContent('<html data-theme="dark"><style>'+input.css+'</style><div class="hormesis-home">'+input.html+'</div></html>')
    return page.evaluate(() => [...document.querySelectorAll('.home-tile-content')].map(body => {
      const name=body.querySelector('.home-card-name-text'), row=body.querySelector('.home-map-name'), meta=body.querySelector('.home-card-metadata'), tile=body.closest('.home-agent-tile'), surface=tile.querySelector('.home-worker-surface'), identity=meta?.querySelector('.project-identity-icon')
      const crown=getComputedStyle(name,'::before'),tag=body.querySelector('.home-lead-tag'); const edge=tile.querySelector('.home-lead-edge > rect'); return {crown:crown.content,mask:crown.maskImage,tagBg:tag?getComputedStyle(tag).backgroundColor:null,tagFg:tag?getComputedStyle(tag).color:null,edgeFill:edge?getComputedStyle(edge).fill:null,tint:identity?getComputedStyle(identity).backgroundColor:null,edge:edge?Number(edge.getAttribute('width')):null,person:name.textContent,fill:getComputedStyle(surface).fill,stroke:getComputedStyle(surface).strokeWidth,weight:getComputedStyle(name).fontWeight,lead:body.dataset.prominent==='true',name:parseFloat(getComputedStyle(name).fontSize),row:parseFloat(getComputedStyle(row).height),meta:meta?parseFloat(getComputedStyle(meta).height):null,identity:identity?parseFloat(getComputedStyle(identity).width):null,height:Number(surface.getAttribute('height'))}
    }))`)
  expect(m.find((x:any)=>x.person==='Lena T.')).toMatchObject({name:12,row:18,meta:22,identity:20,height:84,edge:null,tint:'rgba(248, 242, 232, 0.12)',crown:'""',tagBg:'rgb(248, 242, 232)',tagFg:'rgb(15, 15, 14)',stroke:'1.5px',weight:'600'})
  expect(m.find((x:any)=>x.person==='Omar A.')).toMatchObject({name:12,row:18,meta:22,identity:20,height:104,edge:null})
  expect(m.find((x:any)=>!x.lead)).toMatchObject({name:12,row:18,meta:null,height:88,edge:null,crown:'none'})
  expect(m.find((x:any)=>x.person==='Lena T.').mask).toContain('data:image/svg+xml')
  const contrastRows=inChromium<any>((['dark','light']).map(theme=>({theme,html,css})), `
    await page.setContent('<html data-theme="'+input.theme+'"><style>'+input.css+'</style><div class="hormesis-home">'+input.html+'</div></html>')
    return page.evaluate(theme=>{
      const tile=document.querySelector('[data-home-agent="lead"]') ?? document.querySelector('[data-role="lead"]'),tag=tile.querySelector('.home-lead-tag');
      const rgb=s=>s.match(/[\\d.]+/g).slice(0,3).map(Number);
      const token=k=>getComputedStyle(document.documentElement).getPropertyValue(k).trim().split(/\\s+/).map(Number);
      const mix=(a,b,t)=>a.map((v,i)=>v*t+b[i]*(1-t));
      const lum=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
      const ratio=(a,b)=>{const l=[lum(a),lum(b)].sort((a,b)=>b-a);return(l[0]+.05)/(l[1]+.05)};
      const ground=mix(token('--fg'),token('--bg'),.027),out=[];
      for(const dim of [false,true]) for(const asleep of [false,true]) {
        tile.dataset.selectionDim=String(dim); if(asleep)tile.setAttribute('data-asleep','true');else tile.removeAttribute('data-asleep');
        const alpha=Number(getComputedStyle(tile).opacity),style=getComputedStyle(tag);
        out.push({theme,dim,asleep,alpha,ratio:ratio(mix(rgb(style.color),ground,alpha),mix(rgb(style.backgroundColor),ground,alpha))});
      }
      return out;
    },input.theme)`)
  console.info('473 inverted-tag contrast', JSON.stringify(contrastRows.flat()))
  for(const row of contrastRows.flat()) expect(row.ratio,JSON.stringify(row)).toBeGreaterThanOrEqual(4.5)

},120_000)

import { leadCrownFits } from './card-name-row'
import { cardTextScales } from './card-zoom'
import { cardWidth } from './card-width'
it('473: long lead names keep their existing width and lose only the crown at 70/60/50 percent', () => {
  const title = 'Hormesis Workspace PM', width = cardWidth(title, true)
  expect(width).toBe(258)
  for (const zoom of [1, .85]) expect(leadCrownFits(title, width, cardTextScales(zoom).name)).toBe(true)
  for (const zoom of [.7, .6, .5]) {
    expect(leadCrownFits(title, width, cardTextScales(zoom).name)).toBe(false)
    expect(leadCrownFits('Lena T. — Lead', width, cardTextScales(zoom).name)).toBe(true)
  }
})
