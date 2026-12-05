import { mkdtemp, writeFile } from 'fs/promises'
import { writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { InteractionNoticePump } from './interaction-notices'
import type { AgentInteraction } from '../../shared/agent-interactions'

// Probe (cross-claude reviewer): history imported on first boot must not become a flood of fresh notices.
const NOW = 1_800_000_000_000
const WEEKS_AGO = NOW - 21 * 86400000
const ep = (p: string) => ({ paneId: p, sessionId: `s-${p}`, title: p.toUpperCase() })
const row = (id: string, status: AgentInteraction['status'], src = 'lead'): AgentInteraction => ({ kind: 'message', text: `old text ${id}`, source: ep(src), target: ep('w'), id, at: WEEKS_AGO, updatedAt: WEEKS_AGO, status, truncated: false, ...(status === 'failed' ? { error: 'typed, never read' } : {}) })

describe('probe: first boot over real-shaped history', () => {
  it('archived failures/pendings from weeks ago create no new durable notices, and nothing is typed into live senders', async () => {
    const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-probe-')))
    const path = join(dir, 'agent-interactions.json')
    // real store today: archive 15352 delivered / 493 failed / 78 pending; live 1742 delivered / 4 failed
    const archive = [...Array.from({ length: 30 }, (_, i) => row(`d${i}`, 'delivered')), ...Array.from({ length: 5 }, (_, i) => row(`f${i}`, 'failed')), ...Array.from({ length: 3 }, (_, i) => row(`p${i}`, 'pending')), row('gone', 'failed', 'retired-pane')]
    writeFileSync(path.replace('.json', '-archive.jsonl'), archive.map((r) => JSON.stringify(r)).join('\n') + '\n')
    await writeFile(path, JSON.stringify({ version: 1, items: [] }))
    const store = new InteractionStore(path, () => NOW)
    await store.expireOrphans(NOW - 1000) // what startInteractionRecovery does at boot
    const stats = await store.stats()
    const typed: string[] = []
    const pump = new InteractionNoticePump(store, { sessionForPane: (p) => (p === 'lead' ? 's-lead' : undefined), deliver: async (_s, t) => { typed.push(t); return true }, log: () => {} })
    await pump.tick(); await new Promise((r) => setTimeout(r, 20))
    const goneAck = await store.acknowledgeNotice('gone')
    writeFileSync(join(dir, 'probe-out.json'), JSON.stringify({ unresolvedNotices: stats.unresolvedNotices, typedIntoLead: typed.length, firstTyped: typed[0]?.slice(0, 160), goneAck }, null, 1))
    await store.dispose()
    expect({ unresolvedNotices: stats.unresolvedNotices, typedIntoLead: typed.length, goneAckClears: goneAck }).toEqual({ unresolvedNotices: 0, typedIntoLead: 0, goneAckClears: true })
  })
})


it('keeps live JSON failures and pending history quiet while new-build restart failures still notify', async () => {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'hw499-import-origin-')))
  const path = join(dir, 'history.json')
  await writeFile(path, JSON.stringify({version:1,items:[row('old-failed','failed'),row('old-pending','pending')]}))
  const store = new InteractionStore(path, () => NOW)
  await store.expireOrphans(NOW - 1)
  expect((await store.get('old-pending'))?.status).toBe('failed')
  expect(await store.notices()).toEqual([])
  const fresh = await store.begin({kind:'message',source:ep('lead'),target:ep('w'),text:'new message kept'})
  await store.expireOrphans(NOW + 1)
  expect((await store.notices()).map(n=>n.interactionId)).toEqual([fresh.id])
  expect((await store.get('old-failed'))?.text).toBe('old text old-failed')
  await store.dispose()
})
