import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { conversationTitleMatches, findClaudeConversationsByTitle } from './claude-discovery'
import { setHistoryScopeRoots } from './history-scope'

/** 211c: "Resume…" on a Lead shell pane finds THIS project's conversations that carried the title the tab showed. */
const TITLE = 'Finish LogRaven landing page and buy flow'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const rec = (o: Record<string, unknown>) => JSON.stringify(o)
let dir = '', root = '', labs = '', other = ''
const folder = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')
function transcript(cwd: string, n: number, opts: { recordedCwd?: string | null; titles: string[]; first?: string; mtime?: number }) {
  const f = join(root, folder(cwd))
  mkdirSync(f, { recursive: true })
  const lines = [
    rec({ type: 'user', cwd: opts.recordedCwd === undefined ? cwd : opts.recordedCwd, sessionId: id(n), message: { role: 'user', content: opts.first ?? `task ${n}` } }),
    ...opts.titles.map((t) => rec({ type: 'ai-title', aiTitle: t, sessionId: id(n) })),
  ]
  const file = join(f, `${id(n)}.jsonl`)
  writeFileSync(file, lines.join('\n') + '\n')
  if (opts.mtime) utimesSync(file, opts.mtime / 1000, opts.mtime / 1000)
}
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw-211c-')))
  root = join(dir, 'projects'); labs = join(dir, 'Work', 'HormesisLabs'); other = join(dir, 'Work', 'Roboshop')
  mkdirSync(labs, { recursive: true }); mkdirSync(other, { recursive: true })
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.HORMESIS_SECONDARY_INSTANCE; setHistoryScopeRoots(null) })

describe('title match (211c)', () => {
  it('matches by stable key; a cut tab title matches the start of a long one; a short generic title never by prefix', () => {
    expect(conversationTitleMatches(TITLE, '✳ Finish LogRaven landing page and buy flow')).toBe(true)
    expect(conversationTitleMatches(TITLE, '✳ Finish LogRaven landing page and buy f')).toBe(true) // the 40-char tab title
    expect(conversationTitleMatches(TITLE, 'Finish LogRaven')).toBe(false) // too short to be a cut title
    expect(conversationTitleMatches('Claude Code review', '✳ Claude Code')).toBe(false)
    expect(conversationTitleMatches('Ship the buy flow', TITLE)).toBe(false)
  })
})

describe('findClaudeConversationsByTitle (211c)', () => {
  it('finds this project\'s conversation that EVER carried the title, with its title, last activity and first line', async () => {
    transcript(labs, 1, { titles: ['Plan the landing page', TITLE, 'Ship LogRaven'], first: 'Finish the LogRaven landing page', mtime: Date.UTC(2026, 8, 25, 7, 30) })
    transcript(labs, 2, { titles: ['Revenue scout · time-to-first-dollar'] })
    const found = await findClaudeConversationsByTitle({ cwd: labs, shownTitle: '✳ Finish LogRaven landing page and buy f', roots: [root] })
    expect(found).toEqual([expect.objectContaining({ sessionId: id(1), title: 'Ship LogRaven', titles: ['Plan the landing page', TITLE, 'Ship LogRaven'],
      lastActivityAt: Date.UTC(2026, 8, 25, 7, 30), firstLine: 'Finish the LogRaven landing page', root })])
  })

  it('AMBIGUOUS: two conversations carried the title — both are returned, newest first; nothing is chosen', async () => {
    transcript(labs, 1, { titles: [TITLE], first: 'older attempt', mtime: Date.UTC(2026, 8, 24, 9) })
    transcript(labs, 3, { titles: [TITLE], first: 'newer attempt', mtime: Date.UTC(2026, 8, 25, 7) })
    const found = await findClaudeConversationsByTitle({ cwd: labs, shownTitle: TITLE, roots: [root] })
    expect(found.map((c) => [c.sessionId, c.firstLine])).toEqual([[id(3), 'newer attempt'], [id(1), 'older attempt']])
  })

  it('only THIS project: another project\'s folder, a foreign recorded cwd, an unreadable cwd, and a held conversation are out', async () => {
    transcript(other, 4, { titles: [TITLE] }) // another project's folder and cwd
    transcript(other, 9, { titles: [TITLE], recordedCwd: labs }) // barrier 1 alone: filed under another project, whatever it claims
    transcript(labs, 5, { titles: [TITLE], recordedCwd: other }) // barrier 2: in our folder, but it ran elsewhere
    transcript(labs, 6, { titles: [TITLE], recordedCwd: null }) // barrier 2 fails closed
    transcript(labs, 7, { titles: [TITLE] }) // ours, but another pane holds it
    transcript(labs, 8, { titles: [TITLE] })
    const found = await findClaudeConversationsByTitle({ cwd: labs, shownTitle: TITLE, roots: [root], exclude: new Set([id(7)]) })
    expect(found.map((c) => c.sessionId)).toEqual([id(8)])
  })

  it('respects history scope: a secondary instance finds nothing outside its registered folders', async () => {
    transcript(labs, 1, { titles: [TITLE] })
    process.env.HORMESIS_SECONDARY_INSTANCE = '1'
    setHistoryScopeRoots(() => [other])
    expect(await findClaudeConversationsByTitle({ cwd: labs, shownTitle: TITLE, roots: [root] })).toEqual([])
    setHistoryScopeRoots(() => [labs])
    expect((await findClaudeConversationsByTitle({ cwd: labs, shownTitle: TITLE, roots: [root] })).map((c) => c.sessionId)).toEqual([id(1)])
  })
})
