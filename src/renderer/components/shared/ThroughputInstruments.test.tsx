import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { ThroughputInstruments, quotaEstimate, formatRate, selectChipQuota, quotaLeft, quotaLevel } from './ThroughputInstruments'
import { CLAUDE_PLAN_USAGE_CHANGED } from './claudePlanUsageEvents'
import { OPEN_ACCOUNTS_SETTINGS_EVENT } from './accountsEvents'
import type { ThroughputInstrument } from '../../../shared/throughput-instrument'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

// "Enable usage" opens Settings → Accounts (FEATURES.accounts, on in both builds since 302; founderTools has no say).
const flags = vi.hoisted(() => ({ founderTools: true, accounts: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: new Proxy(m.FEATURES, { get: (t, k) => (k === 'founderTools' || k === 'accounts' ? flags[k] : t[k as keyof typeof t]) }) }
})
const at = Date.now()
const instrument: ThroughputInstrument = {key:'codex',provider:'codex',profile:null,scope:'provider',currentRate:120,inputRate:600,freshInputRate:40,unit:'output-tokens/min',maximum:null,observedPeak:300,activeWorkers:2,samples:[],sampleCount:3,lastEvidenceAt:at,freshness:'fresh'}
const w = {windowMinutes:10080,usedPercent:73,resetsAt:(at+7*86400000*.71)/1000,trend:{from:at-3600000,to:at,samples:12,percentPerHour:1.5}}
function rows(provider: 'claude'|'codex'='codex',quota: unknown=null): AgentPaneRow[] {
 return [{sessionId:'s',tabId:'t',paneId:'p',projectId:null,projectName:null,title:'Agent',state:'working',activity:{latest:null,active:[],availability:'available',historyLimited:false,providerInstrument:{...instrument,provider},throughput:{provider,quota:quota ? {source:provider==='codex'?'codex-rollout-undocumented':'claude-statusline',...(quota as object)} : null}}} as unknown as AgentPaneRow]
}
function open(provider='Codex') {fireEvent.click(screen.getByRole('button',{name:new RegExp(`^${provider} throughput:`)}));return screen.getByRole('dialog')}
afterEach(()=>{Object.assign(window.workspace,{claudePlanUsageStatus:undefined})})
it('omits missing quota, account and maximum sections; rates retain direction colors',()=>{
 render(<ThroughputInstruments rows={rows('claude')} />);const p=open('Claude')
 expect(p.textContent).not.toMatch(/Unknown|binding|inferred|source supplies|accounts|Quota|Maximum/)
 expect(within(p).getByText('40 /min').closest('dd')!.className).toContain('throughput-input')
 expect(within(p).getByText(/incl\. cache 600/)).toBeTruthy()
 expect(within(p).getByText('120 /min').closest('dd')!.className).toContain('throughput-output')
})
it('shows a single dash when no activity exists and preserves keyboard dismissal',()=>{
 render(<ThroughputInstruments rows={[]} />);const p=open()
 expect(within(p).getByTitle('No recent usage received').textContent).toBe('—')
 fireEvent.keyDown(document,{key:'Escape'});expect(screen.queryByRole('dialog')).toBeNull()
})
it('shows weekly headroom, elapsed pace and locally scoped estimate without a fake maximum',()=>{
 render(<ThroughputInstruments rows={rows('codex',{source:'codex-rollout-undocumented',observedAt:at,stale:false,windows:[w]})} />);const p=open()
 expect(within(p).getByText('27% left this week')).toBeTruthy()
 expect(within(p).getByText(/^73% used · resets .* · at this pace lasts until .* \(~18h\)$/)).toBeTruthy()
 expect(within(p).getByText(/^29% of window elapsed · 2.5× pace$/)).toBeTruthy()
 expect(within(p).getByText('Estimate from this machine’s sessions')).toBeTruthy()
 expect(p.textContent).not.toMatch(/Maximum|Bound accounts/)
})
it('never projects from a single sample, stale/reset data or a zero slope',()=>{
 expect(quotaEstimate({...w,trend:undefined},at,false)?.runout).toBeNull()
 expect(quotaEstimate(w,at,true)).toBeNull()
 expect(quotaEstimate({...w,resetsAt:at/1000},at,false)).toBeNull()
 expect(quotaEstimate({...w,trend:{...w.trend,percentPerHour:0}},at,false)?.runout).toBeNull()
 expect(quotaEstimate({...w,trend:{...w.trend,samples:2}},at,false)?.runout).toBeNull()
 expect(quotaEstimate({...w,trend:{...w.trend,percentPerHour:.01}},at,false)?.runout).toBe('at this pace lasts until reset')
})
it('does not pool quotas from different sessions',()=>{
 const a=rows('codex',{observedAt:at-1000,stale:false,windows:[{...w,usedPercent:20}]})
 const b=rows('codex',{observedAt:at,stale:false,windows:[w]})
 render(<ThroughputInstruments rows={[...a,...b]} />);const p=open()
 expect(within(p).getByText('27% left this week')).toBeTruthy();expect(p.textContent).not.toContain('80% left')
})
describe('quota-display: Claude readings pool per Workspace account, never across accounts',()=>{
 const claudeRow=(session: string, account: string|null|undefined, used: number, observedAt: number)=>{
  const r=rows('claude',{observedAt,stale:false,windows:[{...w,usedPercent:used}]})[0]
  return {...r,sessionId:`pty-${session}`,nativeSessionId:session,accountProfileId:account} as AgentPaneRow
 }
 it('many sessions on ONE account show the freshest reading on the chip (the founder.140 bug)',()=>{
  const many=Array.from({length:42},(_,i)=>claudeRow(`c${i}`,'acct_default_claude',80+(i%3),at-60_000+i*1000))
  const {container}=render(<ThroughputInstruments rows={many} />)
  const meter=container.querySelector('.throughput-quota-meter')
  expect(meter).toBeTruthy()
  // freshest (i=41 → used 82) wins; never an average or a sum
  expect(meter!.querySelector('.throughput-quota-label')!.textContent).toBe('18% left')
  expect(container.textContent).not.toContain('waiting for next reply')
 })
 it('sessions on DIFFERENT accounts are not pooled: per-account readings in details, no chip meter',()=>{
  const {container}=render(<ThroughputInstruments rows={[claudeRow('a1','acct_default_claude',20,at-1000),claudeRow('b1','acct_bbbbbbbb',90,at)]} />)
  expect(container.querySelector('.throughput-quota-meter')).toBeNull()
  const p=open('Claude')
  expect(within(p).getByText('80% left this week')).toBeTruthy()
  expect(within(p).getByText('10% left this week')).toBeTruthy()
 })
 it('rows without an account (pre-accounts main) keep the old never-pool rule',()=>{
  const {container}=render(<ThroughputInstruments rows={[claudeRow('a1',undefined,20,at-1000),claudeRow('a2',undefined,90,at)]} />)
  expect(container.querySelector('.throughput-quota-meter')).toBeNull()
 })
 it('R1: a reading taken before the pane moved to this account is never pooled under it',()=>{
  // B already has a 5-minute-old reading (60% left). A pane moved A→B a minute
  // ago still carries A's reading from just before the move (95% left).
  const onB=claudeRow('b1','acct_bbbbbbbb',40,at-5*60_000)
  const moved={...claudeRow('m1','acct_bbbbbbbb',5,at-2*60_000),accountMovedAt:at-60_000} as AgentPaneRow
  const {container}=render(<ThroughputInstruments rows={[onB,moved]} />)
  expect(container.querySelector('.throughput-quota-label')!.textContent).toBe('60% left')
  expect(container.textContent).not.toContain('95% left')
  cleanup()
  // Alone, the moved pane shows no reading at all rather than A's.
  const {container:solo}=render(<ThroughputInstruments rows={[moved]} />)
  expect(solo.querySelector('.throughput-quota-meter')).toBeNull()
  expect(solo.textContent).not.toContain('95% left')
  cleanup()
  // Once Claude reports on B after the move, that reading counts.
  const fresh={...claudeRow('m1','acct_bbbbbbbb',30,at-10_000),accountMovedAt:at-60_000} as AgentPaneRow
  const {container:after}=render(<ThroughputInstruments rows={[onB,fresh]} />)
  expect(after.querySelector('.throughput-quota-label')!.textContent).toBe('70% left')
 })
 it('a bound throughput profile still takes precedence over the account',()=>{
  const r1=claudeRow('a1','acct_default_claude',20,at-1000), r2=claudeRow('a2','acct_default_claude',90,at)
  ;(r1.activity!.throughput as {profileId?: string}).profileId='acct_profile_one'
  const {container}=render(<ThroughputInstruments rows={[r1,r2]} />)
  expect(container.querySelector('.throughput-quota-meter')).toBeNull()
 })
})
it('pulses only the direction with new recent usage and never on a repeated poll',()=>{
 const r=rows();const now=Date.now()-1000;r[0].activity!.providerInstrument={...instrument,inputAt:now,outputAt:now}
 const {container,rerender}=render(<ThroughputInstruments rows={r} />)
 expect(container.querySelector('.throughput-pulse')).toBeNull()
 const next=rows();next[0].activity!.providerInstrument={...instrument,inputAt:now+500,outputAt:now}
 rerender(<ThroughputInstruments rows={next} />)
 const led=container.querySelector('.throughput-input .throughput-pulse');expect(led).toBeTruthy()
 expect(container.querySelector('.throughput-output .throughput-pulse')).toBeNull()
 rerender(<ThroughputInstruments rows={next} />);expect(container.querySelector('.throughput-input .throughput-pulse')).toBe(led)
})

it('formats high token rates compactly and rounds unsuffixed counts',()=>{
 expect(formatRate(1792061.6)).toBe('1.79M');expect(formatRate(5422.3)).toBe('5.4k');expect(formatRate(608920.6)).toBe('608.9k');expect(formatRate(125.8)).toBe('126')
})
it('keeps mixed quota out of the chip and lists scoped readings only in details',()=>{
 const a=rows('codex',{observedAt:at-1000,stale:false,windows:[{...w,usedPercent:20}]})
 const b=rows('codex',{observedAt:at,stale:false,windows:[w]});b[0].sessionId='other'
 render(<ThroughputInstruments rows={[...a,...b]} />)
 const chip=screen.getByRole('button',{name:/^Codex throughput:/})
 expect(chip.querySelector('[role=meter]')).toBeNull();expect(chip.textContent).not.toMatch(/Quota|readings|27%|80%/)
 const p=open();expect(within(p).getByText('80% left this week')).toBeTruthy();expect(within(p).getByText('27% left this week')).toBeTruthy()
})
it('puts cached input in details and a single-scope remaining meter on the chip',()=>{
 const r=rows('codex',{observedAt:at,stale:false,windows:[w]});r[0].activity!.providerInstrument={...instrument,inputRate:1792061.6,freshInputRate:1204,currentRate:5422.3}
 render(<ThroughputInstruments rows={r} />);const chip=screen.getByRole('button',{name:/^Codex throughput:/})
 expect(chip.textContent).toContain('1.2k');expect(chip.textContent).toContain('5.4k');expect(chip.textContent).not.toContain('1.79M')
 expect(chip.querySelector('.throughput-input')!.getAttribute('title')).toBe('Input 1.2k tokens/min uncached · incl. cache 1.79M')
 expect(chip.querySelector('[role=meter]')?.getAttribute('aria-valuenow')).toBe('27')
 expect(within(open()).getByText(/incl\. cache 1\.79M/)).toBeTruthy()
})

it('hides stale, old and expired quota meters',()=>{
 const q={source:'codex-rollout-undocumented' as const,observedAt:at,stale:false,windows:[w]}
 expect(selectChipQuota({...q,stale:true},at)).toBeNull()
 expect(selectChipQuota({...q,observedAt:at-600001},at)).toBeNull()
 expect(selectChipQuota({...q,windows:[{...w,resetsAt:at/1000}]},at)).toBeNull()
 const {container}=render(<ThroughputInstruments rows={rows('codex',{...q,stale:true})} />)
 expect(container.querySelector('[role=meter]')).toBeNull()
})
it('selects the most-used unexpired window and names it in hover and aria',()=>{
 const weekly={...w,usedPercent:99},short={...w,windowMinutes:300,usedPercent:5}
 const q={source:'codex-rollout-undocumented' as const,observedAt:at,stale:false,windows:[short,weekly]}
 expect(selectChipQuota(q,at)?.usedPercent).toBe(99)
 expect(selectChipQuota({...q,windows:[short,{...weekly,resetsAt:at/1000}]},at)?.usedPercent).toBe(5)
 render(<ThroughputInstruments rows={rows('codex',q)} />)
 expect(screen.getByRole('meter',{name:/^1 percent of weekly Codex limit left, resets /}).getAttribute('aria-valuenow')).toBe('1')
 expect(screen.getByTitle(/^1% left this week · 99% used · resets /)).toBeTruthy()
})
it('uses identical Claude window and profile scope rules for statusline readings',()=>{
 const q={source:'claude-statusline',observedAt:at,stale:false,windows:[{...w,windowMinutes:300,usedPercent:5},{...w,usedPercent:99}]}
 const a=rows('claude',q),b=rows('claude',{...q,windows:[{...w,usedPercent:20}]});b[0].sessionId='other'
 const {rerender}=render(<ThroughputInstruments rows={a} />)
 expect(screen.getByRole('meter',{name:/weekly Claude limit left/}).getAttribute('aria-valuenow')).toBe('1')
 rerender(<ThroughputInstruments rows={[...a,...b]} />)
 expect(screen.queryByRole('meter')).toBeNull()
 const p=open('Claude');expect(within(p).getByText('1% left this week')).toBeTruthy();expect(within(p).getByText('80% left this week')).toBeTruthy()
})


describe('formatRate boundaries',()=>{
 it('promotes a value that rounds to 1000 to the next suffix',()=>{
  for(const [n,text] of [[999.4,'999'],[999.5,'1k'],[999.9,'1k'],[1000,'1k'],[999949,'999.9k'],[999950,'1M'],[999999,'1M'],[1e6,'1M'],[999949999,'999.9M'],[999950000,'1B'],[1e9,'1B']] as const) expect(formatRate(n),String(n)).toBe(text)
  for(const n of [999.5,999.9,999950,999999,999950000]) expect(formatRate(n)).not.toMatch(/^1000/)
 })
 it('keeps existing compact forms and never renders more than six characters',()=>{
  expect(formatRate(0)).toBe('0');expect(formatRate(9999.9)).toBe('10k');expect(formatRate(99999)).toBe('100k');expect(formatRate(12345678)).toBe('12.35M');expect(formatRate(123456789)).toBe('123.5M')
  expect(formatRate(null)).toBe('—');expect(formatRate(-1)).toBe('—');expect(formatRate(Number.NaN)).toBe('—')
  for(let e=0;e<12;e+=.001) expect(formatRate(10**e).length,String(10**e)).toBeLessThanOrEqual(6)
 })
})

it('speaks input and output per minute, and the quota as what is left in a named window',()=>{
 const r=rows('codex',{observedAt:at,stale:false,windows:[{...w,usedPercent:93}]});r[0].activity!.providerInstrument={...instrument,inputRate:1792061.6,freshInputRate:1204,currentRate:5422.3}
 render(<ThroughputInstruments rows={r} />)
 expect(screen.getByRole('button',{name:/^Codex throughput:/}).getAttribute('aria-label')).toMatch(/^Codex throughput: input 1\.2k per minute, output 5\.4k per minute; 2 active workers; fresh; 7 percent of weekly Codex limit left, resets .+$/)
})

/** The instrument main builds from one Claude reply over a 4-minute window with input_tokens 300,
 *  cache_creation_input_tokens 3,600, cache_read_input_tokens 1,790,000 and output_tokens 2,700
 *  (router.test.ts derives these same rates from the transcript record). */
const claudeThreeFields: ThroughputInstrument = {...instrument,key:'claude',provider:'claude',inputRate:1_793_900/4,freshInputRate:3_900/4,currentRate:2_700/4,activeWorkers:1}
it('renders the Claude IN number from a transcript with all three input fields (uncached in the chip, cache in details)',()=>{
 const r=rows('claude');r[0].activity!.providerInstrument=claudeThreeFields
 render(<ThroughputInstruments rows={r} />)
 const chip=screen.getByRole('button',{name:/^Claude throughput:/})
 expect(chip.querySelector('.throughput-input b')!.textContent).toBe('975')
 expect(chip.querySelector('.throughput-output b')!.textContent).toBe('675')
 expect(chip.getAttribute('aria-label')).toContain('input 975 per minute, output 675 per minute')
 expect(within(open('Claude')).getByText('· incl. cache 448.5k',{exact:false})).toBeTruthy()
})

it('shows "—" with the reason on hover and in aria when a rate is unavailable',()=>{
 const r=rows();r[0].activity!.providerInstrument={...instrument,inputRate:null,freshInputRate:null}
 const {rerender}=render(<ThroughputInstruments rows={r} />)
 let chip=screen.getByRole('button',{name:/^Codex throughput:/}),port=chip.querySelector('.throughput-input')!
 expect(port.querySelector('b')!.textContent).toBe('—');expect(port.getAttribute('title')).toBe('Input —: no Codex input sample in the last 5 min')
 expect(chip.getAttribute('aria-label')).toContain('input unavailable, no Codex input sample in the last 5 min, output 120 per minute')
 rerender(<ThroughputInstruments rows={[]} />)
 chip=screen.getByRole('button',{name:/^Codex throughput:/})
 expect(chip.querySelector('.throughput-output')!.getAttribute('title')).toBe('Output —: no Codex activity observed yet')
 const stale=rows();stale[0].activity!.providerInstrument={...instrument,freshness:'stale'}
 rerender(<ThroughputInstruments rows={stale} />)
 expect(screen.getByRole('button',{name:/^Codex throughput:/}).querySelector('.throughput-output')!.getAttribute('title')).toMatch(/^Output —: no Codex activity in the last minute · last seen /)
 for(const b of screen.getByRole('button',{name:/^Codex throughput:/}).querySelectorAll('b')) expect(b.textContent).toBe('—')
})

describe('quota as what is left',()=>{
 it.each([[93,7,'critical'],[75,25,'low'],[15,85,'ok'],[5,95,'ok']] as const)('%s%% used → "%s%% left", bar width and %s colour',(used,left,level)=>{
  expect(quotaLeft({usedPercent:used})).toBe(left);expect(quotaLevel(left)).toBe(level)
  const {container}=render(<ThroughputInstruments rows={rows('codex',{observedAt:at,stale:false,windows:[{...w,usedPercent:used}]})} />)
  const meter=container.querySelector('.throughput-quota-meter')!
  expect(meter.getAttribute('data-level')).toBe(level)
  expect(meter.querySelector('.throughput-quota-label')!.textContent).toBe(`${left}% left`)
  expect((meter.querySelector('.throughput-quota-fill') as HTMLElement).style.getPropertyValue('--quota-left')).toBe(`${left}%`)
  expect(meter.getAttribute('title')).toMatch(new RegExp(`^${left}% left this week · ${used}% used · resets `))
  const p=open();const row=within(p).getByText(`${left}% left this week`).closest('.throughput-quota-window')!
  expect(row.getAttribute('data-level')).toBe(level)
  expect((row.querySelector('.throughput-quota-fill') as HTMLElement).style.getPropertyValue('--quota-left')).toBe(`${left}%`)
 })
 it('thresholds sit at 30% and 10% left',()=>{
  expect([30,29,10,9,0].map(quotaLevel)).toEqual(['ok','low','low','critical','critical'])
 })
 it('names every window in details, 5-hour included',()=>{
  render(<ThroughputInstruments rows={rows('codex',{observedAt:at,stale:false,windows:[{...w,windowMinutes:300,usedPercent:40},w]})} />)
  const p=open();expect(within(p).getByText('60% left this 5-hour window')).toBeTruthy();expect(within(p).getByText('27% left this week')).toBeTruthy()
 })
})

describe('Claude plan usage discoverability',()=>{
 const status=(enabled:boolean)=>vi.fn(async()=>({enabled,install:enabled?'installed':'not-installed',chained:false}))
 it('offers "Enable usage" when the opt-in is off, and it asks Accounts to open the toggle',async()=>{
  Object.assign(window.workspace,{claudePlanUsageStatus:status(false)})
  const opened=vi.fn();window.addEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT,opened)
  render(<ThroughputInstruments rows={rows('claude')} />)
  const enable=await screen.findByRole('button',{name:'Enable usage'})
  expect(screen.getByRole('button',{name:/^Claude throughput:/}).contains(enable)).toBe(false)
  expect(screen.getByRole('button',{name:/^Claude throughput:/}).getAttribute('aria-label')).toMatch(/plan usage is off$/)
  fireEvent.click(enable);expect(opened).toHaveBeenCalledTimes(1);expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({focus:'plan-usage'})
  window.removeEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT,opened)
  expect(screen.getAllByRole('button',{name:'Enable usage'})).toHaveLength(1)
  act(()=>{window.dispatchEvent(new CustomEvent(CLAUDE_PLAN_USAGE_CHANGED,{detail:{enabled:true}}))})
  expect(screen.queryByRole('button',{name:'Enable usage'})).toBeNull()
  expect(screen.getByTitle('Plan usage: waiting for next Claude reply')).toBeTruthy()
 })
 it('a build without Accounts offers no "Enable usage" that would lead nowhere (r2 N3; the accounts flag since 302)',async()=>{
  flags.accounts=false
  try {
    Object.assign(window.workspace,{claudePlanUsageStatus:status(false)})
    render(<ThroughputInstruments rows={rows('claude')} />)
    await screen.findByRole('button',{name:/^Claude throughput:/})
    expect(screen.queryByRole('button',{name:'Enable usage'})).toBeNull()
    expect(screen.queryByText(/Enable usage/)).toBeNull()
  } finally { flags.accounts=true }
 })
 it('the public build (founderTools off, accounts on) offers "Enable usage" and it opens Accounts (302)',async()=>{
  flags.founderTools=false
  try {
    Object.assign(window.workspace,{claudePlanUsageStatus:status(false)})
    const opened=vi.fn();window.addEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT,opened)
    render(<ThroughputInstruments rows={rows('claude')} />)
    fireEvent.click(await screen.findByRole('button',{name:'Enable usage'}))
    window.removeEventListener(OPEN_ACCOUNTS_SETTINGS_EVENT,opened)
    expect(opened).toHaveBeenCalledTimes(1)
  } finally { flags.founderTools=true }
 })
 it('says "waiting for next Claude reply" when on without a reading, and shows the meter once a reading arrives',async()=>{
  Object.assign(window.workspace,{claudePlanUsageStatus:status(true)})
  const {rerender}=render(<ThroughputInstruments rows={rows('claude')} />)
  expect((await screen.findByTitle('Plan usage: waiting for next Claude reply')).textContent).toContain('waiting for next reply')
  expect(screen.getByRole('button',{name:/^Claude throughput:/}).getAttribute('aria-label')).toMatch(/plan usage waiting for next Claude reply$/)
  expect(screen.queryByRole('button',{name:'Enable usage'})).toBeNull()
  expect(within(open('Claude')).getByText('Claude plan usage: waiting for next Claude reply.')).toBeTruthy()
  rerender(<ThroughputInstruments rows={rows('claude',{observedAt:at,stale:false,windows:[w]})} />)
  await waitFor(()=>expect(screen.queryByTitle('Plan usage: waiting for next Claude reply')).toBeNull())
  expect(screen.getAllByRole('meter',{name:/weekly Claude limit left/}).length).toBeGreaterThan(0)
 })
 it('never offers Claude plan usage on the Codex chip or when the status cannot be read',async()=>{
  Object.assign(window.workspace,{claudePlanUsageStatus:vi.fn(async()=>{throw new Error('ipc')})})
  render(<ThroughputInstruments rows={rows('codex')} />)
  await act(async()=>{await Promise.resolve()})
  expect(screen.queryByRole('button',{name:'Enable usage'})).toBeNull();expect(screen.queryByText(/waiting for/)).toBeNull()
 })
})

/** happy-dom has no layout, so the chip is measured in headless Chromium, in a child process
 *  (Playwright does not run inside the happy-dom environment). */
const chromiumPath = (() => {
 if (process.env.THROUGHPUT_CHROMIUM_PATH) return process.env.THROUGHPUT_CHROMIUM_PATH
 for (const root of [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
  if (!root || !existsSync(root)) continue
  for (const dir of readdirSync(root).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse()) {
   for (const platform of readdirSync(join(root, dir)).filter(d => d.startsWith('chrome-headless-shell'))) {
    const binary = join(root, dir, platform, 'chrome-headless-shell')
    if (existsSync(binary)) return binary
   }
  }
 }
 return null
})()
const WIDTHS = [500, 640, 760, 761, 799, 1280]
describe.skipIf(!chromiumPath)('chip width with worst-case values (Chromium)', () => {
 it('fits every value inside the chip at every status bar width, in light and dark', async () => {
  const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
  const footerClass = 'throughput-statusbar flex items-center gap-3 px-3 text-[13px] leading-none border-t overflow-hidden'
  const theme = (await postcss([tailwind({ content: [{ raw: `<footer class="${footerClass}">` }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
  const own = readFileSync('src/renderer/components/shared/ThroughputInstruments.css', 'utf8')
  // The Claude slot is rendered in each of its quota states: a reading, "Enable usage", and waiting.
  const pages = [180.4e3, 999.9e3, 999.9e6, 999.9e9, 999].flatMap(value => ([[0, 'reading'], [100, 'reading'], [5, 'off'], [5, 'waiting']] as const).map(([used, plan]) => [value, used, plan] as const)).flatMap(([value, used, plan]) => {
   const worst = (provider: 'claude' | 'codex') => {
    const r = rows(provider, provider === 'claude' && plan !== 'reading' ? null : { observedAt: Date.now(), stale: false, windows: [{ ...w, usedPercent: used }] })
    r[0].sessionId = provider; r[0].activity!.providerInstrument = { ...instrument, key: provider, provider, currentRate: value, inputRate: value * 500, freshInputRate: value, activeWorkers: 999 }
    return r
   }
   const body = renderToStaticMarkup(<footer className={footerClass} style={{ height: 44 }}><span style={{ flex: 1 }} /><ThroughputInstruments rows={[...worst('claude'), ...worst('codex')]} claudePlanUsage={plan === 'off' ? false : plan === 'waiting' ? true : null} /></footer>)
   return (['dark', 'light'] as const).map(mode => ({ label: `${formatRate(value)} ${used}%-used ${plan} ${mode}`, html: `<!doctype html><html data-theme="${mode}"><head><style>${theme}</style><style>${own}</style></head><body>${body}</body></html>` }))
  })
  const script = `import { chromium } from '@playwright/test'
   // Decode stdin as ONE utf8 stream: \`input += chunk\` decoded each Buffer on its own, so a
   // multi-byte glyph split across a chunk boundary became two U+FFFD (it moved with the CSS size).
   process.stdin.setEncoding('utf8')
   let input = ''; for await (const chunk of process.stdin) input += chunk
   const { pages, widths, executablePath } = JSON.parse(input), results = []
   const browser = await chromium.launch({ executablePath })
   try {
    const page = await browser.newPage()
    for (const { label, html } of pages) {
     await page.setContent(html)
     for (const width of widths) {
      await page.setViewportSize({ width, height: 120 })
      results.push({ label, width, ...(await page.evaluate(() => {
       const group = document.querySelector('.throughput-instruments')
       const chips = [...document.querySelectorAll('.throughput-chip-slot')].map(slot => {
        const chip = slot.querySelector('.throughput-chip')
        const box = chip.getBoundingClientRect(), style = getComputedStyle(chip)
        const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
        const right = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
        const leaves = []
        const walk = node => {
         if (node.nodeType === 3 && node.textContent.trim()) { const range = document.createRange(); range.selectNodeContents(node); leaves.push({ text: node.textContent, rect: range.getBoundingClientRect() }) }
         else if (node.nodeType === 1 && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden') { if (node.tagName === 'I' || node.tagName === 'METER') leaves.push({ text: node.tagName, rect: node.getBoundingClientRect() }); else node.childNodes.forEach(walk) }
        }
        walk(chip); const extra = slot.querySelector('.throughput-enable-usage'); if (extra) walk(extra)
        const overlaps = [], outside = leaves.filter(l => l.rect.left < left - .01 || l.rect.right > right + .01).map(l => l.text)
        const middle = box.top + box.height / 2
        for (const row of [leaves.filter(l => l.rect.top + l.rect.height / 2 < middle), leaves.filter(l => l.rect.top + l.rect.height / 2 >= middle)]) {
         row.sort((a, b) => a.rect.left - b.rect.left).forEach((l, i) => { if (i && l.rect.left < row[i - 1].rect.right) overlaps.push(row[i - 1].text + '|' + l.text) })
        }
        return { width: box.width, scrollWidth: chip.scrollWidth, clientWidth: chip.clientWidth, outside, overlaps, text: chip.textContent, outputColor: getComputedStyle(chip.querySelector('.throughput-output b')).color, inputText: chip.querySelector('.throughput-input b').textContent, quotaText: slot.querySelector('.throughput-quota-label, .throughput-plan-waiting, .throughput-enable-usage')?.textContent ?? null, quotaVisible: [...slot.querySelectorAll('.throughput-quota-label, .throughput-plan-waiting > span, .throughput-enable-usage')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.textContent).join('') }
       })
       return { chips, groupOverflow: group.scrollWidth - group.clientWidth }
      })) })
     }
    }
   } finally { await browser.close() }
   console.log(JSON.stringify(results))`
  const results = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ pages, widths: WIDTHS, executablePath: chromiumPath }), encoding: 'utf8', timeout: 150_000, env: hermeticEnv(process.env) })) as Array<{ label: string; width: number; groupOverflow: number; chips: Array<{ width: number; scrollWidth: number; clientWidth: number; outside: string[]; overlaps: string[]; text: string; outputColor: string; inputText: string; quotaVisible: string }> }>
  expect(results).toHaveLength(pages.length * WIDTHS.length)
  for (const { label, width, groupOverflow, chips } of results) {
   const where = `${label} @ ${width}px`
   expect(chips, where).toHaveLength(2)
   expect(groupOverflow, where).toBeLessThanOrEqual(0)
   for (const [index, chip] of chips.entries()) {
    const [rate, used, plan] = label.split(' ')
    expect(chip.inputText, where).toBe(rate)
    if (index === 1 || plan === 'reading') expect(chip.quotaVisible, where).toBe(`${100 - parseInt(used)}% left`)
    else expect(chip.quotaVisible, where).toBe(plan === 'off' ? 'Enable usage' : width <= 800 ? 'waiting for reply' : 'waiting for next reply')
    expect(chip.width, where).toBe(width <= 800 ? 146 : 186)
    expect(chip.scrollWidth, where).toBeLessThanOrEqual(chip.clientWidth)
    expect(chip.outside, `${where}: ${chip.text}`).toEqual([])
    expect(chip.overlaps, `${where}: ${chip.text}`).toEqual([])
    expect(chip.text, where).toContain(label.split(' ')[0])
    expect(chip.outputColor, where).toBe(label.endsWith('light') ? 'rgb(128, 81, 0)' : 'rgb(252, 211, 77)')
   }
  }
 }, 180_000)
})
