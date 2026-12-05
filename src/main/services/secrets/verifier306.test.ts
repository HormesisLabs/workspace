import { mkdtempSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { SecretStore, type RequestInput } from './store'
import { addSecretForRedaction, resetRedactorForTest, redactSecrets } from './redactor'
import { writeEnvKey } from './env-file'
import { runWithSecrets, obviousPrint } from './exec'
import express from 'express'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { installSecretsApi } from './routes'
import { redactResponses } from './redact-response'
import { secretValueProblem } from '../../../shared/secrets'
import { spawn, execFileSync } from 'node:child_process'
import type { SpawnFn } from './exec'
import { trackTempDir } from '../../test-support/temp-dirs'

const root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw306-verifier-FAKE-')))
const FAKE = 'FAKE-VERIFIER-306-NOT-A-REAL-CREDENTIAL'
vi.mock('electron', () => ({ app: { getPath: () => root } }))
vi.mock('../settings', () => ({ getPerformancePrefsSync: () => ({ scrollbackMB: 16 }) }))
const cipher = { available: () => true, encrypt: (s: string) => Buffer.from(s).toString('hex'), decrypt: (s: string) => Buffer.from(s, 'hex').toString() }
const request: RequestInput = { projectId: 'fake-project', projectName: 'Fixture', name: 'FAKE_KEY', purpose: 'Fake fixture', scope: 'requester', destinations: ['exec'], requesterPaneId: 'fake-pane', requesterSessionId: 'fake-session', requestedBy: 'Fake verifier' }
const caller = { paneId: 'fake-pane', agent: 'Fake verifier' }

describe('306 independent security boundaries (fake fixtures only)', () => {
  it.runIf(process.platform !== 'win32')('F1 git check must fail closed when no ignore result is available', async () => {
    const dir = trackTempDir(mkdtempSync(join(root, 'git-failure-')))
    writeFileSync(join(dir, '.git'), 'gitdir: /not-a-real-306-git-directory\n')
    const result = await writeEnvKey({ projectPath: dir, file: '.env', key: 'FAKE_KEY', value: FAKE })
    expect({ ok: result.ok, fileWritten: existsSync(join(dir, '.env')) }).toEqual({ ok: false, fileWritten: false })
  })
  it('F2 adding a secret to an existing env file must restrict its permissions', async () => {
    const dir = trackTempDir(mkdtempSync(join(root, 'permissions-')))
    writeFileSync(join(dir, '.env'), 'NON_SECRET=1\n', { mode: 0o644 })
    await writeEnvKey({ projectPath: dir, file: '.env', key: 'FAKE_KEY', value: FAKE, checkIgnore: async () => 'ignored' })
    expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600)
  })
  it('F3 a PTY boundary must not persist a whole secret assembled from two chunks', async () => {
    resetRedactorForTest(); addSecretForRedaction('FAKE_KEY', FAKE)
    const j = await import('../scrollback-journal')
    j.appendScrollback('fake-split-pane', FAKE.slice(0, 15))
    j.appendScrollback('fake-split-pane', FAKE.slice(15) + '\n')
    await j.readScrollback('fake-split-pane')
    await j.flushAll()
    const disk = readFileSync(join(root, 'scrollback', 'fake-split-pane.log'), 'utf8')
    expect({ leaked: disk.includes(FAKE) }).toEqual({ leaked: false })
  })
  it.runIf(process.platform !== 'win32')('F4 a stored secret must not reach exec output before deferred startup loads the redactor', async () => {
    const dir = trackTempDir(mkdtempSync(join(root, 'boot-')))
    const oldStore = new SecretStore(dir, cipher)
    const r = await oldStore.request(request); await oldStore.submit(r.request.id, FAKE)
    resetRedactorForTest()
    const restarted = new SecretStore(dir, cipher)
    const app = express(); app.use(express.json()); app.use(redactResponses)
    installSecretsApi(app, (_q, _r, next) => next(), {
      store: restarted, caller: () => ({ ...caller, sessionId: 'fake-session', projectId: request.projectId }),
      project: () => ({ ok: true, projectId: request.projectId, projectName: 'Fixture', projectPath: dir }),
      raiseCard: () => ({ surfaced: true }), childEnv: () => ({ PATH: '/bin:/usr/bin' }), log: () => undefined,
    })
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve) => server.once('listening', resolve))
    writeFileSync(join(dir, 'print-env.cjs'), 'process.stdout.write(process.env.FAKE_KEY)')
    const command = `${process.execPath} ${join(dir, 'print-env.cjs')}`
    expect(obviousPrint(command, ['FAKE_KEY'])).toBeNull()
    const call = () => new Promise<string>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/api/secrets/exec', method: 'POST', headers: { 'content-type': 'application/json' } }, res => {
        let body = ''; res.on('data', b => { body += b }); res.on('end', () => resolve(body))
      }); req.on('error', reject); req.end(JSON.stringify({ name: 'FAKE_KEY', command }))
    })
    try {
      const before = await call()
      for (const item of await restarted.allForRedaction()) addSecretForRedaction(item.name, item.value)
      const after = await call()
      expect({ afterBootLoadLeaks: after.includes(FAKE) }).toEqual({ afterBootLoadLeaks: false })
      expect({ beforeBootLoadLeaks: before.includes(FAKE) }).toEqual({ beforeBootLoadLeaks: false })
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())) }
  })
  it('F5 revocation must invalidate an already-open rotation request', async () => {
    const store = new SecretStore(trackTempDir(mkdtempSync(join(root, 'revoke-'))), cipher)
    const r = await store.request(request); await store.submit(r.request.id, FAKE)
    const rotation = await store.rotate(request.projectId, 'FAKE_KEY', { ...caller, sessionId: 'fake-session', projectName: 'Fixture' })
    if (!rotation.ok) throw new Error('fixture rotation failed')
    await store.revoke(request.projectId, 'FAKE_KEY', caller)
    const late = await store.submit(rotation.request.id, FAKE + '-ROTATED')
    const use = await store.checkUse(request.projectId, ['FAKE_KEY'], 'exec', caller)
    expect({ lateAccepted: late.ok, usable: use.ok }).toEqual({ lateAccepted: false, usable: false })
  })
  it('F6 audit metadata must redact an already-stored value', async () => {
    const dir = trackTempDir(mkdtempSync(join(root, 'audit-')))
    const store = new SecretStore(dir, cipher)
    const r = await store.request(request); await store.submit(r.request.id, FAKE)
    addSecretForRedaction('FAKE_KEY', FAKE)
    await store.noteUse(request.projectId, ['FAKE_KEY'], caller, `exec command contains ${FAKE}`)
    expect({ leaked: readFileSync(join(dir, 'audit.jsonl'), 'utf8').includes(FAKE) }).toEqual({ leaked: false })
  })
  // Adopted from the verifier (the agent) with one change, per the PM's r2 ruling ("cap value size"): a 14,000-character
  // value is now REFUSED at entry, without echoing it; the longest value still accepted must redact without throwing.
  it('F7 an over-long value is refused without echo; the longest permitted one does not break redaction', () => {
    const tooLong = FAKE + '€'.repeat(14000)
    const problem = secretValueProblem(tooLong)
    expect(problem).not.toBeNull()
    expect(String(problem).includes(FAKE)).toBe(false)
    const value = FAKE + '€'.repeat(4096 - FAKE.length)
    expect(secretValueProblem(value)).toBeNull()
    resetRedactorForTest(); addSecretForRedaction('FAKE_KEY', value)
    let threw = false; let errorContainsValue = false
    try { redactSecrets(`value=${value}`) } catch (error) {
      threw = true; errorContainsValue = String(error).includes(value)
    }
    expect({ threw, errorContainsValue }).toEqual({ threw: false, errorContainsValue: false })
  })
  it.runIf(process.platform !== 'win32')('control: real ps argv is clean, app env unchanged, child stdout is redacted', async () => {
    resetRedactorForTest(); addSecretForRedaction('FAKE_KEY', FAKE)
    expect(process.env.FAKE_VERIFIER_ONLY_306).toBeUndefined()
    let commandLine = ''
    const spawnAndInspect: SpawnFn = (file, args, opts) => {
      const child = spawn(file, args, opts) // hermetic-env: opts is runWithSecrets' explicit child env (PATH + the fake secret only)
      commandLine = execFileSync('/bin/ps', ['-p', String(child.pid), '-o', 'command='], { env: {}, encoding: 'utf8' })
      return child
    }
    const result = await runWithSecrets({ command: 'sleep 0.2; printf %s "$FAKE_VERIFIER_ONLY_306"', cwd: root, env: { PATH: '/bin:/usr/bin' }, secrets: { FAKE_VERIFIER_ONLY_306: FAKE }, timeoutMs: 5000, spawn: spawnAndInspect })
    expect(commandLine).toContain('FAKE_VERIFIER_ONLY_306')
    expect(commandLine).not.toContain(FAKE)
    expect(process.env.FAKE_VERIFIER_ONLY_306).toBeUndefined()
    expect(result.stdout).toBe('[secret:FAKE_KEY]')
  })
})
