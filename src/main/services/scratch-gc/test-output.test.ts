import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { inspectTestOutput, inspectToolchainStore, slotOf } from './test-output'

/**
 * 231-r5/r6: test output is deleted automatically only when it holds nothing but PROVEN artifacts (signature / exact shape)
 * older than 48 h; a toolchain store only when it holds nothing but node_modules + its lockfile marker.
 */

const H = 3_600_000
const NOW = Date.now()
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'hw-janitor-to-')))
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))
const put = (p: string, body: string | Buffer = 'x', ageH = 72) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body); const t = (NOW - ageH * H) / 1000; utimesSync(p, t, t) }
export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])
export const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42])
export const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0])
const RUN = JSON.stringify({ status: 'failed', failedTests: ['abc-123'] })

describe('slotOf — where a file may appear, by name (its content is then checked)', () => {
  it('names Playwright\'s media, traces and reporter files — and nothing else', () => {
    for (const r of ['spec/trace.zip', 'spec/video.webm', 'spec/test-failed-1.png', 'spec/shot.jpeg']) expect(slotOf(r, 'test-results'), r).toBe('binary')
    expect(slotOf('.last-run.json', 'test-results')).toBe('run-marker')
    expect(slotOf('spec/error-context.md', 'test-results')).toBe('text')
    for (const r of ['NOTES.md', 'spec/.last-run.json', 'probe.ts', 'spec/archive.zip']) expect(slotOf(r, 'test-results'), r).toBeNull()
    expect(slotOf(`data/${'a'.repeat(40)}.zip`, 'playwright-report')).toBe('binary')
    for (const r of ['index.html', `data/${'b'.repeat(40)}.md`]) expect(slotOf(r, 'playwright-report'), r).toBe('text')
    for (const r of ['trace/sw.bundle.js', 'data/notes.md', 'REPORT.md']) expect(slotOf(r, 'playwright-report'), r).toBeNull()
  })
})

describe('inspectTestOutput', () => {
  it('ok only when every file is a proven artifact older than 48 h', async () => {
    const d = join(ROOT, 'a', 'test-results'); put(join(d, 'spec', 'trace.zip'), ZIP); put(join(d, 'spec', 'video.webm'), WEBM); put(join(d, 'spec', 'test-failed-1.png'), PNG); put(join(d, 'spec', 'shot.jpg'), JPEG); put(join(d, '.last-run.json'), RUN)
    expect(await inspectTestOutput(d, NOW, 48 * H)).toEqual({ ok: true, files: 5 })
  })

  // Verifier D's r6 fixtures: work disguised as artifacts (VERDICT-223-janitor-r5.md).
  it('D: text notes named notes.png, a git bundle named trace.zip, notes in error-context.md → not ok', async () => {
    const png = join(ROOT, 'd1', 'test-results'); put(join(png, 'run-1', 'notes.png'), 'my notes, not an image\n')
    expect(await inspectTestOutput(png, NOW, 48 * H)).toEqual({ ok: false, why: 'run-1/notes.png is not what its name says (no png signature)' })
    const bundle = join(ROOT, 'd2', 'test-results'); mkdirSync(bundle, { recursive: true })
    const repo = join(ROOT, 'd2-repo'); mkdirSync(repo); const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', ...a], { cwd: repo, stdio: 'pipe', env: hermeticEnv(process.env) })
    git('init', '-q'); writeFileSync(join(repo, 'f'), 'history'); git('add', '.'); git('commit', '-qm', 'the only history'); mkdirSync(join(bundle, 'run-1')); git('bundle', 'create', '-q', join(bundle, 'run-1', 'trace.zip'), '--all')
    const old = (NOW - 72 * H) / 1000; utimesSync(join(bundle, 'run-1', 'trace.zip'), old, old)
    expect(await inspectTestOutput(bundle, NOW, 48 * H)).toEqual({ ok: false, why: 'run-1/trace.zip is not what its name says (no zip signature)' })
    const ctx = join(ROOT, 'd3', 'test-results'); put(join(ctx, 'run-1', 'error-context.md'), '# my unique notes\n')
    expect(await inspectTestOutput(ctx, NOW, 48 * H)).toEqual({ ok: false, why: 'run-1/error-context.md is text: it cannot be told from notes by its bytes' })
  })

  it('a .last-run.json that is not exactly the run marker, a planted note, a young artifact, a link, the viewer bundle → not ok', async () => {
    const marker = join(ROOT, 'm', 'test-results'); put(join(marker, '.last-run.json'), JSON.stringify({ status: 'passed', notes: 'mine' }))
    expect(await inspectTestOutput(marker, NOW, 48 * H)).toEqual({ ok: false, why: ".last-run.json is not Playwright's run marker" })
    const notes = join(ROOT, 'b', 'test-results'); put(join(notes, 'spec', 'trace.zip'), ZIP); put(join(notes, 'NOTES.md'), 'mine')
    expect(await inspectTestOutput(notes, NOW, 48 * H)).toEqual({ ok: false, why: 'NOTES.md is not a known test artifact' })
    const young = join(ROOT, 'c', 'test-results'); put(join(young, 'video.webm'), WEBM, 2)
    expect(await inspectTestOutput(young, NOW, 48 * H)).toEqual({ ok: false, why: 'video.webm is younger than 48 h' })
    const linked = join(ROOT, 'l', 'test-results'); put(join(linked, 'trace.zip'), ZIP); symlinkSync(ROOT, join(linked, 'out'))
    expect(await inspectTestOutput(linked, NOW, 48 * H)).toEqual({ ok: false, why: 'a link inside: out' })
    const report = join(ROOT, 'e', 'playwright-report'); put(join(report, 'trace', 'sw.bundle.js'))
    expect(await inspectTestOutput(report, NOW, 48 * H)).toEqual({ ok: false, why: 'trace/sw.bundle.js is not a known test artifact' })
    expect((await inspectTestOutput(join(ROOT, 'e'), NOW, 48 * H)).ok).toBe(false)
  })
})

describe('inspectToolchainStore (231-r6)', () => {
  it('ok with only node_modules (+ package-lock.json); anything else at its top → not ok', async () => {
    const s = join(ROOT, 'hw-nm', 'a'.repeat(64)); put(join(s, 'node_modules', 'pkg', 'index.js')); put(join(s, 'package-lock.json'), '{}')
    expect(await inspectToolchainStore(s)).toEqual({ ok: true, files: 2 })
    const bundle = join(ROOT, 'hw-nm', 'b'.repeat(64)); put(join(bundle, 'node_modules', 'x.js')); put(join(bundle, 'repo.bundle'), '# v2 git bundle\n')
    expect(await inspectToolchainStore(bundle)).toEqual({ ok: false, why: 'the store holds repo.bundle, not only node_modules and its lockfile marker' })
    const partial = join(ROOT, 'hw-nm', 'c'.repeat(64)); put(join(partial, 'node_modules.partial-1-2', 'x.js'))
    expect((await inspectToolchainStore(partial)).ok).toBe(false)
    const linked = join(ROOT, 'hw-nm', 'd'.repeat(64)); mkdirSync(linked, { recursive: true }); symlinkSync(join(s, 'node_modules'), join(linked, 'node_modules'))
    expect((await inspectToolchainStore(linked)).ok).toBe(false) // node_modules must be a real directory
  })
})
