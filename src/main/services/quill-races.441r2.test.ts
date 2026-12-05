import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackTempDir } from '../test-support/temp-dirs'
import { PermissionApprovals, type ApprovalDeps, type ApprovalEpisode, type ApprovalPane } from './permission-approvals'
import { AgentAllowRules } from './agent-allow-rules-store'
import { ALLOW_FOR_AGENT_LABEL, autoAllowDecision, ruleRefusal } from '../../shared/agent-allow-rules'

/**
 * 441 r2 · "Allow for this agent" (founder's pick, card d26222ec), over the real rule store on disk and the real
 * PermissionApprovals with fake deps. The card's second button stores a rule for the PANE; a later matching hook from
 * that pane's own Claude is allowed at once with the rule for Claude's session (MEASURE.md (a)) and leaves a receipt;
 * it survives a resume (MEASURE.md (b): Claude's own session grants do not); a nested Claude, a founder-class call, a
 * lead and a Codex pane never get it; Remove restores asking. The 437 identity read itself: pty-manager-own-claude.441r2.
 */
const LEAF = 'leaf-mila'
const pane = (sessionId = 'pty-1', kind = 'claude'): ApprovalPane => ({ sessionId, leafId: LEAF, tabId: 't', name: 'Mila E.', paneTitle: 'Testing 2', projectId: 'hw', projectName: 'HW', kind })
const NPM = { command: 'npm test' }
const SUGGEST = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }]
const OWN = { sessionId: 'S-own', claudePid: 6000 }

function harness(opts: { rel?: string; file?: string; panes?: ApprovalPane[]; own?: (caller: { sessionId?: string; claudePid?: number }) => boolean | Promise<boolean>; paneExists?: (id: string) => boolean } = {}) {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-441r2-rules-')))
  const file = opts.file ?? join(dir, 'agent-allow-rules.json')
  let n = 0
  const store = new AgentAllowRules({ file, now: () => Date.now(), id: () => `rule-${++n}`, secretDir: '/ud/secrets', paneExists: opts.paneExists })
  const panes = opts.panes ?? [pane()]
  const calls = { cards: [] as { id: string; offer: boolean }[], used: [] as string[], own: 0 }
  const deps: ApprovalDeps = {
    now: () => Date.now(), prefs: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
    pane: (s) => panes.find((p) => p.sessionId === s) ?? null, relationship: () => opts.rel ?? null, owner: async () => null, blocked: () => false,
    wakeLead: () => true, postCard: async (ep) => { calls.cards.push({ id: ep.id, offer: !!ep.offerRule }); return `card-${calls.cards.length}` },
    withdrawCard: () => {}, record: () => {}, clearRecord: () => {}, fallbackNotice: () => {}, readTranscript: () => [], log: () => {},
    leadPolicy: () => ({ rules: [], roots: [], cwd: '/w' }),
    standingAllow: (p, tool, input) => { const r = store.match(p.leafId, tool, input); return r ? { ruleId: r.id, decision: autoAllowDecision(r) } : null },
    ownHook: async (_p, caller) => { calls.own++; return (opts.own ?? ((c) => c.sessionId === OWN.sessionId && c.claudePid === OWN.claudePid))(caller) },
    standingUsed: (ruleId, ep) => { calls.used.push(ruleId); store.used(ruleId, ep.action) },
    canOfferRule: (ep) => !ruleRefusal(ep.tool, ep.input, { secretDir: '/ud/secrets' }),
    addRule: (ep) => { const r = store.add(ep.pane.leafId, ep.tool, ep.input, ep.suggestions); return r.ok ? autoAllowDecision(r.rule) : null },
  }
  const a = new PermissionApprovals(deps)
  const hook = (input: unknown, extra: Record<string, unknown> = {}, tool = 'Bash') =>
    a.request({ paneId: panes[0].sessionId, tool, input, cwd: '/w', ...OWN, suggestions: SUGGEST, ...extra })
  return { a, store, file, calls, hook }
}
type H = ReturnType<typeof harness>

/** The founder picks "Allow for this agent" on the card of `ep` (the viewer, human IPC). */
async function pickForAgent(h: H, ep: ApprovalEpisode, source = 'viewer') {
  const w = h.a.wait(ep.id, 5_000)
  h.a.cardDecided(ep.cardId!, 'picked', undefined, { pick: ALLOW_FOR_AGENT_LABEL, source })
  return w.result
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })


describe('Reviewer r2 authorization at completion',()=>{
 it('Remove during the live identity read prevents the pending auto-allow',async()=>{
  let release!: (b:boolean)=>void;const h=harness({own:()=>new Promise<boolean>(r=>{release=r})})
  const made=h.store.add(LEAF,'Bash',NPM,SUGGEST);if(!made.ok)throw new Error(made.why)
  const pending=h.hook(NPM);expect(h.calls.own).toBe(1)
  expect(h.store.remove(made.rule.id)).toBe(true);release(true)
  const result=await pending;expect(result.ok,'removed rule must not authorize after awaited identity read').toBe(true)
  expect(h.calls.used).toEqual([])
 })
 it('pane deletion during the live read prevents the pending auto-allow',async()=>{
  let exists=true;let release!:(b:boolean)=>void
  const h=harness({paneExists:()=>exists,own:()=>new Promise<boolean>(r=>{release=r})})
  h.store.add(LEAF,'Bash',NPM,SUGGEST);const pending=h.hook(NPM)
  exists=false;expect(h.store.list(LEAF)).toEqual([]);release(true)
  expect((await pending).ok,'deleted pane rule must not authorize').toBe(true)
 })
 it('a broad npm rule still refuses a founder-class command and shell chaining',async()=>{
  const h=harness();const m=h.store.add(LEAF,'Bash',NPM,[{type:'addRules',behavior:'allow',rules:[{toolName:'Bash',ruleContent:'npm *'}]}]);expect(m.ok).toBe(true)
  expect(h.store.match(LEAF,'Bash',{command:'npm publish'})).toBeNull()
  expect(h.store.match(LEAF,'Bash',{command:'npm test; rm -rf x'})).toBeNull()
  expect(h.store.match(LEAF,'Bash',{command:'npm test -- --run'})).not.toBeNull()
 })
})

it('an auto-allow must not swallow a subsequent different prompt on a human pane',async()=>{
 const h=harness({rel:'user'});h.store.add(LEAF,'Bash',NPM,SUGGEST)
 expect(await h.hook(NPM)).toMatchObject({skip:'allowed-for-agent'})
 expect(await h.hook({command:'git push origin main'})).toMatchObject({skip:'human-pane'})
 expect(await h.a.absorbNotice('pty-1',()=>{}),'new founder-class prompt must be delivered, not treated as old auto-allow echo').toBe(false)
})

it('a new AskUserQuestion after auto-allow is delivered rather than swallowed as an echo',async()=>{
 const h=harness();const first=await h.hook(NPM);if(!first.ok)throw new Error('no card')
 await pickForAgent(h,first.ep)
 expect(await h.hook(NPM)).toMatchObject({skip:'allowed-for-agent'})
 const question=await h.hook({questions:[{question:'Which target?',options:[{label:'A'},{label:'B'}]}]}, {}, 'AskUserQuestion')
 expect(question).toMatchObject({skip:'question'})
 const deliver=vi.fn();expect(await h.a.absorbNotice('pty-1',deliver)).toBe(true)
 expect(deliver,'the distinct question must reach Needs-you').toHaveBeenCalledTimes(1)
})
