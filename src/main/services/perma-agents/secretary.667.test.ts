/** 667 · a Sonnet Secretary per project: the perma role, its model, its template. */
import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadPermaAgents } from './loader'
import { parsePermaAgent } from './schema'
import { permaStartCommand, SECRETARY_ID, SECRETARY_MODEL, renderPermaTemplate, writePermaTemplate } from './templates'

const base = { id: 's', displayName: 'S', role: 'secretary', lifecycle: 'on-demand', brief: 'b' }

describe('667 · secretary definition', () => {
  it('`secretary` is a perma role, filed under Lead by default', () => {
    const r = parsePermaAgent(base, 's')
    expect(r.errors).toEqual([])
    expect(r.agent).toMatchObject({ role: 'secretary', group: 'Lead' })
  })
  it('`model` is kept for a Claude agent and refused when it is not a plain model id or the agent is Codex', () => {
    expect(parsePermaAgent({ ...base, model: SECRETARY_MODEL }, 's').agent?.model).toBe('claude-sonnet-5-5')
    expect(parsePermaAgent({ ...base, model: 'x; rm -rf ~' }, 's').errors.join()).toMatch(/model/)
    expect(parsePermaAgent({ ...base, model: SECRETARY_MODEL, provider: 'codex' }, 's').errors.join()).toMatch(/model/)
    expect(parsePermaAgent(base, 's').warnings.join()).not.toMatch(/model/)
  })
  it('the start command carries the model; without one it is the provider alone', () => {
    expect(permaStartCommand({ provider: 'claude', model: SECRETARY_MODEL })).toBe('claude --model claude-sonnet-5-5')
    expect(permaStartCommand({ provider: 'claude' })).toBe('claude')
    expect(permaStartCommand({ provider: 'codex' })).toBe('codex')
  })
})

describe('667 · secretary template', () => {
  it('renders an on-demand Sonnet 5.5 Secretary in the Lead group, with no warnings', () => {
    const r = renderPermaTemplate({ template: 'secretary' })
    if (!r.ok) throw new Error(r.error)
    expect(r.value.warnings).toEqual([])
    expect(r.value.agent).toMatchObject({ id: SECRETARY_ID, displayName: 'Secretary', role: 'secretary', group: 'Lead', provider: 'claude', model: 'claude-sonnet-5-5', lifecycle: 'on-demand', enabled: true })
    expect(r.value.agent.schedule).toBeUndefined()
  })
  it('the brief names the sources it answers from and what it never does', () => {
    const r = renderPermaTemplate({ template: 'secretary' })
    if (!r.ok) throw new Error(r.error)
    const b = r.value.brief
    for (const s of ['STATUS.md', 'docs/INDEX.md', 'docs/features/', 'workspace.lanes.status', 'workspace.judge.list', 'workspace.reports.list', 'workspace.questions.list', 'PROGRESS']) expect(b, s).toContain(s)
    expect(b).toMatch(/cite/i)
    for (const never of [/never decide/i, /never write code/i, /never brief/i, /never answer a decision/i]) expect(b).toMatch(never)
    expect(b).toMatch(/verbatim/)
    expect(b).toMatch(/30 min/)
  })
  it('writes both files into a project and the loader reads them back valid', () => {
    const root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-667-')))
    const r = renderPermaTemplate({ template: 'secretary' })
    if (!r.ok) throw new Error(r.error)
    expect(writePermaTemplate(root, r.value)).toMatchObject({ ok: true })
    expect(JSON.parse(readFileSync(join(root, '.hormesis/agents/secretary.json'), 'utf8'))).toMatchObject({ role: 'secretary', model: 'claude-sonnet-5-5', lifecycle: 'on-demand' })
    const loaded = loadPermaAgents(root)
    expect(loaded.find((e) => e.id === 'secretary')?.errors ?? ['missing']).toEqual([])
    expect(writePermaTemplate(root, r.value)).toMatchObject({ ok: false, code: 'exists' })
  })
})
