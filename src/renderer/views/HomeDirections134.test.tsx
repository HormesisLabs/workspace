import {render,fireEvent,screen,cleanup} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
import {HomeActivityMap} from './HomeActivityMap'
afterEach(()=>{cleanup();localStorage.clear()})
it('colors recorded traffic in both directions on the shared route without inventing an extra reply',()=>{
 const agents=['A','B'].map(title=>({title,paneId:title,sessionId:title,projectId:'p',state:'working'}))
 const receipts=[0,1,2].map(i=>({id:String(i),at:Date.now(),updatedAt:Date.now(),source:agents[i===2?1:0],target:agents[i===2?0:1],kind:'message' as const,status:'delivered' as const,text:'Recorded exchange',truncated:false}))
 render(<HomeActivityMap runs={[]} agents={agents} receipts={receipts} query="" onInspect={vi.fn()} onAgent={vi.fn()} onRun={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:'A · Working'}));
 const path=document.querySelector('.home-relationship-traffic')!;expect(path).toHaveAttribute('data-direction','both')
 // pcb-routing r2 (founder, 170): the line keeps its own colour — no two-way gradient; the two arrowheads carry the directions.
 expect(path.getAttribute('style')).not.toContain('stroke:');expect(path.closest('.home-map-trace')).toHaveAttribute('data-picked','true');
 expect(document.querySelectorAll('.home-relationship-traffic')).toHaveLength(1);expect(path).toHaveAttribute('marker-start',expect.stringContaining('incoming'));expect(path).toHaveAttribute('marker-end',expect.stringContaining('outgoing'));
 expect(document.querySelectorAll('linearGradient[data-home-two-way]')).toHaveLength(0)
})

// Removed: 'uses direction color even on a waiting coordinator base' — the coordinator (manages) link to a run card no longer exists (Addendum 12); direction colour on traffic is covered above.
