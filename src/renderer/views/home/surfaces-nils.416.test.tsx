// 416 r2: Nils V.'s independent r1 probe (tmp/next191/verify/nils-416/nils-surfaces416.test.tsx), kept as the regression;
// only change: its unused `mapOnly` helper and HomeActivityMap import removed for the typecheck.
import { act, cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from '../AgentInteractions'
import { StatusBar } from '../../components/shared/StatusBar'
import { SidebarStateGlyph } from '../../components/sidebar/SidebarStateGlyph'
import { SidebarGroupStatus, SidebarPaneBadges, SidebarProjectBadges } from '../../components/sidebar/SidebarBadges'
import { notificationCenter } from '../../stores/notificationCenter'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { useDependencyBadges } from './dependency-badges-store'
import { packAgentPanes } from '../../../shared/agent-panes-wire'
import { useDomainStore } from '../../stores/domainStore'
import { useTerminalStore } from '../../stores/terminalStore'

const realApi = window.workspace
const now = 1800000000000
let rows: any[] = []
const pane = (state: string, id='p') => ({paneId:id, sessionId:`s-${id}`, tabId:`t-${id}`, title:`Probe ${id}`, displayName:`Probe ${id}`, state, group:'Testers', provider:'claude', projectId:'proj', projectName:'Probe project'})
function notice(id: string, paneId='p', kind='question', more: any = {}) {
 notificationCenter.record({id, attentionKey:id, severity:'warn', title:`Please answer ${id}`, detail:`Which destination for ${id}?`, pending:true, createdAt:now-1000,
 source:{paneId,tabId:`t-${paneId}`,domainId:'proj'}, intendedResponder:{kind:'human',basis:'question',reason:'explicit request'}, agentNotice:{kind,paneId,sessionId:`s-${paneId}`}, ...more} as any)
}
function shell() { return render(<><AgentInteractions tabId="home" paneId="home" visible state={{}}/><StatusBar/>
 <aside data-probe-sidebar><SidebarStateGlyph state={rows[0].state} paneIds={[rows[0].paneId]} slotClassName="slot"/>
 <SidebarGroupStatus group="Testers" sessionIds={rows.map(r=>r.sessionId)}/><SidebarPaneBadges paneIds={rows.map(r=>r.paneId)} name="Agents"/><SidebarProjectBadges projectKey="proj" name="Project"/></aside></>) }
const card = (_id='p') => document.querySelector('[data-home-agent]')!
const tally = (label: string) => { const g=screen.getByRole('group',{name:'Agent status counts'}); const e=within(g).queryByText(label); return e ? Number(e.parentElement!.textContent!.replace(/\D/g,'')) : 0 }
const askCount = () => tally('asked')+tally('blocked')
const handCount = () => useDependencyBadges.getState().human.get('project:proj')?.length ?? 0
beforeEach(()=>{
 localStorage.clear();vi.spyOn(Date,'now').mockReturnValue(now);notificationCenter.reset();__resetAgentPaneStates();useDependencyBadges.setState({human:new Map(),waits:new Map(),at:0})
 useDomainStore.setState({domains:[]});useTerminalStore.setState({tabs:{}})
 rows=[pane('awaiting')]
 window.workspace={...realApi,agentPanes:vi.fn(async()=>rows),agentPanesPoll:vi.fn(async()=>packAgentPanes(rows)),agentInteractions:vi.fn(async()=>[]),graph:{status:vi.fn(async()=>({runs:[]}))},judge:{list:vi.fn(async()=>({cards:[]})),onUpdated:()=>()=>{}}} as any
})
afterEach(()=>{cleanup();vi.restoreAllMocks();notificationCenter.reset();__resetAgentPaneStates();useDependencyBadges.setState({human:new Map(),waits:new Map(),at:0});window.workspace=realApi})

it('independent: monitoring has its own card, toolbar, group, sidebar and status tally',async()=>{
 rows=[pane('monitoring')];shell();await waitFor(()=>expect(card()).toBeTruthy())
 expect(card().getAttribute('data-work')).toBe('monitoring')
 expect(document.querySelector('.home-totals')!.textContent).toContain('1 monitoring')
 expect(document.querySelector('.home-map-group-counts')!.textContent).not.toContain('working')
 expect(tally('monitoring')).toBe(1);expect(tally('working')).toBe(0)
 expect(document.querySelector('[data-probe-sidebar] [data-state]')!.getAttribute('data-state')).toBe('monitoring')
})

it.each(['awaiting','blocked'])('independent: %s without an open item has no hand; opening/closing a real item controls it',async state=>{
 rows=[pane(state)];shell();await waitFor(()=>expect(card()).toBeTruthy())
 expect(handCount()).toBe(0);expect(card().getAttribute('data-work')).not.toBe('needs-you');expect(askCount()).toBe(0)
 await act(async()=>notice('real','p',state==='blocked'?'permission':'question'))
 await waitFor(()=>expect(handCount()).toBe(1));expect(card().getAttribute('data-work')).toBe('needs-you');expect(askCount()).toBe(1)
 await act(async()=>notificationCenter.resolveWaiting('real'))
 await waitFor(()=>expect(handCount()).toBe(0));expect(card().getAttribute('data-work')).not.toBe('needs-you');expect(askCount()).toBe(0)
})

it.each(['working','monitoring','idle'])('independent: a real request overrides %s consistently on the sidebar and group too',async state=>{
 rows=[pane(state)];notice('decision-to-make');shell();await waitFor(()=>expect(card()).toBeTruthy());await waitFor(()=>expect(askCount()).toBe(1))
 expect(card().getAttribute('data-work')).toBe('needs-you')
 expect.soft(document.querySelector('[data-probe-sidebar] .sidebar-state-glyph [data-icon="waits-human"]'), 'sidebar glyph must agree with Needs you and card').not.toBeNull()
 const header=[...document.querySelectorAll('.home-map-group-counts [aria-label]')].map(e=>e.getAttribute('aria-label')).join(' ')
 expect.soft(header, 'map group must not count the Needs-you card as working/monitoring/idle').not.toContain(`1 ${state}`)
})

it('independent: two actionable rows from one pane are two items on every human count',async()=>{
 notice('first');notice('second');shell();await waitFor(()=>expect(card()).toBeTruthy());await waitFor(()=>expect(handCount()).toBe(2))
 expect(document.querySelector('[data-needs-you-chip]')!.textContent).toContain('2')
 expect.soft(askCount(),'asked count must equal two actual rows, not one pane').toBe(2)
 expect.soft(document.querySelector('.home-totals')!.textContent).toContain('2 need you')
 expect.soft(document.querySelector('.fleet-chip')!.textContent).toContain('2 need you') // 557: the fleet chip's Needs-you count says so
})

it.each(['question','permission','trust','login','escalation'])('independent: a human %s remains visible with both a row and a hand',async kind=>{
 rows=[{...pane(kind==='question'?'awaiting':'blocked'),provider:kind==='login'?'codex':'claude'}]
 notice('positive','p',kind==='permission'?'permission':'question',{
 ...(kind==='trust'||kind==='login'?{agentNotice:{kind:'question',paneId:'p',sessionId:'s-p',sourceEvent:'agent-dialog',incidentId:`dialog:s-p:${kind}`,humanRequest:{basis:'explicit-escalation',reason:'human must answer'}}}: {}),
 ...(kind==='escalation'?{agentNotice:{kind:'question',paneId:'p',sessionId:'s-p',humanRequest:{basis:'explicit-escalation',reason:'human must decide'}}}: {})})
 shell();await waitFor(()=>expect(card()).toBeTruthy());await waitFor(()=>expect(handCount()).toBe(1));expect(askCount()).toBe(1);expect(card().getAttribute('data-work')).toBe('needs-you')
})

it('independent: resolving an ask with Home unmounted clears the status tally too',async()=>{
 notice('leaving-map');shell();await waitFor(()=>expect(askCount()).toBe(1))
 fireEvent.click(await screen.findByRole('button',{name:'Message log'}))
 expect(screen.queryByLabelText('Workspace activity map')).toBeNull()
 await act(async()=>notificationCenter.resolveWaiting('leaving-map'))
 await waitFor(()=>expect(document.querySelector('[data-needs-you-chip]')).toBeNull())
 expect(askCount(),'resolved Needs-you row must not remain asked after Home unmount').toBe(0)
})

it('independent: a new human ask before Home mounts still has an asked tally',async()=>{
 notice('new-ask');render(<><StatusBar/><SidebarStateGlyph state="awaiting" paneIds={['p']} slotClassName="slot"/></>);await waitFor(()=>expect(document.querySelector('[data-needs-you-chip]')).not.toBeNull())
 expect.soft(document.querySelector('.sidebar-state-glyph [data-icon="waits-human"]'), 'real ask must not lose its sidebar glyph before Home mounts').not.toBeNull()
 await waitFor(()=>expect(askCount(),'real ask may not depend on Home mounting').toBe(1))
})


it('independent: a pending judge card survives even while its owner is idle',async()=>{
 rows=[pane('idle')]
 const c={id:'judge-1',key:null,version:1,title:'Choose destination',question:'Which destination?',choices:['Approve','Reject'],state:'pending',artifacts:[],createdAt:new Date(now-1000).toISOString(),provenance:{paneId:'p',sessionId:'s-p',tabId:'t-p',projectId:'proj',agentName:'Probe p'}}
 window.workspace.judge.list=vi.fn(async()=>({cards:[c]})) as any
 shell();await waitFor(()=>expect(card()).toBeTruthy());await waitFor(()=>expect(handCount()).toBe(1))
 expect(card().getAttribute('data-work')).toBe('needs-you');expect(askCount()).toBe(1)
})

it.each(['lead','typed','muted','closed','stated','no-record'])('independent: %s has no actionable row and therefore no hand',async why=>{
 rows=[{...pane('awaiting'),...(why==='no-record'?{}:{waitingOn:{kind:'question',who:why==='lead'?'owner':why==='stated'?'founder':'board',on:why==='lead'?'Lead':'you',since:now-1000}})}]
 if(why==='lead')notice('quiet','p','question',{waitingFor:'lead',pending:false,intendedResponder:{kind:'lead',paneId:'lead'}})
 if(why==='typed'||why==='muted')notice('quiet','p','question',{quiet:true,pending:false})
 if(why==='closed'){notice('quiet');notificationCenter.resolveWaiting('quiet')}
 shell();await waitFor(()=>expect(card()).toBeTruthy());expect(handCount()).toBe(0);expect(askCount()).toBe(0)
 expect(card().getAttribute('data-work')).not.toBe('needs-you')
 expect(document.querySelector('[data-probe-sidebar] .sidebar-state-glyph [data-icon="waits-human"]')).toBeNull()
})
