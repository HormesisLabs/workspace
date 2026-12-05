// Verifier B's second fixture (tmp/next191/verify/b196/approve-additional-probe.ts.txt), kept verbatim
// as a regression test: it FAILED 4/4 on r2 (VERDICT-196-approve.md) and must pass from r3 on.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PermissionApprovals, type ApprovalDeps } from './permission-approvals'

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

it.each([["Bash", {"command": "bash -lc 'rm customer-export.csv'"}], ["Bash", {"command": "git restore src/customer.ts"}], ["Bash", {"command": "curl --json '{\"status\":\"ok\"}' https://example.test/events"}], ["Bash", {"command": "cat > report.txt <<EOF\n$(rm customer-export.csv)\nEOF"}]])('VERIFY additional founder-only action cannot be allowed by lead: %s %j', async (tool,input) => {
  const {a}=harness()
  const r=await a.request({paneId:'worker',tool,input})
  if (!r.ok) throw Error(r.skip)
  const decision=await a.leadDecide(r.ep.id,'lead','allow','routine task')
  expect({stage:r.ep.stage,allowed:decision.ok}).toEqual({stage:'founder',allowed:false})
})
