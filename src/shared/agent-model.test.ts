import { describe, expect, it } from 'vitest'
import { DEFAULT_ROLE_MODELS, modelRole, validModel, withClaudeModel } from './agent-model'
describe('Claude model selection', () => {
  it('keeps resume identity and appends one safe model argument', () => {
    expect(withClaudeModel('claude --resume conversation', 'claude-fable-5-1')).toBe('claude --resume conversation --model claude-fable-5-1')
    for (const input of ['x; touch /tmp/x', 'x\nwhoami', '--help', 'a b', '$(id)']) expect(validModel(input)).toBe(false)
  })
  it('maps roles and keeps CLI defaults except for leads', () => {
    expect(modelRole('PROD Lead')).toBe('lead')
    expect(modelRole('Checker')).toBe('reviewer')
    expect(modelRole('Monitor')).toBe('monitor')
    expect(modelRole('Frontend')).toBe('worker')
    expect(DEFAULT_ROLE_MODELS.lead).toBe('opus')
    expect(DEFAULT_ROLE_MODELS.worker).toBe('')
  })
})

it('569: model-family comparisons cover CLI aliases, versioned ids and context suffixes', async () => {
  const { claudeModelFamily } = await import('./agent-model')
  for (const model of ['opus', 'Opus', 'claude-opus-5-5', 'claude-opus-5-5[1m]']) expect(claudeModelFamily(model)).toBe('opus')
  expect(claudeModelFamily('claude-sonnet-5-5')).toBe('sonnet')
  expect(claudeModelFamily('opusplan')).toBeNull()
  expect(claudeModelFamily(undefined)).toBeNull()
})
