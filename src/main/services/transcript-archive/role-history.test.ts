import { it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { RoleRegistry } from '../agent-roles'
import { TranscriptArchiveWorker } from './worker'
import { localDay } from './active-days'
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))
it('never archives a closed lead after role turnover, registry reload and ordinary reclassification', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'hw-466-role-')); dirs.push(dir)
 const file = join(dir, 'roles.json'), roles = new RoleRegistry(file)
 roles.claim({ role: 'project-lead', paneId: 'closed-pane', sessionId: null, holder: 'Lead', conversation: { provider: 'claude', root: 'lead' } }, () => false)
 roles.claim({ role: 'project-lead', paneId: 'successor', sessionId: null, holder: 'Next', conversation: { provider: 'claude', root: 'next' } }, () => false)
 roles.noteTranscriptIdentity('lead', false)
 roles.noteTranscriptIdentity('worker', false, true)
 roles.noteTranscriptIdentity('unknown', false)
 const loaded = new RoleRegistry(file)
 const root = join(dir, 'projects'); mkdirSync(join(root, 'project'), { recursive: true })
 for (const id of ['lead', 'worker', 'unknown']) { const path = join(root, 'project', id + '.jsonl'); writeFileSync(path, 'kept\n'); utimesSync(path, 1, 1) }
 const w = new TranscriptArchiveWorker({ roots: () => [root], activeDays: () => Array.from({ length: 31 }, (_, n) => localDay(Date.now() - n * 86400000)), live: () => new Set(), eligible: id => loaded.transcriptMayArchive(id), pressure: () => false, policy: () => ({ enabled: true, afterHours: 24, maximumAfterDays: 7, afterActiveDays: 7 }), save: () => {}, log: () => {} })
 expect((await w.dryRun()).map(c => c.sessionId)).toEqual(['worker'])
 await w.run()
 expect(existsSync(join(root, 'project/lead.jsonl'))).toBe(true)
 expect(existsSync(join(root, 'project/unknown.jsonl'))).toBe(true)
 expect(existsSync(join(root, 'project/worker.jsonl.gz'))).toBe(true)
})
