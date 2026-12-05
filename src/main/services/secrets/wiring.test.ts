import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

/**
 * 306: the redactor is wired where HW writes or returns text. Behaviour where a unit can run it (the log hook,
 * the scrollback journal, the interactions ledger); the exact call site where the module needs a live app
 * (pushToast, the API server, queueInput).
 */
const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const base = mkdtempSync(join(tmpdir(), 'hw306-wiring-'))
vi.mock('electron', () => ({ app: { getPath: () => base } }))
vi.mock('../settings', () => ({ getPerformancePrefsSync: () => ({ scrollbackMB: 16 }) }))

const { addSecretForRedaction, resetRedactorForTest } = await import('./redactor')
addSecretForRedaction('API_KEY', FAKE)
afterAll(() => { resetRedactorForTest(); rmSync(base, { recursive: true, force: true }) })

const ROOT = resolve(__dirname, '../../../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

describe('306 redaction wiring', () => {
  it('main.log: the electron-log hook redacts every argument before any transport', async () => {
    await import('../logger')
    const log = (await import('electron-log/main')).default
    const message = { data: [`token ${FAKE}`, { k: FAKE }], level: 'info', date: new Date() } as unknown as Parameters<(typeof log.hooks)[number]>[0]
    let out = message
    for (const hook of log.hooks) out = (hook(out, log.transports.file as never, 'file') || out) as typeof message
    expect(JSON.stringify(out.data)).not.toContain(FAKE)
    expect(JSON.stringify(out.data)).toContain('[secret:API_KEY]')
  })

  it('scrollback journal: a printed value is not kept (memory or disk)', async () => {
    const j = await import('../scrollback-journal')
    j.appendScrollback('pane-306', `$ printenv\r\nAPI_KEY=${FAKE}\r\n`)
    const text = await j.readScrollback('pane-306')
    expect(text).toContain('API_KEY=[secret:API_KEY]')
    expect(text).not.toContain(FAKE)
    j.dropScrollback('pane-306')
  })

  it('scrollback journal (F3): a value split across chunks is redacted whole; a dangling prefix is never written', async () => {
    const j = await import('../scrollback-journal')
    j.appendScrollback('pane-split', `out ${FAKE.slice(0, 9)}`)
    j.appendScrollback('pane-split', `${FAKE.slice(9)} done\r\n`)
    j.appendScrollback('pane-split', `tail ${FAKE.slice(0, 12)}`) // the program stopped mid-value
    expect(await j.readScrollback('pane-split')).toBe('out [secret:API_KEY] done\r\ntail ')
    await j.flushAll()
    const disk = readFileSync(join(base, 'scrollback', 'pane-split.log'), 'utf8')
    expect(disk).toBe('out [secret:API_KEY] done\r\ntail ')
    j.dropScrollback('pane-split')
  })

  it('scrollback journal (F4 r4): while the store is not unlocked, ONLY panes that used a secret are held; others flow', async () => {
    const { setRedactionPending, setSecretUsingPanes } = await import('./redactor')
    const j = await import('../scrollback-journal')
    setSecretUsingPanes(['pane-used'])
    let unlock!: () => void
    setRedactionPending(new Promise<void>((r) => { unlock = r }))
    const LATE = 'fake-LATE-0000-NOT-REAL-value'
    j.appendScrollback('pane-used', `resumed: ${LATE}\r\n`)
    j.appendScrollback('pane-other', 'plain output\r\n')
    expect(await j.readScrollback('pane-other')).toBe('plain output\r\n')
    addSecretForRedaction('LATE_KEY', LATE) // what the store load does before it settles
    unlock(); await Promise.resolve(); await Promise.resolve()
    j.appendScrollback('pane-used', 'next\r\n')
    expect(await j.readScrollback('pane-used')).toBe('resumed: [secret:LATE_KEY]\r\nnext\r\n')
    j.dropScrollback('pane-used'); j.dropScrollback('pane-other')
  })

  it('scrollback journal (F4 r4): a FAILED unlock keeps a used pane held (not replayed, not written), others untouched', async () => {
    const { markRedactionFailed, setSecretUsingPanes } = await import('./redactor')
    const j = await import('../scrollback-journal')
    setSecretUsingPanes(['pane-locked'])
    markRedactionFailed()
    const OLD = 'fake-OLD-0000-NOT-REAL-value'
    j.appendScrollback('pane-locked', `resumed: ${OLD}\r\n`)
    j.appendScrollback('pane-free', 'free output\r\n')
    expect(await j.readScrollback('pane-locked')).toBe(j.JOURNAL_WITHHELD_MARK)
    await j.flushAll()
    expect(existsSync(join(base, 'scrollback', 'pane-locked.log')) ? readFileSync(join(base, 'scrollback', 'pane-locked.log'), 'utf8') : '').not.toContain(OLD)
    expect(readFileSync(join(base, 'scrollback', 'pane-free.log'), 'utf8')).toBe('free output\r\n')
    j.dropScrollback('pane-locked'); j.dropScrollback('pane-free')
    resetRedactorForTest(); addSecretForRedaction('API_KEY', FAKE)
  })

  it('interactions ledger: a message carrying a value is stored redacted', async () => {
    const { InteractionStore } = await import('../agent-interactions')
    const store = new InteractionStore(join(base, 'interactions.json'))
    const item = await store.begin({ source: { sessionId: 's1', paneId: 'p1' }, target: { sessionId: 's2', paneId: 'p2' }, text: `use ${FAKE}`, kind: 'message' } as Parameters<typeof store.begin>[0])
    expect(item.text).toBe('use [secret:API_KEY]')
    await store.settled()
    expect(JSON.stringify(await new InteractionStore(join(base, 'interactions.json')).get(item.id))).not.toContain(FAKE)
    expect(readFileSync(join(base, 'interactions.json.sqlite')).includes(Buffer.from(FAKE))).toBe(false)
    expect(readFileSync(join(base, 'interactions.json.sqlite-wal')).includes(Buffer.from(FAKE))).toBe(false)
  })

  it('pushToast redacts its whole payload first', () => {
    const src = read('src/main/services/toast.ts')
    const body = src.slice(src.indexOf('export function pushToast('))
    expect(body.split('\n').slice(1, 4).join('\n')).toMatch(/^\s*payload = redactDeep\(payload\)$/m)
  })

  it('the API server redacts every response body, before any route is installed', () => {
    const src = read('src/main/services/api-server.ts')
    const use = src.indexOf('app.use(redactResponses)')
    expect(use).toBeGreaterThan(-1)
    expect(use).toBeLessThan(src.indexOf("app.get('/api/"))
    expect(use).toBeLessThan(src.indexOf("app.post('/api/"))
  })

  it('queueInput types only redacted text into a pane', () => {
    const src = read('src/main/services/pty-manager.ts')
    const fn = src.slice(src.indexOf('  queueInput(id: string, text: string'))
    expect(fn.slice(0, fn.indexOf('\n  }\n'))).toMatch(/this\.draftInbox\.submit\(id, redactSecrets\(text\), meta\)/)
  })
})
