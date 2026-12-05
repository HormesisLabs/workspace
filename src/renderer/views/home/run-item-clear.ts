import type { ItemClear } from './human-actions'

/** 438 r2: a Needs-you item's clearing action to its real end, as main answers it (toast-actions.ts awaits the handler).
 *  Anything but `{ ok: true }` (refused, thrown, no answer) is the one line the row shows, and its buttons come back. */
export async function runItemClear(c: Pick<ItemClear, 'toastId' | 'action' | 'doing'>): Promise<{ ok: true } | { ok: false; error: string }> {
  const failed = (reason: string) => ({ ok: false as const, error: `Couldn't ${c.doing}: ${reason}` })
  const toastAction = window.workspace?.toastAction
  if (!toastAction) return failed('Workspace did not answer')
  try {
    const r = await toastAction({ toastId: c.toastId, action: c.action })
    return r?.ok === true ? { ok: true } : failed(r?.reason || 'it did not complete')
  } catch (e) {
    return failed((e instanceof Error && e.message) || 'it did not complete')
  }
}
