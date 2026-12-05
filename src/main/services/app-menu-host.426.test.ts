import { expect, it, vi } from 'vitest'
import { FEATURES } from '../../shared/feature-flags'

/** 426 r2 (Nils V.'s host probe): the real host file wires the recorder into Help only when founderTools is on. */
const mock = vi.hoisted(() => ({ build: vi.fn((template: unknown) => template), set: vi.fn(), about: vi.fn() }))
vi.mock('electron', () => ({ app: { setAboutPanelOptions: mock.about }, BrowserWindow: {}, clipboard: {}, dialog: {}, shell: {}, Menu: { buildFromTemplate: mock.build, setApplicationMenu: mock.set } }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))

import { installAppMenu } from './app-menu-host'

it('the actual host wires the recorder only with founderTools', () => {
  installAppMenu()
  const menu = JSON.stringify(mock.build.mock.calls[0][0])
  expect(menu.includes('Record a 60 s performance profile')).toBe(FEATURES.founderTools)
  expect(menu).toContain('Save diagnostics…')
})

it('shows the Apache licence in the native Mac About panel', () => {
  installAppMenu()
  if (process.platform === 'darwin') {
    expect(mock.about).toHaveBeenCalledWith({ copyright: 'Copyright © 2026 Hormesis Labs', credits: 'Licensed under the Apache License, Version 2.0.' })
  } else {
    expect(mock.about).not.toHaveBeenCalled()
  }
})
