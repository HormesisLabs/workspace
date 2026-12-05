import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { addSecretForRedaction } from './secrets/redactor'

// Verified founder relay (r2, Kip item 4 / PM ruling 4): what the REAL ledger writes to SQLite for a relay. Only the
// verified sentences, their time and an opaque reference; never other text of the human's prompt, whatever the
// caller hands it; and the sentences pass the same secret redaction as the message text.

const PROMPT_REST = 'my bank PIN is 4711 and the merger closes Friday'
const endpoints = { source: { paneId: 'lead', sessionId: 'pty-lead', title: 'Lena T.' }, target: { paneId: 'worker', sessionId: 'pty-9', title: 'Martin B.' } }

async function rowOf(relay: Record<string, unknown>) {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw-relay-ledger-')))
  const path = join(dir, 'history.json')
  const store = new InteractionStore(path)
  const item = await store.begin({ kind: 'message', text: 'Start the rig.', ...endpoints, founderRelay: relay as never })
  await store.dispose()
  const db = new Database(path + '.sqlite', { readonly: true })
  const raw = (db.prepare('SELECT payload FROM interactions WHERE id=?').get(item.id) as { payload: string }).payload
  const whole = JSON.stringify(db.prepare('SELECT * FROM interactions WHERE id=?').get(item.id))
  db.close()
  return { item, raw, whole, payload: JSON.parse(raw) as { founderRelay?: Record<string, unknown> } }
}

it('the SQLite row keeps the quote, its time and the opaque reference, and drops anything else a caller put on the relay', async () => {
  const { item, payload, whole } = await rowOf({ quote: 'Record today.', at: 1_800_000_000_000, ref: 'hp-0123456789abcdef', prompt: `Record today. ${PROMPT_REST}`, pane: 'claude agent in pane pty-lead' })
  expect(payload.founderRelay).toEqual({ quote: 'Record today.', at: 1_800_000_000_000, ref: 'hp-0123456789abcdef' })
  expect(item.founderRelay).toEqual(payload.founderRelay)
  expect(whole).not.toContain('bank PIN')
  expect(whole).not.toContain('merger')
})

it('a stored secret in the quote is redacted before the row is written', async () => {
  const stored = ['relay', 'ledger', 'test', 'value'].join('-') // built here: no key-shaped literal in the tree (gitleaks)
  addSecretForRedaction('RELAY_LEDGER_KEY', stored)
  const { payload, whole } = await rowOf({ quote: `Use ${stored} now.`, at: 1, ref: 'hp-1' })
  expect(whole).not.toContain(stored)
  expect(payload.founderRelay?.quote).toContain('RELAY_LEDGER_KEY')
})

it('a message with no relay has no founderRelay in its row', async () => {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw-relay-ledger-')))
  const path = join(dir, 'history.json')
  const store = new InteractionStore(path)
  const item = await store.begin({ kind: 'message', text: 'plain', ...endpoints })
  await store.dispose()
  const db = new Database(path + '.sqlite', { readonly: true })
  const raw = (db.prepare('SELECT payload FROM interactions WHERE id=?').get(item.id) as { payload: string }).payload
  db.close()
  expect(JSON.parse(raw)).not.toHaveProperty('founderRelay')
})
