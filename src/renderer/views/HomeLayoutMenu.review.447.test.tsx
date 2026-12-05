/** 447 r2 (Hani F.'s review of s1 round 1, adopted as written: reviewer-evidence/regression-layout.447.test.tsx). Layout's shortcut
 *  request reaches it while it is folded into a closed "⋯"; a request it already answered is not replayed when the toolbar
 *  remounts it; and the right-click menu's Up/Down/Home/End reach the Layout section's fit choices (menuitemradio). */
import { CanvasMenu } from './home/AddAgentPopover'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeMapToolbar } from './HomeMapToolbar'
import { HomeLayoutMenu, LayoutItems } from './HomeLayoutMenu'

const BB = `header:${JSON.stringify(['project', 'bb'])}`
function api(selected: string[]) {
  return {
    autoArrange: vi.fn(), arrangeScope: vi.fn(), rearrangeAll: vi.fn(), resetScope: vi.fn(), undoArrange: vi.fn(), arrangeSelection: vi.fn(), setFitMode: vi.fn(),
    arrangement: undefined, selectedKeys: new Set(selected), fitMode: () => 'fit-content' as const, canUndo: true, undoMessage: 'Moved BirdBite',
  }
}

let barWidth = 1000
const observers: Array<() => void> = []
const widthOf: Record<string, number> = { scope: 120, counts: 160, arrange: 70, inspector: 90 }
beforeEach(() => {
  observers.length = 0
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('home-map-toolbar') ? barWidth : this.classList.contains('home-toolbar-more-button') ? 30 : widthOf[this.dataset.toolbarItem ?? ''] ?? 0
    return { x: 0, y: 0, left: 0, top: 0, width, height: 26, right: width, bottom: 26, toJSON() {} } as DOMRect
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })


function tree(request: number) {
 return <HomeMapToolbar selection={null} items={[
 {id:'scope',label:'Scope',node:<span>Scope</span>},
 {id:'arrange',label:'Layout',end:true,node:<HomeLayoutMenu layout={api([])} area={{width:600,height:700}} containers={[]} openRequest={request}/>},
 {id:'counts',label:'Counts',node:<span>Counts</span>}
 ]}/>
}
it('a new keyboard request opens Layout while its toolbar item is folded and overflow is closed',()=>{
 barWidth=200 // A3 (358): too narrow for Layout alone (grab 120 + "⋯" 30 + Layout 70 = 220): Layout folds last
 const v=render(tree(0)); act(()=>{for(const cb of observers)cb()})
 expect(document.querySelector('[data-toolbar-item="arrange"]')).toBeNull()
 expect(screen.queryByRole('menu',{name:'Layout'})).toBeNull()
 v.rerender(tree(1))
 expect(screen.queryByRole('menu',{name:'Layout'}), 'shortcut request must reach folded Layout without clicking More').not.toBeNull()
})
it('a consumed request must not reopen Layout when the toolbar later remounts it',()=>{
 barWidth=1000
 const v=render(tree(0)); act(()=>{for(const cb of observers)cb()})
 v.rerender(tree(1)); expect(screen.queryByRole('menu',{name:'Layout'})).not.toBeNull()
 fireEvent.keyDown(screen.getByRole('menu',{name:'Layout'}),{key:'Escape'})
 expect(screen.queryByRole('menu',{name:'Layout'})).toBeNull()
 barWidth=200;act(()=>{for(const cb of observers)cb()})
 fireEvent.click(screen.getByRole('button',{name:'More map controls'}))
 expect(screen.queryByRole('menu',{name:'Layout'}),'opening More must not replay old shortcut').toBeNull()
})

it('End in the canvas menu reaches the last fit radio',()=>{
 const layout=api([BB]);const close=vi.fn()
 render(<CanvasMenu at={{x:10,y:10}} onClose={close} onAddAgent={vi.fn()} onSelectAll={vi.fn()} onFit={vi.fn()} layout={<LayoutItems layout={layout} area={{width:600,height:700}} containers={[{key:BB,title:'BirdBite',kind:'project'}]} onDone={close}/>}/>)
 const radios=screen.getAllByRole('menuitemradio');expect(radios).toHaveLength(2)
 fireEvent.keyDown(screen.getByRole('menu',{name:'Map'}),{key:'End'})
 expect(document.activeElement, 'menu navigation must include the fit radio items').toBe(radios.at(-1))
})
