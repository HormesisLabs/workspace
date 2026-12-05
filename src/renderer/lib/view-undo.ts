/**
 * 359 N1: Back undoes a view change that was made FOR the human rather than by walking somewhere: an agent's switch
 * that docked an agent beside the map (or put a view on the map's stage), and a sidebar click that opened Home from the
 * full tab view. These never touch the tab visit stack (visit-stack.ts: agents must not reorder Recent or the boot
 * revival order, and the dock is not a tab visit), so they keep their own short list of steps here.
 *
 * Back takes the newest step first, before the map's camera history or the tab stack (back-forward-input.ts). A step
 * applies only while its result is still what is on screen: once the human has moved on (closed the dock, picked
 * another agent, left Home), every step is stale and Back walks as it always did.
 */
export interface ViewUndoStep {
  /** Is the view this step produced still the one on screen? */
  current: () => boolean
  /** Put back the view from before the step. */
  undo: () => void
}

export const MAX_VIEW_UNDO = 20

let steps: ViewUndoStep[] = []

export function pushViewUndo(step: ViewUndoStep): void {
  steps = [...steps, step].slice(-MAX_VIEW_UNDO)
}

/** One Back press: true when it undid a step (the press is spent), false when Back should walk as usual. */
export function undoViewChange(): boolean {
  const step = steps[steps.length - 1]
  if (!step) return false
  if (!step.current()) { steps = []; return false }
  steps = steps.slice(0, -1)
  step.undo()
  return true
}

export function clearViewUndo(): void { steps = [] }
