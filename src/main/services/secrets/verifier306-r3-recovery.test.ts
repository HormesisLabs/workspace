import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import { SecretStore } from './store'
import { markRedactionFailed, markRedactionReady, resetRedactorForTest, StreamRedactor } from './redactor'
import { redactResponses } from './redact-response'
import { installSecretsApi } from './routes'
import express from 'express'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'

const FAKE = 'FAKE-306-RECOVERY-NOT-A-REAL-SECRET'
afterEach(() => resetRedactorForTest())

it('F4 recovery must preserve surviving grant identities on disk and after restart', async () => {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw306-r3-FAKE-')))
  const projectId = 'fake-project-306-recovery'
  const record = (name: string, enc: string) => ({ projectId, name, enc, last4: 'CRET', createdAt: '', updatedAt: '', lastUsedAt: null, consumers: [], scope: 'project', requesterPaneId: null, destinations: ['exec'], purpose: 'fixture', requestedBy: 'Verifier' })
  writeFileSync(join(dir, 'store.json'), JSON.stringify({ version: 1, requests: [], secrets: [record('GOOD_KEY', 'fake-good-ciphertext'), record('STALE_KEY', 'fake-bad-ciphertext')] }))
  const cipher = { available: () => true, encrypt: () => 'fake-good-ciphertext', decrypt: (s: string) => { if (s !== 'fake-good-ciphertext') throw new Error('fake undecryptable'); return FAKE } }
  const store = new SecretStore(dir, cipher)
  await store.ready(); expect(await store.unlockProblem()).not.toBeNull()
  markRedactionFailed()
  await store.revoke(projectId, 'STALE_KEY', { paneId: 'fake-pane', agent: 'Verifier' })
  expect(await store.unlockProblem()).toBeNull(); markRedactionReady()
  const disk = JSON.parse(readFileSync(join(dir, 'store.json'), 'utf8'))
  const fresh = new SecretStore(dir, cipher)
  const use = await fresh.checkUse(projectId, ['GOOD_KEY'], 'exec', { paneId: 'fake-pane', agent: 'Verifier' })
  expect({ projectId: disk.secrets[0].projectId, name: disk.secrets[0].name, usableAfterRestart: use.ok }).toEqual({ projectId, name: 'GOOD_KEY', usableAfterRestart: true })
})

it('F4 blocked API replies must remain parseable JSON', () => {
  markRedactionFailed()
  let body = ''
  const res = { send: (s: unknown) => { body = String(s); return res }, getHeader: () => 'application/json' }
  redactResponses({} as never, res as never, () => undefined)
  res.send(JSON.stringify({ ok: true, name: 'STALE_KEY', revoked: true }))
  let parsed = false
  try { JSON.parse(body); parsed = true } catch { /* report a boolean only */ }
  expect({ parsed }).toEqual({ parsed: true })
})

// Adapted from the verifier (the agent) per the PM's r4 ruling: there is no blanket stream filter any more. While the
// store is locked the secrets feature is OFF, so no secret can be injected into a child and no stream of it exists.
// The test now proves that: a locked store refuses exec before any spawn, and a value it cannot decrypt never runs.
it('F4 locked store: exec refuses before any spawn, so no unknown value can stream out', async () => {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw306-r3-locked-FAKE-')))
  const projectId = 'fake-project-306-locked'
  writeFileSync(join(dir, 'store.json'), JSON.stringify({ version: 1, requests: [], secrets: [{ projectId, name: 'STALE_KEY', enc: 'fake-bad-ciphertext', last4: 'CRET', createdAt: '', updatedAt: '', lastUsedAt: null, consumers: [], scope: 'project', requesterPaneId: null, destinations: ['exec'], purpose: 'fixture', requestedBy: 'Verifier' }] }))
  const cipher = { available: () => true, encrypt: () => 'x', decrypt: () => { throw new Error('fake undecryptable') } }
  const store = new SecretStore(dir, cipher)
  let spawned = 0
  const app = express(); app.use(express.json()); app.use(redactResponses)
  installSecretsApi(app, (_q, _r, next) => next(), {
    store, caller: () => ({ paneId: 'fake-pane', sessionId: 's', agent: 'Verifier', projectId }),
    project: () => ({ ok: true, projectId, projectName: 'Fixture', projectPath: dir }),
    raiseCard: () => ({ surfaced: true }), childEnv: () => ({}), log: () => undefined,
    run: async () => { spawned++; throw new Error('must not run') },
  })
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  try {
    const post = (path: string, body: unknown) => new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
        let text = ''; res.on('data', (b) => { text += b }); res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
      }); req.on('error', reject); req.end(JSON.stringify(body))
    })
    const exec = await post('/api/secrets/exec', { name: 'STALE_KEY', command: 'true' })
    const ask = await post('/api/secrets/requests', { name: 'NEW_KEY', purpose: 'p' })
    expect({ exec: exec.status, ask: ask.status, spawned, parsed: JSON.parse(exec.text).locked }).toEqual({ exec: 503, ask: 503, spawned: 0, parsed: true })
    // The StreamRedactor is only ever fed by a spawned child; with no spawn, nothing streamed.
    expect(new StreamRedactor().end()).toBe('')
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())) }
})
