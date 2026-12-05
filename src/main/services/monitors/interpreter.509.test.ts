/**
 * 509 item 6 (BirdBite, 26 Oct): a manifest's `interpreter` was dropped by the parser, so BirdBite's
 * `backend/.venv/bin/python` monitor ran under the default `python3` (no psycopg2) and failed every run. Now a
 * project-relative interpreter is honoured, confined to the project by realpath; anything else is refused by name.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { canonicalManifest, parseMonitorManifest, type MonitorManifest } from '../../../shared/monitors'
import { approvalHeader } from './approval'
import { readBundle, resolveInterpreter } from './bundle'
import { runMonitor } from './process'

const cronOk = (e: string) => (e.split(' ').length === 5 ? null : 'five fields')
const raw = { name: 'payers', script: 'payers.py', schedule: { cron: '7 * * * *' }, tz: 'Europe/Bucharest' }
const parse = (over: Record<string, unknown> = {}) => parseMonitorManifest({ ...raw, ...over }, 'payers', cronOk)

describe('509: manifest interpreter (parse)', () => {
  it('keeps a project-relative interpreter instead of silently running the default', () => {
    const r = parse({ interpreter: 'backend/.venv/bin/python' })
    expect(r).toMatchObject({ ok: true, manifest: { interpreter: 'backend/.venv/bin/python' } })
  })

  it('r2 (Lena): accepts a system interpreter by absolute path, so a working monitor (tailride) is not broken on upgrade', () => {
    expect(parse({ interpreter: '/usr/bin/python3' })).toMatchObject({ ok: true, manifest: { interpreter: '/usr/bin/python3' } })
    for (const dir of ['/bin', '/usr/local/bin', '/opt/homebrew/bin']) expect(parse({ interpreter: `${dir}/python3` }).ok, dir).toBe(true)
  })

  it('refuses, by name, an interpreter outside the project or a command other than the default', () => {
    for (const bad of ['/tmp/x/python', '/usr/bin/../../tmp/x/python', '/usr/bin/env python3', 'python3 -u', '/usr/bin/', 'backend/.venv/bin/python -u', '~/venv/bin/python', '../other/.venv/bin/python', 'backend/../../x/python', 'bash', '']) {
      const r = parse({ interpreter: bad })
      expect(r.ok, bad).toBe(false)
      if (!r.ok) expect(r.errors.join('\n'), bad).toContain('interpreter:')
    }
    expect(parse({ interpreter: 3 }).ok).toBe(false)
  })

  it('no interpreter, or the default named, is the default and keeps an approved hash unchanged', () => {
    const none = parse(), named = parse({ interpreter: 'python3' })
    expect(none).toMatchObject({ ok: true, manifest: { interpreter: 'python3' } })
    expect(none.ok && named.ok && canonicalManifest(none.manifest) === canonicalManifest(named.manifest)).toBe(true)
  })
})

let dir: string, root: string, outside: string
const M = (interpreter: string): MonitorManifest => ({
  name: 'payers', title: 'payers', script: 'payers.py', interpreter, bundle: [], external: [],
  schedule: { kind: 'every', minutes: 15 }, tz: 'Europe/Bucharest', timeoutSec: 60, maxOutputKB: 64, env: [], period: 'day', events: [], conditions: [],
  fail: { to: 'lead', needsYouAfterMin: 20, ackLeaseMin: 120 }, resourceLock: null, shadow: false,
})
const exe = (p: string) => { writeFileSync(p, '#!/bin/sh\n'); chmodSync(p, 0o755) }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hw509-interp-'))
  root = join(dir, 'project'); outside = join(dir, 'elsewhere')
  mkdirSync(join(root, '.hormesis', 'monitors'), { recursive: true }); mkdirSync(join(outside, 'bin'), { recursive: true })
  writeFileSync(join(root, '.hormesis', 'monitors', 'payers.json'), '{"name":"payers"}')
  writeFileSync(join(root, '.hormesis', 'monitors', 'payers.py'), 'print("{}")\n')
  exe(join(outside, 'bin', 'python'))
  // A venv as `python -m venv` makes it: the project's bin/python is a symlink to the base interpreter.
  mkdirSync(join(root, 'backend', '.venv', 'bin'), { recursive: true })
  symlinkSync(join(outside, 'bin', 'python'), join(root, 'backend', '.venv', 'bin', 'python'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('509: manifest interpreter (resolve, bundle, run)', () => {
  it('a venv interpreter resolves to its path inside the project; its outside target is listed as not pinned', () => {
    expect(resolveInterpreter(root, 'backend/.venv/bin/python')).toMatchObject({ ok: true, path: expect.stringMatching(/project\/backend\/\.venv\/bin\/python$/) })
    const b = readBundle(root, M('backend/.venv/bin/python'))
    expect(b.ok).toBe(true)
    if (b.ok) expect(b.notPinned.join('\n')).toContain('interpreter backend/.venv/bin/python →')
    expect(resolveInterpreter(root, 'python3')).toEqual({ ok: true, path: 'python3', target: null })
  })

  it('refuses a directory on the way that leaves the project, a missing file and a file that is not executable', () => {
    symlinkSync(join(outside, 'bin'), join(root, 'escape'))
    expect(resolveInterpreter(root, 'escape/python')).toMatchObject({ ok: false, error: expect.stringContaining('leaves the project') })
    expect(readBundle(root, M('escape/python'))).toMatchObject({ ok: false, errors: [expect.stringContaining('interpreter:')] })
    expect(resolveInterpreter(root, 'backend/.venv/bin/nope')).toMatchObject({ ok: false, error: expect.stringContaining('not found') })
    mkdirSync(join(root, 'tools'))
    writeFileSync(join(root, 'tools', 'py'), 'x')
    expect(resolveInterpreter(root, 'tools/py')).toMatchObject({ ok: false, error: expect.stringContaining('not executable') })
  })

  it.skipIf(!existsSync('/usr/bin/python3'))('r2: tailride\'s /usr/bin/python3 resolves as a system interpreter', () => {
    expect(resolveInterpreter(root, '/usr/bin/python3')).toMatchObject({ ok: true, path: '/usr/bin/python3', system: true })
    expect(readBundle(root, M('/usr/bin/python3')).ok).toBe(true)
  })

  it('r2: an absolute path must sit in a system bin and lead to an executable under a system prefix', () => {
    expect(resolveInterpreter(root, '/bin/sh')).toMatchObject({ ok: true, path: '/bin/sh', system: true })
    expect(resolveInterpreter(root, '/tmp/x/python')).toMatchObject({ ok: false, error: expect.stringContaining('not a system interpreter') })
    expect(readBundle(root, M('/tmp/x/python'))).toMatchObject({ ok: false, errors: [expect.stringContaining('interpreter:')] })
    // A system bin (stand-in) whose entry links out of the system prefixes is refused; one that stays is run.
    const sys = join(dir, 'sys'), system = { dirs: [join(sys, 'bin')], roots: [sys] }
    mkdirSync(join(sys, 'bin'), { recursive: true }); mkdirSync(join(sys, 'Cellar'))
    exe(join(sys, 'Cellar', 'python3.13'))
    symlinkSync(join(sys, 'Cellar', 'python3.13'), join(sys, 'bin', 'python3'))
    symlinkSync(join(outside, 'bin', 'python'), join(sys, 'bin', 'evil'))
    expect(resolveInterpreter(root, join(sys, 'bin', 'python3'), system)).toMatchObject({ ok: true, path: join(sys, 'bin', 'python3'), system: true })
    expect(resolveInterpreter(root, join(sys, 'bin', 'evil'), system)).toMatchObject({ ok: false, error: expect.stringContaining('outside the system prefixes') })
    expect(resolveInterpreter(root, join(sys, 'bin', 'missing'), system)).toMatchObject({ ok: false, error: expect.stringContaining('not found') })
  })

  it('r2: the approval card names the interpreter, a system one as "system interpreter"', () => {
    const files = [{ rel: '.hormesis/monitors/payers.py', bytes: 1, lines: 1, sha256: 'a'.repeat(64), crlf: false }]
    const req = (interpreter: string) => ({ projectId: 'p', projectName: 'BirdBite', manifest: M(interpreter), bundleHash: 'h', files: [], notPinned: [], preview: null, nextRuns: [], changed: false })
    expect(approvalHeader(req('/usr/bin/python3'), files)).toContain('system interpreter `/usr/bin/python3`')
    expect(approvalHeader(req('backend/.venv/bin/python'), files)).toContain('`backend/.venv/bin/python` (in the project; it runs live, not pinned)')
    expect(approvalHeader(req('python3'), files)).toContain('`python3` (found on PATH)')
    // r2 (review FAIL r1): an in-project interpreter is listed under Not pinned, so the heading cannot say "outside the project" only.
    expect(approvalHeader({ ...req('tools/python'), notPinned: ['interpreter tools/python (runs from the live project; its bytes are not in this approval)'] }, files)).toMatch(/\*\*Not pinned\*\* \(approval does not cover their bytes: outside the project, or run live from it\): `interpreter tools\/python/)
  })

  it('the run spawns the manifest interpreter, not the default', async () => {
    let spawned = ''
    const spawnImpl = ((cmd: string) => { spawned = cmd; throw new Error('stop here') }) as never
    const stdin = { cursor: null, pendingEntities: {}, scheduledFor: '2026-10-26T10:07:00Z', periodOf: '2026-10-26' }
    await runMonitor({ manifest: M('backend/.venv/bin/python'), snapshotRoot: root, projectRoot: root, stdin, loginEnv: {}, spawnImpl })
    expect(spawned).toMatch(/project\/backend\/\.venv\/bin\/python$/)
    spawned = ''
    symlinkSync(join(outside, 'bin'), join(root, 'escape'))
    const r = await runMonitor({ manifest: M('escape/python'), snapshotRoot: root, projectRoot: root, stdin, loginEnv: {}, spawnImpl })
    expect(spawned).toBe('')
    expect(r.result).toMatchObject({ ok: false, error: expect.stringContaining('interpreter:') })
    await runMonitor({ manifest: M('/bin/sh'), snapshotRoot: root, projectRoot: root, stdin, loginEnv: {}, spawnImpl })
    expect(spawned).toBe('/bin/sh')
  })
})

// r2 (review FAIL r1, the reviewer's probe): an ordinary project executable is live, not part of the approved snapshot.
it('review: discloses an unpinned project interpreter whose bytes can change without approval', () => {
  mkdirSync(join(root, 'tools'))
  const executable = join(root, 'tools', 'python')
  exe(executable)
  const manifest = M('tools/python')
  const first = readBundle(root, manifest)
  writeFileSync(executable, '#!/bin/sh\necho changed\n')
  const second = readBundle(root, manifest)
  expect(first.ok && second.ok).toBe(true)
  if (!first.ok || !second.ok) return
  expect(second.hash).toBe(first.hash)
  expect(second.notPinned.join('\n')).toContain('tools/python')
})
