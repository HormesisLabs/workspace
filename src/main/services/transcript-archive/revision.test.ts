import { localDay } from './active-days'
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, utimesSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { archiveFile, planArchive, restoreTranscriptSync } from './core'
import { TranscriptArchiveWorker } from './worker'
const policy = { enabled: true, afterHours: 24, maximumAfterDays: 7 }
const dirs: string[] = []
const id = '11111111-1111-4111-8111-111111111111'
afterEach(() => { dirs.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })) })
function fixture() {
 const dir = mkdtempSync(join(tmpdir(), 'hw-466-r2-')); dirs.push(dir)
 const root = join(dir, 'projects'), folder = join(root, 'project'), path = join(folder, id + '.jsonl')
 mkdirSync(folder, { recursive: true }); mkdirSync(join(dir, 'sessions'))
 const head = 'original conversation\n'.repeat(100)
 writeFileSync(path, head); utimesSync(path, 1, 1)
 const worker = new TranscriptArchiveWorker({ activeDays: () => Array.from({ length: 31 }, (_, n) => localDay(Date.now() - n * 86400000)), roots: () => [root], live: () => new Set(), pressure: () => false, policy: () => policy, log: () => {}, save: () => {} })
 const live = () => writeFileSync(join(dir, 'sessions', process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: id }))
 return { dir, root, folder, path, head, worker, live }
}
async function archived() { const f = fixture(); const [c] = await planArchive([f.root], policy, new Set()); await archiveFile(c, () => true); return f }
it('excludes an external live Claude pid record even with a two-day-old transcript', async () => {
 const f = fixture(); f.live(); expect(await f.worker.dryRun()).toEqual([])
 await f.worker.run(); expect(readFileSync(f.path, 'utf8')).toBe(f.head)
})
it('a second Workspace worker cannot modify a root with a live owner lock', async () => {
 const f = fixture(); writeFileSync(join(f.root, '.hw-transcript-archive.lock'), JSON.stringify({ pid: process.pid }))
 await f.worker.run(); expect(readFileSync(f.path, 'utf8')).toBe(f.head)
})
it('reconciles a complete plaintext superset without duplicating its archived head', async () => {
 const f = await archived(); writeFileSync(f.path, f.head + 'tail\n')
 expect(restoreTranscriptSync(f.path)).toBe(false)
 expect(readFileSync(f.path, 'utf8')).toBe(f.head + 'tail\n'); expect(existsSync(f.path + '.gz')).toBe(false)
})
it('reconciles a foreign tail, preserves its backup and verifies identical head + tail', async () => {
 const f = await archived(); writeFileSync(f.path, 'new tail\n')
 expect(restoreTranscriptSync(f.path)).toBe(true)
 expect(readFileSync(f.path, 'utf8')).toBe(f.head + 'new tail\n')
 const tail = readdirSync(f.folder).find(n => n.includes('.hw-tail-'))!
 expect(readFileSync(join(f.folder, tail), 'utf8')).toBe('new tail\n')
 expect(existsSync(f.path + '.gz')).toBe(false)
})
it('corrupt head beside a tail refuses resume while retaining both', async () => {
 const f = await archived(); writeFileSync(f.path, 'tail\n'); writeFileSync(f.path + '.gz', 'broken')
 expect(() => restoreTranscriptSync(f.path)).toThrow(/restore/i)
 expect(readFileSync(f.path, 'utf8')).toBe('tail\n'); expect(existsSync(f.path + '.gz')).toBe(true)
})
it('worker self-heals both representations before counting saved space', async () => {
 const f = await archived(); writeFileSync(f.path, 'tail\n'); utimesSync(f.path, 1, 1)
 await f.worker.run(); expect(readFileSync(f.path, 'utf8')).toBe(f.head + 'tail\n')
 expect(f.worker.status.mergedSplits).toBe(1)
})
it('self-heals orphan metadata and sweeps only old archive temp names', async () => {
 const f = fixture(); writeFileSync(f.path + '.gz.hw.json', '{}')
 const old = f.path + '.gz.12345678-1234-4234-8234-123456789abc.tmp'
 const recent = f.path + '.12345678-1234-4234-8234-123456789abc.restore.tmp'
 writeFileSync(old, 'temporary'); utimesSync(old, 1, 1); writeFileSync(recent, 'temporary')
 await f.worker.run(); expect(existsSync(f.path + '.gz')).toBe(true)
 expect(existsSync(old)).toBe(false); expect(existsSync(recent)).toBe(true)
})
it('rechecks external PID records after planning before any unlink', async () => {
 const f = fixture(), plan = await f.worker.dryRun()
 f.worker.dryRun = async () => { f.live(); return plan }
 await f.worker.run(); expect(readFileSync(f.path, 'utf8')).toBe(f.head)
 expect(existsSync(f.path + '.gz')).toBe(false)
})
it('dead PID records do not block archiving and stale root locks are reclaimed', async () => {
 const f = fixture()
 writeFileSync(join(f.dir, 'sessions/2147483647.json'), JSON.stringify({ pid: 2147483647, sessionId: id }))
 writeFileSync(join(f.root, '.hw-transcript-archive.lock'), JSON.stringify({ pid: 2147483647 }))
 await f.worker.run(); expect(existsSync(f.path + '.gz')).toBe(true)
 expect(existsSync(join(f.root, '.hw-transcript-archive.lock'))).toBe(false)
})
it('invalid live registry fails closed without archiving', async () => {
 const f = fixture(); writeFileSync(join(f.dir, 'sessions', process.pid + '.json'), '{partial')
 await f.worker.run(); expect(readFileSync(f.path, 'utf8')).toBe(f.head)
 expect(f.worker.status.failures).toBeGreaterThan(0)
})
it('worker leaves recent or live split transcripts untouched', async () => {
 const f = await archived(); writeFileSync(f.path, 'tail\n')
 await f.worker.run(); expect(readFileSync(f.path, 'utf8')).toBe('tail\n')
 utimesSync(f.path, 1, 1); f.live(); await f.worker.run()
 expect(readFileSync(f.path, 'utf8')).toBe('tail\n'); expect(existsSync(f.path + '.gz')).toBe(true)
})
