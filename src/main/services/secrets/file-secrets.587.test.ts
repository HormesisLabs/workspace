import express, { type Request } from 'express'
import type { AddressInfo } from 'node:net'
import { request as httpRequest, type Server } from 'node:http'
import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installSecretsApi, type SecretsApiHost } from './routes'
import { redactResponses } from './redact-response'
import { SecretStore, type SecretCipher, type SecretRequest } from './store'
import { addSecretForRedaction, resetRedactorForTest } from './redactor'
import { runWithSecrets, type ExecInput } from './exec'
import { EXEC_SUPERVISOR } from './exec-supervisor'
import { SecretExecRuns } from './exec-runs'

/**
 * 587: a secret that is a FILE (an App Store Connect .p8 with its Key ID and Issuer ID, a service-account JSON). Driven
 * through the entry points that exist on the base: the HTTP routes an agent calls, the store the human's Save writes to,
 * runWithSecrets (the exec lifetime from 533) and its IPC watchdog. Three things are proved:
 *   - the content never reaches the agent: no route body, log, audit line or store byte holds any of it;
 *   - the temporary copy is gone after a normal exit, a kill (timeout, owner stop), Workspace's crash and the watchdog's;
 *   - it is 0600 inside a 0700 folder.
 * Every key is generated here; none is a credential.
 */

const posix = process.platform !== 'win32'
const ISSUER = '69a6de7e-1234-47e3-e053-5b8c7c11a4d1'
const p8 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join('')).toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString()].reverse().join(''),
}

/** Every 16-character window of the key's base64 body, plus the whole PEM: none may appear where an agent can read. */
function keyBytes(pem: string): string[] {
  const body = pem.split('\n').filter((l) => l && !l.startsWith('-----')).join('')
  const windows = new Set<string>([pem.trim()])
  for (let i = 0; i + 16 <= body.length; i += 4) windows.add(body.slice(i, i + 16))
  return [...windows]
}
function expectNoKey(haystack: string, pem: string) {
  for (const w of keyBytes(pem)) if (haystack.includes(w)) throw new Error(`key material reached an agent-visible surface: …${w.slice(0, 6)}…`)
}

async function waitFor(path: string, ms = 3000): Promise<void> {
  for (let n = 0; n < ms / 10 && !existsSync(path); n++) await new Promise((r) => setTimeout(r, 10))
  expect(existsSync(path)).toBe(true)
}

const temps: string[] = []
const temp = (prefix: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d }
afterEach(() => { resetRedactorForTest(); for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('587 the routes: a file secret is asked for, set by the human and used by name', () => {
  let dir: string, project: string, root: string, server: Server, base: string, store: SecretStore
  let cards: Array<{ request: SecretRequest }>, logs: string[]
  const bodies: string[] = []

  beforeEach(async () => {
    dir = temp('hw587-routes-'); project = temp('hw587-proj-'); root = join(temp('hw587-files-'), 'root')
    store = new SecretStore(join(dir, 'secrets'), cipher)
    cards = []; logs = []; bodies.length = 0
    const host: SecretsApiHost = {
      store,
      caller: (req: Request) => ({ paneId: req.header('x-pane') ?? null, sessionId: 's-a', agent: 'Nora', projectId: req.header('x-project') ?? null }),
      project: (_req, explicit) => (explicit ?? 'p1') === 'p1' ? { ok: true, projectId: 'p1', projectName: 'ToneHill', projectPath: project } : { ok: false, error: 'no project' },
      raiseCard: (request) => { cards.push({ request }); return { surfaced: true } },
      childEnv: () => ({ PATH: '/usr/bin:/bin' }),
      log: (l) => logs.push(l),
      execRuns: new SecretExecRuns(undefined, (l) => logs.push(l)),
      filesRoot: () => root,
    } as SecretsApiHost
    const app = express()
    app.use(express.json())
    app.use(redactResponses)
    app.use((_req, res, next) => { const send = res.send.bind(res); res.send = ((b?: unknown) => { bodies.push(String(b)); return send(b) }) as typeof res.send; next() })
    installSecretsApi(app, (_q, _s, next) => next(), host)
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterEach(async () => { await new Promise((r) => server.close(r)) })

  const call = (path: string, body?: unknown) => new Promise<{ status: number; json: Record<string, unknown> }>((done, fail) => {
    const req = httpRequest(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', 'x-pane': 'pane-a', 'x-project': 'p1' } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => done({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
    })
    req.on('error', fail)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })

  it('a typed App Store Connect request carries its type and the proposed path; files go to commands only', async () => {
    const r = await call('/api/secrets/requests', { name: 'ASC_KEY', purpose: 'upload TestFlight builds', type: 'app-store-connect', path: '~/Downloads/AuthKey_*.p8' })
    expect(r.status).toBe(200)
    expect(cards[0].request).toMatchObject({ name: 'ASC_KEY', type: 'app-store-connect', proposedPath: '~/Downloads/AuthKey_*.p8', destinations: ['exec'] })
    expect((await call('/api/secrets/requests', { name: 'GCP_SA', purpose: 'deploy', type: 'file', destinations: ['env-file'] })).status).toBe(400)
    expect((await call('/api/secrets/requests', { name: 'TOKEN', purpose: 'x', path: '~/token.txt' })).status).toBe(400)
    expect((await call('/api/secrets/requests', { name: 'TOKEN', purpose: 'x', type: 'folder' })).status).toBe(400)
    const audit = readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8')
    expect(audit).toContain('App Store Connect key')
  })

  it.runIf(posix)('exec gets $NAME as the path of a private copy plus the fields; the content never reaches the agent; the copy is gone after', async () => {
    const pem = p8()
    const r = await call('/api/secrets/requests', { name: 'ASC_KEY', purpose: 'upload TestFlight builds', type: 'app-store-connect', path: '~/Downloads/AuthKey_*.p8' })
    const set = await store.submitFile(String(r.json.requestId), { fileName: 'AuthKey_ABC123DEFG.p8', bytes: Buffer.from(pem), fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    expect(set).toMatchObject({ ok: true, rotated: false })

    const used = await call('/api/secrets/exec', {
      name: 'ASC_KEY',
      command: 'test -f "$ASC_KEY" && wc -c < "$ASC_KEY" | tr -d " " && [ "$ASC_KEY_KEY_ID" = ABC123DEFG ] && [ ${#ASC_KEY_ISSUER_ID} = 36 ] && basename "$ASC_KEY"',
    })
    expect(used.status).toBe(200)
    expect(used.json).toMatchObject({ state: 'exited', exitCode: 0, stdout: `${Buffer.byteLength(pem)}\nAuthKey_ABC123DEFG.p8\n`, secretFiles: 'removed' })
    expect(readdirSync(root)).toEqual([])

    // An obvious print of the file is refused; a print the speed bump misses comes back redacted.
    const printed = await call('/api/secrets/exec', { name: 'ASC_KEY', command: 'cat "$ASC_KEY"' })
    expect(printed.status).toBe(400)
    expect(String(printed.json.error)).toContain('prints the file')
    const sneaky = await call('/api/secrets/exec', { name: 'ASC_KEY', command: 'sed -n p "$ASC_KEY"' })
    expect(sneaky.status).toBe(200)
    expect(String(sneaky.json.stdout)).toContain('[secret:ASC_KEY]')

    const list = await call('/api/secrets')
    expect((list.json.secrets as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'ASC_KEY', type: 'app-store-connect', fileName: 'AuthKey_ABC123DEFG.p8', last4: '••••' })

    const audit = readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8')
    expect(audit).toMatch(/"event":"set".*AuthKey_ABC123DEFG\.p8/)
    expect(audit).toMatch(/"event":"use".*temporary file removed/)
    expectNoKey([...bodies, ...logs, audit, readFileSync(join(dir, 'secrets', 'store.json'), 'utf8')].join('\n'), pem)
  })

  it.runIf(posix)('a field env name that collides with another secret is refused before anything runs', async () => {
    const a = await call('/api/secrets/requests', { name: 'ASC_KEY', purpose: 'p', type: 'app-store-connect' })
    await store.submitFile(String(a.json.requestId), { fileName: 'AuthKey_ABC123DEFG.p8', bytes: Buffer.from(p8()), fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    const b = await call('/api/secrets/requests', { name: 'ASC_KEY_KEY_ID', purpose: 'p' })
    await store.submit(String(b.json.requestId), 'fake-value-587-NOT-REAL')
    addSecretForRedaction('ASC_KEY_KEY_ID', 'fake-value-587-NOT-REAL')
    const r = await call('/api/secrets/exec', { names: ['ASC_KEY', 'ASC_KEY_KEY_ID'], command: 'touch ran' })
    expect(r.status).toBe(400)
    expect(existsSync(join(project, 'ran'))).toBe(false)
  })
})

describe('587 the store: one secret, three fields, kept to its project', () => {
  let dir: string, store: SecretStore
  beforeEach(() => { dir = temp('hw587-store-'); store = new SecretStore(join(dir, 'secrets'), cipher) })
  const ask = async (name: string, type?: 'file' | 'app-store-connect') => (await store.request({
    projectId: 'p1', projectName: 'ToneHill', name, purpose: 'p', scope: 'project', destinations: ['exec'],
    requesterPaneId: 'pane-a', requesterSessionId: 's-a', requestedBy: 'Nora', ...(type ? { type } : {}),
  })).request

  it('refuses over 1 MB, a typed value for a file and a file for a typed value; nothing is stored', async () => {
    const r = await ask('GCP_SA', 'file')
    expect(await store.submitFile(r.id, { fileName: 'sa.json', bytes: Buffer.alloc(1024 * 1024 + 1, 1), fields: {} })).toMatchObject({ ok: false, error: expect.stringContaining('1 MB') })
    expect(await store.submit(r.id, 'fake-value-587-NOT-REAL')).toMatchObject({ ok: false })
    expect(await store.has('p1', 'GCP_SA')).toBe(false)
    const t = await ask('TOKEN')
    expect(await store.submitFile(t.id, { fileName: 'sa.json', bytes: Buffer.from('{"a":1}'), fields: {} })).toMatchObject({ ok: false })
    expect(await store.has('p1', 'TOKEN')).toBe(false)
  })

  it('uses come back as a file, never as an env value; env-file and Railway are refused; a rotation asks for a file again', async () => {
    const pem = p8()
    const r = await ask('ASC_KEY', 'app-store-connect')
    await store.submitFile(r.id, { fileName: 'AuthKey_ABC123DEFG.p8', bytes: Buffer.from(pem), fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    const use = await store.checkUse('p1', ['ASC_KEY'], 'exec', { paneId: 'pane-a', agent: 'Nora' })
    expect(use.ok).toBe(true)
    if (!use.ok) return
    expect(use.values.ASC_KEY).toBeUndefined()
    expect(use.files.ASC_KEY).toMatchObject({ fileName: 'AuthKey_ABC123DEFG.p8', fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    expect(use.files.ASC_KEY.bytes.toString('utf8')).toBe(pem)
    await store.noteUse('p1', ['ASC_KEY'], { paneId: 'pane-a', agent: 'Nora' }, 'exec', use.auth)
    expect(await store.checkUse('p1', ['ASC_KEY'], 'env-file', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ ok: false, status: 403 })
    const rot = await store.rotate('p1', 'ASC_KEY', { paneId: 'pane-a', sessionId: 's-a', agent: 'Nora', projectName: 'ToneHill' })
    expect(rot).toMatchObject({ ok: true, request: { kind: 'rotate', type: 'app-store-connect' } })
    if (!rot.ok) return
    expect(await store.submit(rot.request.id, 'fake-value-587-NOT-REAL')).toMatchObject({ ok: false })
    expect(await store.submitFile(rot.request.id, { fileName: 'AuthKey_NEW0000002.p8', bytes: Buffer.from(p8()), fields: { KEY_ID: 'NEW0000002', ISSUER_ID: ISSUER } })).toMatchObject({ ok: true, rotated: true })
  })

  it('a file secret is not shared with other projects, by the human or by a lead (it stays in its project)', async () => {
    const r = await ask('ASC_KEY', 'app-store-connect')
    await store.submitFile(r.id, { fileName: 'AuthKey_ABC123DEFG.p8', bytes: Buffer.from(p8()), fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    expect(await store.orgPromote('p1', 'ASC_KEY', 'all')).toMatchObject({ ok: false, error: expect.stringContaining('file') })
    expect(await store.agentShare({ projectId: 'p1', name: 'ASC_KEY', toProjects: ['p2'], agent: 'Will', paneId: 'lead' })).toMatchObject({ ok: false, status: 409 })
  })
})

describe.runIf(posix)('587 the temporary copy lives exactly as long as its command', () => {
  const file = () => ({ F: { fileName: 'AuthKey_ABC123DEFG.p8', bytes: Buffer.from(p8()) } })
  const input = (cwd: string, root: string, command: string, extra: Partial<ExecInput> = {}): ExecInput => ({
    command, cwd, env: { PATH: '/usr/bin:/bin' }, secrets: {}, files: file(), filesRoot: root, timeoutMs: 5000, supervised: true, ...extra,
  })

  it('0600 in a 0700 folder while it runs; gone after a normal exit', async () => {
    const cwd = temp('hw587-run-'); const root = join(temp('hw587-root-'), 'r')
    const done = runWithSecrets(input(cwd, root, 'printf %s "$F" > where; sleep 0.6'))
    await waitFor(join(cwd, 'where'))
    await new Promise((r) => setTimeout(r, 50))
    const path = readFileSync(join(cwd, 'where'), 'utf8')
    expect(path.startsWith(root)).toBe(true)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    for (let d = dirname(path); d.length >= root.length; d = dirname(d)) expect(statSync(d).mode & 0o777).toBe(0o700)
    const result = await done
    expect(result).toMatchObject({ exitCode: 0, secretFiles: 'removed' })
    expect(existsSync(path)).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })

  it('gone after a timeout kill and after the owner stops it', async () => {
    const cwd = temp('hw587-kill-'); const root = join(temp('hw587-root-'), 'r')
    const timedOut = await runWithSecrets(input(cwd, root, 'printf %s "$F" > where; sleep 5', { timeoutMs: 500 }))
    expect(timedOut.timedOut).toBe(true)
    expect(existsSync(readFileSync(join(cwd, 'where'), 'utf8'))).toBe(false)
    const controller = new AbortController()
    const stopped = runWithSecrets(input(cwd, root, 'printf %s "$F" > where2; sleep 5', { signal: controller.signal }))
    await waitFor(join(cwd, 'where2'))
    controller.abort()
    await stopped
    expect(existsSync(readFileSync(join(cwd, 'where2'), 'utf8'))).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })

  it('a root that cannot be made private (a planted symlink) refuses the run: nothing starts, nothing is written', async () => {
    const cwd = temp('hw587-norun-'); const d = temp('hw587-link-')
    mkdirSync(join(d, 'real'))
    symlinkSync(join(d, 'real'), join(d, 'root'))
    const r = await runWithSecrets(input(cwd, join(d, 'root'), 'touch ran'))
    expect(r).toMatchObject({ exitCode: null, killReason: 'start-error' })
    expect(r.stderr).toContain('temporary secret files')
    expect(existsSync(join(cwd, 'ran'))).toBe(false)
    expect(readdirSync(join(d, 'real'))).toEqual([])
  })

  it('gone when Workspace itself is SIGKILLed: the watchdog removes it after killing the group', async () => {
    const cwd = temp('hw587-crash-')
    const run = join(temp('hw587-root-'), 'run-crash')
    mkdirSync(join(run, 'F'), { recursive: true, mode: 0o700 })
    writeFileSync(join(run, 'F', 'AuthKey_ABC123DEFG.p8'), 'synthetic', { mode: 0o600 })
    // A sacrificial owner stands in for Electron (as 533's crash test); every environment is synthetic. r2: the folder
    // goes to the watchdog first (`cleanup`), and the run starts on its `cleanup-owned` (exec.ts writes the copy then).
    const ownerSource = `const {spawn}=require('node:child_process');
      const w=spawn(process.execPath,['-e',${JSON.stringify(EXEC_SUPERVISOR)}],{env:{PATH:'/bin:/usr/bin',F:process.argv[2]},stdio:['ignore','ignore','ignore','ipc']});
      w.on('message',m=>{if(m.type==='pid'){w.send({type:'commit'});process.send(m)}
        if(m.type==='cleanup-owned')w.send({type:'start',cwd:process.argv[1],command:'touch started; sleep 5',timeoutMs:8000});});
      w.send({type:'cleanup',cleanup:process.argv[3]});`
    const owner = spawn(process.execPath, ['-e', ownerSource, cwd, join(run, 'F', 'AuthKey_ABC123DEFG.p8'), run], { env: { PATH: '/bin:/usr/bin' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }) // hermetic-env: explicit synthetic env
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('watchdog did not start')), 4000)
        owner.once('message', () => { clearTimeout(timer); resolve() })
      })
      await waitFor(join(cwd, 'started'))
      owner.kill('SIGKILL')
      for (let n = 0; n < 250 && existsSync(run); n++) await new Promise((r) => setTimeout(r, 10))
      expect(existsSync(run)).toBe(false)
    } finally { owner.kill('SIGKILL') }
  })

  it('gone when the watchdog is SIGKILLed: main kills the known group, then removes it', async () => {
    const cwd = temp('hw587-wd-'); const root = join(temp('hw587-root-'), 'r')
    let watchdog = 0, command = 0
    const done = runWithSecrets(input(cwd, root, 'printf %s "$F" > where; sleep 5', {
      onSpawn: (pid) => { watchdog = pid }, onCommandPid: (pid) => { command = pid },
    }))
    try {
      await waitFor(join(cwd, 'where'))
      const path = readFileSync(join(cwd, 'where'), 'utf8')
      process.kill(command, 'SIGSTOP') // freeze the gate's own cleanup: this proves main's
      process.kill(watchdog, 'SIGKILL')
      const result = await done
      expect(result).toMatchObject({ killReason: 'supervisor-lost', cleanupOutcome: 'signal-sent', secretFiles: 'removed' })
      expect(existsSync(path)).toBe(false)
    } finally {
      if (command) try { process.kill(-command, 'SIGKILL') } catch { /* gone */ }
      if (watchdog) try { process.kill(watchdog, 'SIGKILL') } catch { /* gone */ }
    }
  })
})
