import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { mkdirSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'

/**
 * F4c, end to end over real transcript files: a HOME holding BOTH the
 * founder's conversations and the demo's. In a secondary instance every
 * history surface returns only the demo's; the primary still sees both.
 */

const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-f4c-home-'))
  process.env.HOME = HOME
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-f4c-userdata-')) }
})

vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ claudeProjectsRoots: () => [join(HOME, '.claude', 'projects')] }) }))

import { setHistoryScopeRoots } from './history-scope'
import { scanClaudeStats } from './claude-stats'
import { listClaudeSessions } from './claude-discovery'
import { resolveConversationPath } from './conversation-tail'
import { listCodexSessions, resolveCodexRolloutPath, findCodexSessionForCwd } from './codex-discovery'

const FOUNDER = '/Users/founder/Work/BirdBite'
const DEMO = '/demo/halverin'
const TRAP = '/demo/halverin-x' // shares the folder-name prefix, not the project
const at = '2026-09-25T09:00:00.000Z'

function claudeSession(cwd: string, id: string) {
  const dir = join(HOME, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.jsonl`), [
    JSON.stringify({ type: 'user', timestamp: at, cwd, sessionId: id, message: { role: 'user', content: `hello from ${cwd}` } }),
    JSON.stringify({ type: 'assistant', timestamp: at, cwd, sessionId: id, message: { id: `m-${id}`, model: 'claude-opus-4-7', usage: { input_tokens: 10, output_tokens: 5 } } }),
  ].join('\n') + '\n')
}
function codexSession(cwd: string, id: string) {
  const dir = join(HOME, '.codex', 'sessions', '2026', '09', '25')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `rollout-2026-09-25T09-00-00-${id}.jsonl`), [
    JSON.stringify({ timestamp: at, type: 'session_meta', payload: { id, cwd, timestamp: at, originator: 'codex_cli_rs', source: 'cli' } }),
    JSON.stringify({ timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `hi from ${cwd}` }] } }),
  ].join('\n') + '\n')
}

const IDS = { founder: '11111111-1111-4111-8111-111111111111', demo: '22222222-2222-4222-8222-222222222222', trap: '33333333-3333-4333-8333-333333333333' }
claudeSession(FOUNDER, IDS.founder); claudeSession(DEMO, IDS.demo); claudeSession(TRAP, IDS.trap)
const CX = { founder: '44444444-4444-4444-8444-444444444444', demo: '55555555-5555-4555-8555-555555555555' }
codexSession(FOUNDER, CX.founder); codexSession(DEMO, CX.demo)

const SECONDARY = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: USER_DATA, HORMESIS_API_PORT: '7120' }
const asSecondary = () => { Object.assign(process.env, SECONDARY); setHistoryScopeRoots(() => [DEMO]) }
afterEach(() => { for (const k of Object.keys(SECONDARY)) delete process.env[k]; setHistoryScopeRoots(null) })
afterAll(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

describe('a secondary instance never shows the founder\'s transcripts (F4c)', () => {
  it('Usage overlay rows', async () => {
    asSecondary()
    expect([...new Set((await scanClaudeStats()).map((r) => r.cwd))]).toEqual([DEMO])
  })

  it('recent / found Claude sessions', async () => {
    asSecondary()
    expect((await listClaudeSessions()).map((s) => s.sessionId)).toEqual([IDS.demo])
  })

  it('conversation lookup by session id', async () => {
    asSecondary()
    expect(await resolveConversationPath({ sessionId: IDS.founder })).toBeNull()
    expect(await resolveConversationPath({ sessionId: IDS.trap })).toBeNull()
    expect(await resolveConversationPath({ sessionId: IDS.demo })).toMatch(/22222222-2222-4222-8222-222222222222\.jsonl$/)
  })

  it('Codex session discovery and rollout lookup', async () => {
    asSecondary()
    expect((await listCodexSessions()).map((s) => s.sessionId)).toEqual([CX.demo])
    expect(resolveCodexRolloutPath(undefined, CX.founder)).toBeNull()
    expect(resolveCodexRolloutPath(undefined, CX.demo)).toMatch(/55555555-5555-4555-8555-555555555555\.jsonl$/)
    expect(await findCodexSessionForCwd({ cwd: FOUNDER, sinceMs: 0 })).toBeNull()
  })

  it('the primary still sees everything', async () => {
    expect(new Set((await scanClaudeStats()).map((r) => r.cwd))).toEqual(new Set([FOUNDER, DEMO, TRAP]))
    expect((await listCodexSessions()).map((s) => s.sessionId).sort()).toEqual([CX.founder, CX.demo].sort())
    expect(await resolveConversationPath({ sessionId: IDS.founder })).not.toBeNull()
  })
})
