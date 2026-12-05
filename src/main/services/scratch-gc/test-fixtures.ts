import { lstat, readdir, readFile } from 'fs/promises'
import { basename, join } from 'path'
import type { TestOutputVerdict } from './test-output'

/** Only the fixture families made by the role/runner/restart tests, with Node's
 * six-character mkdtemp suffix. Never a general hw-* or clone/copy allowlist. */
export function isTestFixtureName(name: string): boolean {
  return !/(?:freeze|wt-rc|wt-main|wt-rel)/.test(name) && /^hw-(?:role(?:-convo)?|roles(?:-api)?|ended|cx|rollout|assoc(?:-c|-strict)?|rr)-[A-Za-z0-9]{6}$/.test(name)
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keysOnly = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every(k => keys.includes(k))

/** Flat fixture data only; repositories, scripts, notes, nested directories,
 * links, malformed data and young files always need human review. Names alone
 * do not prove that a test directory still contains only test artifacts. */
export async function inspectTestFixture(dir: string, now: number, minAgeMs: number): Promise<TestOutputVerdict> {
  if (/(?:freeze|wt-rc|wt-main|wt-rel)/.test(dir)) return { ok: false, why: 'a pinned reference path' }
  if (!isTestFixtureName(basename(dir))) return { ok: false, why: 'not a known test fixture name' }
  const age = Math.max(minAgeMs, 48 * 3_600_000)
  const top = await lstat(dir).catch(() => null)
  if (!top?.isDirectory() || top.isSymbolicLink()) return { ok: false, why: 'not a real fixture directory' }
  if (now - top.mtimeMs < age) return { ok: false, why: 'fixture directory is younger than 48 h' }
  const names = await readdir(dir)
  if (names.length > 64) return { ok: false, why: 'too many files for a known fixture' }
  const roles = /^hw-roles?(?:-convo|-api)?-/.test(basename(dir))
  for (const name of names) {
    const file = join(dir, name), st = await lstat(file)
    if (!st.isFile() || st.nlink !== 1 || st.size > 2 * 1024 * 1024) return { ok: false, why: `${name} is not a small, unlinked fixture file` }
    if (now - st.mtimeMs < age) return { ok: false, why: `${name} is younger than 48 h` }
    if (roles ? name !== 'roles.json' : !/^(?:r|rollout|impl|review|lead|other|claude|c|p-(?:a|keyed|cx|old|sched|unread))\.jsonl$/.test(name)) return { ok: false, why: `${name} is not a known fixture file` }
    const body = await readFile(file, 'utf8')
    try {
      if (roles) {
        const data: unknown = JSON.parse(body)
        if (!object(data) || !keysOnly(data, ['version', 'claims']) || data.version !== 1 || !Array.isArray(data.claims) ||
          !data.claims.every(c => object(c) && typeof c.role === 'string' && typeof c.label === 'string' && Array.isArray(c.history) &&
            keysOnly(c, ['role', 'label', 'paneId', 'sessionId', 'holder', 'projectId', 'claimedAt', 'vacatedAt', 'handoff', 'announce', 'history', 'conversation']))) {
          return { ok: false, why: `${name} is not role-registry fixture data` }
        }
      } else {
        for (const line of body.split('\n').filter(l => l.trim())) {
          const data: unknown = JSON.parse(line)
          if (!object(data) || !keysOnly(data, ['type', 'timestamp', 'payload', 'message', 'uuid', 'parentUuid', 'sessionId']) ||
            !((data.type === 'user' || data.type === 'assistant') && object(data.message) && ('content' in data.message) ||
              (data.type === 'event_msg' || data.type === 'response_item') && object(data.payload) && typeof data.payload.type === 'string' ||
              data.type === 'session_meta' && Object.keys(data).length === 1)) {
            return { ok: false, why: `${name} is not transcript fixture data` }
          }
        }
      }
    } catch { return { ok: false, why: `${name} is not parseable fixture data` } }
  }
  return { ok: true, files: names.length }
}
