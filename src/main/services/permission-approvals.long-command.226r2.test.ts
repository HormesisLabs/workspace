// 226-r2 · Verifier G F1, the lead's half: the episode cut every action to 4000 characters, silently. The founder's card
// read it (now whole: approval-card-host.226.test.ts H6/H7) and so did the lead's inbox line — a lead could allow a
// command whose tail it was never shown. The lead harness is Verifier B's (permission-approvals.verifier-b.test.ts).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { leadLine, PermissionApprovals, type ApprovalDeps } from './permission-approvals'

// Hermetic: the lead's allowance comes from the checked-in allow-rule fixture, never the machine's own
// ~/.claude/settings.json (on an empty HOME these tests saw no rules and every command went to the human).
vi.mock('./approval-allowlist', async (orig) => {
  const real = await orig<typeof import('./approval-allowlist')>()
  const { FOUNDER_ALLOW_FIXTURE } = await import('./approval-allowlist.fixture')
  return { ...real, readFounderAllowRules: () => real.parseAllowRules(FOUNDER_ALLOW_FIXTURE) }
})

const PREFS = { enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }
function harness() {
  const woken: string[] = []
  const deps: ApprovalDeps = {
    now: () => Date.now(), prefs: () => PREFS,
    pane: id => ({ sessionId: id, leafId: id, tabId: 't', name: 'Worker', paneTitle: 'Worker', projectId: null, projectName: null, kind: 'claude' }),
    relationship: () => null, owner: async () => ({ paneId: 'lead', sessionId: 'lead', name: 'Lead' }), blocked: () => false,
    wakeLead: (_ep, text) => { woken.push(text); return true }, postCard: async () => 'card', withdrawCard: () => {},
    record: () => {}, clearRecord: () => {}, fallbackNotice: vi.fn(),
    readTranscript: () => [], log: () => {},
  }
  return { a: new PermissionApprovals(deps), woken }
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

// Lead-allowable on its face (the same `npm test` Verifier B's control allows), and long.
const LONG = `npm test -- ${'--grep=a '.repeat(600)}--grep=TAIL`

it('L1 · the episode keeps the whole command; the lead\'s line says plainly when it shows only the start', async () => {
  const { a, woken } = harness()
  const r = await a.request({ paneId: 'worker', tool: 'Bash', input: { command: LONG } })
  if (!r.ok) throw Error(r.skip)
  expect(r.ep.stage).toBe('lead')
  expect(r.ep.action).toBe(LONG)
  const line = leadLine(r.ep, PREFS)
  expect(woken).toEqual([line])
  expect(line).not.toContain('TAIL')
  expect(line).toMatch(new RegExp(`first 4,000 of ${LONG.length.toLocaleString('en-US')} characters`))
})

it('L2 · a lead cannot allow a command it was not shown whole; deny and hand-up still work', async () => {
  const { a } = harness()
  const r = await a.request({ paneId: 'worker', tool: 'Bash', input: { command: LONG } })
  if (!r.ok) throw Error(r.skip)
  const allow = await a.leadDecide(r.ep.id, 'lead', 'allow', 'routine task')
  expect(allow.ok).toBe(false)
  if (!allow.ok) expect(allow.error).toMatch(/whole command/)
  expect(await a.leadDecide(r.ep.id, 'lead', 'to-human', 'too long to read here')).toMatchObject({ ok: true, stage: 'founder' })
})

it('L3 · control: the same command short enough for the line is allowed as before', async () => {
  const { a } = harness()
  const r = await a.request({ paneId: 'worker', tool: 'Bash', input: { command: 'npm test -- --grep=TAIL' } })
  if (!r.ok) throw Error(r.skip)
  expect(leadLine(r.ep, PREFS)).toContain('npm test -- --grep=TAIL')
  expect(await a.leadDecide(r.ep.id, 'lead', 'allow', 'routine task')).toMatchObject({ ok: true })
})
