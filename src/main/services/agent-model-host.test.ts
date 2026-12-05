import { expect, it, vi } from 'vitest'
vi.mock('./settings', () => ({ getRoleModelsSync: () => ({ lead: 'claude-fable-5-1', worker: '', reviewer: 'claude-review', monitor: '' }) }))
import { paneModelFor } from './agent-model-host'
import { noteLimitedModel } from './limited-models'
it('routes a saved Fable lead default to Opus while Fable is stopped, preserving explicit human overrides', () => {
  noteLimitedModel('stopped', { kind: 'model', model: 'Fable', at: 1 })
  expect(paneModelFor({ kind: 'claude', lead: true })).toEqual({ model: 'opus' })
  expect(paneModelFor({ kind: 'claude', lead: true, model: 'claude-fable-5-1' })).toEqual({ model: 'claude-fable-5-1' })
  noteLimitedModel('stopped')
  expect(paneModelFor({ kind: 'claude', lead: true })).toEqual({ model: 'claude-fable-5-1' })
})
it('uses saved role defaults with explicit override and leaves custom commands alone', () => {
  expect(paneModelFor({ kind: 'claude', lead: true })).toEqual({ model: 'claude-fable-5-1' })
  expect(paneModelFor({ kind: 'claude', role: 'Checker' })).toEqual({ model: 'claude-review' })
  expect(paneModelFor({ kind: 'claude', lead: true, model: 'sonnet' })).toEqual({ model: 'sonnet' })
  expect(paneModelFor({ kind: 'claude', lead: true, autoCommand: 'custom' })).toEqual({ model: undefined })
  expect(paneModelFor({ kind: 'codex', lead: true })).toEqual({ model: undefined })
  for (const body of [{ kind: 'codex', model: 'sonnet' }, { kind: 'claude', model: 'a; exit' }, { kind: 'claude', model: 'sonnet', autoCommand: 'custom' }]) expect(paneModelFor(body)).toHaveProperty('error')
})
