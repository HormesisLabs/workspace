// 438 r2 (Quill's review, PM ruling 2): a Needs-you clearing action's answer is its handler's real completion. A throw,
// a false or a refusal with its reason comes back as { ok: false, reason }, so the row frees its buttons and says why;
// every other toast action keeps its old contract (started on a microtask, acknowledged at once).
import { afterEach, describe, expect, it } from 'vitest'
import { dispatchToastAction, registerToastAction, registerToastActionPrefix, runToastAction } from './toast-actions'
import { MONITOR_INCIDENT_ACTION } from '../../shared/monitor-incident'
import { NEEDS_YOU_DISMISS_ACTION } from '../../shared/needs-you-class'

const offs: Array<() => void> = []
const on = (prefix: string, fn: Parameters<typeof registerToastActionPrefix>[1]) => offs.push(registerToastActionPrefix(prefix, fn))
afterEach(() => { while (offs.length) offs.pop()!() })
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('438 r2 · toast actions that clear a Needs-you row answer with what really happened', () => {
  for (const prefix of [MONITOR_INCIDENT_ACTION, NEEDS_YOU_DISMISS_ACTION]) {
    it(`${prefix} done, refused, refused with a reason, thrown, rejected`, async () => {
      const cases: Array<[Parameters<typeof registerToastActionPrefix>[1], unknown]> = [
        [() => undefined, { ok: true }],
        [() => true, { ok: true }],
        [() => false, { ok: false, reason: 'it was refused' }],
        [() => ({ ok: false, reason: 'stale episode' }), { ok: false, reason: 'stale episode' }],
        [() => { throw new Error('state.json: disk full') }, { ok: false, reason: 'state.json: disk full' }],
      ]
      for (const [fn, want] of cases) {
        on(prefix, fn)
        expect(runToastAction(`${prefix}x`, 't')).toEqual(want)
        expect(dispatchToastAction(`${prefix}x`, 't')).toBe((want as { ok: boolean }).ok)
      }
      on(prefix, async () => { throw new Error('later') })
      expect(await runToastAction(`${prefix}x`, 't')).toEqual({ ok: false, reason: 'later' })
      expect(await dispatchToastAction(`${prefix}x`, 't')).toBe(false)
      on(prefix, async () => true)
      expect(await runToastAction(`${prefix}x`, 't')).toEqual({ ok: true })
    })
  }

  it('the handler runs at once for a clearing action, and on a microtask (answered ok) for any other', async () => {
    const ran: string[] = []
    on(MONITOR_INCIDENT_ACTION, () => { ran.push('clear') })
    on('other-feature:', () => { ran.push('other'); throw new Error('ignored, as before') })
    offs.push(registerToastAction('plain-action', () => { ran.push('plain') }))
    expect(runToastAction(`${MONITOR_INCIDENT_ACTION}x`, 't')).toEqual({ ok: true })
    expect(ran).toEqual(['clear'])
    expect(dispatchToastAction('other-feature:x', 't')).toBe(true)
    expect(dispatchToastAction('plain-action', 't')).toBe(true)
    expect(ran).toEqual(['clear'])
    await flush()
    expect(ran).toEqual(['clear', 'other', 'plain'])
    expect(runToastAction('nobody:x', 't')).toBeNull()
    expect(dispatchToastAction('nobody:x', 't')).toBe(false)
  })
})
