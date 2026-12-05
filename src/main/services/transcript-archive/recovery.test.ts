import { afterEach, expect, it } from 'vitest'
import { createHash } from 'crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync, linkSync, renameSync, unlinkSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { archiveFile, planArchive, restoreTranscriptSync } from './core'
const dirs: string[] = []
afterEach(() => { dirs.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })) })
async function fixture() {
 const dir = mkdtempSync(join(tmpdir(), 'hw-466-recover-')); dirs.push(dir); mkdirSync(join(dir, 'project'))
 const path = join(dir, 'project/session.jsonl'); writeFileSync(path, 'head\n'); utimesSync(path, 1, 1)
 const [candidate] = await planArchive([dir], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
 await archiveFile(candidate, () => true); return { dir: join(dir, 'project'), path }
}
function journal(path: string, tail: string) {
 const merged = 'head\ntail\n'
 writeFileSync(path + '.hw-merge.json', JSON.stringify({ tail, merged: { bytes: Buffer.byteLength(merged), lines: 2, sha256: createHash('sha256').update(merged).digest('hex') } }))
}
it('crash state after tail rename retains head/tail; retry merges exactly once', async () => {
 const f = await fixture(); writeFileSync(f.path, 'tail\n')
 const backup = 'session.jsonl.hw-tail-123-uuid'; journal(f.path, backup)
 renameSync(f.path, join(f.dir, backup)) // crash snapshot: journal synced, tail renamed, publication not reached
 expect(restoreTranscriptSync(f.path)).toBe(true); expect(readFileSync(f.path, 'utf8')).toBe('head\ntail\n')
 expect(restoreTranscriptSync(f.path)).toBe(false); expect(readFileSync(join(f.dir, backup), 'utf8')).toBe('tail\n')
})
it('crash state after merged publication and gzip removal heals sidecars on retry', async () => {
 const f = await fixture(); const backup = 'session.jsonl.hw-tail-123-uuid'
 writeFileSync(join(f.dir, backup), 'tail\n'); journal(f.path, backup)
 writeFileSync(f.path, 'head\ntail\n'); unlinkSync(f.path + '.gz')
 expect(restoreTranscriptSync(f.path)).toBe(false)
 expect(existsSync(f.path + '.hw-merge.json')).toBe(false)
 expect(readFileSync(f.path, 'utf8')).toBe('head\ntail\n')
})
it('recovers publication hardlinks left by a crash immediately after link()', async () => {
 const f = await fixture(), name = '.12345678-1234-4234-8234-123456789abc.tmp'
 linkSync(f.path + '.gz', f.path + '.gz' + name)
 expect(restoreTranscriptSync(f.path)).toBe(true)
 expect(readFileSync(f.path, 'utf8')).toBe('head\n'); expect(existsSync(f.path + '.gz' + name)).toBe(false)
})

it('reclaims orphan metadata even when its publication temp is still hard-linked', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'hw-466-orphan-')); dirs.push(dir); mkdirSync(join(dir, 'project'))
 const path = join(dir, 'project/session.jsonl'), meta = path + '.gz.hw.json'
 writeFileSync(path, 'head\n'); utimesSync(path, 1, 1)
 writeFileSync(meta, '{}'); linkSync(meta, meta + '.12345678-1234-4234-8234-123456789abc.tmp')
 const [candidate] = await planArchive([dir], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
 expect(await archiveFile(candidate, () => true)).toBe('archived')
 expect(restoreTranscriptSync(path)).toBe(true); expect(readFileSync(path, 'utf8')).toBe('head\n')
})
