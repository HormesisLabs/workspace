/** 419: Electron's `app-command` name for a mouse's back/forward button → the direction the renderer routes; anything else → null. */
export function appCommandDirection(command: string): 'back' | 'forward' | null {
  return command === 'browser-backward' ? 'back' : command === 'browser-forward' ? 'forward' : null
}
