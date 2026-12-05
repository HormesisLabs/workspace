import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { parsePermaAgent, parsePermaAgentText, relativeInsideRoot } from './schema'
import { __resetPermaLibraryCache, artifactMtime, findPermaAgent, loadPermaAgents, readPermaText } from './loader'
import { evaluateLiveness } from './liveness'

const VALID = {
  id: 'prod-lead',
  displayName: 'PROD Lead',
  role: 'lead',
  brief: 'You are the BirdBite production lead.',
  lifecycle: 'always-on',
}

describe('parsePermaAgent', () => {
  it('accepts a minimal always-on lead and fills the defaults', () => {
    const r = parsePermaAgent(VALID, 'prod-lead')
    expect(r.errors).toEqual([])
    expect(r.agent).toMatchObject({ id: 'prod-lead', role: 'lead', group: 'Lead', provider: 'claude', lifecycle: 'always-on', keepAlive: true, enabled: true, catchUp: false })
    expect(r.agent?.brief).toEqual({ text: 'You are the BirdBite production lead.' })
  })

  it('reports every error at once, never throws', () => {
    const r = parsePermaAgent({ id: 'Bad Id', role: 'boss', lifecycle: 'forever', keepAlive: false, brief: '' })
    expect(r.agent).toBeNull()
    expect(r.errors.join('\n')).toMatch(/id: "Bad Id"/)
    expect(r.errors.join('\n')).toMatch(/displayName: required/)
    expect(r.errors.join('\n')).toMatch(/role: expected one of/)
    expect(r.errors.join('\n')).toMatch(/lifecycle: expected one of/)
    expect(r.errors.join('\n')).toMatch(/keepAlive: a perma agent is always kept alive/)
    expect(r.errors.join('\n')).toMatch(/brief: must not be empty/)
  })

  it('binds the id to the file name so a rename cannot rebind a pane', () => {
    const r = parsePermaAgent(VALID, 'other')
    expect(r.errors).toContain('id: "prod-lead" must match the file name "other.json"')
  })

  it('scheduled needs a parseable cron; other lifecycles warn when one is present', () => {
    expect(parsePermaAgent({ ...VALID, lifecycle: 'scheduled' }).errors).toContain('schedule: required when lifecycle is "scheduled"')
    expect(parsePermaAgent({ ...VALID, lifecycle: 'scheduled', schedule: '61 * * * *' }).errors.join()).toMatch(/schedule: minute/)
    const ok = parsePermaAgent({ ...VALID, lifecycle: 'scheduled', schedule: '0 8 * * 1-5', catchUp: true, prompt: { file: 'tmp/turn.md' } })
    expect(ok.errors).toEqual([])
    expect(ok.agent).toMatchObject({ schedule: '0 8 * * 1-5', catchUp: true, prompt: { file: 'tmp/turn.md' } })
    const warned = parsePermaAgent({ ...VALID, schedule: '0 8 * * *' })
    expect(warned.errors).toEqual([])
    expect(warned.warnings.join()).toMatch(/schedule: ignored unless lifecycle is "scheduled"/)
  })

  it('liveness needs an in-project output and a deadline or max age', () => {
    expect(parsePermaAgent({ ...VALID, liveness: { output: '../x.md', deadline: '08:30' } }).errors).toContain('liveness.output: must be a relative path inside the project (no leading "/" or "..")')
    expect(parsePermaAgent({ ...VALID, liveness: { output: 'tmp/a.md' } }).errors).toContain('liveness: needs a `deadline` ("HH:MM", local time) or `maxAgeMinutes`')
    expect(parsePermaAgent({ ...VALID, liveness: { output: 'tmp/a.md', deadline: '25:00' } }).errors).toContain('liveness.deadline: expected "HH:MM" (24h, local time)')
    expect(parsePermaAgent({ ...VALID, liveness: { output: 'tmp/a.md', maxAgeMinutes: 1 } }).errors.join()).toMatch(/maxAgeMinutes/)
    const ok = parsePermaAgent({ ...VALID, role: 'monitor', liveness: { output: 'tmp/daily-report/latest.md', deadline: '8:30', audience: 'founder' } })
    expect(ok.errors).toEqual([])
    expect(ok.agent?.liveness).toEqual({ output: 'tmp/daily-report/latest.md', deadline: '08:30', audience: 'founder' })
  })

  it('warns about a monitor without liveness and a lead outside Lead', () => {
    expect(parsePermaAgent({ ...VALID, role: 'monitor' }).warnings.join()).toMatch(/liveness: a monitor/)
    expect(parsePermaAgent({ ...VALID, group: 'Backend' }).warnings.join()).toMatch(/Leadership/)
    expect(parsePermaAgent({ ...VALID, group: 'Leadership' }).warnings).toEqual([])
  })

  it('account only for claude; unknown fields warn', () => {
    expect(parsePermaAgent({ ...VALID, provider: 'codex', account: 'work' }).errors).toContain('account: only Claude agents run on an account profile')
    expect(parsePermaAgent({ ...VALID, provider: 'gpt' }).errors.join()).toMatch(/provider/)
    expect(parsePermaAgent({ ...VALID, colour: 'red' }).warnings).toContain('unknown field "colour" is ignored')
  })

  it('parses text and reports bad JSON as an error', () => {
    expect(parsePermaAgentText('{', 'x').errors[0]).toMatch(/not valid JSON/)
    expect(parsePermaAgentText('[]').errors).toEqual(['definition must be a JSON object'])
  })

  it('relativeInsideRoot refuses absolute and traversing paths', () => {
    expect(relativeInsideRoot('tmp/a.md')).toBe(true)
    expect(relativeInsideRoot('/tmp/a.md')).toBe(false)
    expect(relativeInsideRoot('a/../../b')).toBe(false)
    expect(relativeInsideRoot('C:\\x')).toBe(false)
  })
})

describe('loadPermaAgents', () => {
  const ROOT = mkdtempSync(join(tmpdir(), 'hw-perma-lib-'))
  afterAll(() => rmSync(ROOT, { recursive: true, force: true }))

  it('returns nothing for a project without the directory', () => {
    expect(loadPermaAgents(ROOT, { fresh: true })).toEqual([])
  })

  it('lists valid and broken files, checks brief files exist, and finds by id', () => {
    const dir = join(ROOT, '.hormesis', 'agents')
    mkdirSync(dir, { recursive: true })
    mkdirSync(join(ROOT, 'briefs'), { recursive: true })
    writeFileSync(join(ROOT, 'briefs', 'lead.md'), '# Lead brief\n\nDo lead things.\n')
    writeFileSync(join(dir, 'prod-lead.json'), JSON.stringify({ ...VALID, brief: { file: 'briefs/lead.md' } }))
    writeFileSync(join(dir, 'monitor.json'), JSON.stringify({ ...VALID, id: 'monitor', role: 'monitor', brief: { file: 'briefs/missing.md' } }))
    writeFileSync(join(dir, 'broken.json'), '{ nope')
    writeFileSync(join(dir, 'parked.json'), JSON.stringify({ ...VALID, id: 'parked', enabled: false }))
    writeFileSync(join(dir, 'README.md'), 'not a definition')

    const entries = loadPermaAgents(ROOT, { fresh: true })
    expect(entries.map((e) => e.id)).toEqual(['broken', 'monitor', 'parked', 'prod-lead'])
    expect(entries.find((e) => e.id === 'broken')?.errors[0]).toMatch(/not valid JSON/)
    expect(entries.find((e) => e.id === 'monitor')?.errors).toContain('brief.file: briefs/missing.md does not exist')
    expect(entries.find((e) => e.id === 'monitor')?.agent).toBeNull()
    expect(entries.find((e) => e.id === 'prod-lead')?.agent?.brief).toEqual({ file: 'briefs/lead.md' })

    expect(findPermaAgent(ROOT, 'prod-lead')?.displayName).toBe('PROD Lead')
    expect(findPermaAgent(ROOT, 'parked')).toBeNull() // disabled
    expect(findPermaAgent(ROOT, 'broken')).toBeNull()
    expect(readPermaText(ROOT, { file: 'briefs/lead.md' })).toBe('# Lead brief\n\nDo lead things.')
    expect(readPermaText(ROOT, { text: 'inline' })).toBe('inline')
  })

  it('caches per root for a few seconds unless asked for fresh', () => {
    __resetPermaLibraryCache()
    const a = loadPermaAgents(ROOT, { now: 1_000 })
    writeFileSync(join(ROOT, '.hormesis', 'agents', 'late.json'), JSON.stringify({ ...VALID, id: 'late' }))
    expect(loadPermaAgents(ROOT, { now: 2_000 })).toBe(a)
    expect(loadPermaAgents(ROOT, { now: 20_000 }).map((e) => e.id)).toContain('late')
  })

  it('artifactMtime is null for a missing or out-of-root file', () => {
    expect(artifactMtime(ROOT, 'nope.md')).toBeNull()
    expect(artifactMtime(ROOT, '../etc/passwd')).toBeNull()
    expect(artifactMtime(ROOT, 'briefs/lead.md')).toBeGreaterThan(0)
  })
})

describe('evaluateLiveness', () => {
  const at = (h: number, m: number, dayOffset = 0) => new Date(2026, 8, 15 + dayOffset, h, m).getTime()

  it('deadline: not late before the deadline, late after it without a write today, and one episode per day', () => {
    const l = { output: 'tmp/daily-report/latest.md', deadline: '08:30' }
    const yesterday = at(9, 0, -1)
    expect(evaluateLiveness(l, yesterday, at(8, 0)).late).toBe(false)
    expect(evaluateLiveness(l, yesterday, at(8, 0)).dueAt).toBe(at(8, 30))
    const late = evaluateLiveness(l, yesterday, at(8, 31))
    expect(late.late).toBe(true)
    expect(late.episode).toBe('deadline:2026-09-15')
    expect(late.detail).toMatch(/due today by 08:30/)
    expect(evaluateLiveness(l, yesterday, at(17, 0)).episode).toBe('deadline:2026-09-15')
    expect(evaluateLiveness(l, yesterday, at(17, 0)).dueAt).toBe(at(8, 30, 1))
    expect(evaluateLiveness(l, at(8, 10), at(8, 31)).late).toBe(false)
    const missing = evaluateLiveness(l, null, at(9, 0))
    expect(missing.late).toBe(true)
    expect(missing.detail).toMatch(/is missing/)
  })

  it('maxAge: late when older than the window; the episode is the stale write', () => {
    const l = { output: 'tmp/heartbeat', maxAgeMinutes: 30 }
    const written = at(10, 0)
    expect(evaluateLiveness(l, written, at(10, 20)).late).toBe(false)
    const late = evaluateLiveness(l, written, at(10, 45))
    expect(late.late).toBe(true)
    expect(late.episode).toBe(`age:${written}`)
    expect(evaluateLiveness(l, at(10, 50), at(11, 30)).episode).toBe(`age:${at(10, 50)}`)
    expect(evaluateLiveness(l, null, at(11, 30)).episode).toBe('age:missing')
  })

  it('both: the first late verdict wins', () => {
    const l = { output: 'x', deadline: '08:30', maxAgeMinutes: 60 }
    expect(evaluateLiveness(l, at(8, 0), at(8, 40)).late).toBe(false)
    expect(evaluateLiveness(l, at(8, 0), at(9, 40)).episode).toBe(`age:${at(8, 0)}`)
  })
})
