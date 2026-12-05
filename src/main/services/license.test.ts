import { describe, it, expect } from 'vitest'
import { generateKeyPairSync, sign as cryptoSign } from 'crypto'

// Mock electron before importing the module under test (app.getPath).
import { vi } from 'vitest'
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/hw-license-test' },
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
}))

import {
  verifyLicenseKey,
  computeStatus,
  classifyKeyFailure,
  TRIAL_MS,
  type LicensePayload,
} from './license'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString()

function b64url(b: Buffer): string {
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function issueKey(overrides: Partial<LicensePayload> = {}): string {
  const payload: LicensePayload = {
    v: 1,
    product: 'hormesis-workspace',
    email: 'buyer@example.com',
    plan: 'one-time',
    issuedAt: '2026-07-18T00:00:00Z',
    updatesUntil: '2027-07-18T00:00:00Z',
    ...overrides,
  }
  const buf = Buffer.from(JSON.stringify(payload), 'utf8')
  const sig = cryptoSign(null, buf, privateKey)
  return `HW1.${b64url(buf)}.${b64url(sig)}`
}

describe('verifyLicenseKey', () => {
  it('accepts a properly signed key and returns the payload', () => {
    const p = verifyLicenseKey(issueKey(), PEM)
    expect(p?.email).toBe('buyer@example.com')
    expect(p?.plan).toBe('one-time')
  })

  it('rejects a tampered payload (signature mismatch)', () => {
    const key = issueKey()
    
    // Re-encode a modified payload with the ORIGINAL signature.
    const forged = Buffer.from(JSON.stringify({
      v: 1, product: 'hormesis-workspace', email: 'thief@example.com',
      plan: 'one-time', issuedAt: '2026-07-18T00:00:00Z', updatesUntil: '2099-01-01T00:00:00Z',
    }), 'utf8')
    const forgedKey = `HW1.${b64url(forged)}.${key.split('.')[2]}`
    expect(verifyLicenseKey(forgedKey, PEM)).toBeNull()
  })

  it('rejects garbage, empty, and wrong-product keys', () => {
    expect(verifyLicenseKey('', PEM)).toBeNull()
    expect(verifyLicenseKey('HW1.abc.def', PEM)).toBeNull()
    expect(verifyLicenseKey('not-a-key', PEM)).toBeNull()
    const wrongProduct = issueKey({ product: 'other-app' as unknown as 'hormesis-workspace' })
    expect(verifyLicenseKey(wrongProduct, PEM)).toBeNull()
  })

  it('tolerates surrounding whitespace (paste artifacts)', () => {
    expect(verifyLicenseKey(`  ${issueKey()}\n`, PEM)?.email).toBe('buyer@example.com')
  })
})

describe('computeStatus', () => {
  const T0 = Date.parse('2026-07-18T12:00:00Z')

  it('reports trial with correct whole-days-left', () => {
    const s = computeStatus({ firstRunAt: new Date(T0).toISOString() }, T0 + 1000)
    expect(s.state).toBe('trial')
    expect(s.trialDaysLeft).toBe(7)
    const dayLeft = computeStatus(
      { firstRunAt: new Date(T0).toISOString() },
      T0 + TRIAL_MS - 60_000,
    )
    expect(dayLeft.state).toBe('trial')
    expect(dayLeft.trialDaysLeft).toBe(1)
  })

  it('reports expired after the trial window', () => {
    const s = computeStatus({ firstRunAt: new Date(T0).toISOString() }, T0 + TRIAL_MS + 1)
    expect(s.state).toBe('expired')
    expect(s.trialDaysLeft).toBe(0)
  })

  it('licensed key wins over an expired trial; updatesLapsed computed', () => {
    const store = { firstRunAt: new Date(T0 - TRIAL_MS * 10).toISOString(), licenseKey: issueKey() }
    const s = computeStatus(store, T0, PEM)
    expect(s.state).toBe('licensed')
    expect(s.email).toBe('buyer@example.com')
    expect(s.updatesLapsed).toBe(false)
    const later = computeStatus(store, Date.parse('2028-01-01T00:00:00Z'), PEM)
    expect(later.state).toBe('licensed') // runs forever
    expect(later.updatesLapsed).toBe(true) // updater stops offering
  })

  it('an invalid stored key falls back to trial math instead of bricking', () => {
    const s = computeStatus(
      { firstRunAt: new Date(T0).toISOString(), licenseKey: 'HW1.bogus.bogus' },
      T0 + 1000,
      PEM,
    )
    expect(s.state).toBe('trial')
  })
})

describe('classifyKeyFailure — a rejected key must say WHY', () => {
  // The classifier is diagnostic only. These tests pin BOTH halves of that:
  // it names the real failure, and it can never disagree with verifyLicenseKey
  // about whether a key is good.

  it('distinguishes an empty box from a bad key', () => {
    expect(classifyKeyFailure('', PEM)).toBe('empty')
    expect(classifyKeyFailure('   \n ', PEM)).toBe('empty')
  })

  it('calls a mis-paste malformed, not a forgery', () => {
    expect(classifyKeyFailure('not-a-key', PEM)).toBe('malformed')
    expect(classifyKeyFailure('HW1.onlyonepart', PEM)).toBe('malformed')
    // A truncated paste: the shape is right, the halves are cut.
    expect(classifyKeyFailure(issueKey().slice(0, 20), PEM)).toBe('malformed')
    // Trailing junk after the key — the classic "selected one character too many".
    expect(classifyKeyFailure(`${issueKey()} and more text`, PEM)).toBe('malformed')
  })

  it('calls an EDITED key a signature failure', () => {
    const key = issueKey()
    const forged = Buffer.from(
      JSON.stringify({
        v: 1,
        product: 'hormesis-workspace',
        email: 'thief@example.com',
        plan: 'one-time',
        issuedAt: '2026-07-18T00:00:00Z',
        updatesUntil: '2099-01-01T00:00:00Z',
      }),
      'utf8',
    )
    expect(classifyKeyFailure(`HW1.${b64url(forged)}.${key.split('.')[2]}`, PEM)).toBe('signature')
  })

  it('reports a wrong-product key only when it is genuinely SIGNED', () => {
    // Signed by us, but for another product → the human should be told that.
    expect(
      classifyKeyFailure(
        issueKey({ product: 'other-app' as unknown as 'hormesis-workspace' }),
        PEM,
      ),
    ).toBe('product')
  })

  it('never blames the product for an UNSIGNED payload that merely claims one', () => {
    // Anyone can write {product:'other-app'} into an unsigned blob. Saying
    // "this is for a different product" about it would be repeating a claim
    // nobody verified — signature is checked first, so this reads 'signature'.
    const lie = Buffer.from(JSON.stringify({ v: 1, product: 'other-app' }), 'utf8')
    expect(classifyKeyFailure(`HW1.${b64url(lie)}.${b64url(Buffer.alloc(64))}`, PEM)).toBe(
      'signature',
    )
  })

  it('flags a key issued for a newer payload version', () => {
    expect(classifyKeyFailure(issueKey({ v: 2 as unknown as 1 }), PEM)).toBe('version')
  })

  it('flags a signed key with no email on it', () => {
    expect(classifyKeyFailure(issueKey({ email: '' }), PEM)).toBe('payload')
  })

  it('CANNOT grant anything — it returns a reason, never a payload', () => {
    // Guard against the classifier ever drifting into a second, weaker gate:
    // for every key it is asked about, verifyLicenseKey stays the authority.
    const bad = ['', 'garbage', 'HW1.a.b', issueKey({ v: 2 as unknown as 1 })]
    for (const k of bad) {
      expect(verifyLicenseKey(k, PEM)).toBeNull()
      expect(typeof classifyKeyFailure(k, PEM)).toBe('string')
    }
    // And a genuinely valid key is still valid — the classifier is not on that path.
    expect(verifyLicenseKey(issueKey(), PEM)?.email).toBe('buyer@example.com')
  })
})
