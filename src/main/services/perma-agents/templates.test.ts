import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadPermaAgents } from './loader'
import { parsePermaAgentText } from './schema'
import { renderPermaTemplate, TRAIN_LEAD_CURSOR, TRAIN_LEAD_STATUS, trainLeadBrief, writePermaTemplate } from './templates'

/** The release-train lead template (docs/PLAN-TRAIN-LEAD.md s1). */

describe('train-lead template', () => {
  it('renders a definition the parser accepts with no warnings: a scheduled Lead with catch-up and a status-file liveness', () => {
    const r = renderPermaTemplate({ template: 'train-lead', release: 156, integrator: 'Sam' })
    if (!r.ok) throw new Error(r.error)
    expect(r.value.warnings).toEqual([])
    expect(r.value.agent).toMatchObject({
      id: 'train-lead', displayName: 'Train lead · 156', role: 'lead', group: 'Lead', lifecycle: 'scheduled', schedule: '*/30 7-23 * * *', catchUp: true,
      keepAlive: true, enabled: true, brief: { file: '.hormesis/agents/train-lead.BRIEF.md' }, liveness: { output: TRAIN_LEAD_STATUS, maxAgeMinutes: 90 },
    })
    expect(r.value.brief).toContain('founder.156')
    expect(r.value.brief).toContain('tell the integrator (Sam)')
  })

  it('refuses unknown templates and bad ids', () => {
    expect(renderPermaTemplate({ template: 'nope' })).toMatchObject({ ok: false })
    expect(renderPermaTemplate({ template: 'train-lead', id: '../evil' })).toMatchObject({ ok: false })
  })

  it('the brief carries LEAD-GUIDE §2: state outside context, harness rows not re-decided, judgment rows, the human\'s time, the never-list', () => {
    const b = trainLeadBrief({ release: null, integrator: null })
    for (const phrase of [
      'not a chat session', `workspace.lanes.watch({ mine: true, cursor })`, TRAIN_LEAD_CURSOR, TRAIN_LEAD_STATUS, 'three lines',
      'do not re-decide them', 'no review round spent', 'approves its judge card',
      'build without the straggler', 'not back in 30 min', 'reruns once', 'Product direction, scope, taste, spending, external action',
      'Batch the cards', 'install rhythm', 'stage, ship, review, or decide a judge card', 'wait for a DELIVERED line', 'Never poll',
    ]) expect(b, phrase).toContain(phrase)
    expect(b.split('\n').length).toBeLessThanOrEqual(60)
  })

  it('writes brief + definition that the loader lists as valid, and never overwrites', () => {
    const root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-train-lead-')))
    const r = renderPermaTemplate({ template: 'train-lead', release: 156 })
    if (!r.ok) throw new Error(r.error)
    const w = writePermaTemplate(root, r.value)
    expect(w.ok).toBe(true)
    const [entry] = loadPermaAgents(root, { fresh: true })
    expect(entry).toMatchObject({ id: 'train-lead', errors: [] })
    expect(parsePermaAgentText(readFileSync(join(root, '.hormesis/agents/train-lead.json'), 'utf8'), 'train-lead').agent).not.toBeNull()
    // an edited definition is never overwritten; neither is a stray brief
    writeFileSync(join(root, '.hormesis/agents/train-lead.BRIEF.md'), 'edited')
    expect(writePermaTemplate(root, r.value)).toMatchObject({ ok: false, code: 'exists' })
    expect(readFileSync(join(root, '.hormesis/agents/train-lead.BRIEF.md'), 'utf8')).toBe('edited')
    const other = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-train-lead-')))
    mkdirSync(join(other, '.hormesis/agents'), { recursive: true })
    writeFileSync(join(other, '.hormesis/agents/train-lead.BRIEF.md'), 'mine')
    expect(writePermaTemplate(other, r.value)).toMatchObject({ ok: false, code: 'exists' })
    expect(existsSync(join(other, '.hormesis/agents/train-lead.json'))).toBe(false)
  })
})
