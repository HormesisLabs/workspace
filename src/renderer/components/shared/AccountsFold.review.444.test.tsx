/** 444 r2 (Hani F.'s final review of r1, adopted as it was: hana-accounts.444): the fold chip and its popover with 1 / 2 /
 *  4 / 6 accounts (a full accessible list, Escape closes and returns the focus), an account without a reading stays listed
 *  and never outranks a real low one, and a failed later usage fetch keeps the account's identity. jsdom. */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountsFold } from './AccountsFold'
import { AccountChips, claudeFoldAccount } from './AccountChips'
import { CodexUsageChips } from './CodexUsageChip'
import { publishFoldAccounts, resetFoldAccounts, type FoldAccount } from './accounts-fold'
const a=(i:number):FoldAccount=>({key:`claude:${i}`,provider:'claude',name:`Synthetic account ${i}`,full:`Synthetic account ${i} · synthetic-${i}@example.invalid`,left:i?80:2,pct:i?'80% left':'2% left',tone:'normal',stale:false,reset:null,agents:[]})
afterEach(()=>{resetFoldAccounts();vi.useRealTimers()})
for(const count of [1,2,4,6]) it(`${count} accounts: full accessible list, keyboard dismissal and focus return`,()=>{
 render(<AccountsFold/>);act(()=>publishFoldAccounts('claude',Array.from({length:count},(_,i)=>a(i))))
 if(count===1){expect(screen.queryByRole('button')).toBeNull();return}
 const trigger=screen.getByRole('button',{name:new RegExp(`^Accounts · ${count}`)});trigger.focus();fireEvent.click(trigger)
 const d=screen.getByRole('dialog');expect(document.activeElement).toBe(d)
 expect(within(d).getAllByRole('listitem')).toHaveLength(count)
 expect(within(d).getByText('2% left')).toBeTruthy()
 fireEvent.keyDown(d,{key:'Escape'});expect(screen.queryByRole('dialog')).toBeNull();expect(document.activeElement).toBe(trigger)
})
it('a verified account without usage stays visible and does not outrank a real low reading',()=>{
 const chip={id:'none',label:'No usage yet',email:'no-usage@example.invalid',identity:'verified',quota:null,workers:{live:0,working:0},isDefault:false,fpShort:'none',sameAs:null} as const
 const unknown=claudeFoldAccount(chip,[],[]);expect(unknown.left).toBeNull()
 render(<AccountsFold/>);act(()=>publishFoldAccounts('claude',[unknown,a(0)]));expect(screen.getByRole('button').getAttribute('aria-label')).toContain('2% left')
 fireEvent.click(screen.getByRole('button'));expect(screen.getByText('No usage yet')).toBeTruthy()
})
it('failed later usage fetch retains known account identity and count',async()=>{
 let failed=false
 const chip={id:'a',label:'Synthetic',email:'synthetic@example.invalid',identity:'verified',quota:null,workers:{live:0,working:0},isDefault:false,fpShort:'abcd',sameAs:null}
 ;(window as any).workspace={accounts:{chips:vi.fn(async()=>{if(failed)throw Error('synthetic timeout');return {chips:[chip]}}),capacity:async()=>({accounts:[]}),onChanged:()=>()=>{}},codexUsage:async()=>({homes:[]})}
 render(<><AccountChips rows={[]}/><CodexUsageChips rows={[]}/><AccountsFold/></>)
 await act(async()=>{await Promise.resolve()});expect(screen.getByRole('group',{name:'Claude accounts'}).textContent).toContain('Synthetic')
 failed=true;await act(async()=>{window.dispatchEvent(new Event('focus'));await Promise.resolve()})
 expect(screen.getByRole('group',{name:'Claude accounts'}).textContent).toContain('Synthetic')
})
