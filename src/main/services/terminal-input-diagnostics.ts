import { InputDiagnostics, type InputFocus } from '../../shared/input-diagnostics'

export const mainInputDiagnostics = new InputDiagnostics()

/** A successful return only means the synchronous PTY write returned. It is
 * not an acknowledgement by the child. No retries, PTY creation or byte capture.
 * Errors replace an unbounded per-key uncaught-error log with safe aggregates.
 */
export function observeTerminalWrite(sessionId: string, generation: number | null, write: () => void, focus?: () => InputFocus): boolean {
  mainInputDiagnostics.count(sessionId, generation ?? 0, 'received', focus)
  if (generation === null) {
    mainInputDiagnostics.count(sessionId, 0, 'missing')
    return false
  }
  try {
    write()
    mainInputDiagnostics.count(sessionId, generation, 'ok')
    return true
  } catch (error) {
    mainInputDiagnostics.count(sessionId, generation, 'error', undefined, error)
    return false
  }
}
