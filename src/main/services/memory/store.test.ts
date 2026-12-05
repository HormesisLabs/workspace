import { beforeEach, afterEach, expect, it } from 'vitest'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from './store'
let dir: string, store: MemoryStore, spaceId: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'memory-test-')); store = new MemoryStore(join(dir, 'store.json')); spaceId = (await store.request({ action: 'createSpace', params: { name: 'Product' } })).id })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })
const change = () => ({ spaceId, baseVersion: 0, title: 'Queue recovery', content: 'Use leases to avoid duplicate delivery.', kind: 'procedure', sources: ['run:verified-42'], tags: ['queue'], author: 'worker', reason: 'Verified incident finding' })
async function accept(overrides = {}) {
  const proposal = await store.request({ action: 'propose', params: { ...change(), ...overrides } })
  await store.request({ action: 'review', params: { proposalId: proposal.id, decision: 'accept', reviewer: 'reviewer', note: 'Checked source evidence' } })
  return proposal
}
async function role(essentialIds: string[] = [], maxChars = 12000) { return store.request({ action: 'saveRole', params: { name: 'Specialist', instructions: 'Investigate carefully.', spaceIds: [spaceId], essentialIds, baseVersion: 0, maxChars } }) }
it('keeps proposals out of context until separately reviewed', async () => {
  const proposal = await store.request({ action: 'propose', params: change() })
  const r = await role()
  expect((await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })).records).toHaveLength(0)
  await expect(store.request({ action: 'review', params: { proposalId: proposal.id, decision: 'accept', reviewer: 'worker', note: 'Self approval' } })).rejects.toThrow('separate reviewer')
  await store.request({ action: 'review', params: { proposalId: proposal.id, decision: 'accept', reviewer: 'reviewer', note: 'Checked sources' } })
  expect((await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })).records).toHaveLength(1)
})
it('rejects concurrent stale approvals without losing accepted history', async () => {
  const original = await accept()
  const proposals = await Promise.all(['First', 'Second'].map(title => store.request({ action: 'propose', params: { ...change(), recordId: original.recordId, baseVersion: 1, title } })))
  const reviews = await Promise.allSettled(proposals.map(p => store.request({ action: 'review', params: { proposalId: p.id, decision: 'accept', reviewer: 'reviewer', note: 'Checked' } })))
  expect(reviews.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect((await store.request({ action: 'list' })).records[0].revisions).toHaveLength(2)
})
it('freezes context and sources across edits, archive and reopen', async () => {
  const original = await accept(), r = await role([original.recordId])
  const snapshot = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue', runId: 'run-a', nodeId: 'work', attempt: 0 } })
  await accept({ recordId: original.recordId, baseVersion: 1, content: 'New behavior', archived: true })
  const reopened = new MemoryStore(join(dir, 'store.json'))
  expect(await reopened.request({ action: 'getContext', params: { id: snapshot.id } })).toEqual(snapshot)
  await expect(reopened.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })).rejects.toThrow('archived')
  await accept({ recordId: original.recordId, baseVersion: 2, archived: false })
  expect((await store.request({ action: 'list' })).records[0].revisions).toHaveLength(3)
})
it('blocks expired essentials and records optional omission reasons', async () => {
  const original = await accept({ expiresAt: Date.now() - 1000 }), r = await role()
  const snapshot = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })
  expect(snapshot.omitted).toEqual([{ id: original.recordId, reason: 'expired' }])
  const required = await role([original.recordId])
  await expect(store.request({ action: 'prepareContext', params: { roleId: required.id, task: 'Debug queue' } })).rejects.toThrow('expired')
})
it('never silently truncates essential context to fit a budget', async () => {
  const original = await accept({ content: 'queue '.repeat(600) }), r = await role([original.recordId], 1000)
  await expect(store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })).rejects.toThrow('exceeds')
  const optional = await role([], 1000)
  const snapshot = await store.request({ action: 'prepareContext', params: { roleId: optional.id, task: 'Debug queue' } })
  expect(snapshot.text.length).toBeLessThanOrEqual(1000)
  expect(snapshot.omitted[0].reason).toBe('context budget')
})
it('retrieves only from explicitly bound spaces', async () => {
  const other = (await store.request({ action: 'createSpace', params: { name: 'Unrelated business' } })).id
  await accept({ spaceId: other })
  const r = await role()
  expect((await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })).records).toHaveLength(0)
})
it('requires sources and preserves corruption instead of overwriting it', async () => {
  await expect(store.request({ action: 'propose', params: { ...change(), sources: [] } })).rejects.toThrow('source')
  await writeFile(join(dir, 'store.json'), '{broken')
  await expect(store.request({ action: 'createSpace', params: { name: 'New' } })).rejects.toThrow()
  expect(await readFile(join(dir, 'store.json'), 'utf8')).toBe('{broken')
})

it('rejects unrepresentable expiry dates before they can break dispatch', async () => {
  await expect(store.request({ action: 'propose', params: { ...change(), expiresAt: 1e20 } })).rejects.toThrow('valid positive timestamp')
  expect((await store.request({ action: 'list' })).proposals).toHaveLength(0)
  const original = await accept({ expiresAt: Date.now() + 86400000 }), r = await role([original.recordId])
  expect((await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })).records).toHaveLength(1)
})

it('reports keyword misses honestly and lets synonym tags recover a paraphrase', async () => {
  const original = await accept({ title: 'Refund window', content: 'Eligibility ends at thirty days.', tags: [] })
  const r = await role()
  const task = 'Customer wants money back after 40 days'
  // Use a formulation with no literal overlap to expose the retrieval limit.
  const paraphrase = 'Customer requests reimbursement'
  const missed = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: paraphrase } })
  expect(missed.omitted).toEqual([{ id: original.recordId, reason: 'no lexical match' }])
  await accept({ recordId: original.recordId, baseVersion: 1, title: 'Refund window', content: 'Eligibility ends at thirty days.', tags: ['reimbursement', 'money back'] })
  for (const assignment of [paraphrase, task]) {
    const context = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: assignment } })
    expect(context.records.map((record: { id: string }) => record.id)).toEqual([original.recordId])
  }
})

it('supersedes current facts while retaining the full proposal and snapshot evidence chain', async () => {
  const original = await accept({ content: 'Queue lease lasts 30 seconds.' }), r = await role([original.recordId])
  const oldContext = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Inspect queue lease' } })
  const snapshotPath = join(dir, 'contexts', `${oldContext.id}.json`)
  const originalBytes = await readFile(snapshotPath, 'utf8')
  await accept({ recordId: original.recordId, baseVersion: 1, content: 'Queue lease lasts 60 seconds.' })
  const current = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Inspect queue lease' } })
  expect(current.text).toContain('60 seconds')
  expect(current.text).not.toContain('30 seconds')
  const catalog = await store.request({ action: 'list' })
  for (const revision of catalog.records[0].revisions) {
    const proposal = catalog.proposals.find((p: { id: string }) => p.id === revision.proposalId)
    expect(proposal.status).toBe('accepted')
    expect(proposal.author).not.toBe(revision.reviewedBy)
    expect(proposal.reviewedBy).toBe(revision.reviewedBy)
    expect(revision.at).toBeGreaterThanOrEqual(proposal.createdAt)
    expect(revision.content).toBe(proposal.change.content)
    expect(revision.sources).toEqual(proposal.change.sources)
  }
  expect(await readFile(snapshotPath, 'utf8')).toBe(originalBytes)
  expect(await new MemoryStore(join(dir, 'store.json')).request({ action: 'getContext', params: { id: oldContext.id } })).toEqual(oldContext)
})

it('keeps rejected and optional archived records out of future context', async () => {
  const original = await accept(), r = await role()
  const rejected = await store.request({ action: 'propose', params: { ...change(), recordId: original.recordId, baseVersion: 1, content: 'Disable queue lease checks.' } })
  await store.request({ action: 'review', params: { proposalId: rejected.id, decision: 'reject', reviewer: 'reviewer', note: 'Source does not support this change.' } })
  const current = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })
  expect(current.text).not.toContain('Disable queue')
  expect(current.records[0].revision.version).toBe(1)
  await accept({ recordId: original.recordId, baseVersion: 1, archived: true })
  const after = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Debug queue' } })
  expect(after.records).toEqual([])
  expect(after.omitted).toEqual([{ id: original.recordId, reason: 'archived' }])
})

it('persists role revisions and lifecycle without altering existing context files', async () => {
  const r = await role()
  const snapshot = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Investigate' } })
  const snapshotPath = join(dir, 'contexts', `${snapshot.id}.json`)
  const originalBytes = await readFile(snapshotPath, 'utf8')
  const dormant = await store.request({ action: 'saveRole', params: { ...r, baseVersion: 1, lifecycle: 'dormant', owner: 'operations', responsibility: 'Own queue reliability', rationale: 'Awaiting new incidents' } })
  store = new MemoryStore(join(dir, 'store.json'))
  await expect(store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Investigate' } })).rejects.toThrow('dormant')
  const { lifecycle: _lifecycle, ...legacyInput } = dormant
  const retired = await store.request({ action: 'saveRole', params: { ...legacyInput, baseVersion: 2 } })
  expect(retired.lifecycle).toBe('dormant')
  await store.request({ action: 'saveRole', params: { ...retired, baseVersion: 3, lifecycle: 'retired' } })
  await expect(store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Investigate' } })).rejects.toThrow('retired')
  await store.request({ action: 'saveRole', params: { ...retired, baseVersion: 4, lifecycle: 'active' } })
  const current = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Investigate' } })
  expect(current.text).toContain('Responsibility: Own queue reliability')
  expect(current.role).not.toHaveProperty('revisions')
  const history = (await new MemoryStore(join(dir, 'store.json')).request({ action: 'list' })).roleRevisions
  expect(history.map((x: any) => x.role.version)).toEqual([1, 2, 3, 4, 5])
  expect(history.map((x: any) => x.role.lifecycle)).toEqual(['active', 'dormant', 'dormant', 'retired', 'active'])
  expect(await readFile(snapshotPath, 'utf8')).toBe(originalBytes)
  expect(await store.request({ action: 'getContext', params: { id: snapshot.id } })).toEqual(snapshot)
})

it('keeps role proposals inert until separate review and rejects concurrent stale acceptance', async () => {
  const r = await role()
  const proposals = await Promise.all(['First assignment', 'Second assignment'].map(responsibility => store.request({ action: 'proposeRoleChange', params: { roleId: r.id, baseVersion: 1, author: 'worker', rationale: 'Incident evidence', change: { responsibility } } })))
  expect((await store.request({ action: 'list' })).roles[0]).toEqual(r)
  await expect(store.request({ action: 'reviewRoleChange', params: { proposalId: proposals[0].id, decision: 'accept', reviewer: 'worker', note: 'Self approval' } })).rejects.toThrow('separate reviewer')
  const results = await Promise.allSettled(proposals.map(p => store.request({ action: 'reviewRoleChange', params: { proposalId: p.id, decision: 'accept', reviewer: 'reviewer', note: 'Verified responsibility' } })))
  expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  expect((results.find(x => x.status === 'rejected') as PromiseRejectedResult).reason.message).toContain('Review conflict')
  store = new MemoryStore(join(dir, 'store.json'))
  const catalog = await store.request({ action: 'list' })
  expect(catalog.roles[0].version).toBe(2)
  expect(catalog.roleRevisions).toHaveLength(2)
  expect(catalog.roleRevisions[1]).toMatchObject({ source: 'proposal', proposalId: proposals[0].id, reviewedBy: 'reviewer' })
  const pending = catalog.roleProposals.find((p: any) => p.status === 'pending')
  await store.request({ action: 'reviewRoleChange', params: { proposalId: pending.id, decision: 'reject', reviewer: 'reviewer', note: 'Superseded' } })
  expect((await store.request({ action: 'list' })).roles).toEqual(catalog.roles)
  await expect(store.request({ action: 'reviewRoleChange', params: { proposalId: pending.id, decision: 'accept', reviewer: 'reviewer', note: 'Try again' } })).rejects.toThrow('not pending')
})

it('migrates legacy roles with only known history and preserves their old snapshots', async () => {
  const r = await role()
  const snapshot = await store.request({ action: 'prepareContext', params: { roleId: r.id, task: 'Investigate' } })
  const file = join(dir, 'store.json'), data = JSON.parse(await readFile(file, 'utf8'))
  delete data.roleRevisions; delete data.roleProposals; delete data.roles[0].lifecycle
  data.roles[0].version = 7
  await writeFile(file, JSON.stringify(data))
  const catalog = await store.request({ action: 'list' })
  expect(catalog.roles[0].lifecycle).toBe('active')
  expect(catalog.roleRevisions).toEqual([{ role: catalog.roles[0], at: 0, source: 'legacy' }])
  await store.request({ action: 'saveRole', params: { ...catalog.roles[0], baseVersion: 7, instructions: 'Follow evidence.' } })
  const reopened = new MemoryStore(file)
  expect((await reopened.request({ action: 'list' })).roleRevisions.map((x: any) => x.role.version)).toEqual([7, 8])
  expect(await reopened.request({ action: 'getContext', params: { id: snapshot.id } })).toEqual(snapshot)
})

it('validates role patches and optimistic versions without changing the catalog', async () => {
  const r = await role(), before = await readFile(join(dir, 'store.json'), 'utf8')
  for (const change of [{ lifecycle: 'unknown' }, { lifecycle: ['active'] }, { lifecycle: {} }, { owner: ['operations'] }, { responsibility: {} }, { spaceIds: ['missing'] }, { id: 'overwrite' }, { maxChars: 999 }, {}]) {
    await expect(store.request({ action: 'proposeRoleChange', params: { roleId: r.id, baseVersion: 1, author: 'worker', rationale: 'Evidence', change } })).rejects.toThrow()
  }
  await expect(store.request({ action: 'saveRole', params: { ...r, baseVersion: 0 } })).rejects.toThrow('Role changed')
  await expect(store.request({ action: 'proposeRoleChange', params: { roleId: r.id, baseVersion: 0, author: 'worker', rationale: 'Evidence', change: { owner: 'operations' } } })).rejects.toThrow('Role changed')
  await expect(store.request({ action: 'proposeRoleChange', params: { roleId: r.id, baseVersion: 1, author: 'worker', change: { owner: 'operations' } } })).rejects.toThrow('rationale')
  expect(await readFile(join(dir, 'store.json'), 'utf8')).toBe(before)
})


it('rejects coerced lifecycle and review decisions without mutating role state', async () => {
  const r = await role()
  const proposal = await store.request({ action: 'proposeRoleChange', params: { roleId: r.id, baseVersion: 1, author: 'worker', rationale: 'Evidence', change: { owner: 'operations' } } })
  const before = await readFile(join(dir, 'store.json'), 'utf8')
  for (const lifecycle of [['active'], {}, null]) {
    await expect(store.request({ action: 'saveRole', params: { ...r, baseVersion: 1, lifecycle } })).rejects.toThrow('lifecycle')
  }
  for (const decision of [['accept'], ['reject'], {}, null]) {
    await expect(store.request({ action: 'reviewRoleChange', params: { proposalId: proposal.id, decision, reviewer: 'reviewer', note: 'Checked' } })).rejects.toThrow('decision')
  }
  await expect(store.request({ action: 'proposeRoleChange', params: { roleId: r.id, baseVersion: 1, author: 'worker', rationale: ['Evidence'], change: { owner: 'operations' } } })).rejects.toThrow('rationale')
  expect(await readFile(join(dir, 'store.json'), 'utf8')).toBe(before)
})
