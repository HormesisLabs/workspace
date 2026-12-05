/** 456 s3 (c) r2: the agent (2)'s review probe (s3/REVIEW-c.md), adopted as is. The handle's aria range stays current
 *  after a width resize, its own collapse, and a height-only window resize while it is focused. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ResizableSidebarSection } from './ResizableSidebarSection'
let sidebarHeight=800
beforeEach(()=>{
 localStorage.clear();sidebarHeight=800
 Object.defineProperty(window,'innerWidth',{value:1200,writable:true,configurable:true})
 vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockImplementation(function(this: HTMLElement){return this.classList.contains('sidebar-type')?sidebarHeight:200})
 vi.spyOn(Element.prototype,'getClientRects').mockReturnValue([{}] as any)
 vi.spyOn(Element.prototype,'getBoundingClientRect').mockReturnValue({height:40} as DOMRect)
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const tree=(collapsed=false,tick=0)=><aside className="sidebar-type"><nav className="sb-nav"/><ResizableSidebarSection label="Projects" collapsed={collapsed} onCollapsedChange={()=>{}}><div>{tick}</div></ResizableSidebarSection><ResizableSidebarSection label="Recent" collapsed={false} onCollapsedChange={()=>{}}>recent</ResizableSidebarSection></aside>
it('refreshes the range on width resize and own collapse',()=>{
 const view=render(tree());const handle=screen.getByRole('separator',{name:'Resize Projects section'})
 fireEvent.focus(handle);view.rerender(tree(false,1))
 expect(handle).toHaveAttribute('aria-valuemax','724')
 sidebarHeight=600;window.innerWidth=1000;fireEvent(window,new Event('resize'))
 expect(handle).toHaveAttribute('aria-valuemax','524')
 view.rerender(tree(true,2));expect(handle).toHaveAttribute('aria-valuemax','524');expect(handle).toHaveAttribute('aria-valuenow','36')
})
it('keeps a focused range current after height-only resize and the next parent render',()=>{
 const view=render(tree());const handle=screen.getByRole('separator',{name:'Resize Projects section'})
 fireEvent.focus(handle);view.rerender(tree(false,1))
 expect(handle).toHaveAttribute('aria-valuemax','724')
 sidebarHeight=500;fireEvent(window,new Event('resize'));view.rerender(tree(false,2))
 expect(handle).toHaveAttribute('aria-valuemax','424')
})
