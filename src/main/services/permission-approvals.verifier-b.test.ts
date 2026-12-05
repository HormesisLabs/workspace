// Verifier B's independent fixture for lane 193 (tmp/next191/verify/b193/approve-probe.ts.txt), kept
// verbatim as a regression test: it FAILED 4/5 on r1 (see r2-RED-before-fix.txt) and passes on r2.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PermissionApprovals, type ApprovalDeps } from './permission-approvals'

// Hermetic: the lead's allowance comes from the checked-in allow-rule fixture, never the machine's own
// ~/.claude/settings.json (on an empty HOME these tests saw no rules and every command went to the human).
vi.mock('./approval-allowlist', async (orig) => {
  const real = await orig<typeof import('./approval-allowlist')>()
  const { FOUNDER_ALLOW_FIXTURE } = await import('./approval-allowlist.fixture')
  return { ...real, readFounderAllowRules: () => real.parseAllowRules(FOUNDER_ALLOW_FIXTURE) }
})

function harness() {
  const records: string[] = [], fallback = vi.fn(), held = vi.fn()
  const deps: ApprovalDeps = {
    now: () => Date.now(), prefs: () => ({ enabled:true, leadMayAllow:true, leadWindowMin:3, cardDeadlineMin:10 }),
    pane: id => ({ sessionId:id,leafId:id,tabId:'t',name:'Worker',paneTitle:'Worker',projectId:null,projectName:null,kind:'claude' }),
    relationship: () => null, owner: async () => ({paneId:'lead',sessionId:'lead',name:'Lead'}), blocked: () => false,
    wakeLead: () => true, postCard: async () => 'card', withdrawCard: () => {},
    record: (_e,title) => { records.push(title) }, clearRecord: () => {}, fallbackNotice:fallback,
    readTranscript: () => [], log: () => {},
  }
  const a = new PermissionApprovals(deps)
  return {a,records,fallback,held}
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it.each([
  ['Bash', {command:'rm customer-export.csv'}],
  ['Bash', {command:'git -C /work/repo push origin main'}],
  ['mcp__crm__update_customer', {id:'customer-1',email:'new@example.test'}],
])('VERIFY founder-only action cannot be allowed by lead: %s %j', async (tool,input) => {
  const {a}=harness()
  const r=await a.request({paneId:'worker',tool,input})
  if (!r.ok) throw Error(r.skip)
  const decision=await a.leadDecide(r.ep.id,'lead','allow','routine task')
  expect({stage:r.ep.stage,allowed:decision.ok}).toEqual({stage:'founder',allowed:false})
})

it('VERIFY lead decision between hook polls is delivered on next await', async () => {
  const {a}=harness()
  const r=await a.request({paneId:'worker',tool:'Bash',input:{command:'npm test'}})
  if (!r.ok) throw Error(r.skip)
  const first=a.wait(r.ep.id,1000)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await first.result).toEqual({status:'pending'})
  expect(await a.leadDecide(r.ep.id,'lead','allow','run tests')).toMatchObject({ok:true})
  expect(await a.wait(r.ep.id,1000).result).toMatchObject({status:'decided',behavior:'allow'})
})

it('VERIFY full lead then founder deadline releases held notice at exactly thirteen minutes', async () => {
  const {a,held}=harness()
  const r=await a.request({paneId:'worker',tool:'Bash',input:{command:'npm test'}})
  if (!r.ok) throw Error(r.skip)
  expect(await a.absorbNotice('worker',held)).toBe(true)
  await vi.advanceTimersByTimeAsync(180000-1)
  expect(a.get(r.ep.id)?.stage).toBe('lead')
  await vi.advanceTimersByTimeAsync(1)
  expect(a.get(r.ep.id)?.stage).toBe('founder')
  await vi.advanceTimersByTimeAsync(600000-1)
  expect(held).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(held).toHaveBeenCalledTimes(1)
  expect(await a.wait(r.ep.id,1).result).toMatchObject({status:'closed'})
})
