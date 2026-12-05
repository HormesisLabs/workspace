import { afterEach, expect, it, vi } from 'vitest'
import { DraftInbox } from './draft-inbox'
// release325 merge of 500 (journaled Codex briefs) and 501 (limit-recovery hold): a brief submitted while its pane is
// held for a replacement settles its journal row like any queued one. Without that, a withdrawn command stayed
// journaled and came back typed after a restart.
let inbox: DraftInbox
afterEach(() => { inbox?.dispose() })
it('a command withdrawn during a replacement hold leaves the journal; a held brief is saved before it is decided', async () => {
  const saved = new Map<string, { text: string }>()
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  // Ordered like the real journal (one interactions database): a write never overtakes an earlier one.
  let chain: Promise<unknown> = gate
  const inOrder = (op: () => void) => (chain = chain.then(op))
  inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: true, reason: 'limit' }), deliver: vi.fn(),
    serial: { enabled: () => true, save: async (_s: string, item: any) => { await inOrder(() => saved.set(item.id, { text: item.text })) }, remove: async (id: string) => { await inOrder(() => saved.delete(id)) } },
  } as any)
  inbox.holdForReplacement('old')
  const brief = inbox.submit('old', 'held brief')
  const command = inbox.submit('old', '/clear', { neverPark: true })
  let decided = false
  void brief.decided.then(() => { decided = true })
  await Promise.resolve(); await Promise.resolve()
  expect(decided).toBe(false) // never reported parked before its bytes are journaled
  release()
  await expect(brief.decided).resolves.toMatchObject({ parked: true, reason: 'waiting for limit recovery' })
  await expect(command.delivery).resolves.toMatchObject({ withdrawn: true })
  expect([...saved.values()].map(r => r.text)).toEqual(['held brief'])
})
