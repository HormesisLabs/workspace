import { describe, it, expect } from 'vitest'
import { resolveSpawnAccount, setSpreadPlacer, type ResolveDeps, type SpreadRequest } from './resolve'
import type { AccountProfile } from '../../../shared/accounts'

const A: AccountProfile = { id: 'acct_default_claude', label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0 }
const B: AccountProfile = { id: 'acct_bbbbbbbb', label: 'Client Max', provider: 'claude', configDir: '/b', createdAt: 1 }
const C: AccountProfile = { id: 'acct_cccccccc', label: 'Personal Max', provider: 'claude', configDir: '/c', createdAt: 2 }
const SID = '11111111-2222-3333-4444-555555555555'

function deps(defaultId = C.id, sessionHolder: AccountProfile | null = null): ResolveDeps {
  const all = [A, B, C]
  return {
    resolve: (r) => all.find((p) => p.id === r || p.label.toLowerCase() === r.toLowerCase()) ?? null,
    profileForClaudeSession: (id) => (id === SID ? sessionHolder : null),
    defaultId: () => defaultId,
    unusable: () => null,
  }
}

describe('resolveSpawnAccount — selection order for a new claude pane', () => {
  it('1. an explicit account wins, by id or label', () => {
    expect(resolveSpawnAccount({ account: 'client max', callerAccountId: C.id }, deps())).toMatchObject({ ok: true, id: B.id, via: 'explicit' })
    expect(resolveSpawnAccount({ account: B.id }, deps())).toMatchObject({ ok: true, id: B.id })
  })

  it('an unknown explicit account is refused, never substituted', () => {
    expect(resolveSpawnAccount({ account: 'Nope', callerAccountId: B.id }, deps())).toMatchObject({ ok: false })
    expect(resolveSpawnAccount({ account: 42 }, deps())).toMatchObject({ ok: false })
  })

  it('2. `claude --resume <id>` runs where that transcript lives', () => {
    expect(resolveSpawnAccount({ autoCommand: `claude --resume ${SID}`, callerAccountId: C.id }, deps(C.id, B))).toMatchObject({ ok: true, id: B.id, via: 'resume' })
  })

  it('3. lineage: a pinned caller’s workers stay on the caller’s account', () => {
    expect(resolveSpawnAccount({ callerAccountId: B.id }, deps(C.id))).toMatchObject({ ok: true, id: B.id, via: 'lineage' })
  })

  it('signin-fix: an account that is not signed in is refused when named, and skipped as lineage', () => {
    const d = { ...deps(C.id), unusable: (p: AccountProfile) => (p.id === B.id ? 'Sign in to "Client Max" first' : null) }
    expect(resolveSpawnAccount({ account: 'Client Max' }, d)).toEqual({ ok: false, error: 'Sign in to "Client Max" first' })
    expect(resolveSpawnAccount({ callerAccountId: B.id }, d)).toMatchObject({ ok: true, id: C.id, via: 'default' })
  })

  it('signin-fix r2: resuming a conversation whose account is not signed in is refused, not spawned there', () => {
    const d = { ...deps(C.id, B), unusable: (p: AccountProfile) => (p.id === B.id ? 'Sign in to "Client Max" first' : null) }
    expect(resolveSpawnAccount({ autoCommand: `claude --resume ${SID}` }, d)).toEqual({ ok: false, error: 'Sign in to "Client Max" first' })
  })

  it('4. otherwise the current default — including for callers that predate accounts', () => {
    expect(resolveSpawnAccount({ callerAccountId: null }, deps(C.id))).toMatchObject({ ok: true, id: C.id, via: 'default' })
    expect(resolveSpawnAccount({ callerAccountId: 'acct_deleted1' }, deps(C.id))).toMatchObject({ ok: true, id: C.id, via: 'default' })
  })
})

describe('511 — spread: a worker an agent spawns goes where the placer puts it', () => {
  const agent = { byAgent: true, projectId: 'proj_1', callerSessionId: 'sess-lead' }
  const spreadTo = (id: string | null) => {
    const calls: SpreadRequest[] = []
    return { calls, fn: (req: SpreadRequest) => { calls.push(req); return id ? { id, why: `spread: room on ${id}`, placementId: 'pl_1' } : null } }
  }

  it('beats lineage, and pins how and why on the result', () => {
    const s = spreadTo(A.id)
    const r = resolveSpawnAccount({ callerAccountId: B.id, spawn: agent }, { ...deps(C.id), spread: s.fn, now: () => 42 })
    expect(r).toEqual({ ok: true, id: A.id, via: 'spread', placement: { via: 'spread', at: 42, why: 'spread: room on acct_default_claude', id: 'pl_1' } })
    expect(s.calls).toEqual([{ projectId: 'proj_1', callerSessionId: 'sess-lead' }])
  })

  it('never moves an explicit account or a resume: those come first and the placer is not asked', () => {
    const s = spreadTo(A.id)
    expect(resolveSpawnAccount({ account: 'Client Max', spawn: agent }, { ...deps(), spread: s.fn })).toMatchObject({ id: B.id, via: 'explicit', placement: { via: 'explicit' } })
    expect(resolveSpawnAccount({ autoCommand: `claude --resume ${SID}`, spawn: agent }, { ...deps(C.id, B), spread: s.fn })).toMatchObject({ id: B.id, via: 'resume' })
    expect(s.calls).toEqual([])
  })

  it('a lead keeps today’s rules (stable identity): lineage, not spread', () => {
    const s = spreadTo(A.id)
    expect(resolveSpawnAccount({ callerAccountId: B.id, spawn: { ...agent, lead: true } }, { ...deps(C.id), spread: s.fn })).toMatchObject({ id: B.id, via: 'lineage' })
    expect(s.calls).toEqual([])
  })

  it('the human’s own spawns and unknown callers are not spread (default)', () => {
    const s = spreadTo(A.id)
    expect(resolveSpawnAccount({}, { ...deps(C.id), spread: s.fn })).toMatchObject({ id: C.id, via: 'default' })
    expect(resolveSpawnAccount({ spawn: { byAgent: false } }, { ...deps(C.id), spread: s.fn })).toMatchObject({ id: C.id, via: 'default' })
    expect(s.calls).toEqual([])
  })

  it('spread off for the project, or nothing qualifies (placer null) → lineage as before', () => {
    expect(resolveSpawnAccount({ callerAccountId: B.id, spawn: agent }, { ...deps(C.id), spread: spreadTo(null).fn })).toMatchObject({ id: B.id, via: 'lineage' })
  })

  it('a pick that is not signed in (or unknown) is never used: lineage decides', () => {
    const d = { ...deps(C.id), unusable: (p: AccountProfile) => (p.id === A.id ? 'Sign in first' : null) }
    expect(resolveSpawnAccount({ callerAccountId: B.id, spawn: agent }, { ...d, spread: spreadTo(A.id).fn })).toMatchObject({ id: B.id, via: 'lineage' })
    expect(resolveSpawnAccount({ callerAccountId: B.id, spawn: agent }, { ...deps(C.id), spread: spreadTo('acct_gone0000').fn })).toMatchObject({ id: B.id, via: 'lineage' })
  })

  it('the routes reach the app’s placer through setSpreadPlacer (no import in api-server)', () => {
    const s = spreadTo(A.id)
    setSpreadPlacer(s.fn)
    try {
      expect(resolveSpawnAccount({ callerAccountId: B.id, spawn: agent }, deps(C.id))).toMatchObject({ id: A.id, via: 'spread' })
    } finally {
      setSpreadPlacer(null)
    }
    expect(resolveSpawnAccount({ callerAccountId: B.id, spawn: agent }, deps(C.id))).toMatchObject({ id: B.id, via: 'lineage' })
  })
})

 describe('536: final capacity admission', () => {
   it('refuses an exhausted explicit account and all-walled default; reroutes lineage', async () => {
     const { setSpawnAdmission } = await import('./spawn-admission')
     setSpawnAdmission(id => id === B.id ? { id: C.id, reason: 'B is at its wall', blocker: { kind: 'zero-week' }, weekLeft: 40 } : { id: null, reason: 'all accounts are at their wall' })
     try {
       expect(resolveSpawnAccount({ account: B.id }, deps(C.id))).toMatchObject({ ok: false })
       expect(resolveSpawnAccount({}, deps(C.id))).toMatchObject({ ok: false })
       expect(resolveSpawnAccount({ callerAccountId: B.id }, deps(C.id))).toMatchObject({ ok: true, id: C.id, via: 'rerouted', placement: { from: B.id } })
       expect(resolveSpawnAccount({ autoCommand: `claude --resume ${SID}` }, deps(C.id, B))).toMatchObject({ ok: true, id: B.id, via: 'resume' })
     } finally { setSpawnAdmission(null) }
   })
 })
