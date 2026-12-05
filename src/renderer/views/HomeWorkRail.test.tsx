import {afterEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {__resetJudgeApprovalsForTest,HomeWorkRail,readWorkRail,useWorkRailPreferences,WORK_RAIL_KEY} from './HomeWorkRail'
import {WORK_CLOSES_KEY,type WorkRow} from './home-work-model'
const rows:WorkRow[]=[{id:'a',source:'graph',task:'First clean task',group:'Working',state:'Working',glyph:'working',owner:{paneId:'a',sessionId:'sa',title:'Anna'},runId:'run',runName:'Run',reason:'Recorded reason',at:1},{id:'b',source:'graph',task:'Second task',group:'Working',state:'Working',glyph:'working',owner:{paneId:'b',sessionId:'sb',title:'Ben'}},{id:'done',source:'graph',task:'Completed task',group:'Done today',state:'Accepted',glyph:'accepted'}]
const select=vi.fn(),show=vi.fn(),messages=vi.fn(),activity=vi.fn()
function Harness({narrow=false,pane}:{narrow?:boolean;pane?:string}){const p=useWorkRailPreferences();return <HomeWorkRail rows={rows} now={1000} preferences={p.value} update={p.update} narrow={narrow} selectedPaneId={pane} onSelect={select} onShow={show} canShow={()=>true} onHistory={vi.fn()} onMessages={messages} onActivity={activity}/>}
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();select.mockClear();show.mockClear();__resetJudgeApprovalsForTest()})
it('501: recovery buttons in the real Work rail dispatch the chosen recovery and show a refusal', async () => {
 const toastAction=vi.fn(async()=>({ok:false,reason:'The pane continued'}))
 vi.stubGlobal('workspace', {...window.workspace, toastAction})
 const row:WorkRow={id:'limit',source:'prompt',task:'Will: Fable limit reached',group:'Needs you',state:'Stopped',glyph:'needs-you',at:1,owner:{paneId:'p',sessionId:'s',title:'Will'},limitRecovery:[{label:'Switch to Opus',action:'limit-stop:recover:opus',toastId:'notice'},{label:'Reopen as Codex',action:'limit-stop:recover:codex',toastId:'notice'}]}
 render(<HomeWorkRail rows={[row]} now={1000} preferences={readWorkRail(null)} update={vi.fn()} narrow={false} onSelect={select} onShow={show} canShow={()=>true} onHistory={vi.fn()} onMessages={messages} onActivity={activity}/>)
 fireEvent.click(screen.getByRole('button',{name:'Switch to Opus'}))
 await waitFor(()=>expect(toastAction).toHaveBeenCalledWith({toastId:'notice',action:'limit-stop:recover:opus'}))
 await waitFor(()=>expect(screen.getByText(/The pane continued/)).toBeVisible())
 expect(screen.getByRole('button',{name:'Reopen as Codex'})).toBeEnabled()
})
it('bounds and versions preferences, rejecting malformed data without changing layout storage',()=>{
 expect(readWorkRail('bad')).toEqual(readWorkRail(null));expect(readWorkRail('{"version":2}')).toEqual(readWorkRail(null))
 expect(readWorkRail('{"version":1,"width":99999,"closedGroups":["Waiting","unknown"],"collapsed":true}')).toMatchObject({width:440,closedGroups:['Waiting'],collapsed:true})
 expect(readWorkRail('{"version":1,"width":null}').width).toBe(288)
})
it('retains group counts when collapsed and restores explicit width and collapse choices on remount',()=>{
 const r=render(<Harness/>);expect(within(screen.getByRole('region',{name:'Done today'})).getByRole('button',{name:/Done today/})).toHaveTextContent('1');expect(screen.queryByText('Completed task')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:/Done today/}));expect(screen.getByText('Completed task')).toBeVisible()
 fireEvent.keyDown(screen.getByRole('separator',{name:'Resize Work rail'}),{key:'ArrowRight'})
 fireEvent.click(screen.getByRole('button',{name:'Collapse Work rail'}));const saved=JSON.parse(localStorage.getItem(WORK_RAIL_KEY)!)
 expect(saved).toMatchObject({width:304,collapsed:true,closedGroups:[]});r.unmount();render(<Harness/>);expect(screen.getByRole('button',{name:'Open Work rail'})).toHaveAttribute('aria-expanded','false')
 fireEvent.click(screen.getByRole('button',{name:'Open Work rail'}));expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow','304');expect(screen.getByText('Completed task')).toBeVisible()
})
it('moves keyboard focus through rows, Enter selects and hovering never selects or reveals the map',async()=>{
 render(<Harness/>);const user=userEvent.setup(),first=document.querySelector<HTMLButtonElement>('[data-work-row="a"]')!,second=document.querySelector<HTMLButtonElement>('[data-work-row="b"]')!
 first.focus();await user.keyboard('{ArrowDown}');expect(document.activeElement).toBe(second);expect(select).not.toHaveBeenCalled()
 await user.keyboard('{Enter}');expect(select).toHaveBeenCalledWith(rows[1]);expect(show).not.toHaveBeenCalled();select.mockClear();fireEvent.mouseOver(first);expect(select).not.toHaveBeenCalled()
 fireEvent.click(within(first.closest('article')!).getByRole('button',{name:'Show on map'}));expect(show).toHaveBeenCalledWith(rows[0])
})
it('reflects a primary map pane as related rows without firing selection callbacks',()=>{
 const r=render(<Harness pane="a"/>);expect(document.querySelector('[data-work-row="a"]')).toHaveAttribute('aria-pressed','true');expect(document.querySelector('[data-work-row="b"]')).toHaveAttribute('aria-pressed','false');expect(select).not.toHaveBeenCalled()
 r.rerender(<Harness pane="b"/>);expect(document.querySelector('[data-work-row="b"]')).toHaveAttribute('aria-pressed','true');expect(select).not.toHaveBeenCalled()
})
it('defaults narrow layout to a chip, retains explicit drawer choice and Escape closes only the drawer',()=>{
 const r=render(<Harness narrow/>);expect(screen.getByRole('button',{name:'Open Work rail'})).toHaveAttribute('aria-expanded','false')
 fireEvent.click(screen.getByRole('button',{name:'Open Work rail'}));expect(screen.getByText('First clean task')).toBeVisible();r.unmount();render(<Harness narrow/>);expect(screen.getByText('First clean task')).toBeVisible()
 fireEvent.keyDown(screen.getByLabelText('Work rail'),{key:'Escape'});expect(screen.queryByText('First clean task')).toBeNull();expect(select).not.toHaveBeenCalled();expect(show).not.toHaveBeenCalled()
})
it('writes rail width once on completed resize and cancels without writing graph or rail state',()=>{
 vi.stubGlobal('PointerEvent',MouseEvent);render(<Harness/>);const handle=screen.getByRole('separator');Object.assign(handle,{setPointerCapture:vi.fn(),hasPointerCapture:()=>false})
 const writes=vi.spyOn(localStorage,'setItem')
 fireEvent.pointerDown(handle,{button:0,clientX:100});fireEvent.pointerMove(handle,{clientX:130});fireEvent.pointerMove(handle,{clientX:145});expect(writes).not.toHaveBeenCalled();fireEvent.pointerUp(handle,{clientX:145});expect(writes).toHaveBeenCalledTimes(1);expect(JSON.parse(localStorage.getItem(WORK_RAIL_KEY)!).width).toBe(333)
 writes.mockClear();fireEvent.pointerDown(handle,{button:0,clientX:100});fireEvent.pointerMove(handle,{clientX:150});fireEvent.keyDown(window,{key:'Escape'});fireEvent.pointerUp(handle,{clientX:150});expect(writes).not.toHaveBeenCalled();expect(handle).toHaveAttribute('aria-valuenow','333');expect(localStorage.getItem('hw.home.layout.v1')).toBeNull()
})

it('keeps complete counts and exposes additional rows locally without selecting anything',()=>{
 const many=Array.from({length:65},(_,i)=>({...rows[0],id:`many-${i}`,task:`Task ${i}`}))
 render(<HomeWorkRail rows={many} now={1000} preferences={readWorkRail(null)} update={vi.fn()} narrow={false} onSelect={select} onShow={show} canShow={()=>true} onHistory={vi.fn()} onMessages={messages} onActivity={activity}/>)
 expect(document.querySelectorAll('[data-work-row]')).toHaveLength(50)
 expect(screen.getByRole('button',{name:/Working 65/})).toBeVisible()
 fireEvent.click(screen.getByRole('button',{name:'Show 15 more · 15 remaining'}))
 expect(document.querySelectorAll('[data-work-row]')).toHaveLength(65);expect(select).not.toHaveBeenCalled();expect(show).not.toHaveBeenCalled()
})

const handoff=(extra:Partial<WorkRow>={}):WorkRow=>({id:'delivery:d',source:'delivery',task:'Implement storage',group:'Working',state:'Working',glyph:'working',owner:{paneId:'w',sessionId:'w-now',title:'Worker'},sender:{paneId:'l',sessionId:'l',title:'Lead'},receiptId:'d',at:400,...extra})
const rail=(list:WorkRow[],extra:Record<string,unknown>={})=>render(<HomeWorkRail rows={list} now={1000} preferences={readWorkRail(null)} update={vi.fn()} narrow={false} onSelect={select} onShow={show} canShow={()=>true} onHistory={vi.fn()} onMessages={messages} onActivity={activity} {...extra}/>)
it('lists open work first as compact sender → recipient rows, with Done today collapsed below and its count shown',()=>{
 rail([{...rows[2],id:'done-1'},handoff()])
 const sections=[...document.querySelectorAll('.home-work-scroll section')].map(s=>s.getAttribute('aria-label'));expect(sections).toEqual(['Working','Done today'])
 const row=document.querySelector('[data-work-row="delivery:d"]')!;expect(row.textContent).toContain('Implement storage');expect(row.textContent).toMatch(/Lead→Worker/);expect(row.querySelector('time')).toHaveTextContent('now')
 expect(screen.getByRole('button',{name:/Done today/})).toHaveAttribute('aria-expanded','false');expect(screen.getByRole('button',{name:/Done today/})).toHaveTextContent('1');expect(screen.queryByText('Completed task')).toBeNull()
 expect(screen.getByRole('button',{name:'Collapse Work rail'})).toHaveTextContent('Work');expect(screen.getByLabelText('1 open')).toHaveTextContent('1');expect(screen.queryByText('Nothing open.')).toBeNull()
})
it('says Nothing open. only when nothing is open, and not when follow-up status is unavailable',()=>{
 const r=rail([rows[2]]);expect(screen.getByText('Nothing open.')).toBeVisible();expect(screen.getByRole('button',{name:/Done today/})).toHaveTextContent('1');expect(document.querySelector('.home-work-none')).toBeNull();r.unmount()
 rail([],{unavailable:'Follow-up status unavailable'});expect(screen.queryByText('Nothing open.')).toBeNull()
})
it('click selects the recipient; double-click opens its pane',()=>{
 const open=vi.fn();rail([handoff()],{onOpen:open});const row=document.querySelector<HTMLButtonElement>('[data-work-row="delivery:d"]')!
 fireEvent.click(row);expect(select).toHaveBeenCalledWith(expect.objectContaining({owner:expect.objectContaining({paneId:'w'})}));expect(open).not.toHaveBeenCalled()
 fireEvent.doubleClick(row);expect(open).toHaveBeenCalledWith(expect.objectContaining({id:'delivery:d'}))
})
it('reads the recipient last message by its current session and closes the handoff on DELIVERED',async()=>{
 const lastMessage=vi.fn(async(sessionId:string)=>({found:true,text:'All done\nDELIVERED: storage shipped',timestamp:900,turnEnded:true,turnStartedAt:450,sessionId}))
 ;(window as unknown as {workspace:unknown}).workspace={agentLastMessage:lastMessage}
 rail([handoff(),handoff({id:'delivery:q',receiptId:'q',glyph:'pending',group:'Waiting',state:'Sent · queued for delivery'})],{preferences:{...readWorkRail(null),closedGroups:[]}})
 await waitFor(()=>expect(screen.getByRole('button',{name:/Done today/})).toHaveTextContent('1'))
 expect(lastMessage).toHaveBeenCalledTimes(1);expect(lastMessage).toHaveBeenCalledWith('w-now')
 expect(within(screen.getByRole('region',{name:'Done today'})).getByText('Finished')).toBeVisible();expect(within(screen.getByRole('region',{name:'Waiting'})).getByText('Sent')).toBeVisible()
 expect(screen.queryByRole('region',{name:'Working'})).toBeNull()
 delete (window as unknown as {workspace?:unknown}).workspace
})
it('keeps a DELIVERED close recorded when the recipient starts another turn and after a restart',async()=>{
 vi.useFakeTimers({shouldAdvanceTime:true})
 let message:Record<string,unknown>={found:true,text:'DELIVERED: storage shipped',timestamp:900,turnEnded:true,turnStartedAt:450}
 const lastMessage=vi.fn(async()=>message);(window as unknown as {workspace:unknown}).workspace={agentLastMessage:lastMessage}
 // A second handoff to the same recipient, sent after the close, keeps that pane polled.
 const list=[handoff(),handoff({id:'delivery:e',receiptId:'e',task:'Follow-up task',at:950})],prefs={preferences:{...readWorkRail(null),closedGroups:[]}}
 const first=rail(list,prefs)
 await waitFor(()=>expect(within(screen.getByRole('region',{name:'Done today'})).getByText('Implement storage')).toBeVisible())
 await waitFor(()=>expect(JSON.parse(localStorage.getItem(WORK_CLOSES_KEY)!)).toEqual({version:1,closes:{d:{kind:'delivered',summary:'storage shipped',at:900}}}))
 // The recipient starts the follow-up turn: its last message no longer says DELIVERED.
 message={found:true,text:'Working on the follow-up',timestamp:990,turnEnded:false,turnStartedAt:960};const calls=lastMessage.mock.calls.length
 await act(async()=>{await vi.advanceTimersByTimeAsync(5100)});expect(lastMessage.mock.calls.length).toBeGreaterThan(calls)
 expect(within(screen.getByRole('region',{name:'Done today'})).getByText('Implement storage')).toBeVisible();expect(within(screen.getByRole('region',{name:'Working'})).getByText('Follow-up task')).toBeVisible()
 message={found:true,text:'Finished something else',timestamp:995,turnEnded:true,turnStartedAt:960}
 await act(async()=>{await vi.advanceTimersByTimeAsync(5100)})
 expect(within(screen.getByRole('region',{name:'Done today'})).getByText('Implement storage')).toBeVisible()
 // Restart: fresh mount, no in-memory report, the recipient mid-turn.
 first.unmount();lastMessage.mockClear();message={found:true,text:'Working',timestamp:null,turnEnded:false}
 rail(list,prefs)
 expect(within(screen.getByRole('region',{name:'Done today'})).getByText('Finished')).toBeVisible();expect(within(screen.getByRole('region',{name:'Working'})).queryByText('Implement storage')).toBeNull()
 await act(async()=>{await vi.advanceTimersByTimeAsync(50)});expect(within(screen.getByRole('region',{name:'Done today'})).getByText('Implement storage')).toBeVisible()
 vi.useRealTimers();delete (window as unknown as {workspace?:unknown}).workspace
})

it('remembers the sort choice with the other preferences and defaults unknown sorts to newest',()=>{
 expect(readWorkRail(null).sort).toBe('newest');expect(readWorkRail('{"version":1,"sort":"oldest"}').sort).toBe('oldest');expect(readWorkRail('{"version":1,"sort":"x"}').sort).toBe('newest')
 render(<Harness/>);fireEvent.click(screen.getByRole('button',{name:/Sort: Newest/}));fireEvent.click(within(screen.getByRole('menu',{name:'Sort work'})).getByRole('menuitemradio',{name:/Stable/}))
 expect(JSON.parse(localStorage.getItem(WORK_RAIL_KEY)!).sort).toBe('stable');expect(screen.getByRole('button',{name:/Sort: Stable/})).toBeVisible()
})
it('§14: a decision row shows its card title, not the agent headline; Decide opens the card in place (the deck when several wait)',()=>{
 const opened:string[]=[];window.addEventListener('workspace-open-decisions',e=>opened.push((e as CustomEvent).detail.scope?.cardId))
 const judge:WorkRow={id:'judge:card-9',source:'prompt',task:'run npm test',group:'Needs you',state:'Needs you',glyph:'needs-you',owner:{paneId:'n',sessionId:'sn',title:'Nora'},judgeCardId:'card-9',judgeApprovable:true,at:900}
 rail([judge]);const article=document.querySelector('[data-work-row="judge:card-9"]')!.closest('article')!
 expect(article.querySelector('.work-panel-headline')).toHaveTextContent(/^run npm test$/)
 expect(within(article).queryByRole('button',{name:'Approve'})).toBeNull()
 fireEvent.click(within(article).getByRole('button',{name:'Decide'}));expect(opened).toEqual(['card-9'])
})
it('§14: clicking or double-clicking a decision row opens the card, never the agent pane',()=>{
 const opened:string[]=[];window.addEventListener('workspace-open-decisions',e=>opened.push((e as CustomEvent).detail.scope?.cardId));const onOpen=vi.fn(),onSelect=vi.fn()
 const judge:WorkRow={id:'judge:card-2',source:'prompt',task:'pick a layout',group:'Needs you',state:'Needs you',glyph:'needs-you',owner:{paneId:'n',sessionId:'sn',title:'Nora'},judgeCardId:'card-2'}
 rail([judge],{onOpen,onSelect});const body=document.querySelector('[data-work-row="judge:card-2"]')!
 fireEvent.click(body);fireEvent.doubleClick(body)
 expect(opened).toEqual(['card-2']);expect(onOpen).not.toHaveBeenCalled();expect(onSelect).not.toHaveBeenCalled()
})
