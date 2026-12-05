/** Cheap lifecycle signal. No transcript reads or service imports on the PTY/tab mutation paths. */
let listener: (() => void) | undefined
export function setLimitNoticeListener(fn: (() => void) | undefined): void { listener = fn }
export function limitNoticeLifecycleChanged(): void { listener?.() }
