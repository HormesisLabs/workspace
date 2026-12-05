import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

import { parseNulEnv } from './login-env'

describe('parseNulEnv — the captured login environment', () => {
  it('parses NUL-separated records, values keeping = signs and newlines', () => {
    const raw = 'PATH=/opt/homebrew/bin:/usr/bin\0LESS=-R -F\0EQ=a=b=c\0MULTI=line1\nline2\0'
    const env = parseNulEnv(raw)
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin')
    expect(env.EQ).toBe('a=b=c') // only the FIRST = splits
    expect(env.MULTI).toBe('line1\nline2') // newlines inside values survive —
    // the reason for env -0 over env
  })

  it('drops malformed records instead of throwing', () => {
    const env = parseNulEnv('\0=nokey\0JUSTAKEY\0GOOD=yes\0')
    expect(env.GOOD).toBe('yes')
    expect(Object.keys(env)).toEqual(['GOOD'])
  })
})
