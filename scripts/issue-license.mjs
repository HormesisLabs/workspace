#!/usr/bin/env node
/**
 * Issue a Hormesis Workspace license key.
 *
 * This is the REFERENCE IMPLEMENTATION of the signer — the hormesislabs.com
 * checkout webhook must produce byte-identical output (same payload field
 * order, same base64url, same Ed25519-over-raw-payload-bytes). Keep the two in
 * sync; `src/main/services/license.ts` is the verifier they must both satisfy.
 *
 * The private key NEVER lives in this repo. It is read from
 * HW_LICENSE_SIGNING_KEY (PEM contents) or --key <path>, defaulting to the
 * founder's local copy.
 *
 *   node scripts/issue-license.mjs --email buyer@example.com
 *   node scripts/issue-license.mjs --email me@x.com --years 100   # founder
 */
import { createPrivateKey, sign as edSign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(`--${name}`)
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const email = arg('email')
if (!email) {
  console.error('usage: issue-license.mjs --email <address> [--years N] [--key <pem path>]')
  process.exit(1)
}
const years = Number(arg('years', '1'))
const keyPath = arg('key', join(homedir(), '.hormesis', 'secrets', 'hw-license-signing.key'))

const pem = process.env.HW_LICENSE_SIGNING_KEY ?? readFileSync(keyPath, 'utf8')
const privateKey = createPrivateKey(pem)

const now = new Date()
const until = new Date(now)
until.setFullYear(until.getFullYear() + years)

// Field order is part of the signed bytes — do not reorder.
const payload = {
  v: 1,
  product: 'hormesis-workspace',
  email,
  plan: 'one-time',
  issuedAt: now.toISOString(),
  updatesUntil: until.toISOString(),
}

const b64url = (buf) =>
  buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const payloadBuf = Buffer.from(JSON.stringify(payload), 'utf8')
const sig = edSign(null, payloadBuf, privateKey)
const key = `HW1.${b64url(payloadBuf)}.${b64url(sig)}`

console.log(key)
console.error(`\nissued to ${email}, updates until ${payload.updatesUntil.slice(0, 10)}`)
