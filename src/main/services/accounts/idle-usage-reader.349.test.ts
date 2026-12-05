import { describe, expect, it } from 'vitest'
import { usageEnvironment, usageGaugeFromMessage, USAGE_ARGS } from './idle-usage-reader'

const message = { type: 'assistant', local_command_run: { command: 'usage' }, usage_report: { rate_limits: { limits: [
  { kind: 'session', percent: 70, resets_at: '2027-01-15T09:00:00Z' },
  { kind: 'weekly_all', percent: 98, resets_at: '2027-01-18T09:00:00Z' },
  { kind: 'weekly_scoped', percent: 5, resets_at: null },
] } } }

describe('349: official CLI usage transport', () => {
  it('keeps only the account plan windows and their known reset timestamps', () => {
    expect(usageGaugeFromMessage(message)).toEqual({ fiveHourUsed: 70, sevenDayUsed: 98,
      fiveHourResetsAt: Date.parse('2027-01-15T09:00:00Z'), sevenDayResetsAt: Date.parse('2027-01-18T09:00:00Z') })
    expect(usageGaugeFromMessage({ ...message, local_command_run: { command: 'something-else' } })).toBeNull()
    expect(usageGaugeFromMessage({ type: 'result', result: '98% used' })).toBeNull()
  })
  it('does not turn an unsupported, missing or invalid gauge into zero', () => {
    expect(usageGaugeFromMessage({ ...message, usage_report: { rate_limits: null } })).toBeNull()
    expect(usageGaugeFromMessage({ ...message, usage_report: { rate_limits: { limits: [{ kind: 'weekly_all', percent: -1 }] } } })).toBeNull()
    expect(usageGaugeFromMessage({ ...message, usage_report: { rate_limits: { limits: [{ kind: 'session', percent: 0 }] } } })).toMatchObject({ fiveHourUsed: 0, sevenDayUsed: null })
  })
  it('uses only its own config, never inherited account, API auth or Workspace hooks', () => {
    const env = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/other', ANTHROPIC_API_KEY: 'fixture', CLAUDE_CODE_OAUTH_TOKEN: 'fixture', HORMESIS_API_PORT: '7020', HORMESIS_PANE_ID: 'other' }
    const isolated = usageEnvironment({ id: 'a', fingerprint: 'fp', configDir: '/own' }, env)
    expect(isolated.CLAUDE_CONFIG_DIR).toBe('/own')
    expect(Object.keys(isolated).sort()).toEqual(['CLAUDE_CONFIG_DIR', 'PATH'])
    expect(usageEnvironment({ id: 'default', fingerprint: 'fp', configDir: null }, env).CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(USAGE_ARGS).toContain('/usage')
    expect(USAGE_ARGS).not.toContain('--disable-slash-commands')
    expect(USAGE_ARGS).toContain('{"disableAllHooks":true}')
  })
})
