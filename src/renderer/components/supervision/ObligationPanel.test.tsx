import { render,screen,fireEvent,waitFor } from '@testing-library/react'
import { it,expect,vi } from 'vitest'
import { ObligationPanel } from './ObligationPanel'
it('shows stalled next actor and records explicit manual recovery without native wake claims',async()=>{
 const status=vi.fn(async()=>({assignments:[{assignmentId:'followup',obligationId:'ob1',state:'active',label:'Supervision unavailable',kind:'repair',nextActor:{paneId:'leaf-worker',provider:'claude'},candidate:'c1',attempt:'a1',awaited:'ack',ackBy:1000,capability:{reason:'No supported channel'},blocker:{recovery:'Contact the recorded owner'}}],escalations:[],monitorError:null,nativeWakeEnabled:false}))
 const recover=vi.fn(async()=>({ok:true,nativeWake:false as const}))
 window.workspace.obligations={status:status as never,recover}
 render(<ObligationPanel/>);expect(await screen.findByText('Supervision unavailable')).toBeTruthy()
 // 196: the provider is the Claude mark beside the actor, no longer "(claude)" text.
 const actor = screen.getByText('Next actor: leaf-worker')
 expect(actor.querySelector('[data-provider-mark="claude"]')).not.toBeNull()
 expect(screen.getByText(/does not wake an agent/)).toBeTruthy()
 fireEvent.change(screen.getByLabelText('Recovery note for followup'),{target:{value:'Owner contacted manually'}})
 fireEvent.click(screen.getByRole('button',{name:/Record manual recovery/}))
 await waitFor(()=>expect(recover).toHaveBeenCalledWith({id:'followup',obligationId:'ob1',evidence:'Owner contacted manually'}))
})

it('storage failure is not shown as an empty inbox and a successful refresh clears the error',async()=>{
 const status=vi.fn().mockRejectedValueOnce(Error('storage lock exists')).mockResolvedValue({assignments:[],escalations:[],monitorError:null,nativeWakeEnabled:false})
 window.workspace.obligations={status,recover:vi.fn()}
 render(<ObligationPanel/>);expect(await screen.findByRole('alert')).toHaveTextContent('storage lock exists')
 expect(screen.queryByText('No registered follow-ups.')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'Refresh supervision'}))
 expect(await screen.findByText('No registered follow-ups.')).toBeTruthy();expect(screen.queryByRole('alert')).toBeNull()
})
