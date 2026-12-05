import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { appCommandDirection } from './app-command'

it('419: app-command browser-backward / -forward map to back / forward; every other command is ignored', () => {
  expect(appCommandDirection('browser-backward')).toBe('back')
  expect(appCommandDirection('browser-forward')).toBe('forward')
  for (const other of ['browser-refresh', 'browser-home', 'media-play-pause', '']) expect(appCommandDirection(other)).toBeNull()
})

it('419: main relays it to the renderer and never navigates the window itself', () => {
  const main = readFileSync('src/main/index.ts', 'utf8')
  const relay = main.slice(main.indexOf("mainWindow.on('app-command'"), main.indexOf("mainWindow.on('app-command'") + 300)
  expect(relay).toContain('appCommandDirection(command)')
  expect(relay).toContain('IPC.WINDOW_APP_COMMAND')
  expect(relay).not.toMatch(/goBack|goForward|navigationHistory|loadURL/)
})
