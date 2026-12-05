import {render,fireEvent,screen,cleanup} from '@testing-library/react'
import {it,expect,vi,afterEach} from 'vitest'
import {HomeActivityMap} from './HomeActivityMap'
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals()})
it('captures on the stable svg only once a drag passes the slop, so a press stays a click and a re-render cannot end the drag',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const capture=vi.fn(),release=vi.fn();vi.spyOn(SVGSVGElement.prototype,'getScreenCTM').mockReturnValue(null);
 const inspect=vi.fn();render(<HomeActivityMap runs={[]} receipts={[]} agents={[{paneId:'a',sessionId:'s',title:'Agent',state:'working',projectId:'p'}]} query="" onInspect={inspect} onAgent={vi.fn()} onRun={vi.fn()}/>);
 const svg=screen.getByLabelText('Workspace activity map'),node=screen.getByRole('button',{name:'Agent · Working'}),name=node.querySelector('.home-map-name')!;
 Object.assign(name,{setPointerCapture:capture,hasPointerCapture:()=>true,releasePointerCapture:release});Object.assign(svg,{setPointerCapture:capture,hasPointerCapture:()=>true,releasePointerCapture:release})
 fireEvent.pointerDown(name,{pointerId:1,button:0,clientX:100,clientY:100});expect(capture).not.toHaveBeenCalled();expect(inspect).not.toHaveBeenCalled();fireEvent.pointerUp(name,{pointerId:1});fireEvent.click(name);expect(inspect).toHaveBeenCalledTimes(1);expect(capture).not.toHaveBeenCalled()
 fireEvent.pointerDown(svg,{pointerId:2,button:0,clientX:100,clientY:100});expect(capture).not.toHaveBeenCalled();fireEvent.pointerMove(svg,{pointerId:2,clientX:200,clientY:150});expect(capture).toHaveBeenCalledTimes(1);expect(capture.mock.contexts[0]).toBe(svg);fireEvent.pointerUp(svg,{pointerId:2});expect(svg).toHaveAttribute('data-panning','false');expect(release.mock.contexts.every(c=>c===svg)).toBe(true)
})
