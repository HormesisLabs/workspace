import { afterAll, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectTestOutput } from './test-output'
import { listDirs, type OpsContext } from './ops'
import { decide, RETENTION_DEFAULTS, type ScratchKind } from './policy'

const root = mkdtempSync(join(tmpdir(), 'hw-fixture-inspect-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const now = Date.now(), H = 3_600_000
function fixture(name: string, files: Record<string, string> = {}) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(dir, name), contents)
    utimesSync(join(dir, name), (now - 72 * H) / 1000, (now - 72 * H) / 1000)
  }
  utimesSync(dir, (now - 72 * H) / 1000, (now - 72 * H) / 1000)
  return dir
}
const event = JSON.stringify({ type: 'event_msg', timestamp: '2026-09-12T00:00:00Z', payload: { type: 'task_complete', turn_id: 'main' } }) + '\n'

it('lists the exact mkdtemp fixture families separately from copies, with a 48-hour floor', async () => {
  for (const prefix of ['hw-role-', 'hw-role-convo-', 'hw-roles-', 'hw-roles-api-', 'hw-ended-', 'hw-cx-', 'hw-rollout-', 'hw-assoc-', 'hw-assoc-c-', 'hw-assoc-strict-', 'hw-rr-']) fixture(prefix + 'Ab12Cd')
  fixture('hw-role-freeze'); fixture('hw-role-release'); fixture('hw-239-release'); fixture('hw-assoc-Ab12Cd-copy')
  const ctx: OpsContext = { tmp: root, scratchpadRoot: join(root, 'absent'), trashRoot: join(root, 'trash'), toolchainStoreRoot: join(root, 'store'), projectRoots: [], protectedRoots: [], referencedStoreShas: [], installedVersion: null }
  const entries = await listDirs(ctx)
  expect(entries.filter(e => e.kind === ('test-fixture' as ScratchKind))).toHaveLength(11)
  expect(entries.find(e => e.path.endsWith('hw-239-release'))?.kind).toBe('hw-dir')
  expect(entries.find(e => e.path.endsWith('hw-role-freeze'))?.kind).toBe('hw-dir')
  const entry = { path: join(root, 'hw-cx-Ab12Cd'), kind: 'test-fixture' as ScratchKind, bytes: 1, mtime: now - 48 * H, owner: { kind: 'none' as const } }
  expect(decide(entry, RETENTION_DEFAULTS, now)?.decision).toBe('delete')
  expect(decide({ ...entry, mtime: now - 48 * H + 1 }, RETENTION_DEFAULTS, now)?.decision).toBe('keep')
  expect(decide({ ...entry, protected: true }, RETENTION_DEFAULTS, now)?.decision).toBe('keep')
  expect(decide({ ...entry, openUnknown: true }, RETENTION_DEFAULTS, now)?.decision).toBe('keep')
})

it('accepts only old, flat, recognizable fixture data, not a directory name alone', async () => {
  const transcript = fixture('hw-cx-Ab12Ce', { 'r.jsonl': event })
  expect(await inspectTestOutput(transcript, now, 48 * H)).toEqual({ ok: true, files: 1 })
  const roles = fixture('hw-roles-Ab12Ce', { 'roles.json': JSON.stringify({ version: 1, claims: [] }) })
  expect((await inspectTestOutput(roles, now, 48 * H)).ok).toBe(true)
  const empty = fixture('hw-ended-Ab12Ce')
  expect((await inspectTestOutput(empty, now, 48 * H)).ok).toBe(true)
  for (const [suffix, files] of Object.entries<Record<string, string>>({
    Ab12Cf: { 'NOTES.md': 'work' },
    Ab12Cg: { 'r.jsonl': '{"notes":"work"}' },
    Ab12Ch: { 'r.jsonl': '# v2 git bundle\n' },
    Ab12Ci: { 'package.json': '{}' },
    Ab12Cj: { '.git': 'gitdir: elsewhere' },
  })) expect((await inspectTestOutput(fixture('hw-cx-' + suffix, files), now, 48 * H)).ok).toBe(false)
  const tree = fixture('hw-cx-Ab12Ck'); mkdirSync(join(tree, 'src')); utimesSync(tree, (now - 72 * H) / 1000, (now - 72 * H) / 1000)
  expect((await inspectTestOutput(tree, now, 48 * H)).ok).toBe(false)
  const linked = fixture('hw-cx-Ab12Cl'); symlinkSync(join(transcript, 'r.jsonl'), join(linked, 'r.jsonl')); utimesSync(linked, (now - 72 * H) / 1000, (now - 72 * H) / 1000)
  expect((await inspectTestOutput(linked, now, 48 * H)).ok).toBe(false)
  utimesSync(join(transcript, 'r.jsonl'), now / 1000, now / 1000)
  expect((await inspectTestOutput(transcript, now, 48 * H)).ok).toBe(false)
})

it('scan/apply rechecks fixture contents and keeps worktrees, unknown/open/protected paths', async () => {
  const { ScratchGcService } = await import('./service')
  const { containsGit } = await import('./unique-work')
  const good = fixture('hw-cx-Aa11Bb', { 'r.jsonl': event })
  const changed = fixture('hw-cx-Aa11Bc', { 'r.jsonl': event })
  const work = fixture('hw-239-copy', { 'notes.md': 'work' })
  const busy = fixture('hw-cx-Aa11Bd', { 'r.jsonl': event })
  const protectedDir = fixture('hw-cx-Aa11Be', { 'r.jsonl': event })
  const unchecked = fixture('hw-cx-Aa11Bf', { 'r.jsonl': event })
  const git = fixture('hw-cx-Aa11Bg', { '.git': 'gitdir: /kept/reference' })
  const registered = fixture('hw-cx-Aa11Bh', { 'r.jsonl': event })
  const removed: string[] = []
  const paths = [good, changed, work, busy, protectedDir, unchecked, git, registered]
  const svc = new ScratchGcService({
    listDirs: async () => paths.map(path => ({ path, kind: (path === work ? 'hw-dir' : 'test-fixture') as ScratchKind, bytes: 100, mtime: now - 72 * H, ownerSessionId: null })),
    liveSessionIds: async () => new Set(),
    openPaths: async () => ({ open: new Set([join(busy, 'r.jsonl')]), unchecked: new Set([unchecked]), method: 'per-dir', notes: [] }),
    disk: async () => ({ freeBytes: 10 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }),
    remove: async path => { removed.push(path) },
    appendLog: () => {}, registrations: () => [{ path: registered, ownerSessionId: 'lane-owner', registeredAt: now - 72 * H, laneId: '246' }], laneOpen: () => false, forgetRegistration: () => {}, autoEnabled: () => true,
    protectedRoots: () => [protectedDir], scratchRoots: () => [root], now: () => now,
    containsGit, inspectTestOutput: path => inspectTestOutput(path, now, 48 * H), log: { info: () => {}, warn: () => {} },
  })
  const report = await svc.scan()
  expect(report.errors).toEqual([])
  expect(report.candidates.find(e => e.path === registered)).toMatchObject({ kind: 'hw-dir', decision: 'report' })
  expect(report.candidates.filter(e => e.decision === 'delete').map(e => e.path)).toEqual([good, changed])
  writeFileSync(join(changed, 'NOTES.md'), 'new work after scan')
  await svc.apply()
  expect(removed).toEqual([good])
})
