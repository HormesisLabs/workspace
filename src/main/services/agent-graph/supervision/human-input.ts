/** Main-process input boundary. Observes bytes without consuming, parsing,
 * reordering, or synthesizing them. It does not infer draft emptiness. */
const listeners = new Set<(ptyId: string) => void>()
export function observeSupervisorHumanInput(listener: (ptyId: string) => void) { listeners.add(listener); return () => listeners.delete(listener) }
export function supervisorHumanInput(ptyId: string) { for (const listener of listeners) listener(ptyId) }
