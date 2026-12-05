import { beforeEach, afterEach, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from './store'

/**
 * "When your team makes a decision, the system remembers it next time" (deck,
 * Learn). A human DECISION recorded in a role's space must reach the next
 * brief of that role, whether or not its words happen to overlap the brief.
 * Measured on release209 (demo dry-run rehearsal): a brief "Read
 * briefs/analyst.md. Batch B." received 3 of 7 decisions; the others were
 * dropped as "no lexical match", and a decision made mid-run (D-008) would
 * have reached the next batch only by chance.
 */

let dir: string, store: MemoryStore, spaceId: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'memory-decisions-')); store = new MemoryStore(join(dir, 'store.json')); spaceId = (await store.request({ action: 'createSpace', params: { name: 'Officer decisions' } })).id })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

async function accept(title: string, content: string, kind = 'decision', tags: string[] = []) {
  const p = await store.request({ action: 'propose', params: { spaceId, baseVersion: 0, title, content, kind, sources: ['judge:card-1'], tags, author: 'officer-desk', reason: 'Officer decision' } })
  const r = await store.request({ action: 'review', params: { proposalId: p.id, decision: 'accept', reviewer: 'memory-check', note: 'Matches the judge card' } })
  return r.recordId ?? p.recordId ?? r.id
}
const role = (maxChars = 12000) => store.request({ action: 'saveRole', params: { name: 'Analyst', instructions: 'Prepare views.', spaceIds: [spaceId], baseVersion: 0, maxChars } })
const context = (roleId: string, task: string) => store.request({ action: 'prepareContext', params: { roleId, task } })

it('a decision reaches the role\'s brief even when no word of the brief matches it', async () => {
  await accept('D-008 · Unverified re-booking explanations', 'Scope: relationship ≥ 5 years … Action: Release, note the explanation.')
  const r = await role()
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records.map((x: { revision: { title: string } }) => x.revision.title)).toEqual(['D-008 · Unverified re-booking explanations'])
  expect(c.text).toContain('D-008')
})

it('other kinds still need a lexical match (the rule is for decisions, not a context flood)', async () => {
  await accept('Queue recovery', 'Use leases to avoid duplicate delivery.', 'procedure')
  const r = await role()
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records).toHaveLength(0)
  expect(c.omitted.map((o: { reason: string }) => o.reason)).toEqual(['no lexical match'])
})

it('under a tight budget the NEWEST decision is kept first (the one just made), older ones are reported omitted', async () => {
  const filler = 'x'.repeat(420)
  for (let i = 1; i <= 7; i++) await accept(`D-00${i} · Seed decision`, `${filler} ${i}`)
  await new Promise((res) => setTimeout(res, 5))
  await accept('D-008 · Just decided', `${filler} 8`)
  const r = await role(1000)
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records[0].revision.title).toBe('D-008 · Just decided')
  expect(c.omitted.every((o: { reason: string }) => o.reason === 'context budget')).toBe(true)
  expect(c.omitted.length).toBeGreaterThan(0)
})

it('an archived decision is still left out', async () => {
  const id = await accept('D-009 · Superseded', 'Old ruling.')
  const list = await store.request({ action: 'list' })
  const rec = list.records.find((x: { id: string }) => x.id === id)
  const p = await store.request({ action: 'propose', params: { spaceId, recordId: id, baseVersion: rec.revisions.length, title: 'D-009 · Superseded', content: 'Old ruling.', kind: 'decision', sources: ['judge:card-2'], author: 'officer-desk', reason: 'superseded', archived: true } })
  await store.request({ action: 'review', params: { proposalId: p.id, decision: 'accept', reviewer: 'memory-check', note: 'archive' } })
  const r = await role()
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records).toHaveLength(0)
  expect(c.omitted.map((o: { reason: string }) => o.reason)).toEqual(['archived'])
})

// Verifier F (VERDICT-209-demo-m1, VF-M1-b/c): newest-first must hold when OLDER records share words with the brief.
it('VF-M1-b: older decisions that match the brief never push out the newest decision that does not', async () => {
  const filler = 'y'.repeat(300)
  for (let i = 1; i <= 5; i++) await accept(`D-00${i} · Older ruling`, `Applies to every batch. ${filler} ${i}`)
  await new Promise((res) => setTimeout(res, 5))
  await accept('D-008 · Just decided', `Release, note the explanation. ${filler}`)
  const r = await role(1100)
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records[0].revision.title).toBe('D-008 · Just decided')
  expect(c.omitted.some((o: { id: string }) => c.records.some((x: { id: string }) => x.id === o.id))).toBe(false)
})

it('VF-M1-c: word-matched procedures never take the budget ahead of a decision', async () => {
  const filler = 'z'.repeat(300)
  for (let i = 1; i <= 4; i++) await accept(`Batch procedure ${i}`, `How to run a batch. ${filler} ${i}`, 'procedure')
  await accept('D-008 · Just decided', `Release, note the explanation. ${filler}`)
  const r = await role(1100)
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records.map((x: { revision: { title: string } }) => x.revision.title)).toContain('D-008 · Just decided')
  expect(c.records[0].revision.kind).toBe('decision')
})

it('a superseded decision never beats its successor, even when only the older one matches the brief', async () => {
  const filler = 'w'.repeat(500)
  await accept('D-006 · Hold unverified re-bookings', `Hold every batch with an unverified re-booking. ${filler}`)
  await new Promise((res) => setTimeout(res, 5))
  await accept('D-008 · Release unverified re-bookings (replaces D-006)', `Release, note the explanation. ${filler}`)
  const r = await role(1000)
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records.map((x: { revision: { title: string } }) => x.revision.title)).toEqual(['D-008 · Release unverified re-bookings (replaces D-006)'])
  expect(c.omitted.map((o: { reason: string }) => o.reason)).toEqual(['context budget'])
})

it('when the newest decision does not fit, an older one is not included in its place', async () => {
  await accept('D-006 · Hold unverified re-bookings', 'Hold every batch with an unverified re-booking.')
  await new Promise((res) => setTimeout(res, 5))
  await accept('D-008 · Release unverified re-bookings (replaces D-006)', `Release, note the explanation. ${'v'.repeat(1200)}`)
  const r = await role(1000)
  const c = await context(r.id, 'Read briefs/analyst.md. Batch B.')
  expect(c.records).toHaveLength(0)
  expect(c.omitted.map((o: { reason: string }) => o.reason)).toEqual(['context budget', 'context budget'])
})
