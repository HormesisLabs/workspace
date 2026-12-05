import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,render,fireEvent,screen} from '@testing-library/react'
import {HomeActivityMap} from './HomeActivityMap'
const now=Date.now(),agents:any[]=[{paneId:'lead',sessionId:'l',title:'Lead',group:'Lead',projectId:'p',state:'working'},{paneId:'worker',sessionId:'w',title:'Worker',projectId:'p',state:'working'}]
const run:any={runId:'r',graph:'Task',root:'/p',domainId:'p',activityCheckedAt:now,launchedBy:{paneId:'lead',sessionId:'l',title:'Lead'},nodes:{work:{paneId:'worker',state:'running',liveAgentState:'working',attempts:1}},edges:{},verifies:{}}
const props={runs:[run],agents,receipts:[] as any[],query:'',now,onAgent:vi.fn(),onRun:vi.fn()}
const rec=(id:string,f=0,t=1):any=>({id,source:agents[f],target:agents[t],kind:'message',status:'delivered',text:id,at:now-1000,updatedAt:now,truncated:false})
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals()})
// Addendum 12: a run draws no coordinator (planned "manages") base, so the only relationship is recorded traffic.
it('an active run adds no planned base; recorded traffic is one shared route with distinct directions',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const r=render(<HomeActivityMap {...props}/>);expect(document.querySelectorAll('.home-map-link[data-kind="manages"], [data-base="planned"]')).toHaveLength(0);expect(document.querySelectorAll('.home-relationship-traffic')).toHaveLength(0)
 r.rerender(<HomeActivityMap {...props} receipts={[rec('out'),rec('back',1,0),rec('out2')]}/>);
 const family=document.querySelector('.home-relationship')!;expect(family).not.toBeNull();expect(document.querySelector('[data-base="planned"]')).toBeNull()
 const overlay=family.querySelector('.home-relationship-traffic')!;expect(overlay.getAttribute('marker-start')).toBeTruthy();expect(overlay.getAttribute('marker-end')).toBeTruthy()
 expect(document.querySelectorAll('.home-relationship')).toHaveLength(1)
 fireEvent.click(screen.getByRole('button',{name:/^Lead ·/}));expect(document.querySelector('.home-relationship-traffic')).toHaveAttribute('data-direction','both')
 r.rerender(<HomeActivityMap {...props} receipts={[rec('back',1,0),rec('back2',1,0),rec('back3',1,0)]}/>);expect(document.querySelector('.home-relationship-traffic')).toHaveAttribute('data-direction','incoming')
})
it('emerging relationships become visible at the threshold, disappear outside the window, and do not fabricate a reply',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const r=render(<HomeActivityMap {...props} runs={[]} receipts={[rec('1'),rec('2')]}/>);expect(document.querySelector('[data-base="emerging"]')).toBeNull()
 const receipts=[rec('1'),rec('2'),rec('3')];r.rerender(<HomeActivityMap {...props} runs={[]} receipts={receipts}/>);const family=document.querySelector('[data-base="emerging"]')!;expect(family).not.toBeNull();expect(family.querySelector('.home-relationship-traffic')!.getAttribute('marker-start')).toBeNull()
 r.rerender(<HomeActivityMap {...props} runs={[]} receipts={receipts} now={now+25*3600000}/>);expect(document.querySelector('[data-base="emerging"]')).toBeNull()
})
it('keeps the selected cross-project family visible without a duplicate boundary aggregate',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const peers=agents.map((a,i)=>({...a,projectId:`project-${i}`,projectName:`Project ${i}`}))
 const receipts=['1','2','3'].map(id=>({...rec(id),source:peers[0],target:peers[1]}))
 render(<HomeActivityMap {...props} runs={[]} agents={peers} receipts={receipts}/>);expect(document.querySelectorAll('[data-project-traffic]')).toHaveLength(1)
 fireEvent.click(screen.getByRole('button',{name:/^Lead ·/}));fireEvent.click(document.querySelector('.home-relationship')!)
 expect(document.querySelectorAll('.home-relationship')).toHaveLength(1);expect(document.querySelectorAll('[data-project-traffic]')).toHaveLength(0)
})
// The coordinator-waiting half of this test was run-specific (no manages link since Addendum 12); the unanswered-request half stays.
// Moved on 180 (founder, `port-marks-stacked.png`): the unconfirmed mark is no longer emitted per LINK inside the
// relationship group — it rolls up to ONE mark per card edge in the PortMarks layer. Every assertion below is the same
// claim as before (an icon, never a bare "?", no waiting glyph without a run); only where it is drawn has moved.
it('marks an unanswered request on recorded traffic as a link-state icon, with no coordinator waiting glyph',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 render(<HomeActivityMap {...props} receipts={[{...rec('request'),kind:'review'},rec('2'),rec('3')]}/>);
 expect(document.querySelector('[data-base="planned"]')).toBeNull()
 const mark=document.querySelector('[data-port-mark]')!
 expect(mark,'the unanswered request is marked somewhere').not.toBeNull()
 // Addendum 10: link state is an icon (unconfirmed), never a bare "?"; Addendum 12: no waiting glyph without a run.
 expect(mark.querySelector('[data-link-state="unconfirmed"]')).not.toBeNull();expect(mark).not.toHaveTextContent('?')
 expect(mark.querySelector('.home-map-wait-badge'),'no waiting glyph without a run').toBeNull()
 expect(document.querySelector('.home-relationship .home-map-wait-badge'),'nothing is drawn per link on the trace any more').toBeNull()
})
