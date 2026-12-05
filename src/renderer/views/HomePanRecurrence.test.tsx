import {afterEach,it,expect,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react'
import {HomeActivityMap} from './HomeActivityMap'
afterEach(()=>{cleanup();localStorage.clear();vi.unstubAllGlobals()})
it('lets an active pan own the camera until release, then accepts wheel zoom',async()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 render(<HomeActivityMap runs={[]} agents={[{paneId:'p',sessionId:'s',title:'Worker',state:'working'}]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()}/>);
 const svg=screen.getByLabelText('Workspace activity map');Object.assign(svg,{setPointerCapture:vi.fn()})
 const view=()=>svg.getAttribute('viewBox')!.split(' ').map(Number)
 fireEvent.pointerDown(svg,{clientX:100,clientY:100,button:1});fireEvent.pointerMove(svg,{clientX:80,clientY:80});await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) });const pan=view() // middle button pans (a plain drag rubber-bands, §2)
 fireEvent.wheel(svg,{deltaY:100,clientX:80,clientY:80});await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) });expect(view()).toEqual(pan)
 fireEvent.pointerMove(svg,{clientX:79,clientY:79});await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) });expect(view()[2]).toBe(pan[2]);expect(view()[0]).toBeGreaterThan(pan[0])
 fireEvent.pointerUp(svg,{clientX:79,clientY:79});const released=view();fireEvent.wheel(svg,{deltaY:100,clientX:79,clientY:79});await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) });expect(view()[2]).toBeGreaterThan(released[2])
})
it('selects a project boundary and resizes it, reflowing its agents inside the new bounds, then restores and cancels safely',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const props={runs:[],agents:[{paneId:'p',sessionId:'s',title:'Worker',state:'working',projectId:'project',projectName:'Project'}],receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn(),onInspect:vi.fn()}
 const r=render(<HomeActivityMap {...props}/>);const svg=screen.getByLabelText('Workspace activity map');Object.assign(svg,{setPointerCapture:vi.fn()})
 const boundary=screen.getByRole('button',{name:'Select project Project'});fireEvent.click(boundary)
 const resize=()=>screen.getByRole('button',{name:'Resize project Project'})
 const view=svg.getAttribute('viewBox')
 const width=Number(resize().getAttribute('data-width'))
 fireEvent.pointerDown(resize(),{clientX:100,clientY:100,button:0});fireEvent.pointerMove(svg,{clientX:200,clientY:180});fireEvent.pointerUp(svg,{clientX:200,clientY:180})
 expect(Number(resize().getAttribute('data-width'))).toBeGreaterThan(width);const bounds=document.querySelector('.home-container-boundary[data-container-kind="project"]')!,tile=document.querySelector('[data-home-agent]')!;expect(Number(tile.getAttribute('data-world-x'))-112).toBeGreaterThanOrEqual(Number(bounds.getAttribute('x')));expect(Number(tile.getAttribute('data-world-x'))+112).toBeLessThanOrEqual(Number(bounds.getAttribute('x'))+Number(bounds.getAttribute('width')));expect(svg.getAttribute('viewBox')).toBe(view);expect(props.onInspect).not.toHaveBeenCalled()
 const saved=localStorage.getItem('hw.home.layout.v1')!,grown=Number(resize().getAttribute('data-width'))
 fireEvent.pointerDown(resize(),{clientX:100,clientY:100,button:0});fireEvent.pointerMove(svg,{clientX:300,clientY:280});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(svg)
 expect(localStorage.getItem('hw.home.layout.v1')).toBe(saved)
 r.unmount();render(<HomeActivityMap {...props}/>);fireEvent.click(screen.getByRole('button',{name:'Select project Project'}));expect(Number(resize().getAttribute('data-width'))).toBe(grown)
 fireEvent.click((() => { fireEvent.click(screen.getByRole('button', { name: 'Layout' })); return document.querySelector('[data-layout-action="reset"]') as HTMLElement })());expect(Number(resize().getAttribute('data-width'))).toBeLessThan(grown);expect(Math.abs(Number(resize().getAttribute('data-width'))-width)).toBeLessThanOrEqual(12) // founder.140: Reset re-arranges; the drawn size follows content again
})
it('measures the canvas before accepting its first gesture after restoring a saved viewport',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({width:1200,height:700,x:0,y:0,top:0,left:0,right:1200,bottom:700,toJSON(){}})
 localStorage.setItem('hw.home.layout.v1',JSON.stringify({version:1,positions:{},viewport:{x:100,y:200,zoom:.5}}))
 render(<HomeActivityMap runs={[]} agents={[{paneId:'p',sessionId:'s',title:'Worker',state:'working'}]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()}/>);
 expect(screen.getByLabelText('Workspace activity map')).toHaveAttribute('viewBox','100 200 2400 1400')
 vi.restoreAllMocks()
})
