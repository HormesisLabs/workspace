import { realpathSync } from 'fs'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { createHash } from 'crypto'
import { archiveCopy, type OpsContext } from './ops'
import { execFileSync } from 'child_process'

it.skipIf(process.platform === 'win32')('rescues a session scratchpad, including artifacts in output folders, with a SHA-256 receipt', async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'hw-534-rescue-')))
  const scratch = join(root, 'claude-501'), session = join(scratch, 'project', 'session')
  const ctx: OpsContext = { tmp: root, scratchpadRoot: scratch, trashRoot: join(root, 'trash'), toolchainStoreRoot: join(root, 'nm'), projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [], archiveRoot: join(root, 'archives') }
  try {
    await mkdir(join(session, 'out'), { recursive: true })
    await writeFile(join(session, 'out', 'registered-artifact.bin'), Buffer.from([0, 1, 2, 3]))
    await writeFile(join(session, 'notes.md'), 'synthetic unique notes')
    const result = await archiveCopy(session, { untouchedForMs: 0 }, ctx)
    expect(result.ok).toBe(true)
    if (!result.ok || !result.archive) throw new Error('No rescue archive')
    expect(await readFile(result.archive + '.sha256', 'utf8')).toContain(createHash('sha256').update(await readFile(result.archive)).digest('hex'))
    const restored = join(root, 'restored')
    await mkdir(restored)
    execFileSync('tar', ['-xzf', result.archive, '-C', restored], { env: hermeticEnv(process.env) })
    expect(await readFile(join(restored, 'out', 'registered-artifact.bin'))).toEqual(Buffer.from([0, 1, 2, 3]))
    // Rescue does not remove its source.
    expect(await readFile(join(session, 'notes.md'), 'utf8')).toBe('synthetic unique notes')
  } finally { await rm(root, { recursive: true, force: true }) }
})

import { ScratchGcService, type ScratchGcHost } from './service'

it('keeps confirmed session temp when rescue fails; never falls back to unrescued removal', async () => {
  const path = '/private/tmp/claude-501/project/session', now = Date.now(), calls: string[] = []
  const host: ScratchGcHost = {
    listDirs: async () => [{ path, kind: 'scratchpad', bytes: 100, mtime: now - 48 * 3600000, ownerSessionId: 'session' }],
    liveSessionIds: async () => new Set(), openPaths: async () => new Set(),
    disk: async () => ({ freeBytes: 1, totalBytes: 100 }), remove: async () => { calls.push('remove') },
    appendLog: () => {}, registrations: () => [], forgetRegistration: () => {}, autoEnabled: () => false,
    ownerStatus: () => ({ kind: 'ended', endedAt: now - 48 * 3600000 }),
    protectedRoots: () => [], scratchRoots: () => ['/private/tmp/claude-501'], now: () => now,
    log: { info: () => {}, warn: () => {} },
    archiveCopy: async () => { calls.push('archive'); return { ok: false, why: 'cannot verify archive' } },
    beginArchive: async () => 'marker', changedSince: async () => false,
  }
  const service = new ScratchGcService(host)
  await service.scan()
  const result = await service.apply({ confirm: true, paths: [path] })
  expect(calls).toEqual(['archive'])
  expect(result.deleted).toEqual([])
  expect(result.skipped[0].reason).toContain('not archived')
})

it.skipIf(process.platform === 'win32')('finds and rescues review copies outside HW instead of leaving registered copies invisible', async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'hw-534-review-')))
  const copy = join(root, 'hw-534-review-example')
  const ctx: OpsContext = { tmp: root, scratchpadRoot: join(root, 'claude'), trashRoot: join(root, 'trash'), toolchainStoreRoot: join(root, 'nm'), projectRoots: [], referencedStoreShas: [], installedVersion: null, protectedRoots: [], archiveRoot: join(root, 'archives') }
  try {
    await mkdir(copy)
    await writeFile(join(copy, 'REPORT.md'), 'synthetic review')
    const { listDirs } = await import('./ops')
    expect((await listDirs(ctx)).some(e => e.path === copy && e.kind === 'hw-dir')).toBe(true)
    expect((await archiveCopy(copy, { untouchedForMs: 0 }, ctx)).ok).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

import { decide, RETENTION_DEFAULTS, ARCHIVE_RULE, isLaneCopyName, isAdoptableCopyName } from './policy'
// 329: the app names no other product (scripts/founder-release-denylist.mjs), so a folder of the founder's other project is
// not a Workspace copy: never adopted, never cleaned. Founder-only matching comes back in 330 (build-time define or setting).
it('a starchart-review-* folder is left alone: not a lane copy, not adoptable', () => {
  for (const name of ['starchart-review-x', 'starchart-review-2026-11']) {
    expect(isLaneCopyName(name)).toBe(false)
    expect(isAdoptableCopyName(name)).toBe(false)
  }
  expect(isLaneCopyName('hw-534-review-example')).toBe(true)
  expect(isAdoptableCopyName('hw-534-review-example')).toBe(true)
})
it('admits old known unregistered copies only through rescue, and keeps live sessions', () => {
  const now = Date.now(), old = now - 25 * 3600000
  expect(decide({ path: '/private/tmp/hw-534-review-old', kind: 'hw-dir', bytes: 1, mtime: old, registered: false, owner: { kind: 'none' } }, RETENTION_DEFAULTS, now)).toMatchObject({ decision: 'delete', rule: ARCHIVE_RULE, basis: 'idle' })
  expect(decide({ path: '/private/tmp/claude-501/p/s', kind: 'scratchpad', bytes: 1, mtime: old, owner: { kind: 'ended', endedAt: old } }, RETENTION_DEFAULTS, now)).toMatchObject({ decision: 'delete', rule: ARCHIVE_RULE })
  expect(decide({ path: '/private/tmp/claude-501/p/s', kind: 'scratchpad', bytes: 1, mtime: old, owner: { kind: 'live' } }, RETENTION_DEFAULTS, now).decision).toBe('keep')
})

it('a closed lane admits its registered copy for rescue, but a live owner still keeps it', () => {
  const now = Date.now()
  const e = { path: '/private/tmp/hw-534-review', kind: 'hw-dir' as const, bytes: 1, mtime: now - 3600000, registered: true, laneOpen: false }
  expect(decide({ ...e, owner: { kind: 'none' } }, RETENTION_DEFAULTS, now)).toMatchObject({ decision: 'delete', rule: ARCHIVE_RULE, basis: 'lane-closed' })
  expect(decide({ ...e, owner: { kind: 'live' } }, RETENTION_DEFAULTS, now).decision).toBe('keep')
})

it.skipIf(process.platform === 'win32')('rescues an unreachable commit even after its reflog expires', async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'hw-534-reflog-'))), copy = join(root, 'hw-review'), out = join(root, 'restore')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-C', cwd, ...args], { encoding: 'utf8', env: hermeticEnv(process.env) }).trim()
  try {
    await mkdir(copy); git(copy, 'init', '-q')
    await writeFile(join(copy, 'a'), 'base'); git(copy, 'add', 'a'); git(copy, 'commit', '-qm', 'base')
    await writeFile(join(copy, 'a'), 'unreachable'); git(copy, 'add', 'a'); git(copy, 'commit', '-qm', 'unreachable')
    const lost = git(copy, 'rev-parse', 'HEAD'); git(copy, 'reset', '--hard', 'HEAD~1')
    git(copy, 'reflog', 'expire', '--expire=now', '--all')
    const { archiveCopy: rescue } = await import('./archive')
    const result = await rescue({ path: copy, archiveRoot: join(root, 'archives'), repos: [], untouchedForMs: 0 })
    if (!result.ok || !result.archive) throw new Error(JSON.stringify(result))
    await mkdir(out); execFileSync('tar', ['-xzf', result.archive, '-C', out], { env: hermeticEnv(process.env) })
    const manifest = JSON.parse(await readFile(join(out, '.hw-archive-git/manifest.json'), 'utf8'))
    const restoredRepo = join(root, 'repo'); git(root, 'clone', '--bare', join(out, '.hw-archive-git', manifest.bundles[0].file), restoredRepo)
    expect(git(restoredRepo, 'show', lost + ':a')).toBe('unreachable')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps an open pane’s registered copy even when its process sleeps for a day', () => {
  const now = Date.now()
  expect(decide({ path: '/private/tmp/hw-534-copy', kind: 'hw-dir', bytes: 1, mtime: now - 48 * 3600000, registered: true, laneOpen: true, ownerPane: 'open', owner: { kind: 'ended', endedAt: now - 48 * 3600000 } }, RETENTION_DEFAULTS, now).decision).toBe('keep')
})

it.skipIf(process.platform === 'win32')('does not adopt a freshly copied directory whose mtimes were preserved', async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'hw-534-fresh-'))), copy = join(root, 'hw-534-review-fresh')
  try {
    const { utimes } = await import('fs/promises')
    await mkdir(copy); await writeFile(join(copy, 'notes'), 'new work with old mtime')
    const old = new Date(Date.now() - 48 * 3600000)
    await utimes(join(copy, 'notes'), old, old); await utimes(copy, old, old)
    const { archiveCopy: rescue } = await import('./archive')
    expect(await rescue({ path: copy, archiveRoot: join(root, 'archive'), repos: [], untouchedForMs: 24 * 3600000, preserveAll: true })).toMatchObject({ ok: false })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.skipIf(process.platform === 'win32')('detects a write during rescue even if the writer restores the old mtime', async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'hw-534-marker-'))), copy = join(root, 'hw-copy')
  try {
    const { utimes } = await import('fs/promises')
    const { beginArchive, changedSince } = await import('./ops')
    await mkdir(copy); await writeFile(join(copy, 'notes'), 'old')
    const marker = await beginArchive(copy, { archiveRoot: join(root, 'archive') } as never)
    await new Promise(resolve => setTimeout(resolve, 20))
    await writeFile(join(copy, 'notes'), 'new')
    const old = new Date(Date.now() - 48 * 3600000); await utimes(join(copy, 'notes'), old, old)
    expect(await changedSince(copy, marker)).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rescues a closed pane’s session immediately but keeps a freshly ended open pane’s session', () => {
  const now = Date.now()
  const entry = { path: '/private/tmp/claude-501/p/s', kind: 'scratchpad', bytes: 1, mtime: now, owner: { kind: 'ended', endedAt: now, paneClosed: true } }
  expect(decide(entry as never, RETENTION_DEFAULTS, now)).toMatchObject({ decision: 'delete', rule: ARCHIVE_RULE, basis: 'session-closed' })
  expect(decide({ ...entry, owner: { ...entry.owner, paneClosed: false } } as never, RETENTION_DEFAULTS, now).decision).toBe('keep')
})
