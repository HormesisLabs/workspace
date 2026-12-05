import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import { SecretStore, usedPanesOf } from './store'
import { journalWithheld, markRedactionFailed, resetRedactorForTest, setSecretUsingPanes } from './redactor'
import { installSecretsApi } from './routes'
import express from 'express'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'

const FAKE = 'FAKE-306-R4-NOT-A-REAL-SECRET'
const cipher = { available: () => true, encrypt: () => 'fake-ciphertext', decrypt: () => FAKE }
afterEach(() => resetRedactorForTest())
function fixture(panes: string[] = []) {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw306-r4-FAKE-')))
  writeFileSync(join(dir, 'store.json'), JSON.stringify({ version: 1, requests: [], usedPanes: panes, secrets: [{ projectId: 'fake-project', name: 'FAKE_KEY', enc: 'fake-ciphertext', last4: 'CRET', createdAt: '', updatedAt: '', lastUsedAt: null, consumers: [], scope: 'project', requesterPaneId: null, destinations: ['exec'], purpose: 'fixture', requestedBy: 'Verifier' }] }))
  return { dir, store: new SecretStore(dir, cipher) }
}

it('F4 used-pane protection is persisted before an exec receives the value', async () => {
  const { dir, store } = fixture()
  let protectedAtUse = false
  const app = express(); app.use(express.json())
  installSecretsApi(app, (_q, _r, next) => next(), {
    store, caller: () => ({ paneId: 'fake-pane', sessionId: 'fake-session', agent: 'Verifier', projectId: 'fake-project' }),
    project: () => ({ ok: true, projectId: 'fake-project', projectName: 'Fixture', projectPath: dir }),
    raiseCard: () => ({ surfaced: true }), childEnv: () => ({}), log: () => undefined,
    run: async () => {
      // This is the injection boundary, before completion: a process exit now must not lose the exposure record.
      protectedAtUse = usedPanesOf(JSON.parse(readFileSync(join(dir, 'store.json'), 'utf8'))).includes('fake-pane')
      return { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, truncated: false, redacted: 0, durationMs: 0 }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((r) => server.once('listening', r))
  try {
    const status = await new Promise<number>((done, fail) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/api/secrets/exec', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
        res.resume(); res.on('end', () => done(res.statusCode ?? 0))
      }); req.on('error', fail); req.end(JSON.stringify({ name: 'FAKE_KEY', command: 'true' }))
    })
    expect({ status, protectedAtUse, recordedAfterCompletion: (await store.usedPanes()).includes('fake-pane') }).toEqual({ status: 200, protectedAtUse: true, recordedAfterCompletion: true })
  } finally { await new Promise<void>((r) => server.close(() => r())) }
})

it('F4 an older exposed pane stays protected after the 501st distinct pane uses a secret', async () => {
  const prior = Array.from({ length: 500 }, (_, i) => `fake-old-pane-${i}`)
  const { dir, store } = fixture(prior)
  await store.noteUse('fake-project', ['FAKE_KEY'], { paneId: 'fake-new-pane', agent: 'Verifier' }, 'exec')
  resetRedactorForTest() // next boot: redactor cannot unlock
  setSecretUsingPanes(usedPanesOf(JSON.parse(readFileSync(join(dir, 'store.json'), 'utf8'))))
  markRedactionFailed()
  expect({ oldPaneHeld: journalWithheld(prior[499]), newPaneHeld: journalWithheld('fake-new-pane') }).toEqual({ oldPaneHeld: true, newPaneHeld: true })
})
