import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../tab-store', () => ({ tabStore: {} }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => '/nonexistent/.claude.json' }))

import { DiscoverHost } from './discover-host'
import { AccountStore, canonicalDir } from './profiles'
import { IdentityReader } from './identity'

let root: string
let home: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-import-'))
  home = join(root, 'home')
  mkdirSync(join(home, '.claude-work'), { recursive: true })
  writeFileSync(join(home, '.claude-work', '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: '11111111-aaaa-bbbb-cccc-000000000001' } }))
  mkdirSync(join(root, 'random'), { recursive: true })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function host(processes = [] as Array<{ pid: number; configDir: string | null; paneId: string | null }>) {
  const store = new AccountStore({ file: () => join(root, 'profiles.json'), accountsRoot: () => join(home, '.claude-accounts'), defaultClaudeDir: () => join(home, '.claude') })
  const reader = new IdentityReader(() => join(root, 'key'))
  const provision = vi.fn(async () => ({ configDir: '', linked: [], seededSettings: false, seededMcp: false, trustedAdded: 0, mcp: 'installed', hooks: 'installed', statusLine: 'skipped' as const, errors: [] }))
  const attribute = vi.fn((sid: string) => sid === 'pty-live' || sid === 'pty-nested-parent')
  // pty-live's conversation lives in the imported folder; pty-nested-parent's lives in ~/.claude.
  const conversations: Record<string, string> = { 'pty-live': 'aaaaaaaa-1111-2222-3333-444444444444', 'pty-nested-parent': 'bbbbbbbb-1111-2222-3333-444444444444' }
  const inWork = new Set(['aaaaaaaa-1111-2222-3333-444444444444'])
  const h = new DiscoverHost({
    store: () => store, home: () => home, processes: async () => processes, identity: (p) => reader.read(p), provision, attribute,
    paneConversation: (sid) => conversations[sid] ?? null,
    hasConversation: (_dir, id) => inWork.has(id),
  })
  return { h, store, provision, attribute }
}

describe('importFound', () => {
  it('imports a found folder IN PLACE as an account, provisions it, and attributes running panes on it', async () => {
    const work = canonicalDir(join(home, '.claude-work'))
    const t = host([
      { pid: 1, configDir: join(home, '.claude-work'), paneId: 'pty-live' },
      { pid: 2, configDir: join(root, 'random'), paneId: 'pty-other' },
      { pid: 3, configDir: join(home, '.claude-work'), paneId: null },
    ])
    const r = await t.h.importFound({ dir: work })
    expect(r).toMatchObject({ ok: true, profile: { label: 'claude-work', configDir: work, origin: 'imported' }, attributed: 1 })
    expect(t.provision).toHaveBeenCalledWith(expect.objectContaining({ configDir: work, origin: 'imported' }))
    expect(t.attribute).toHaveBeenCalledWith('pty-live', expect.stringMatching(/^acct_/))
    expect(t.attribute).not.toHaveBeenCalledWith('pty-other', expect.anything())
    // Now an account: no longer offered.
    expect((await t.h.discover()).found.map((f) => f.dir)).not.toContain(work)
    expect(await t.h.importFound({ dir: work })).toMatchObject({ ok: false })
  })

  it('R2: a nested claude inheriting a pane\'s id (its conversation elsewhere) never re-pins that pane', async () => {
    const work = canonicalDir(join(home, '.claude-work'))
    const t = host([{ pid: 9, configDir: work, paneId: 'pty-nested-parent' }])
    expect(await t.h.importFound({ dir: work })).toMatchObject({ ok: true, attributed: 0 })
    expect(t.attribute).not.toHaveBeenCalled()
  })

  it('conversationIn finds a transcript only under that folder\'s projects', async () => {
    const { conversationIn } = await import('./discover-host')
    const id = 'cccccccc-1111-2222-3333-444444444444'
    mkdirSync(join(home, '.claude-work', 'projects', '-repo'), { recursive: true })
    writeFileSync(join(home, '.claude-work', 'projects', '-repo', `${id}.jsonl`), '{}\n')
    expect(conversationIn(join(home, '.claude-work'), id)).toBe(true)
    expect(conversationIn(join(root, 'random'), id)).toBe(false)
    expect(conversationIn(join(home, '.claude-work'), '../../etc')).toBe(false)
  })

  it('refuses a folder discovery did not offer (never an arbitrary path)', async () => {
    const t = host()
    expect(await t.h.importFound({ dir: join(root, 'random') })).toMatchObject({ ok: false, error: expect.stringMatching(/no longer offered/) })
    expect(await t.h.importFound({ dir: 42 })).toMatchObject({ ok: false })
    expect(t.provision).not.toHaveBeenCalled()
  })

  it('keeps labels unique', async () => {
    const t = host()
    t.store.create('claude-work')
    const r = await t.h.importFound({ dir: join(home, '.claude-work') })
    expect(r).toMatchObject({ ok: true, profile: { label: 'claude-work 2' } })
  })
})
