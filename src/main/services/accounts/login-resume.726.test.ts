import { describe, expect, it } from 'vitest'
import { extractClaudeLastMessage } from '../agent-last-message'
import { KEYCHAIN_CACHE_MS, MAX_RESUME_ATTEMPTS, loginResumeText, parseResumeRecords, planLoginResumes, queuedRecord, serializeResumeRecords, type ResumeInput, type ResumePane, type ResumeRecord } from './login-resume'

/** 726: the pure rules. Transcript records shaped as the founder's 30 Nov ones (text, type, flags; no other content). */
const T = Date.parse('2026-11-30T08:05:00Z')
const MIN = 60_000
const iso = (ms: number) => new Date(ms).toISOString()
const apiError = (at: number) => ({ type: 'assistant', isApiErrorMessage: true, error: 'authentication_failed', timestamp: iso(at), message: { model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'Login reached its time limit · Please run /login' }] } })
const reply = (at: number) => ({ type: 'assistant', timestamp: iso(at), message: { id: `m${at}`, model: 'claude-opus-5-5', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } })
const prompt = (at: number) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'go on' } })
const loginOk = (at: number) => [
  { type: 'user', timestamp: iso(at), message: { role: 'user', content: '<command-name>/login</command-name>\n            <command-message>login</command-message>\n            <command-args></command-args>' } },
  { type: 'user', timestamp: iso(at), message: { role: 'user', content: '<local-command-stdout>Login successful</local-command-stdout>' } },
]

describe('726: the transcript reader keeps the pane\'s own sign-in error and its newest reply', () => {
  it('the pane /login ran in: "Login successful" answers the folder, not its own task', () => {
    const r = extractClaudeLastMessage([], [prompt(T - 2 * MIN), reply(T - MIN), prompt(T - 1000), apiError(T), ...loginOk(T + 5 * MIN)])
    expect(r.loginStop).toBeUndefined() // 685: a proof follows it, so the FOLDER works
    expect(r.loginOkAt).toBe(T + 5 * MIN)
    expect(r.loginError).toEqual({ reason: 'time-limit', at: T }) // 726: yet this pane's turn ended on it
    expect(r.replyAt).toBe(T - MIN) // and it has not replied since
  })

  it('review r1: a human interrupt after the error is read (the host leaves that pane stopped)', () => {
    const interrupt = { type: 'user', timestamp: iso(T + MIN), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }
    const r = extractClaudeLastMessage([], [prompt(T - 1000), apiError(T), interrupt])
    expect(r.loginStop?.at).toBe(T) // still the folder's stop (an interrupt proves nothing about the sign-in)
    expect(r.interruptAt).toBe(T + MIN)
  })

  it('a pane that carried on: its reply after the error is newer', () => {
    const r = extractClaudeLastMessage([], [prompt(T - 1000), apiError(T), prompt(T + MIN), reply(T + 2 * MIN)])
    expect(r.loginError?.at).toBe(T)
    expect(r.replyAt).toBe(T + 2 * MIN)
    expect(r.loginStop).toBeUndefined()
  })
})

const P = (over: Partial<ResumePane> = {}): ResumePane => ({ paneId: 'priya', sessionId: 's-priya', profileId: 'def', stopAt: T, waiting: 0, working: false, asleep: false, ...over })
const input = (panes: ResumePane[], over: Partial<ResumeInput> = {}): ResumeInput => ({ now: T + 6 * MIN, panes, expired: () => false, okAt: () => T + 5 * MIN, records: new Map(), ...over })
const why = (r: ReturnType<typeof planLoginResumes>) => Object.fromEntries(r.skipped.map((s) => [s.paneId, s.why]))

describe('726: which stopped panes carry on (planLoginResumes)', () => {
  it('a mid-turn stop gets a resume; one with messages waiting gets its queue retried instead', () => {
    const r = planLoginResumes(input([P(), P({ paneId: 'q', sessionId: 's-q', waiting: 2 })]))
    expect(r.steps.map((s) => [s.paneId, s.via])).toEqual([['priya', 'resume'], ['q', 'waiting']])
  })

  it('never while the folder is still expired, or before a proof newer than the pane\'s own stop', () => {
    expect(why(planLoginResumes(input([P()], { expired: () => true })))).toEqual({ priya: 'expired' })
    expect(why(planLoginResumes(input([P({ stopAt: T + 5 * MIN + 1 })])))).toEqual({ priya: 'no-newer-proof' })
    expect(why(planLoginResumes(input([P()], { okAt: () => undefined })))).toEqual({ priya: 'no-newer-proof' })
  })

  it('never a working pane; an asleep one waits until it is awake', () => {
    expect(why(planLoginResumes(input([P({ working: true }), P({ paneId: 'z', asleep: true })])))).toEqual({ priya: 'working', z: 'asleep' })
  })

  it('once per stop: a resume handed to the agent after the stop answered it, whichever reading of the stop is seen', () => {
    const records = new Map<string, ResumeRecord>([['priya', { stopAt: T - 400, at: T + 6 * MIN, delivered: true, attempts: 1 }]])
    expect(why(planLoginResumes(input([P()], { records, now: T + 9 * MIN })))).toEqual({ priya: 'done' })
  })

  it('review r1: one on its way is not queued twice; one that never reached the agent is tried again, at most 3 times a stop', () => {
    expect(why(planLoginResumes(input([P()], { pending: new Set(['priya']) })))).toEqual({ priya: 'pending' })
    const lost = new Map<string, ResumeRecord>([['priya', { stopAt: T, at: T + 6 * MIN, delivered: false, attempts: 1 }]])
    expect(planLoginResumes(input([P()], { records: lost, now: T + 9 * MIN })).steps).toHaveLength(1)
    const tried = new Map<string, ResumeRecord>([['priya', { stopAt: T, at: T + 6 * MIN, delivered: false, attempts: MAX_RESUME_ATTEMPTS }]])
    expect(why(planLoginResumes(input([P()], { records: tried, now: T + 9 * MIN })))).toEqual({ priya: 'gave-up' })
    // A new stop after those tries starts again.
    expect(planLoginResumes(input([P({ stopAt: T + 7 * MIN })], { records: tried, now: T + 9 * MIN, okAt: () => T + 8 * MIN })).steps).toHaveLength(1)
    expect(queuedRecord(lost.get('priya'), T, T + 9 * MIN)).toEqual({ stopAt: T, at: T + 9 * MIN, delivered: false, attempts: 2 })
    expect(queuedRecord(tried.get('priya'), T + 7 * MIN, T + 9 * MIN)).toEqual({ stopAt: T + 7 * MIN, at: T + 9 * MIN, delivered: false, attempts: 1 })
  })

  it('a resume that did not take (stopped again with no reply since) is not repeated; one that did, is, at the next stop', () => {
    const records = new Map<string, ResumeRecord>([['priya', { stopAt: T, at: T + 6 * MIN, delivered: true, attempts: 1 }]])
    const later = { now: T + 70 * MIN, okAt: () => T + 65 * MIN, records }
    expect(why(planLoginResumes(input([P({ stopAt: T + 6 * MIN + 2000 })], later)))).toEqual({ priya: 'did-not-take' })
    expect(why(planLoginResumes(input([P({ stopAt: T + 6 * MIN + 2000, replyAt: T + 5 * MIN })], later)))).toEqual({ priya: 'did-not-take' })
    expect(planLoginResumes(input([P({ stopAt: T + 55 * MIN, replyAt: T + 20 * MIN })], later)).steps).toHaveLength(1)
  })

  it(`waits ${KEYCHAIN_CACHE_MS / 1000} s after the stop: the CLI caches its folder's Keychain item that long`, () => {
    expect(why(planLoginResumes(input([P({ stopAt: T + 6 * MIN - 10_000 })], { okAt: () => T + 6 * MIN - 5_000 })))).toEqual({ priya: 'too-soon' })
  })

  it('review r1: an outage longer than a day still resumes every stopped pane, waiting messages included', () => {
    const now = T + 3 * 24 * 60 * MIN
    const r = planLoginResumes(input([P(), P({ paneId: 'q', sessionId: 's-q', waiting: 2 })], { now, okAt: () => now - MIN }))
    expect(r.steps.map((s) => [s.paneId, s.via])).toEqual([['priya', 'resume'], ['q', 'waiting']])
  })
})

describe('726: the line typed and the saved records', () => {
  it('says who sent it, why, and what to do, in one line', () => {
    const text = loginResumeText('Default Claude', T)
    expect(text.startsWith('[Workspace] The Claude sign-in for "Default Claude" works again')).toBe(true)
    expect(text.endsWith('carry on with what you were doing.')).toBe(true)
    expect(text).not.toContain('\n')
  })

  it('round-trips; anything torn reads as no records', () => {
    const records = new Map<string, ResumeRecord>([['priya', { stopAt: T, at: T + MIN, delivered: false, attempts: 2 }]])
    expect(parseResumeRecords(serializeResumeRecords(records))).toEqual(records)
    expect(parseResumeRecords('{"version":2,"panes":{"a":{"stopAt":1,"at":2}}}').size).toBe(0)
    // A row without `delivered` reads as delivered: never a second resume.
    expect(parseResumeRecords('{"version":1,"panes":{"a":{"stopAt":"x","at":2},"b":{"stopAt":1,"at":2}}}')).toEqual(new Map([['b', { stopAt: 1, at: 2, delivered: true, attempts: 1 }]]))
    expect(parseResumeRecords('not json').size).toBe(0)
  })
})
