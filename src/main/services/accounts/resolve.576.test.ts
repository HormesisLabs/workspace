import { afterEach, describe, expect, it } from 'vitest'
import { resolveSpawnAccount, setFablePlacer, setSpreadPlacer, type FableRequest, type ResolveDeps } from './resolve'
import { setSpawnAdmission } from './spawn-admission'
import type { AccountProfile } from '../../../shared/accounts'

const A: AccountProfile = { id: 'acct_aaaaaaaa', label: 'Lead Max', provider: 'claude', configDir: '/a', createdAt: 0 }
const B: AccountProfile = { id: 'acct_bbbbbbbb', label: 'Fable Max', provider: 'claude', configDir: '/b', createdAt: 1 }
const C: AccountProfile = { id: 'acct_cccccccc', label: 'Default Max', provider: 'claude', configDir: '/c', createdAt: 2 }
const SID = '11111111-2222-3333-4444-555555555555'
const FABLE = 'claude --model claude-fable-5-1'

function deps(over: Partial<ResolveDeps> = {}): ResolveDeps {
  const all = [A, B, C]
  return { resolve: (r) => all.find((p) => p.id === r) ?? null, profileForClaudeSession: (id) => (id === SID ? A : null), defaultId: () => C.id, unusable: () => null, ...over }
}
const booked: string[] = []
function placer(id: string | null = B.id, full: string[] = []) {
  const calls: FableRequest[] = []
  booked.length = 0
  setFablePlacer({ place: (req) => { calls.push(req); return id ? { id, why: 'Started here for Fable' } : null }, refusal: (a) => full.includes(a) ? `${a} has no Fable room` : null, book: (a) => booked.push(a) })
  return calls
}
afterEach(() => { setFablePlacer(null); setSpreadPlacer(null); setSpawnAdmission(null) })

describe('576 a Fable spawn', () => {
  it('goes where the Fable placer says, on the default path', () => {
    const calls = placer()
    expect(resolveSpawnAccount({ autoCommand: FABLE }, deps())).toMatchObject({ ok: true, id: B.id, via: 'fable', placement: { via: 'fable', why: 'Started here for Fable' } })
    expect(calls).toEqual([{ current: C.id, lineage: false, lead: false, projectId: null, callerSessionId: null }])
  })

  it('tells the placer when leaving would mean leaving the caller’s account', () => {
    const calls = placer()
    resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id, spawn: { byAgent: true, projectId: 'p', callerSessionId: 's' } }, deps())
    expect(calls).toEqual([{ current: A.id, lineage: true, lead: false, projectId: 'p', callerSessionId: 's' }])
  })

  it('names a lead spawn', () => {
    const calls = placer()
    resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id, spawn: { byAgent: true, lead: true } }, deps())
    expect(calls[0]).toMatchObject({ lineage: true, lead: true })
  })

  it.each([['an alias', 'claude --model fable'], ['a context suffix', 'claude --model claude-fable-5-1[1m]'], ['= form', 'claude --model=claude-fable-5-1'], ['the last --model', 'claude --model opus --model fable']])('reads %s from the command', (_n, autoCommand) => {
    placer()
    expect(resolveSpawnAccount({ autoCommand }, deps())).toMatchObject({ id: B.id, via: 'fable' })
  })

  it('an explicit account always wins', () => {
    const calls = placer()
    expect(resolveSpawnAccount({ account: A.id, autoCommand: FABLE }, deps())).toMatchObject({ id: A.id, via: 'explicit' })
    expect(calls).toEqual([])
  })

  it('a resume stays with its conversation', () => {
    const calls = placer()
    expect(resolveSpawnAccount({ autoCommand: `${FABLE} --resume ${SID}` }, deps())).toMatchObject({ id: A.id, via: 'resume' })
    expect(calls).toEqual([])
  })

  it('a resume nobody holds is still a resume: the placer is not asked', () => {
    const calls = placer()
    expect(resolveSpawnAccount({ autoCommand: `${FABLE} --resume ${SID}` }, deps({ profileForClaudeSession: () => null }))).toMatchObject({ id: C.id, via: 'default' })
    expect(calls).toEqual([])
  })

  it('no other model asks the placer', () => {
    const calls = placer()
    expect(resolveSpawnAccount({ autoCommand: 'claude --model opus' }, deps())).toMatchObject({ id: C.id, via: 'default' })
    expect(resolveSpawnAccount({ autoCommand: 'claude' }, deps())).toMatchObject({ id: C.id, via: 'default' })
    expect(resolveSpawnAccount({}, deps())).toMatchObject({ id: C.id, via: 'default' })
    expect(calls).toEqual([])
  })

  it('refuses, with the reason, when the account the usual rules end on has no room', () => {
    placer(null, [C.id, A.id])
    expect(resolveSpawnAccount({ autoCommand: FABLE }, deps())).toEqual({ ok: false, error: `${C.id} has no Fable room` })
    expect(resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id }, deps())).toEqual({ ok: false, error: `${A.id} has no Fable room` })
    expect(booked).toEqual([])
  })

  it('refuses when a wall reroutes it onto an account with no room', () => {
    placer(null, [B.id])
    setSpawnAdmission((id) => id === C.id ? { id: B.id, reason: 'walled', blocker: { kind: 'zero-week' }, weekLeft: 50 } : null)
    expect(resolveSpawnAccount({ autoCommand: FABLE }, deps())).toEqual({ ok: false, error: `${B.id} has no Fable room` })
  })

  it('a reroute onto an account with room stands, and is what gets booked', () => {
    placer(null)
    setSpawnAdmission((id) => id === C.id ? { id: B.id, reason: 'walled', blocker: { kind: 'zero-week' }, weekLeft: 50 } : null)
    expect(resolveSpawnAccount({ autoCommand: FABLE }, deps())).toMatchObject({ ok: true, id: B.id, via: 'rerouted' })
    expect(booked).toEqual([B.id])
  })

  it('a spread pick with no room falls to lineage, and to a refusal when that has none either', () => {
    placer(null, [C.id])
    setSpreadPlacer(() => ({ id: C.id, why: 'room', placementId: 'pl' }))
    expect(resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id, spawn: { byAgent: true } }, deps())).toMatchObject({ ok: true, id: A.id, via: 'lineage' })
    placer(null, [C.id, A.id])
    expect(resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id, spawn: { byAgent: true } }, deps())).toMatchObject({ ok: false })
  })

  it('a named account is the caller’s choice, even with no room, and it still counts', () => {
    placer(null, [A.id])
    expect(resolveSpawnAccount({ account: A.id, autoCommand: FABLE }, deps())).toMatchObject({ ok: true, id: A.id, via: 'explicit' })
    expect(booked).toEqual([A.id])
  })

  it('a resume is never refused or booked', () => {
    placer(null, [A.id])
    expect(resolveSpawnAccount({ autoCommand: `${FABLE} --resume ${SID}` }, deps())).toMatchObject({ ok: true, id: A.id, via: 'resume' })
    expect(booked).toEqual([])
  })

  it('another model on a full account is not asked about', () => {
    placer(null, [C.id])
    expect(resolveSpawnAccount({ autoCommand: 'claude --model opus' }, deps())).toMatchObject({ ok: true, id: C.id })
    expect(booked).toEqual([])
  })

  it('books the agent once, on the account it ends on', () => {
    placer()
    resolveSpawnAccount({ autoCommand: FABLE }, deps())
    expect(booked).toEqual([B.id])
  })

  it('with no pick, the usual rules decide', () => {
    placer(null)
    expect(resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id }, deps())).toMatchObject({ id: A.id, via: 'lineage' })
    expect(resolveSpawnAccount({ autoCommand: FABLE }, deps())).toMatchObject({ id: C.id, via: 'default' })
  })

  it('a pick that is signed out falls through', () => {
    placer()
    expect(resolveSpawnAccount({ autoCommand: FABLE }, deps({ unusable: (p) => p.id === B.id ? 'not signed in' : null }))).toMatchObject({ id: C.id, via: 'default' })
  })

  it('a pick final admission refuses falls through instead of failing the spawn', () => {
    placer()
    setSpawnAdmission((id) => id === B.id ? { id: null, reason: 'walled' } : null)
    expect(resolveSpawnAccount({ autoCommand: FABLE }, deps())).toMatchObject({ ok: true, id: C.id, via: 'default' })
  })

  it('comes before spread: a Fable worker is placed by its share, a pick books no spread reservation', () => {
    placer()
    let asked = 0
    setSpreadPlacer(() => { asked++; return { id: C.id, why: 'room', placementId: 'pl' } })
    expect(resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id, spawn: { byAgent: true } }, deps())).toMatchObject({ id: B.id, via: 'fable' })
    expect(asked).toBe(0)
  })

  it('with no Fable pick, spread still decides', () => {
    placer(null)
    setSpreadPlacer(() => ({ id: C.id, why: 'room', placementId: 'pl' }))
    expect(resolveSpawnAccount({ autoCommand: FABLE, callerAccountId: A.id, spawn: { byAgent: true } }, deps())).toMatchObject({ id: C.id, via: 'spread' })
  })
})
