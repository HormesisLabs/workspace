import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SECRET_FILE_MAX_BYTES } from '../../../shared/secrets'
import {
  CANDIDATE_MATCH_BUDGET, decodeSecretPayload, encodeFileSecret, fileCandidates, fileCoverageProblem, FILE_PIECES_MAX,
  globMatch, materialiseSecretFiles, obviousFilePrint, planSecretFiles, prepareSecretFilesRoot, readSecretFile,
  redactionPiecesOf, removeSecretFiles, writeSecretFiles,
} from './secret-files'

/**
 * 587: file secrets (App Store Connect keys, service-account JSONs, signing files). Unit tests of the pure module:
 * the stored envelope, the bounded read the human's Save triggers, the private temporary copy, the start-up sweep,
 * the redaction pieces and the print speed bump. Every key here is generated for the test; none is a credential.
 */

const posix = process.platform !== 'win32'
const dirs: string[] = []
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

/** A fresh P-256 PKCS#8 key in PEM, the format of an App Store Connect .p8 (synthetic, never a real key). */
const p8 = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const ISSUER = '69a6de7e-1234-47e3-e053-5b8c7c11a4d1'

describe('587 the stored envelope', () => {
  it('round-trips a file with its fields; a text value is never read as a file', () => {
    const bytes = Buffer.from(p8())
    const plain = encodeFileSecret({ type: 'app-store-connect', fileName: 'AuthKey_ABC123DEFG.p8', bytes, fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    const back = decodeSecretPayload(plain)
    expect(back).toMatchObject({ kind: 'file', type: 'app-store-connect', fileName: 'AuthKey_ABC123DEFG.p8', fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    expect(back.kind === 'file' && back.bytes.equals(bytes)).toBe(true)
    // A stored text value cannot start with whitespace (secretValueProblem), and the envelope does.
    expect(decodeSecretPayload('fake-sk-TEST-0000-NOT-REAL')).toEqual({ kind: 'text', value: 'fake-sk-TEST-0000-NOT-REAL' })
    expect(plain).not.toContain(bytes.toString('utf8').split('\n')[1])
  })
})

describe('587 reading the file the human confirmed', () => {
  it('refuses a file over 1 MB, an empty file and a folder; takes exactly 1 MB', async () => {
    const d = temp('hw587-read-')
    writeFileSync(join(d, 'big.bin'), Buffer.alloc(SECRET_FILE_MAX_BYTES + 1, 7))
    writeFileSync(join(d, 'max.bin'), Buffer.alloc(SECRET_FILE_MAX_BYTES, 7))
    writeFileSync(join(d, 'empty.json'), '')
    expect(SECRET_FILE_MAX_BYTES).toBe(1024 * 1024)
    expect(await readSecretFile(join(d, 'big.bin'), 'file')).toMatchObject({ ok: false, error: expect.stringContaining('1 MB') })
    expect(await readSecretFile(join(d, 'empty.json'), 'file')).toMatchObject({ ok: false, error: expect.stringContaining('empty') })
    expect(await readSecretFile(d, 'file')).toMatchObject({ ok: false })
    expect(await readSecretFile(join(d, 'missing.p8'), 'file')).toMatchObject({ ok: false })
    const max = await readSecretFile(join(d, 'max.bin'), 'file')
    expect(max.ok && max.file.bytes.length).toBe(SECRET_FILE_MAX_BYTES)
  })

  it('an App Store Connect key: a PEM private key, the Key ID from AuthKey_<ID>.p8 unless given, an Issuer ID that is a UUID', async () => {
    const d = temp('hw587-asc-')
    const key = p8()
    writeFileSync(join(d, 'AuthKey_ABC123DEFG.p8'), key)
    writeFileSync(join(d, 'notes.p8'), 'not a key at all, just text')
    const ok = await readSecretFile(join(d, 'AuthKey_ABC123DEFG.p8'), 'app-store-connect', { ISSUER_ID: ISSUER })
    expect(ok).toMatchObject({ ok: true, file: { fileName: 'AuthKey_ABC123DEFG.p8', fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } } })
    expect(await readSecretFile(join(d, 'AuthKey_ABC123DEFG.p8'), 'app-store-connect', { KEY_ID: 'ZZZ999YYYX', ISSUER_ID: ISSUER })).toMatchObject({ ok: true, file: { fields: { KEY_ID: 'ZZZ999YYYX' } } })
    expect(await readSecretFile(join(d, 'AuthKey_ABC123DEFG.p8'), 'app-store-connect', { ISSUER_ID: 'not-a-uuid' })).toMatchObject({ ok: false, error: expect.stringContaining('Issuer ID') })
    expect(await readSecretFile(join(d, 'AuthKey_ABC123DEFG.p8'), 'app-store-connect', { KEY_ID: 'abc', ISSUER_ID: ISSUER })).toMatchObject({ ok: false, error: expect.stringContaining('Key ID') })
    expect(await readSecretFile(join(d, 'notes.p8'), 'app-store-connect', { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER })).toMatchObject({ ok: false, error: expect.stringContaining('.p8') })
    // An error never quotes the file.
    const bad = await readSecretFile(join(d, 'notes.p8'), 'app-store-connect', { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER })
    expect(JSON.stringify(bad)).not.toContain('just text')
  })
})

describe.runIf(posix)('587 the temporary copy', () => {
  it('is 0600 in a 0700 folder under a 0700 root, keeps its file name, and is gone once removed', () => {
    const root = prepareSecretFilesRoot(join(temp('hw587-root-'), 'files'))
    const run = materialiseSecretFiles(root, {
      ASC_KEY: { fileName: 'AuthKey_ABC123DEFG.p8', bytes: Buffer.from(p8()) },
      GCP_SA: { fileName: '../../evil name.json', bytes: Buffer.from('{"type":"service_account"}') },
    })
    const asc = run.env.ASC_KEY
    const sa = run.env.GCP_SA
    expect(asc.endsWith('/AuthKey_ABC123DEFG.p8')).toBe(true)
    expect(sa.startsWith(run.dir)).toBe(true)
    expect(sa).not.toContain('..')
    expect(statSync(root).mode & 0o777).toBe(0o700)
    expect(statSync(run.dir).mode & 0o777).toBe(0o700)
    for (const p of [asc, sa]) {
      expect(statSync(p).mode & 0o777).toBe(0o600)
      expect(statSync(join(p, '..')).mode & 0o777).toBe(0o700)
    }
    expect(removeSecretFiles(run.dir)).toBe(true)
    expect(existsSync(run.dir)).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })

  it('r2: a planned run names its paths and writes nothing; the write makes the folder itself, never an existing one', () => {
    const root = prepareSecretFilesRoot(join(temp('hw587-plan-'), 'files'))
    const files = { F: { fileName: 'AuthKey_ABC123DEFG.p8', bytes: Buffer.from(p8()) } }
    const plan = planSecretFiles(root, files)
    expect(plan.dir.startsWith(join(root, 'run-'))).toBe(true)
    expect(plan.env.F).toBe(join(plan.dir, 'F', 'AuthKey_ABC123DEFG.p8'))
    expect(readdirSync(root)).toEqual([])
    writeSecretFiles(plan, files)
    expect(statSync(plan.env.F).mode & 0o777).toBe(0o600)
    expect(() => writeSecretFiles(plan, files)).toThrow()
    expect(existsSync(plan.env.F)).toBe(true)   // the refused second write removed nothing it did not make
    removeSecretFiles(plan.dir)
  })

  it('stale copies left by a crash are swept when the root is first prepared, never a run of this process', () => {
    const root = join(temp('hw587-sweep-'), 'files')
    mkdirSync(join(root, 'run-from-a-crash', 'ASC_KEY'), { recursive: true, mode: 0o700 })
    writeFileSync(join(root, 'run-from-a-crash', 'ASC_KEY', 'AuthKey_ABC123DEFG.p8'), 'stale', { mode: 0o600 })
    prepareSecretFilesRoot(root)
    expect(readdirSync(root)).toEqual([])
    const live = materialiseSecretFiles(root, { F: { fileName: 'f.json', bytes: Buffer.from('{}') } })
    prepareSecretFilesRoot(root) // a later caller in the same process sweeps nothing
    expect(existsSync(live.env.F)).toBe(true)
    removeSecretFiles(live.dir)
  })

  it('refuses a root that is a symlink (another user could plant one in a shared tmp)', () => {
    const d = temp('hw587-link-')
    mkdirSync(join(d, 'elsewhere'))
    symlinkSync(join(d, 'elsewhere'), join(d, 'files'))
    expect(() => prepareSecretFilesRoot(join(d, 'files'))).toThrow()
  })
})

describe('587 what the redactor learns from a file', () => {
  it('a .p8: the whole key and each body line; never the PEM armour, so other keys in output are left alone', () => {
    const key = p8()
    const pieces = redactionPiecesOf({ bytes: Buffer.from(key), fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })
    expect(pieces).toContain(key.trim())
    for (const line of key.split('\n').filter((l) => l.length >= 16 && !l.startsWith('-----'))) expect(pieces).toContain(line)
    expect(pieces).toContain(ISSUER)
    expect(pieces.some((p) => p.includes('BEGIN PRIVATE KEY') && p !== key.trim())).toBe(false)
    expect(pieces.every((p) => p.length >= 8 && p.length <= 4096)).toBe(true)
  })

  it('a service-account JSON: the key lines between its \\n escapes, so a decoded print is caught too', () => {
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    const json = JSON.stringify({ type: 'service_account', project_id: 'demo-587', private_key_id: randomBytes(20).toString('hex'), private_key: key, client_email: 'ci@demo-587.iam.gserviceaccount.com' }, null, 2)
    const pieces = redactionPiecesOf({ bytes: Buffer.from(json), fields: {} })
    const lines = key.split('\n').filter((l) => l.length >= 16 && !l.startsWith('-----'))
    for (const line of lines) expect(pieces).toContain(line)
    expect(pieces).not.toContain('service_account')
    // r2: every line of 8+ as printed too (the e-mail's line), and all of it fits the per-file limit.
    expect(pieces).toContain('"client_email": "ci@demo-587.iam.gserviceaccount.com"')
    expect(pieces.length).toBeLessThanOrEqual(FILE_PIECES_MAX)
    expect(fileCoverageProblem({ bytes: Buffer.from(json), fields: {} })).toBeNull()
  })

  it('r2: a binary file: its base64 in chunks that tile it (no cap), and its printable stretches', () => {
    const bytes = Buffer.concat([randomBytes(40 * 1024), Buffer.from('\0<key>TEAM_TOKEN_587</key>\0'), randomBytes(1000)])
    const pieces = redactionPiecesOf({ bytes, fields: {} })
    const b64 = bytes.toString('base64')
    for (let at = 0; at < b64.length;) {   // the chunks tile the whole base64, the last one included
      const c = pieces.find((p) => b64.startsWith(p, at) && (p.length === 1024 || at + p.length === b64.length))
      expect(c, `chunk at ${at}`).toBeDefined()
      at += c?.length ?? b64.length
    }
    expect(pieces).toContain('<key>TEAM_TOKEN_587</key>')
    expect(pieces.every((p) => p.length >= 8 && p.length <= 4096)).toBe(true)
  })

  it('r2: Save refuses a file it cannot cover (too many pieces, or too short to recognise); the message quotes nothing', () => {
    const many = Buffer.from(Array.from({ length: FILE_PIECES_MAX + 1 }, (_, i) => `LINE_${String(i).padStart(4, '0')}_UNIQUE_PART`).join('\n'))
    const tooMany = fileCoverageProblem({ bytes: many, fields: {} })
    expect(tooMany).toContain(`limit is ${FILE_PIECES_MAX}`)
    expect(tooMany).not.toContain('UNIQUE_PART')
    expect(fileCoverageProblem({ bytes: Buffer.from('abc\n'), fields: {} })).toContain('too short')
    expect(fileCoverageProblem({ bytes: Buffer.from(p8()), fields: { KEY_ID: 'ABC123DEFG', ISSUER_ID: ISSUER } })).toBeNull()
    // The fields count, and come first: they are never what is left out.
    expect(redactionPiecesOf({ bytes: many, fields: { ISSUER_ID: ISSUER } })[0]).toBe(ISSUER)
  })
})

describe('587 r2: a stored envelope that does not decode exactly is malformed (the store locks)', () => {
  it('refuses bad base64, empty or oversize bytes, and an App Store Connect key without its fields', () => {
    const env = (o: object) => '\n#hw-secret-file:1\n' + JSON.stringify({ type: 'file', fileName: 'x', fields: {}, ...o })
    expect(() => decodeSecretPayload(env({ b64: '!!!' }))).toThrow('malformed')
    expect(() => decodeSecretPayload(env({ b64: 'QUJD RA==' }))).toThrow('malformed')
    expect(() => decodeSecretPayload(env({ b64: '' }))).toThrow('malformed')
    expect(() => decodeSecretPayload(env({ b64: Buffer.alloc(SECRET_FILE_MAX_BYTES + 1).toString('base64') }))).toThrow('malformed')
    expect(() => decodeSecretPayload(env({ type: 'app-store-connect', b64: 'QUJD' }))).toThrow('malformed')
    expect(decodeSecretPayload(env({ b64: 'QUJD' }))).toMatchObject({ kind: 'file', bytes: Buffer.from('ABC') })
  })
})

describe('587 the print speed bump for files', () => {
  it('refuses commands that just print the file; tools that read it pass', () => {
    for (const c of ['cat "$ASC_KEY"', 'cat $ASC_KEY', 'head -c 50 "$ASC_KEY"', 'tail ${ASC_KEY}', 'xxd "$ASC_KEY" | head', 'base64 -i "$ASC_KEY"', 'true && less "$ASC_KEY"']) {
      expect(obviousFilePrint(c, ['ASC_KEY']), c).toMatch(/prints the file/)
    }
    for (const c of [
      'xcodebuild -exportArchive -authenticationKeyPath "$ASC_KEY" -authenticationKeyID "$ASC_KEY_KEY_ID" -authenticationKeyIssuerID "$ASC_KEY_ISSUER_ID"',
      'gcloud auth activate-service-account --key-file="$GCP_SA"',
      'cat build.log; xcrun altool --validate-app -f app.ipa --apiKey "$ASC_KEY_KEY_ID"',
    ]) expect(obviousFilePrint(c, ['ASC_KEY', 'GCP_SA']), c).toBeNull()
  })
})

describe.runIf(posix)('587 the agent proposes a path; the card lists what matches (names only)', () => {
  it('expands ~ and a glob in the last segment, newest first, files only, at most 20, oversize flagged', async () => {
    const home = temp('hw587-home-')
    const dl = join(home, 'Downloads')
    mkdirSync(dl)
    writeFileSync(join(dl, 'AuthKey_OLD0000001.p8'), 'a')
    writeFileSync(join(dl, 'AuthKey_NEW0000002.p8'), 'b')
    writeFileSync(join(dl, 'AuthKey_BIG0000003.p8'), Buffer.alloc(SECRET_FILE_MAX_BYTES + 1))
    mkdirSync(join(dl, 'AuthKey_DIR.p8'))
    writeFileSync(join(dl, 'other.txt'), 'c')
    utimesSync(join(dl, 'AuthKey_OLD0000001.p8'), new Date('2026-01-01'), new Date('2026-01-01'))
    utimesSync(join(dl, 'AuthKey_BIG0000003.p8'), new Date('2026-02-01'), new Date('2026-02-01'))
    utimesSync(join(dl, 'AuthKey_NEW0000002.p8'), new Date('2026-03-01'), new Date('2026-03-01'))
    const list = await fileCandidates('~/Downloads/AuthKey_*.p8', home)
    expect(list.map((c) => c.name)).toEqual(['AuthKey_NEW0000002.p8', 'AuthKey_BIG0000003.p8', 'AuthKey_OLD0000001.p8'])
    expect(list.find((c) => c.name === 'AuthKey_BIG0000003.p8')?.tooLarge).toBe(true)
    for (const c of list) expect(Object.keys(c).sort()).toEqual(expect.arrayContaining(['modifiedAt', 'name', 'path', 'size']))
    expect(await fileCandidates(join(dl, 'other.txt'), home)).toHaveLength(1)
    expect(await fileCandidates('~/Nowhere/*.p8', home)).toEqual([])
    for (let i = 0; i < 30; i++) writeFileSync(join(dl, `many-${i}.json`), '{}')
    expect((await fileCandidates('~/Downloads/many-*.json', home)).length).toBe(20)
  })
})

describe('587 r2: the glob is matched without a RegExp, in bounded time (Opus read)', () => {
  it('matches as the shell would for * and ?, anchored at both ends; dots, brackets and pluses are literal', () => {
    const yes: Array<[string, string]> = [
      ['AuthKey_*.p8', 'AuthKey_ABCDE12345.p8'], ['*', 'x'], ['*', ''], ['a*', 'a'], ['*a', 'ba'], ['a*b*c', 'abc'],
      ['a*b*c', 'axxbyyc'], ['?.p8', 'k.p8'], ['*key*.json', 'my-key-1.json'], ['a**b', 'ab'], ['[1]+.txt', '[1]+.txt'],
      ['*aab', 'aaab'], ['*ab*ab', 'abab'], ['?*?', 'ab'],
    ]
    const no: Array<[string, string]> = [
      ['AuthKey_*.p8', 'AuthKey_X.p8.bak'], ['AuthKey_*.p8', 'xAuthKey_X.p8'], ['a*a', 'a'], ['?.p8', 'kk.p8'],
      ['a.p8', 'aXp8'], ['*ab*ab', 'aba'], ['?*?', 'a'], ['[1].txt', '1.txt'], ['abc', 'ab'],
    ]
    for (const [p, n] of yes) expect(globMatch(p, n), `${p} ~ ${n}`).toBe(true)
    for (const [p, n] of no) expect(globMatch(p, n), `${p} !~ ${n}`).toBe(false)
  })

  it('spends at most name × pattern comparisons, and an empty budget answers false', () => {
    const name = 'y'.repeat(255)
    const pattern = '*' + 'y'.repeat(126) + 'Z*' + 'y'.repeat(126)   // the worst shape: a long piece that fails late
    const finite = { left: 1e9 }
    expect(globMatch(pattern, name, finite)).toBe(false)
    expect(1e9 - finite.left).toBeLessThanOrEqual(name.length * pattern.length)
    expect(globMatch('*.p8', 'k.p8', { left: 0 })).toBe(false)
  })

  it.runIf(posix)('a folder of long hostile names costs one bounded budget, and the plain match still lists', async () => {
    const dir = temp('hw587-glob-')
    for (let i = 0; i < 200; i++) writeFileSync(join(dir, `${String(i).padStart(3, '0')}${'y'.repeat(250)}`), '')
    writeFileSync(join(dir, 'AuthKey_ABCDE12345.p8'), 'k')
    const hostile = join(dir, '*' + 'y'.repeat(120) + 'Z*' + 'y'.repeat(120))
    const t = performance.now()
    expect(await fileCandidates(hostile)).toEqual([])
    expect(performance.now() - t).toBeLessThan(250)
    expect((await fileCandidates(join(dir, 'AuthKey_*.p8'))).map((c) => c.name)).toEqual(['AuthKey_ABCDE12345.p8'])
    expect(await fileCandidates(join(dir, 'x'.repeat(256)))).toEqual([])   // longer than any file name
    expect(CANDIDATE_MATCH_BUDGET).toBeLessThanOrEqual(2_000_000)
  })
})
