import { afterEach, describe, expect, it } from 'vitest'
import { addSecretForRedaction, countSecrets, hasSecretsToRedact, redactDeep, redactLogData, redactSecrets, resetRedactorForTest } from './redactor'

// Obviously fake values only.
const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const QUOTED = 'fake"pass\\word-NOT-REAL'

afterEach(() => resetRedactorForTest())

describe('306 redactor', () => {
  it('is a no-op until a value is stored', () => {
    expect(hasSecretsToRedact()).toBe(false)
    expect(redactSecrets(`x ${FAKE} y`)).toBe(`x ${FAKE} y`)
  })

  it('replaces the raw value with its name', () => {
    addSecretForRedaction('API_KEY', FAKE)
    expect(redactSecrets(`token=${FAKE}; again ${FAKE}`)).toBe('token=[secret:API_KEY]; again [secret:API_KEY]')
    expect(countSecrets(`${FAKE}${FAKE}`)).toBe(2)
  })

  it('catches the JSON-escaped, URL-encoded and base64 forms', () => {
    addSecretForRedaction('DB_PASS', QUOTED)
    const json = JSON.stringify({ out: `pw ${QUOTED}` })
    expect(json).not.toContain(QUOTED) // escaped in JSON: the raw form alone would miss it
    expect(redactSecrets(json)).toBe(JSON.stringify({ out: 'pw [secret:DB_PASS]' }))
    expect(redactSecrets(`u=${encodeURIComponent(QUOTED)}`)).toBe('u=[secret:DB_PASS]')
    const b64 = Buffer.from(QUOTED).toString('base64')
    expect(redactSecrets(`${b64}\n`)).toBe('[secret:DB_PASS]\n')
  })

  it('redacts a value inside a longer one whole (longest form first)', () => {
    addSecretForRedaction('SHORT', 'fake-abcdefgh')
    addSecretForRedaction('LONG', 'fake-abcdefgh-NOT-REAL-longer')
    expect(redactSecrets('fake-abcdefgh-NOT-REAL-longer')).toBe('[secret:LONG]')
  })

  it('redactDeep keeps identity when nothing matched and copies when something did', () => {
    addSecretForRedaction('API_KEY', FAKE)
    const clean = { a: 'x', b: ['y'] }
    expect(redactDeep(clean)).toBe(clean)
    const dirty = { title: 't', detail: `key ${FAKE}`, nested: { list: [FAKE] } }
    const out = redactDeep(dirty)
    expect(out).not.toBe(dirty)
    expect(JSON.stringify(out)).not.toContain(FAKE)
    expect(dirty.detail).toContain(FAKE) // input untouched
  })

  it('redactLogData covers strings, errors and objects', () => {
    addSecretForRedaction('API_KEY', FAKE)
    const err = new Error(`bad ${FAKE}`)
    const out = redactLogData([`a ${FAKE}`, err, { k: FAKE }, 3])
    expect(JSON.stringify(out.map((d) => (d instanceof Error ? `${d.message}${d.stack}` : d)))).not.toContain(FAKE)
    expect(out[3]).toBe(3)
  })
})

describe('306 r2 redactor: bounded matching, partial prefixes, boot pending', () => {
  it('F7: the longest accepted value (4096 chars, 3-byte characters) redacts in every form without throwing', () => {
    const long = `fake-${'€'.repeat(4091)}`
    addSecretForRedaction('LONG_KEY', long)
    const b64 = Buffer.from(long).toString('base64')
    expect(redactSecrets(`a ${long} b ${b64} c ${encodeURIComponent(long)}`)).toBe('a [secret:LONG_KEY] b [secret:LONG_KEY] c [secret:LONG_KEY]')
  })

  it('F3: partialSecretSuffix finds the longest tail that could start a stored value, and only that', async () => {
    const { partialSecretSuffix } = await import('./redactor')
    addSecretForRedaction('API_KEY', FAKE)
    expect(partialSecretSuffix('ls -la\n')).toBe(0)
    expect(partialSecretSuffix(`x=${FAKE.slice(0, 10)}`)).toBe(10)
    expect(partialSecretSuffix('prefix f')).toBe(1)
    expect(partialSecretSuffix(`whole ${FAKE}`)).toBe(0) // a whole value is redacted, not held
  })

  it('F4: ready only on SUCCESS; a rejected unlock stays blocked; markRedactionReady unblocks', async () => {
    const { setRedactionPending, redactionPending, redactionBlocked, whenRedactionReady, markRedactionReady } = await import('./redactor')
    let release!: () => void
    setRedactionPending(new Promise<void>((r) => { release = r }))
    expect(redactionPending()).toBe(true)
    expect(await whenRedactionReady(20)).toBe(false)
    release()
    expect(await whenRedactionReady(1000)).toBe(true)
    expect(redactionBlocked()).toBe(false)
    setRedactionPending(Promise.reject(new Error('keychain locked')))
    expect(await whenRedactionReady(1000)).toBe(false)
    expect({ pending: redactionPending(), blocked: redactionBlocked() }).toEqual({ pending: false, blocked: true })
    markRedactionReady()
    expect(redactionBlocked()).toBe(false)
  })

  it('F4 r4: a locked store changes no text (no blanket filter): only exact stored forms are replaced', async () => {
    const { markRedactionFailed } = await import('./redactor')
    markRedactionFailed()
    const json = JSON.stringify({ ok: true, name: 'STALE_KEY', path: '/Users/someone/project', id: 'b9553891-e79c-435b-ae6d-c1e5f8a52c23' })
    expect(redactSecrets(json)).toBe(json)
    expect(redactLogData(['pane 2e4899b2-2061-443d-945c-ce7c1af0e07d started'])).toEqual(['pane 2e4899b2-2061-443d-945c-ce7c1af0e07d started'])
  })
})

describe('306 r3 StreamRedactor (F7)', () => {
  it('redacts a value split across chunks, holds only a possible prefix, drops a dangling one at end', async () => {
    const { StreamRedactor } = await import('./redactor')
    addSecretForRedaction('API_KEY', FAKE)
    const s = new StreamRedactor()
    const out = [s.push(`a ${FAKE.slice(0, 7)}`), s.push(`${FAKE.slice(7)} b `), s.push(`c ${FAKE.slice(0, 5)}`), s.end()].join('')
    expect(out).toBe('a [secret:API_KEY] b c ')
    expect(s.redacted).toBe(1)
    expect(s.droppedTail).toBe(true)
  })

  it('a long encoded form split anywhere is still redacted whole', async () => {
    const { StreamRedactor } = await import('./redactor')
    const long = `fake-${'€'.repeat(4091)}`
    addSecretForRedaction('LONG_KEY', long)
    const enc = encodeURIComponent(long)
    for (const cut of [1, 100, Math.floor(enc.length / 2), enc.length - 1]) {
      const s = new StreamRedactor()
      const out = s.push(`x ${enc.slice(0, cut)}`) + s.push(`${enc.slice(cut)} y`) + s.end()
      expect(out, String(cut)).toBe('x [secret:LONG_KEY] y')
    }
  })

})
