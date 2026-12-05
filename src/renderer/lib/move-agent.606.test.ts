import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoveAllResult } from '../../shared/accounts'

// 606: "Move all" asks ONE question. The confirm dialog and the IPC are the edges.
const dialogs: Array<{ title: string; message: string; confirmLabel?: string; cancelLabel?: string }> = []
let answers: boolean[] = []
vi.mock('./confirm', () => ({ confirmDialog: async (d: (typeof dialogs)[number]) => { dialogs.push(d); return answers.shift() ?? false } }))
import { moveAllWithConfirm } from './move-agent'
import { lowCreditTitle } from '../../shared/refill-text'

const calls: Array<{ check?: boolean; confirmLowQuota?: number } | undefined> = []
let reply: (opts: (typeof calls)[number]) => MoveAllResult
const base = { queued: 0, moved: 0, failed: [] }

beforeEach(() => {
  dialogs.length = 0; calls.length = 0; answers = []
  vi.stubGlobal('window', { workspace: { accounts: { moveAllWhenIdle: async (_f: string, _t: string, o?: (typeof calls)[number]) => { calls.push(o); return reply(o) } } } })
})
afterEach(() => vi.unstubAllGlobals())

const resetsAt = Date.now() + 4 * 3_600_000
const lowCheck = (o: (typeof calls)[number]): MoveAllResult => o?.check
  ? { ok: true, ...base, members: 3, lowQuota: { percentLeft: 5, resetsAt, label: 'MAX2', gated: 2 } }
  : o?.confirmLowQuota === 5 ? { ok: true, ...base, moved: 3 } : { ok: false, error: 'not moved', ...base, lowQuota: { percentLeft: 5, resetsAt, label: 'MAX2', gated: 2 } }

describe('606: moveAllWithConfirm', () => {
  it('a 5 % target: one dialog with the number and the refill time; OK sends every member with that number', async () => {
    reply = lowCheck; answers = [true]
    const r = await moveAllWithConfirm('default', { id: 'max2', label: 'MAX2' }, 3)
    expect(r).toMatchObject({ ok: true, moved: 3 })
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].title).toBe(lowCreditTitle('MAX2', 5, resetsAt))
    expect(dialogs[0].title).toMatch(/^MAX2 has 5 % of its week left · refills in 4 h \(\d\d:\d\d\)$/)
    expect(dialogs[0]).toMatchObject({ confirmLabel: 'Move all anyway · 5 % left', cancelLabel: 'Keep them where they are' })
    expect(dialogs[0].message).toMatch(/1 asleep agent moves too/)
    expect(calls).toEqual([{ check: true }, { confirmLowQuota: 5 }])
  })

  it('cancel moves none: only the check was sent', async () => {
    reply = lowCheck; answers = [false]
    expect(await moveAllWithConfirm('default', { id: 'max2', label: 'MAX2' }, 3)).toBeNull()
    expect(calls).toEqual([{ check: true }])
  })

  it('a target with room (or only asleep members): the plain question once, no number sent', async () => {
    reply = (o) => o?.check ? { ok: true, ...base, members: 2 } : { ok: true, ...base, moved: 2 }
    answers = [true]
    expect(await moveAllWithConfirm('default', { id: 'max2', label: 'MAX2' }, 2)).toMatchObject({ ok: true, moved: 2 })
    expect(dialogs.map((d) => d.confirmLabel)).toEqual(['Move all'])
    expect(calls).toEqual([{ check: true }, undefined])
  })
})
