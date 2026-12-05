import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { RETENTION_DEFAULTS } from './policy'
import { ScratchGcService, type ScratchEntry, type ScratchGcHost } from './service'
import { inspectTestOutput, inspectToolchainStore } from './test-output'
import { containsGit, proveNoUniqueWork } from './unique-work'

/**
 * 231-r5, the PM's final ruling pinned with EVERY fixture Verifier D used (r1–r4 verdicts), on a real disk with real git
 * and the REAL gates (git-by-content, test-output inspection) and unique-work check. Automatic = the app's caches (its
 * trash, unused toolchain stores) + known test artifacts older than 48 h, none holding a git repository. Everything else —
 * lane copies, clones, worktrees, scratchpads — is REPORTED for the founder. Nothing else is removed.
 */

const H = 3_600_000
const NOW = Date.now()
const OLD = (NOW - 72 * H) / 1000
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'hw-janitor-r5-')))
const q = (...s: string[]) => join(ROOT, ...s)
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', '-c', 'init.defaultBranch=main', ...a], { cwd, stdio: 'pipe', env: hermeticEnv(process.env) }).toString()
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42])
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0])
const file = (p: string, body: string | Buffer, old = true) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body); if (old) utimesSync(p, OLD, OLD) }
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))

// ── r1–r3: lane copies (all registered to a STAGED lane) ─────────────────
const base = q('base'); file(join(base, 'src', 'a.ts'), 'a\n'); file(join(base, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
const origin = q('origin'); mkdirSync(origin); git(origin, 'init', '-q'); writeFileSync(join(origin, 'a.txt'), 'a\n'); git(origin, 'add', '.'); git(origin, 'commit', '-qm', 'a')
const copies: Record<string, string> = {}
const cut = (name: string) => { const c = q(`hw-${name}`); cpSync(base, c, { recursive: true }); copies[name] = c; return c }
git(origin, 'worktree', 'add', '-q', q('hw-dirtywt'), '-b', 'dirty'); copies.dirtywt = q('hw-dirtywt'); writeFileSync(q('hw-dirtywt', 'a.txt'), 'edit\n')
git(ROOT, 'clone', '-q', origin, q('hw-unpushed')); copies.unpushed = q('hw-unpushed'); git(q('hw-unpushed'), 'checkout', '-qb', 'x'); writeFileSync(q('hw-unpushed', 'b'), 'b'); git(q('hw-unpushed'), 'add', '.'); git(q('hw-unpushed'), 'commit', '-qm', 'x')
{ const d = join(cut('deepgit'), 'deep', 'a', 'b', 'c', 'd', 'e', 'f', 'g'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'x'), 'x'); git(d, 'init', '-q'); git(d, 'add', '.'); git(d, 'commit', '-qm', 'only') }
git(ROOT, 'clone', '-q', origin, q('hw-ignoredout')); copies.ignoredout = q('hw-ignoredout'); writeFileSync(q('hw-ignoredout', '.git', 'info', 'exclude'), 'out/\n'); file(q('hw-ignoredout', 'out', 'REPORT.md'), 'findings\n')
git(ROOT, 'clone', '-q', origin, q('hw-reflog')); copies.reflog = q('hw-reflog'); writeFileSync(q('hw-reflog', 'l'), 'l'); git(q('hw-reflog'), 'add', '.'); git(q('hw-reflog'), 'commit', '-qm', 'l'); git(q('hw-reflog'), 'reset', '-q', '--hard', 'origin/main')
writeFileSync(join(cut('nmedit'), 'node_modules', 'pkg', 'index.js'), 'module.exports = 2\n')
file(join(cut('nmnotes'), 'node_modules', '.notes', 'findings.md'), 'mine\n')
cut('exact')

// ── r4: scratchpads (ended 48 h ago), a bare repo, notes planted in old test output ──
const pad = (n: string) => q('claude-501', 'proj', n)
file(join(pad('only-report'), 'REPORT.md'), '# the only copy of this report\n')
file(join(pad('bare-repo'), 'notes.txt'), 'n\n'); git(pad('bare-repo'), 'init', '-q', '--bare', 'work.git')
file(join(pad('regenerable'), 'cache.bin'), 'x')
// auto kinds, each tested by content: a bare repo in the trash and in a toolchain store (no `.git` name anywhere)
const trashBare = q('trash', 'bare'); mkdirSync(trashBare, { recursive: true }); git(trashBare, 'init', '-q', '--bare', 'history.git')
const trashPlain = q('trash', 'plain'); file(join(trashPlain, 'old.bin'), 'x')
const storeBare = q('hw-nm', 'b'.repeat(64)); file(join(storeBare, 'node_modules', 'pkg', 'index.js'), ''); git(join(storeBare, 'node_modules', 'pkg'), 'init', '-q', '--bare', 'vendored')
const storePlain = q('hw-nm', 'c'.repeat(64)); file(join(storePlain, 'node_modules', 'pkg', 'index.js'), 'x'); file(join(storePlain, 'package-lock.json'), '{}')
// test output: planted notes (3 d old); only known artifacts (3 d old); a known artifact from today
const notesOut = q('hw-artifacts-a', 'test-results'); file(join(notesOut, 'spec-chromium', 'trace.zip'), 'z'); file(join(notesOut, 'NOTES.md'), 'my notes\n')
const knownOut = q('hw-artifacts-b', 'test-results'); file(join(knownOut, 'spec-chromium', 'trace.zip'), ZIP); file(join(knownOut, 'spec-chromium', 'video.webm'), WEBM); file(join(knownOut, 'spec-chromium', 'test-failed-1.png'), PNG); file(join(knownOut, '.last-run.json'), JSON.stringify({ status: 'passed', failedTests: [] }))
const freshOut = q('hw-artifacts-c', 'test-results'); file(join(freshOut, 'video.webm'), WEBM, false)

// ── r5 (VERDICT-223-janitor-r5.md): work disguised to pass the two automatic kinds ──
const bundleOf = (dest: string) => { const r = q(`src-${Math.random().toString(36).slice(2)}`); mkdirSync(r); git(r, 'init', '-q'); writeFileSync(join(r, 'h'), 'history'); git(r, 'add', '.'); git(r, 'commit', '-qm', 'the only history'); mkdirSync(join(dest, '..'), { recursive: true }); git(r, 'bundle', 'create', '-q', dest, '--all'); utimesSync(dest, OLD, OLD); rmSync(r, { recursive: true, force: true }) }
const dNotesPng = q('hw-d-png', 'test-results'); file(join(dNotesPng, 'run-1', 'notes.png'), 'plain text notes\n')
const dBundleZip = q('hw-d-zip', 'test-results'); bundleOf(join(dBundleZip, 'run-1', 'trace.zip'))
const dErrorCtx = q('hw-d-ctx', 'test-results'); file(join(dErrorCtx, 'run-1', 'error-context.md'), '# unique notes\n')
const dStoreHeadLink = q('hw-nm', 'd'.repeat(64)); file(join(dStoreHeadLink, 'node_modules', 'x.js'), ''); git(dStoreHeadLink, 'init', '-q', '--bare', 'x.git')
{ const h = join(dStoreHeadLink, 'x.git', 'HEAD'); rmSync(h); symlinkSync('refs/heads/main', h) } // git accepts a symlinked HEAD
const dStoreBundle = q('hw-nm', 'e'.repeat(64)); file(join(dStoreBundle, 'node_modules', 'x.js'), ''); bundleOf(join(dStoreBundle, 'repo.bundle'))
const dTrashBundle = q('trash', 'bundle'); bundleOf(join(dTrashBundle, 'history.bundle'))

function host(removed: string[]): ScratchGcHost {
  const e = (path: string, kind: ScratchEntry['kind'], extra: Partial<ScratchEntry> = {}): ScratchEntry => ({ path, kind, ownerSessionId: null, mtime: NOW - 72 * H, bytes: 1024 ** 2, ...extra })
  return {
    listDirs: async () => [
      ...Object.values(copies).map((p) => e(p, 'hw-dir')),
      ...['only-report', 'bare-repo', 'regenerable'].map((n) => e(pad(n), 'scratchpad', { ownerSessionId: n })),
      e(trashBare, 'trash', { birth: NOW - 72 * H }), e(trashPlain, 'trash', { birth: NOW - 72 * H }),
      e(storeBare, 'toolchain-store', { referenced: false }), e(storePlain, 'toolchain-store', { referenced: false }),
      e(notesOut, 'playwright-artifact'), e(knownOut, 'playwright-artifact'), e(freshOut, 'playwright-artifact'),
      e(dNotesPng, 'playwright-artifact'), e(dBundleZip, 'playwright-artifact'), e(dErrorCtx, 'playwright-artifact'),
      e(dStoreHeadLink, 'toolchain-store', { referenced: false }), e(dStoreBundle, 'toolchain-store', { referenced: false }), e(dTrashBundle, 'trash', { birth: NOW - 72 * H }),
    ],
    liveSessionIds: async () => new Set<string>(),
    openPaths: async () => new Set<string>(),
    disk: async () => ({ freeBytes: 12 * 1024 ** 3, totalBytes: 926 * 1024 ** 3 }), // pressure: the rm path, no undo
    remove: async (p) => { removed.push(p) },
    appendLog: () => {},
    registrations: () => Object.values(copies).map((path) => ({ path, ownerSessionId: 'pty-gone', laneId: 'staged', base, registeredAt: 0 })),
    forgetRegistration: () => {},
    autoEnabled: () => true,
    policy: () => RETENTION_DEFAULTS,
    ownerStatus: () => ({ kind: 'ended', endedAt: NOW - 48 * H }),
    laneOpen: () => false,
    paneGone: () => true,
    proveNoUniqueWork: (path, reg) => proveNoUniqueWork({ copy: path, base: reg?.base ?? null }),
    containsGit: (path) => containsGit(path),
    inspectTestOutput: (path) => inspectTestOutput(path, NOW, 48 * H),
    inspectToolchainStore: (path) => inspectToolchainStore(path),
    protectedRoots: () => [],
    scratchRoots: () => [q('claude-501'), ROOT],
    now: () => NOW,
    log: { info: () => {}, warn: () => {} },
  }
}

// Real containsGit/proveNoUniqueWork call Unix find/diff/patch; keep Windows out of this integration.
describe.skipIf(process.platform === 'win32')('231-r5 policy, with every fixture Verifier D used (r1–r4)', () => {
  it('a pass under disk pressure deletes only caches and proven old test artifacts with no repository; everything else is listed', async () => {
    const removed: string[] = []
    const report = await new ScratchGcService(host(removed)).pass('pressure:gc')
    const by = Object.fromEntries(report.candidates.map((c) => [c.path.replace(`${ROOT}/`, ''), c]))
    // The only removals: the plain trash entry, the plain unused toolchain store, the old known-artifact test output.
    expect(removed.sort()).toEqual([trashPlain, storePlain, knownOut].sort())
    // r1–r3: every lane copy — even the exact one — is a report with its unique-work line. 311: a staged registered copy is now
    // removed only by archive-then-delete; this host has no archive port, so each stays listed (fail closed).
    for (const name of Object.keys(copies)) expect(by[`hw-${name}`], name).toMatchObject({ decision: 'report', rule: 'no-archive' })
    expect(by['hw-reflog'].reason).toMatch(/only in the reflog/)
    expect(by['hw-nmnotes'].reason).toMatch(/node_modules\/\.notes\/findings\.md/)
    // r4 (1): scratchpads are the founder's call — the only copy of a report stays.
    for (const n of ['only-report', 'bare-repo', 'regenerable']) expect(by[`claude-501/proj/${n}`], n).toMatchObject({ decision: 'report', rule: 'no-archive' })
    // r4 (2): a bare repository found by CONTENT, in the kinds that are still automatic.
    expect(by['trash/bare']).toMatchObject({ decision: 'report', rule: 'contains-git', reason: expect.stringMatching(/contains a git repository/) })
    expect(by[`hw-nm/${'b'.repeat(64)}`]).toMatchObject({ decision: 'report', rule: 'contains-git' })
    // r4 (3): test output with anything but known artifacts, or anything younger than 48 h, is listed.
    expect(by['hw-artifacts-a/test-results']).toMatchObject({ decision: 'report', rule: 'test-output', reason: expect.stringMatching(/NOTES\.md is not a known test artifact/) })
    expect(by['hw-artifacts-c/test-results']).toMatchObject({ decision: 'report', rule: 'test-output', reason: expect.stringMatching(/younger than 48 h/) })
    // r5 → r6: Verifier D's six disguises, all listed, none removed.
    expect(by['hw-d-png/test-results']).toMatchObject({ decision: 'report', rule: 'test-output', reason: expect.stringMatching(/notes\.png is not what its name says/) })
    expect(by['hw-d-zip/test-results']).toMatchObject({ decision: 'report', reason: expect.stringMatching(/git repository|trace\.zip is not what its name says/) })
    expect(by['hw-d-ctx/test-results']).toMatchObject({ decision: 'report', rule: 'test-output', reason: expect.stringMatching(/error-context\.md is text/) })
    expect(by[`hw-nm/${'d'.repeat(64)}`]).toMatchObject({ decision: 'report', rule: 'contains-git' }) // symlinked HEAD
    expect(by[`hw-nm/${'e'.repeat(64)}`]).toMatchObject({ decision: 'report', rule: 'contains-git' }) // repo.bundle
    expect(by['trash/bundle']).toMatchObject({ decision: 'report', rule: 'contains-git' }) // history.bundle
  })
})
