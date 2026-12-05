import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { reportBlockOf } from '../../../shared/agent-visible-status'
import { cardStateWord, reportBlockedWord } from './home-copy'

// 671 follow-up 3 (701): an agent whose own status report says it is stopped at its usage limit (a blocked report with no kind) or
// at a sign-in prompt (blocked:auth) is not asking a question, so its card must not say "Needs you".
const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')
const fact = (state: string, kind?: string) => ({ state, kind, at: 1 }) as never

const word = (f: unknown) => reportBlockedWord(reportBlockOf(f as never))

describe('701: the map card word for a blocked report', () => {
  it('a kindless blocked reads At its limit', () => expect(word(fact('blocked'))).toBe('At its limit'))
  it('blocked:auth reads Sign-in needed', () => expect(word(fact('blocked', 'auth'))).toBe('Sign-in needed'))
  it('a question or a permission stays Needs you (no override)', () => {
    expect(word(fact('blocked', 'question'))).toBeUndefined()
    expect(word(fact('blocked', 'permission'))).toBeUndefined()
  })
  it('no report, or a report that is not blocked, overrides nothing', () => {
    expect(word(undefined)).toBeUndefined()
    expect(word(fact('working'))).toBeUndefined()
    expect(word(fact('done'))).toBeUndefined()
  })
  it('the row carries it from main, the map card uses it only in place of Needs you, and the poll notices a change', () => {
    expect(read('src/main/ipc/handlers.ts')).toMatch(/ptyManager\.reportBlockOf\?\.\(p\.sessionId\)/)
    expect(read('src/renderer/views/HomeActivityMap.tsx')).toMatch(/const stateLabel = cardStateWord\(baseStateLabel, n\.agent\?\.reportBlock\)/)
    expect(read('src/renderer/stores/agentPaneStates.ts')).toMatch(/r\.reportBlock === o\.reportBlock/)
  })
})

import { statusLine } from './status-line'
describe('701: the status line takes the report word over the work state\'s own', () => {
  const input = (over: object) => ({ work: 'waiting', since: Date.now() - 2000, what: '', ...over }) as never
  it('a waiting or needs-you card says At its limit, an asleep one still says Asleep', () => {
    expect(statusLine(input({ word: 'At its limit' }), Date.now()).word).toBe('At its limit')
    expect(statusLine(input({ work: 'needs-you', word: 'Sign-in needed' }), Date.now()).word).toBe('Sign-in needed')
    expect(statusLine(input({ word: 'At its limit', asleep: true }), Date.now()).word).toBe('Asleep')
    expect(statusLine(input({}), Date.now()).word).toBe('Waiting')
  })
  it('the map hands the override to the line', () => {
    expect(read('src/renderer/views/HomeActivityMap.tsx')).toMatch(/\.\.\.\(stateLabel !== baseStateLabel \? \{ word: stateLabel \} : \{\}\)/)
  })
})

describe('701 r1: a separate actionable ask keeps Needs you whatever the agent reports', () => {
  it('a card with a real Needs-you row (question, permission, descendant approval) keeps it with a limit or a sign-in report', () => {
    expect(cardStateWord('Needs you', 'limit')).toBe('Needs you')
    expect(cardStateWord('Needs you', 'auth')).toBe('Needs you')
  })
  it('only a bare Waiting becomes At its limit / Sign-in needed; no block keeps every word', () => {
    expect(cardStateWord('Waiting', 'limit')).toBe('At its limit')
    expect(cardStateWord('Waiting', 'auth')).toBe('Sign-in needed')
    for (const w of ['Waiting', 'Needs you', 'Working', 'Idle', 'Waiting on Ada']) expect(cardStateWord(w, undefined)).toBe(w)
    expect(cardStateWord('Working', 'limit')).toBe('Working')
  })
  it('the card\'s base label puts a real Needs-you row first (the map derives it from rows, not the report)', () => {
    expect(read('src/renderer/views/HomeActivityMap.tsx')).toMatch(/hasHumanPrompt \? 'Needs you' : \['awaiting','blocked'\]\.includes\(n\.state\)/)
  })
})
