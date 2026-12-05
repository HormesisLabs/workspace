import { describe, it, expect, afterAll, vi } from 'vitest'
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { join } from 'path'

/**
 * Readers that find a conversation by id look in EVERY account's transcript
 * root. After an agent moves account, both copies exist; the one still being
 * written (newest) is the conversation, the other a frozen original.
 */

const { DIR } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  return { DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-roots-')) }
})
vi.mock('electron', () => ({ app: { getPath: () => DIR } }))
vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => join(DIR, 'home') }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))

import { resolveConversationPath } from '../conversation-tail'
import { claudeSessionFileExists, readSessionCwdForId, listClaudeSessions } from '../claude-discovery'

const SID = 'abcdefab-1111-2222-3333-444444444444'
const A = join(DIR, 'home', '.claude', 'projects', '-repo')
const B = join(DIR, 'accts', 'acct_bbbbbbbb', 'projects', '-repo')
writeFileSync(join(DIR, 'account-profiles.json'), JSON.stringify({ version: 1, profiles: [
  { id: 'acct_bbbbbbbb', label: 'B', provider: 'claude', configDir: join(DIR, 'accts', 'acct_bbbbbbbb'), createdAt: 1 },
] }))
mkdirSync(A, { recursive: true })
mkdirSync(B, { recursive: true })
const line = JSON.stringify({ type: 'user', cwd: '/repo', message: { role: 'user', content: 'hi' } }) + '\n'
writeFileSync(join(A, `${SID}.jsonl`), line)
writeFileSync(join(B, `${SID}.jsonl`), line + line)
const past = new Date(Date.now() - 60_000)
utimesSync(join(A, `${SID}.jsonl`), past, past)

afterAll(() => rmSync(DIR, { recursive: true, force: true }))

describe('transcript roots across accounts', () => {
  it('resolves to the most recently written copy, with or without cwd', async () => {
    expect(await resolveConversationPath({ sessionId: SID, cwd: '/repo' })).toBe(join(B, `${SID}.jsonl`))
    expect(await resolveConversationPath({ sessionId: SID })).toBe(join(B, `${SID}.jsonl`))
  })

  it('discovery sees sessions that exist only under a profile, and lists a moved one once', async () => {
    const only = 'bbbbbbbb-1111-2222-3333-444444444444'
    writeFileSync(join(B, `${only}.jsonl`), line)
    expect(claudeSessionFileExists('/repo', only)).toBe(true)
    expect(readSessionCwdForId(only)).toBe('/repo')
    const listed = await listClaudeSessions()
    expect(listed.filter((s) => s.sessionId === SID)).toHaveLength(1)
    expect(listed.find((s) => s.sessionId === SID)?.filePath).toBe(join(B, `${SID}.jsonl`))
    expect(listed.some((s) => s.sessionId === only)).toBe(true)
  })
})
