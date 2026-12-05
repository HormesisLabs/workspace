import { pushToast } from '../toast'
import { MoveAnnouncer, type BatchHandle } from './move-notices'

/** 263: the app's one MoveAnnouncer. Every account move's human notice goes
 *  through it (immediate moves from the pane menu and the API, queued moves,
 *  "Move all"), so a batch is one toast per target account. Its own module:
 *  switch-host and move-when-idle-host both use it, and move-when-idle-host
 *  already imports switch-host. */
const announcer = new MoveAnnouncer({
  toast: (t) => pushToast(t),
  setTimer: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h },
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
})

export function moveAnnouncer(): MoveAnnouncer { return announcer }
/** A batch the human started ("Move all", "Retry all"): one summary for all its members, however late they move. */
export function openMoveBatch(id: string): BatchHandle { return announcer.openBatch(id) }
/** Emit buffered move notices now (tests; shutdown). */
export function flushMoveAnnouncements(): void { announcer.flush() }
