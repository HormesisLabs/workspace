import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import { addSecretForRedaction, resetRedactorForTest, setRedactionPending, setSecretUsingPanes, whenRedactionReady, redactLogData } from './redactor'
import { SecretStore } from './store'
import { runWithSecrets } from './exec'
import { secretValueProblem } from '../../../shared/secrets'

const root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw306-r2-FAKE-')))
const FAKE = 'FAKE-306-R2-NOT-A-REAL-CREDENTIAL'
vi.mock('electron', () => ({ app: { getPath: () => root } }))
vi.mock('../settings', () => ({ getPerformancePrefsSync: () => ({ scrollbackMB: 16 }) }))
afterEach(() => resetRedactorForTest())

// r4 adaptation (PM ruling): only panes that used a secret are held while the store is locked, so the fixture pane
// is marked as one, its replay while held shows the held-back mark instead of '', and a journal file that was never
// written counts as no leak. Otherwise unchanged.
it('F4 failed unlock must not release reads or persist resumed output without a redactor', async () => {
  setSecretUsingPanes(['fake-failed-boot'])
  let reject!: (e: Error) => void
  setRedactionPending(new Promise<void>((_resolve, r) => { reject = r }))
  const j = await import('../scrollback-journal')
  j.appendScrollback('fake-failed-boot', FAKE + '\n')
  expect(await j.readScrollback('fake-failed-boot')).toBe(j.JOURNAL_WITHHELD_MARK)
  reject(new Error('FAKE store read failure'))
  const permitted = await whenRedactionReady(20)
  j.appendScrollback('fake-failed-boot', 'continued\n')
  await j.readScrollback('fake-failed-boot'); await j.flushAll()
  const journal = join(root, 'scrollback/fake-failed-boot.log') // a held pane may write nothing at all
  const leaked = existsSync(journal) && readFileSync(journal, 'utf8').includes(FAKE)
  expect({ permitted, leaked }).toEqual({ permitted: false, leaked: false })
})

// r4 adaptation (PM ruling: "never other output, logs or JSON"): the log sink is not filtered while locked; the
// guarantee instead is that a locked store hands no value out, so none can reach a log this session.
it('F4 while locked, logs are untouched and the store hands out no value', async () => {
  setRedactionPending(new Promise<void>(() => undefined))
  expect(redactLogData([`resumed output ${FAKE}`])).toEqual([`resumed output ${FAKE}`])
  const dir = trackTempDir(mkdtempSync(join(root, 'locked-')))
  writeFileSync(join(dir, 'store.json'), JSON.stringify({ version: 1, requests: [], secrets: [{ projectId: 'fake-p', name: 'FAKE_KEY', enc: 'bad', last4: 'XXXX', createdAt: '', updatedAt: '', lastUsedAt: null, consumers: [], scope: 'project', requesterPaneId: null, destinations: ['exec'], purpose: 'p', requestedBy: 'v' }] }))
  const store = new SecretStore(dir, { available: () => true, encrypt: () => 'x', decrypt: () => { throw new Error('fake') } })
  expect(await store.checkUse('fake-p', ['FAKE_KEY'], 'exec', { paneId: 'p', agent: 'v' })).toMatchObject({ ok: false, status: 503 })
})

it.runIf(process.platform !== 'win32')('F7 production output cap must not leave the prefix of an accepted URL-encoded value', async () => {
  const value = FAKE + '€'.repeat(4096 - FAKE.length)
  expect(secretValueProblem(value)).toBeNull()
  addSecretForRedaction('FAKE_KEY', value)
  const script = join(root, 'output.cjs')
  writeFileSync(script, 'process.stdout.write("x".repeat(62000) + encodeURIComponent(process.env.FAKE_KEY))')
  const r = await runWithSecrets({ command: `${process.execPath} ${script}`, cwd: root, env: { PATH: '/bin:/usr/bin' }, secrets: { FAKE_KEY: value }, timeoutMs: 5000 })
  expect(r.exitCode).toBe(0)
  expect({ prefixLeaked: r.stdout.includes(FAKE) }).toEqual({ prefixLeaked: false })
})
