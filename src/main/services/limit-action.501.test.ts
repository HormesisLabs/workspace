import { expect, it, vi } from 'vitest'
import { registerSenderCheckedToastActionPrefix, runToastAction } from './toast-actions'
import { LIMIT_STOP_ACTION } from '../../shared/limit-stop'
it('requires a window event and returns the completed recovery result, including refusals', async () => {
  const fn = vi.fn(async () => ({ ok: false as const, reason: 'The human has a draft' }))
  const unregister = registerSenderCheckedToastActionPrefix(LIMIT_STOP_ACTION, fn)
  try {
    expect(await runToastAction(LIMIT_STOP_ACTION + 'choice', 'notice')).toEqual({ ok: false, reason: 'not sent from the app window' })
    expect(fn).not.toHaveBeenCalled()
    expect(await runToastAction(LIMIT_STOP_ACTION + 'choice', 'notice', {})).toEqual({ ok: false, reason: 'The human has a draft' })
  } finally { unregister() }
})
