import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dotenvQuote, gitCheckIgnore, writeEnvKey, type GitIgnoreCheck } from './env-file'
import { hermeticEnv } from '../../../shared/hermetic-env'

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const ignored: GitIgnoreCheck = async () => 'ignored'
const notIgnored: GitIgnoreCheck = async () => 'not-ignored'

let root: string
let outside: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw306-env-')); outside = mkdtempSync(join(tmpdir(), 'hw306-out-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })

describe('306 .env destination', () => {
  it('creates .env with mode 0600 and the key; the result names the key, never the value', async () => {
    const r = await writeEnvKey({ projectPath: root, file: '.env', key: 'API_KEY', value: FAKE, checkIgnore: ignored })
    expect(r).toEqual({ ok: true, file: '.env', key: 'API_KEY', action: 'added', gitignored: true })
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe(`API_KEY=${FAKE}\n`)
    expect(statSync(join(root, '.env')).mode & 0o777).toBe(0o600)
    expect(JSON.stringify(r)).not.toContain(FAKE)
  })

  it('replaces an existing key in place, keeps the other lines, and leaves the file 0600 (it was 0644)', async () => {
    writeFileSync(join(root, '.env'), '# app\nOTHER=1\nexport API_KEY=old\nTAIL=2\n', { mode: 0o644 })
    const r = await writeEnvKey({ projectPath: root, file: '.env', key: 'API_KEY', value: FAKE, checkIgnore: ignored })
    expect(r).toMatchObject({ ok: true, action: 'replaced' })
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe(`# app\nOTHER=1\nAPI_KEY=${FAKE}\nTAIL=2\n`)
    expect(statSync(join(root, '.env')).mode & 0o777).toBe(0o600)
  })

  it('refuses when git cannot answer (broken .git, check throws) and writes nothing', async () => {
    writeFileSync(join(root, '.git'), 'gitdir: /no-such-306-git-dir\n')
    expect(await writeEnvKey({ projectPath: root, file: '.env', key: 'K', value: FAKE })).toMatchObject({ ok: false, status: 403 })
    expect(await writeEnvKey({ projectPath: root, file: '.env', key: 'K', value: FAKE, checkIgnore: async () => { throw new Error('boom') } })).toMatchObject({ ok: false, status: 403 })
    expect(existsSync(join(root, '.env'))).toBe(false)
  })

  it('refuses a file git does not ignore (or tracks)', async () => {
    const r = await writeEnvKey({ projectPath: root, file: '.env', key: 'API_KEY', value: FAKE, checkIgnore: notIgnored })
    expect(r).toMatchObject({ ok: false, status: 403 })
  })

  it('refuses other names, escapes and symlinks out of the project', async () => {
    expect(await writeEnvKey({ projectPath: root, file: 'config.json', key: 'K', value: FAKE, checkIgnore: ignored })).toMatchObject({ ok: false, status: 400 })
    expect(await writeEnvKey({ projectPath: root, file: '../.env', key: 'K', value: FAKE, checkIgnore: ignored })).toMatchObject({ ok: false, status: 403 })
    symlinkSync(outside, join(root, 'linked'))
    expect(await writeEnvKey({ projectPath: root, file: 'linked/.env', key: 'K', value: FAKE, checkIgnore: ignored })).toMatchObject({ ok: false, status: 403 })
    symlinkSync(join(outside, 'target.env'), join(root, '.env.local'))
    expect(await writeEnvKey({ projectPath: root, file: '.env.local', key: 'K', value: FAKE, checkIgnore: ignored })).toMatchObject({ ok: false, status: 403 })
  })

  it('quotes values dotenv reads back literally', () => {
    expect(dotenvQuote('a$b c')).toBe("'a$b c'")
    expect(dotenvQuote("it's\nx")).toBe('"it\'s\\nx"')
    expect(dotenvQuote('q"\\')).toBe("'q\"\\'")
  })

  it('661: a value that needs no quoting is written bare; quotes only when needed', async () => {
    // ToneHill, 16-19 Nov: a simple parser kept the single quotes around a plain id and the API answered 401.
    expect(dotenvQuote(FAKE)).toBe(FAKE)
    expect(dotenvQuote('69a6de70-03db-47e3-e053-5b8c7c11a4d1')).toBe('69a6de70-03db-47e3-e053-5b8c7c11a4d1')
    expect(dotenvQuote('postgres://u:p@h:5432/db?x=1&y=a+b/c==')).toBe('postgres://u:p@h:5432/db?x=1&y=a+b/c==')
    for (const v of ['two words', 'tab\there', 'a#b', 'a$b', 'a`b', 'a"b', 'back\\slash']) expect(dotenvQuote(v)).toBe(`'${v}'`)
    expect(dotenvQuote("it's")).toBe('"it\'s"')
    expect(dotenvQuote('line\nbreak')).toBe('"line\\nbreak"')
    const r = await writeEnvKey({ projectPath: root, file: '.env', key: 'API_KEY', value: FAKE, checkIgnore: ignored })
    expect(r).toMatchObject({ ok: true })
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe(`API_KEY=${FAKE}\n`)
  })

  it('real git: ignored → written; not ignored → refused; tracked → refused; no repo → refused (fail closed)', async () => {
    const git = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { stdio: 'ignore', env: hermeticEnv(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }) })
    expect(await writeEnvKey({ projectPath: root, file: '.env', key: 'K', value: FAKE })).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/could not confirm/) })
    expect(existsSync(join(root, '.env'))).toBe(false)
    git('init', '-q')
    expect(await gitCheckIgnore(root, '.env')).toBe('not-ignored')
    expect(await writeEnvKey({ projectPath: root, file: '.env', key: 'K', value: FAKE })).toMatchObject({ ok: false, status: 403 })
    writeFileSync(join(root, '.gitignore'), '.env*\n')
    expect(await writeEnvKey({ projectPath: root, file: '.env', key: 'K', value: FAKE })).toMatchObject({ ok: true, gitignored: true })
    mkdirSync(join(root, 'sub'))
    writeFileSync(join(root, 'sub', '.env.prod'), 'X=1\n')
    git('add', '-f', 'sub/.env.prod')
    expect(await writeEnvKey({ projectPath: root, file: 'sub/.env.prod', key: 'K', value: FAKE })).toMatchObject({ ok: false, status: 403 })
  })
})
