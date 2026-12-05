import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { learnSecretForRedaction } from './secret-files'
import { addSecretForRedaction, countSecrets, redactSecrets, resetRedactorForTest, StreamRedactor } from './redactor'
import { runWithSecrets } from './exec'
import { SecretStore, type SecretCipher } from './store'

/**
 * Codex review, 587 r1 (the agent (2), tmp/reviews/587-r1/REVIEW-CODEX.md and probe.cjs), kept as a permanent test in r2.
 * RED on bd2ad5b5, GREEN after. Two required fixes:
 *   P1 redaction: r1 taught the redactor the longest 128 pieces of a file and dropped the rest (line 129, the Issuer ID);
 *   P1 lifetime: r1 wrote the plaintext copy before its watchdog knew the folder, so a SIGKILL of Workspace in between
 *   left the key on disk.
 * Synthetic bytes only; nothing here is a credential.
 */

const posix = process.platform !== 'win32'
const ISSUER = '69a6de7e-1234-47e3-e053-5b8c7c11a4d1'
const lines = Array.from({ length: 129 }, (_, i) => `SYNTHETIC_${String(i).padStart(3, '0')}_${'Q'.repeat(48)}`)
const bytes = Buffer.from(lines.join('\n'))
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join('')).toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString()].reverse().join(''),
}

const temps: string[] = []
const temp = (prefix: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d }
afterEach(() => resetRedactorForTest())
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }) })

/** Every file under `dir` (the copies), however deep. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((n) => join(dir, n)).filter((p) => { try { return statSync(p).isFile() } catch { return false } })
}

describe('codex 587 P1: every piece of an accepted file is redacted, never a silent subset', () => {
  it.runIf(posix)('a 129-line text file printed raw by a real supervised command comes back with no line of it', async () => {
    const cwd = temp('codex587-redact-')
    learnSecretForRedaction('FILE', { kind: 'file', type: 'file', fileName: 'sample.txt', bytes, fields: {} })
    const result = await runWithSecrets({
      command: 'sed -n p "$FILE"', cwd, env: { PATH: '/usr/bin:/bin' }, secrets: {},
      files: { FILE: { fileName: 'sample.txt', bytes } }, filesRoot: join(cwd, 'root'), timeoutMs: 5000, supervised: true,
    })
    expect(result.exitCode).toBe(0)
    for (const line of lines) expect(result.stdout.includes(line), line.slice(0, 13)).toBe(false)
    expect(result.redacted).toBeGreaterThanOrEqual(129)
  }, 20_000)

  it('the Issuer ID is always taught, however many pieces the key file has', () => {
    learnSecretForRedaction('ASC', { kind: 'file', type: 'app-store-connect', fileName: 'AuthKey_ABCDEFGHIJ.p8', bytes, fields: { KEY_ID: 'ABCDEFGHIJ', ISSUER_ID: ISSUER } })
    expect(redactSecrets(`issuer ${ISSUER} done`)).toBe('issuer [secret:ASC] done')
    expect(redactSecrets(lines[128])).toBe('[secret:ASC]')
  })

  it('a line longer than one value (4096) is taught whole, in chunks that tile it', () => {
    const long = randomBytes(6800).toString('base64')   // 9,068 key characters (random: no chunk recurs elsewhere)
    learnSecretForRedaction('BIG', { kind: 'file', type: 'file', fileName: 'big.txt', bytes: Buffer.from(`head\n${long}\n`), fields: {} })
    const out = redactSecrets(`>${long}<`)
    for (let i = 0; i + 16 <= long.length; i += 16) expect(out.includes(long.slice(i, i + 16))).toBe(false)
  })

  // r3 (Codex r2, REVIEW-CODEX.md and extra-probes.cjs): a periodic long line. Its tiles recur at other offsets; r2
  // replaced them one after another, so one tile's other occurrence broke the next tile's match: 240 characters leaked.
  const period = createHash('sha512').update('synthetic-review-only').digest('base64').repeat(3).slice(0, 251)
  const periodic = period.repeat(37).slice(0, 9068)

  it.runIf(posix)('r3: a periodic long text is accepted at Save, and a real supervised raw print shows none of it', async () => {
    const cwd = temp('codex587-periodic-')
    const store = new SecretStore(join(cwd, 'secrets'), cipher)
    const r = (await store.request({
      projectId: 'p1', projectName: 'ToneHill', name: 'FILE', purpose: 'p', scope: 'project', destinations: ['exec'],
      requesterPaneId: 'pane-a', requesterSessionId: 's-a', requestedBy: 'Nora', type: 'file',
    })).request
    expect(await store.submitFile(r.id, { fileName: 'sample.txt', bytes: Buffer.from(periodic), fields: {} })).toMatchObject({ ok: true })
    const result = await runWithSecrets({
      command: 'sed -n p "$FILE"', cwd, env: { PATH: '/usr/bin:/bin' }, secrets: {},
      files: { FILE: { fileName: 'sample.txt', bytes: Buffer.from(periodic) } }, filesRoot: join(cwd, 'root'), timeoutMs: 5000, supervised: true,
    })
    expect(result.exitCode).toBe(0)
    expect(result.stdout.replaceAll('[secret:FILE]', '').trim()).toBe('')
  }, 20_000)

  it('r3: streamed in any chunk size, every character of the periodic text stays covered', () => {
    learnSecretForRedaction('FILE', { kind: 'file', type: 'file', fileName: 'sample.txt', bytes: Buffer.from(periodic), fields: {} })
    for (const size of [7, 16, 250, 251, 1000, 3023, 4096, 9068]) {
      const s = new StreamRedactor()
      let out = ''
      for (let i = 0; i < periodic.length; i += size) out += s.push(periodic.slice(i, i + size))
      out += s.end()
      expect(out.replaceAll('[secret:FILE]', ''), `chunks of ${size}`).toBe('')
    }
  })

  it('r3: two values that overlap in the output are both hidden; values side by side still read as two names', () => {
    addSecretForRedaction('A', 'AAAABBBBCCCCdddd')
    addSecretForRedaction('B', 'CCCCddddEEEEFFFF')
    expect(redactSecrets('x AAAABBBBCCCCddddEEEEFFFF y')).toBe('x [secret:A] y')   // r2: "[secret:A]EEEEFFFF"
    expect(redactSecrets('AAAABBBBCCCCddddCCCCddddEEEEFFFF')).toBe('[secret:A][secret:B]')
    expect(countSecrets('AAAABBBBCCCCddddEEEEFFFF and AAAABBBBCCCCdddd')).toBe(2)
  })

  it('Save refuses a file whose every piece cannot be taught: nothing is stored, nothing is learned', async () => {
    const store = new SecretStore(join(temp('codex587-store-'), 'secrets'), cipher)
    const r = (await store.request({
      projectId: 'p1', projectName: 'ToneHill', name: 'BIG_FILE', purpose: 'p', scope: 'project', destinations: ['exec'],
      requesterPaneId: 'pane-a', requesterSessionId: 's-a', requestedBy: 'Nora', type: 'file',
    })).request
    const many = Buffer.from(Array.from({ length: 400 }, (_, i) => `DISTINCT_${String(i).padStart(4, '0')}_${'R'.repeat(40)}`).join('\n'))
    const res = await store.submitFile(r.id, { fileName: 'many.txt', bytes: many, fields: {} })
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('cannot keep this file out of command output') })
    expect(await store.has('p1', 'BIG_FILE')).toBe(false)
    expect(redactSecrets('DISTINCT_0000_' + 'R'.repeat(40))).toBe('DISTINCT_0000_' + 'R'.repeat(40))
  })
})

describe.runIf(posix)('codex 587 P1: no plaintext copy exists before its cleanup has an owner that survives Workspace', () => {
  let bundle: string
  beforeAll(async () => {
    bundle = join(temp('codex587-bundle-'), 'exec.cjs')
    await build({ entryPoints: [resolve('src/main/services/secrets/exec.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent' })
  }, 30_000)

  /** A sacrificial owner (it stands in for Workspace) runs the REAL runWithSecrets, then dies by SIGKILL at `when`. */
  function ownerDies(when: 'before-start' | 'mid-write', root: string, cwd: string) {
    const kill = `process.kill(process.pid,'SIGKILL')`
    const patch = when === 'mid-write'
      ? `const fs=require('node:fs');const real=fs.writeFileSync;fs.writeFileSync=function(p,d,o){if(String(p).startsWith(${JSON.stringify(root)})&&Buffer.isBuffer(d)){real(p,d.subarray(0,d.length>>1),o);real(${JSON.stringify(join(cwd, 'wrote'))},String(p));${kill}}return real.apply(this,arguments)};`
      : ''
    const script = `${patch}const m=require(${JSON.stringify(bundle)});m.runWithSecrets({command:'sleep 3',cwd:${JSON.stringify(cwd)},env:{PATH:'/usr/bin:/bin'},secrets:{},files:{FILE:{fileName:'sample.txt',bytes:Buffer.from(${JSON.stringify(lines.join('\n'))})}},filesRoot:${JSON.stringify(root)},timeoutMs:5000,supervised:true${when === 'before-start' ? `,onSpawn(){${kill}}` : ''}});`
    return spawnSync(process.execPath, ['-e', script], { env: { PATH: '/usr/bin:/bin' }, stdio: 'ignore', timeout: 10_000 }) // hermetic-env: explicit synthetic env
  }

  async function settled(root: string): Promise<string[]> {
    for (let n = 0; n < 300 && filesUnder(root).length; n++) await new Promise((r) => setTimeout(r, 10))
    await new Promise((r) => setTimeout(r, 1200))   // the watchdog has exited by now (it waits 1 s at most)
    return filesUnder(root)
  }

  it('Workspace SIGKILLed after spawning the watchdog, before it is told the folder: no copy is left', async () => {
    const cwd = temp('codex587-early-'); const root = join(cwd, 'root')
    expect(ownerDies('before-start', root, cwd).signal).toBe('SIGKILL')
    expect(await settled(root)).toEqual([])
  }, 20_000)

  it('Workspace SIGKILLed in the middle of writing the copy: the watchdog removes the partial file', async () => {
    const cwd = temp('codex587-write-'); const root = join(cwd, 'root')
    expect(ownerDies('mid-write', root, cwd).signal).toBe('SIGKILL')
    const wrote = readFileSync(join(cwd, 'wrote'), 'utf8')   // the write window was reached
    expect(wrote.startsWith(root)).toBe(true)
    expect(await settled(root)).toEqual([])
    expect(existsSync(wrote)).toBe(false)
  }, 20_000)
})
