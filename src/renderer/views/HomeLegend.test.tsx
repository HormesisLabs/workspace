import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {HomeActivityMap} from './HomeActivityMap'
afterEach(()=>{cleanup();localStorage.clear();vi.unstubAllGlobals()})
it('defaults the legend closed, keeps the message window reachable, and remembers explicit disclosure',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const props={runs:[],agents:[],receipts:[],query:'',onAgent:vi.fn(),onRun:vi.fn()}
 const first=render(<HomeActivityMap {...props}/>);expect(screen.queryByLabelText('Map legend')).toBeNull();expect(screen.getByLabelText('Message window')).toBeVisible()
 fireEvent.click(screen.getByRole('button',{name:'Legend'}));expect(screen.getByLabelText('Map legend')).toBeVisible();first.unmount();render(<HomeActivityMap {...props}/>);expect(screen.getByRole('button',{name:'Legend'})).toHaveAttribute('aria-expanded','true');fireEvent.click(screen.getByRole('button',{name:'Legend'}));expect(localStorage.getItem('home-map-legend')).toBe('false')
})
it('keeps relationship paths and hover facts without any connection text labels',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 const now=Date.now(),a={paneId:'a',sessionId:'a',title:'Sender',state:'working',projectId:'p'},b={paneId:'b',sessionId:'b',title:'Receiver',state:'working',projectId:'p'}
 const receipts=Array.from({length:4},(_,i)=>({id:String(i),source:a,target:b,kind:'message',status:'delivered',at:now-i*1000,updatedAt:now,text:'Recorded message',truncated:false}))
 render(<HomeActivityMap runs={[]} agents={[a,b]} receipts={receipts as never} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()}/>);fireEvent.click(screen.getByRole('button',{name:'Sender · Working'}));const svg=screen.getByLabelText('Workspace activity map');expect(svg.querySelector('.home-relationship-traffic')).not.toBeNull();expect(svg.querySelectorAll('.home-map-link-label')).toHaveLength(0);expect(svg.querySelector('.home-relationship title')).toHaveTextContent('4 messages');expect(svg.querySelector('.home-relationship-traffic')).toHaveAttribute('data-direction','outgoing')
})
// QA-15: the Legend is a named region, Esc closes it (not while typing), and focus returns to its button.
it('Legend: a region; Esc closes it and hands focus back to the Legend button, but not from a text field',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 render(<HomeActivityMap runs={[]} agents={[]} receipts={[]} query="" onQuery={()=>{}} onAgent={vi.fn()} onRun={vi.fn()}/>)
 const button=screen.getByRole('button',{name:'Legend'});fireEvent.click(button)
 expect(screen.getByRole('region',{name:'Map legend'})).toBeVisible();expect(button).toHaveAttribute('aria-controls','home-map-legend')
 const field=screen.getByRole('combobox',{name:'Search Home'});/* 477: the Find field is a combobox (it owns its results list), still a text field */field.focus();fireEvent.keyDown(field,{key:'Escape'})
 expect(screen.queryByRole('region',{name:'Map legend'})).not.toBeNull()
 fireEvent.keyDown(document.body,{key:'Escape'})
 expect(screen.queryByRole('region',{name:'Map legend'})).toBeNull();expect(document.activeElement).toBe(button);expect(localStorage.getItem('home-map-legend')).toBe('false')
})
it('Legend: Claude and Codex are listed as providers, not as roles',()=>{
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 render(<HomeActivityMap runs={[]} agents={[]} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()}/>);fireEvent.click(screen.getByRole('button',{name:'Legend'}))
 const provider=screen.getByRole('listitem',{name:'Provider'});expect(provider).toHaveTextContent('Claude');expect(provider).toHaveTextContent('Codex')
 const role=screen.getByRole('listitem',{name:/^Role/});expect(role).not.toHaveTextContent('Claude');expect(role).not.toHaveTextContent('Codex')
})
