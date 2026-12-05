/**
 * 661 (a) (ToneHill, 16-19 Nov): the approved monitor `tonehill-review` failed every 30 min with "env not set in your
 * login environment: ASC_ISSUER_ID" while that secret sat in the project vault. A monitor may now DECLARE vault secrets
 * by name; a run takes them through the same grant check as workspace.secrets.exec, its output is redacted by the same
 * redactor, and a secret that cannot be used fails the run naming the secret and its fix.
 * Fakes only: no real value is read here.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { canonicalManifest, parseMonitorManifest, type MonitorManifest } from '../../../shared/monitors'
import { resetRedactorForTest } from '../secrets/redactor'
import { SecretStore, type RequestInput, type SecretCipher } from '../secrets/store'
import { approvalHeader } from './approval'
import { bundleHash, MONITORS_DIR } from './bundle'
import { runMonitor } from './process'
import { monitorSecretsFrom } from './vault-secrets'

const FAKE = 'fake-issuer-TEST-0000-NOT-REAL'
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join(''), 'utf8').toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString('utf8')].reverse().join(''),
}
const cronOk = () => null
const raw = { name: 'tonehill-review', script: 'review.sh', schedule: { every: '30m' }, tz: 'Europe/Bucharest' }
const parse = (over: Record<string, unknown> = {}) => parseMonitorManifest({ ...raw, ...over }, 'tonehill-review', cronOk)
const M = (over: Record<string, unknown> = {}): MonitorManifest => { const r = parse(over); if (!r.ok) throw new Error(r.errors.join('; ')); return r.manifest }

let root: string
let vault: string
let store: SecretStore
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw661-mon-'))
  vault = mkdtempSync(join(tmpdir(), 'hw661-vault-'))
  mkdirSync(join(root, MONITORS_DIR), { recursive: true })
  store = new SecretStore(vault, cipher)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(vault, { recursive: true, force: true }); resetRedactorForTest() })

const ask = (over: Partial<RequestInput> = {}): RequestInput => ({
  projectId: 'tp', projectName: 'ToneHill', name: 'ASC_ISSUER_ID', purpose: 'App Store Connect reviews', scope: 'project',
  destinations: ['exec'], requesterPaneId: 'pane-will', requesterSessionId: 'sess-will', requestedBy: 'Will G.', ...over,
})
async function stored(over: Partial<RequestInput> = {}, value = FAKE): Promise<void> {
  const { request } = await store.request(ask(over))
  expect(await store.submit(request.id, value)).toMatchObject({ ok: true })
}
function script(body: string): void {
  const p = join(root, MONITORS_DIR, 'review.sh')
  writeFileSync(p, `#!/bin/sh\n${body}\n`)
  chmodSync(p, 0o755)
}
const stdin = { cursor: null, pendingEntities: {}, scheduledFor: '2026-11-19T10:00:00Z', periodOf: '2026-11-19' }
const run = (m: MonitorManifest, projectId = 'tp') =>
  runMonitor({ manifest: m, snapshotRoot: root, projectRoot: root, stdin, loginEnv: { PATH: process.env.PATH }, takeSecrets: monitorSecretsFrom(store, projectId, m.name) })
const audit = () => readFileSync(join(vault, 'audit.jsonl'), 'utf8')

describe('661: a monitor declares vault secrets (manifest)', () => {
  it('keeps the names, sorted; a manifest without them is unchanged (approved hashes stay valid)', () => {
    expect(parse({ secrets: ['B_TOKEN', 'ASC_ISSUER_ID'] })).toMatchObject({ ok: true, manifest: { secrets: ['ASC_ISSUER_ID', 'B_TOKEN'] } })
    expect(canonicalManifest(M())).not.toContain('secrets')
    expect(canonicalManifest(M({ secrets: [] }))).toBe(canonicalManifest(M()))
  })

  it('refuses what is not a list of names, a name also listed in env, and more than 10', () => {
    for (const bad of [{ ASC_ISSUER_ID: 'x' }, ['lower'], ['A B'], [3], 'ASC_ISSUER_ID', Array.from({ length: 11 }, (_, i) => `S_${i}`)]) {
      const r = parse({ secrets: bad })
      expect(r.ok, JSON.stringify(bad)).toBe(false)
      if (!r.ok) expect(r.errors.join('\n')).toContain('secrets:')
    }
    const both = parse({ env: ['ASC_ISSUER_ID'], secrets: ['ASC_ISSUER_ID'] })
    expect(both.ok).toBe(false)
    if (!both.ok) expect(both.errors.join('\n')).toMatch(/ASC_ISSUER_ID.*both/)
  })

  it('adding a secret to an approved monitor changes the bundle hash: it stops and asks again', () => {
    const files = [{ rel: `${MONITORS_DIR}/review.sh`, bytes: Buffer.from('echo') }]
    expect(bundleHash(M({ secrets: ['ASC_ISSUER_ID'] }), files)).not.toBe(bundleHash(M(), files))
    expect(bundleHash(M({ secrets: ['ASC_ISSUER_ID', 'B_TOKEN'] }), files)).not.toBe(bundleHash(M({ secrets: ['ASC_ISSUER_ID'] }), files))
  })

  it('the approval card names each secret', () => {
    const files = [{ rel: `${MONITORS_DIR}/review.sh`, bytes: 1, lines: 1, sha256: 'a'.repeat(64), crlf: false }]
    const req = (m: MonitorManifest) => ({ projectId: 'tp', projectName: 'ToneHill', manifest: m, bundleHash: 'h', files: [], notPinned: [], preview: null, nextRuns: [], changed: false })
    const line = (m: MonitorManifest) => approvalHeader(req(m), files).split('\n').find((l) => l.includes('Vault secrets'))
    expect(line(M({ secrets: ['B_TOKEN', 'ASC_ISSUER_ID'] }))).toMatch(/Vault secrets.*`ASC_ISSUER_ID`, `B_TOKEN`/)
    expect(line(M())).toMatch(/Vault secrets.*none/)
  })
})

describe('661: a run takes its declared secrets from the vault', () => {
  it('the incident: a secret that is only in the vault reaches the script; the card never holds the value; the use is audited', async () => {
    await stored()
    script(`printf '{"status":"OK","summary":"issuer %s"}' "$ASC_ISSUER_ID"`)
    const r = await run(M({ secrets: ['ASC_ISSUER_ID'] }))
    expect(r.result).toMatchObject({ ok: true, card: { status: 'OK', summary: 'issuer [secret:ASC_ISSUER_ID]' } })
    expect(JSON.stringify(r)).not.toContain(FAKE)
    const lines = audit().trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.at(-1)).toMatchObject({ event: 'use', projectId: 'tp', name: 'ASC_ISSUER_ID', agent: 'monitor tonehill-review', paneId: null, detail: expect.stringContaining('monitor run') })
    expect(audit()).not.toContain(FAKE)
  })

  it('a failing script that prints the secret on stderr: the tail is redacted, also when the value straddles the kept tail', async () => {
    await stored()
    script(`printf 'pad%.0s' $(seq 1 400) >&2; echo "401 for $ASC_ISSUER_ID" >&2; printf 'x%.0s' $(seq 1 790) >&2; exit 1`)
    const r = await run(M({ secrets: ['ASC_ISSUER_ID'] }))
    expect(r.result).toMatchObject({ ok: false, error: 'exit 1' })
    expect(JSON.stringify(r)).not.toContain(FAKE)
    for (let n = 8; n < FAKE.length; n++) expect(JSON.stringify(r)).not.toContain(FAKE.slice(-n))
    expect(audit().trim().split('\n').map((l) => JSON.parse(l)).at(-1)).toMatchObject({ event: 'use', detail: expect.stringContaining('exit 1') })
  })

  it('a missing secret fails the run before anything is spawned, naming the secret and the fix', async () => {
    script(`echo ran > "${join(root, 'ran')}"; echo '{"status":"OK"}'`)
    const r = await run(M({ secrets: ['ASC_ISSUER_ID'] }))
    expect(r.result.ok).toBe(false)
    if (!r.result.ok) {
      expect(r.result.error).toContain('ASC_ISSUER_ID')
      expect(r.result.error).toContain('workspace.secrets.request')
      expect(r.result.error).not.toContain('login environment')
    }
    expect(() => readFileSync(join(root, 'ran'))).toThrow()
    expect(audit()).toContain('"denied"')
  })

  it('same grant checks as exec: another project, a requester-scoped secret and a file secret are refused by name', async () => {
    await stored()
    script(`echo '{"status":"OK"}'`)
    const other = await run(M({ secrets: ['ASC_ISSUER_ID'] }), 'another-project')
    expect(other.result).toMatchObject({ ok: false, error: expect.stringContaining('ASC_ISSUER_ID') })
    await stored({ name: 'ONLY_WILL', scope: 'requester' }, 'fake-scoped-TEST-1111-NOT-REAL')
    const scoped = await run(M({ secrets: ['ONLY_WILL'] }))
    expect(scoped.result).toMatchObject({ ok: false, error: expect.stringMatching(/ONLY_WILL.*scoped/) })
    const { request } = await store.request(ask({ name: 'ASC_KEY', type: 'file' }))
    expect(await store.submitFile(request.id, { fileName: 'key.json', bytes: Buffer.from('{"fake":"fake-file-TEST-2222-NOT-REAL"}\n'), fields: {} })).toMatchObject({ ok: true })
    const file = await run(M({ secrets: ['ASC_KEY'] }))
    expect(file.result).toMatchObject({ ok: false, error: expect.stringMatching(/ASC_KEY.*file/) })
  })

  it('r2 (review FAIL r1): a stored secret without the exec destination is not a dead end: the failure names the ask, the human allows it, the next run works', async () => {
    await stored({ destinations: ['env-file'], envFile: '.env' })
    script(`printf '{"status":"OK","summary":"issuer %s"}' "$ASC_ISSUER_ID"`)
    const refused = await run(M({ secrets: ['ASC_ISSUER_ID'] }))
    expect(refused.result.ok).toBe(false)
    if (!refused.result.ok) {
      expect(refused.result.error).toMatch(/ASC_ISSUER_ID was not granted for exec/)
      expect(refused.result.error).toMatch(/workspace\.secrets\.request\(\{ name: "ASC_ISSUER_ID", purpose, destinations: \["exec"\] \}\)/)
      expect(refused.result.error).toMatch(/one click/)
    }
    // That call is a working flow: it opens the human's click ask (no value), and only his Allow adds the destination.
    const asked = await store.askGrant(ask({ destinations: ['exec'] }))
    expect(asked).toMatchObject({ ok: true, request: { kind: 'grant', adds: ['exec'] } })
    expect((await run(M({ secrets: ['ASC_ISSUER_ID'] }))).result.ok).toBe(false)
    if (asked?.ok) expect(await store.grantAllow(asked.request.id)).toMatchObject({ ok: true })
    expect((await run(M({ secrets: ['ASC_ISSUER_ID'] }))).result).toMatchObject({ ok: true, card: { summary: 'issuer [secret:ASC_ISSUER_ID]' } })
  })

  it('a manifest with secrets and no vault port fails closed', async () => {
    script(`echo '{"status":"OK"}'`)
    const m = M({ secrets: ['ASC_ISSUER_ID'] })
    const r = await runMonitor({ manifest: m, snapshotRoot: root, projectRoot: root, stdin, loginEnv: { PATH: process.env.PATH } })
    expect(r.result).toMatchObject({ ok: false, error: expect.stringContaining('ASC_ISSUER_ID') })
  })

  it('a monitor without secrets never touches the vault', async () => {
    script(`echo '{"status":"OK"}'`)
    const r = await run(M())
    expect(r.result).toMatchObject({ ok: true })
    expect(() => audit()).toThrow()
  })
})
