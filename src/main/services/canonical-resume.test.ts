import { describe, it, expect } from 'vitest'
import { canonicalCandidate, requestedResume, simpleResumeIntent, ProviderRootWriters, type ResumeCandidate } from './canonical-resume'
const root = '01a0cc64-943b-7d70-ab40-b2622a457f14'
const c = (paneId: string, extra = {}): ResumeCandidate => ({ paneId, tabId: `t-${paneId}`, sessionId: `s-${paneId}`, explicitIdentity: false, claimedRole: false, occupied: false, ...extra })
describe('canonical provider identity', () => {
  it('selects archived explicit identity or claimed role, never an automatic duplicate', () => {
    expect(canonicalCandidate([c('copy'), c('ravi', { explicitIdentity: true })])?.paneId).toBe('ravi')
    expect(canonicalCandidate([c('copy'), c('ravi', { claimedRole: true })])?.paneId).toBe('ravi')
  })
  it('holds ambiguity and conflicting identity/claim instead of inventing a winner', () => {
    expect(() => canonicalCandidate([c('a'), c('b')])).toThrow(/Ambiguous/)
    expect(() => canonicalCandidate([c('a', { explicitIdentity: true }), c('b', { claimedRole: true })])).toThrow(/Ambiguous/)
  })
  it('holds a dormant canonical record when another writer is live or deferred', () => {
    expect(() => canonicalCandidate([c('copy', { occupied: true }), c('ravi', { explicitIdentity: true })])).toThrow(/Another pane/)
  })
  it('recognizes only exact simple compatibility commands or explicit structured UUIDs', () => {
    expect(simpleResumeIntent(`codex resume ${root}`)).toEqual({ provider: 'codex', root })
    expect(requestedResume('claude', root)).toEqual({ provider: 'claude', root })
    expect(() => requestedResume('codex', root, 'echo hi')).toThrow(/custom autoCommand/)
    expect(() => requestedResume('shell', undefined, `codex resume ${root}`)).toThrow(/provider/)
    expect(() => requestedResume('codex', 'not a uuid')).toThrow(/UUID/)
  })
  it.each([`cd /tmp; codex resume ${root}`, `codex fork ${root}`, `claude --resume ${root} --fork-session`, `codex resume --last`, `echo 'codex resume ${root}'`])('does not interpret or collapse opaque/fork command %s', command => {
    expect(simpleResumeIntent(command)).toBeNull()
  })
  it('reserves roots through pending spawn and only explicit release, with distinct provider/root independence', () => {
    const writers = new ProviderRootWriters(), intent = { provider: 'codex' as const, root }
    writers.claim(intent, 'one'); writers.claim(intent, 'one')
    expect(() => writers.claim(intent, 'two')).toThrow(/writer reservation/)
    writers.claim({ provider: 'claude', root }, 'other-provider')
    writers.claim({ provider: 'codex', root: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, 'fork')
    writers.release('one'); expect(() => writers.claim(intent, 'two')).not.toThrow()
  })
})

it('rejects a structured UUID with trailing newline rather than treating it as a different root', () => {
  expect(() => requestedResume('codex', root + '\n')).toThrow(/UUID/)
})
