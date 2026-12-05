import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ClaudePlanUsageToggle } from './ClaudePlanUsageToggle'
const off={enabled:false,install:'not-installed' as const,chained:false}
it('reads status without enabling; only a checkbox action opts in, and disabling restores through IPC',async()=>{
 const set=vi.fn(async(enabled:boolean)=>({ok:true,status:{enabled,install:enabled?'installed':'not-installed',chained:enabled}}))
 Object.assign(window.workspace,{claudePlanUsageStatus:vi.fn(async()=>off),setClaudePlanUsage:set})
 render(<ClaudePlanUsageToggle />)
 const check=screen.getByRole('checkbox',{name:'Show Claude plan usage'})
 await waitFor(()=>expect(check).not.toBeDisabled());expect(set).not.toHaveBeenCalled()
 expect(screen.getByText(/chained statusLine/)).toBeTruthy()
 fireEvent.click(check);await waitFor(()=>expect(check).toBeChecked());expect(set).toHaveBeenLastCalledWith(true)
 fireEvent.click(check);await waitFor(()=>expect(check).not.toBeChecked());expect(set).toHaveBeenLastCalledWith(false)
})
it('surfaces installer failure and retains the actual off state',async()=>{
 Object.assign(window.workspace,{claudePlanUsageStatus:vi.fn(async()=>off),setClaudePlanUsage:vi.fn(async()=>({ok:false,error:'Existing statusLine is not supported.',status:off}))})
 render(<ClaudePlanUsageToggle />);const check=screen.getByRole('checkbox')
 await waitFor(()=>expect(check).not.toBeDisabled());fireEvent.click(check)
 expect(await screen.findByRole('alert')).toHaveTextContent('Existing statusLine is not supported.')
 expect(check).not.toBeChecked()
})
it('tells the status bar when the setting changes',async()=>{
 Object.assign(window.workspace,{claudePlanUsageStatus:vi.fn(async()=>off),setClaudePlanUsage:vi.fn(async(enabled:boolean)=>({ok:true,status:{enabled,install:'installed',chained:false}}))})
 const heard=vi.fn();window.addEventListener('hw:claude-plan-usage:changed',heard)
 render(<ClaudePlanUsageToggle />);const check=screen.getByRole('checkbox')
 await waitFor(()=>expect(check).not.toBeDisabled());fireEvent.click(check)
 await waitFor(()=>expect(heard).toHaveBeenCalledTimes(1));expect((heard.mock.calls[0][0] as CustomEvent).detail).toEqual({enabled:true})
 window.removeEventListener('hw:claude-plan-usage:changed',heard)
})
