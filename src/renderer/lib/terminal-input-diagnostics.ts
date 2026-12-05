import { InputDiagnostics, type InputFocus, type InputStage } from '../../shared/input-diagnostics'
import { isKeyboardVisible } from './terminal-focus'

export const rendererInputDiagnostics = new InputDiagnostics()
let lastGeneration = 0

export function createTerminalInputDiagnostics(sessionId: string, container: HTMLElement, state: () => { visible: boolean; active: boolean }) {
  const generation = lastGeneration = Math.max(Date.now(), lastGeneration + 1)
  const focus = (): InputFocus => {
    const doc = container.ownerDocument
    const target = doc.activeElement as HTMLElement | null
    return {
      doc: doc.visibilityState === 'visible' || doc.visibilityState === 'hidden' ? doc.visibilityState : 'other',
      focused: doc.hasFocus(), ...state(), rendered: isKeyboardVisible(container),
      target: !target || target === doc.body || target === doc.documentElement ? 'document'
        : container.contains(target) ? 'self' : target.closest('.xterm') ? 'terminal'
        : target.matches('input,textarea,select') || target.isContentEditable ? 'editor'
        : target.matches('button,[role="button"],[role="menuitem"]') ? 'control' : 'other',
    }
  }
  const event = (stage: InputStage) => rendererInputDiagnostics.count(sessionId, generation, stage, focus)
  const key = () => event('key')
  const pointer = () => event('pointer')
  const focused = () => event('focus')
  const blurred = () => event('blur')
  container.addEventListener('keydown', key, true)
  container.addEventListener('pointerdown', pointer, true)
  container.addEventListener('focusin', focused)
  container.addEventListener('focusout', blurred)
  event('attach')
  return {
    event,
    dispose() {
      event('detach')
      container.removeEventListener('keydown', key, true)
      container.removeEventListener('pointerdown', pointer, true)
      container.removeEventListener('focusin', focused)
      container.removeEventListener('focusout', blurred)
    },
  }
}
