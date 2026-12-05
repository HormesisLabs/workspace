import { afterEach, describe, expect, it } from 'vitest'
import { addSecretForRedaction, resetRedactorForTest } from '../secrets/redactor'
import { exportRedact } from './export-redact'

const FAKE_KEY = ['sk', 'live', '51HXYZsecretvalue0001'].join('_')

afterEach(() => resetRedactorForTest())

describe('529 the export redactor never emits a secret or its name', () => {
  it('a known secret in a message and in a last-message tail becomes [redacted], with no name anywhere', () => {
    addSecretForRedaction('STRIPE_LIVE_KEY', FAKE_KEY)
    const message = `Use ${FAKE_KEY} for the charge test.`
    const tail = `…done. Key was ${encodeURIComponent(FAKE_KEY)} and base64 ${Buffer.from(FAKE_KEY).toString('base64')}`
    for (const t of [message, tail]) {
      const out = exportRedact(t, '/Users/someone/Library/Application Support/hormesis-workspace', '/Users/someone')
      expect(out).not.toContain(FAKE_KEY)
      expect(out).not.toContain('STRIPE_LIVE_KEY')
      expect(out).toContain('[redacted]')
    }
  })

  it('URL credentials, the userData path and the home folder do not leave', () => {
    const out = exportRedact('clone https://bob:hunter2pass@git.example.com/r.git; logs in /Users/someone/Library/Application Support/hormesis-workspace/logs; repo /Users/someone/Work/x', '/Users/someone/Library/Application Support/hormesis-workspace', '/Users/someone')
    expect(out).toBe('clone https://[redacted]@git.example.com/r.git; logs in <workspace data>/logs; repo ~/Work/x')
  })
})
