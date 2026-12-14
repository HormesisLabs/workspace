import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { windowChromeOptions } from './window-chrome'
import { trafficLightPosition } from '../../shared/title-bar'

/**
 * The main window's chrome options, per platform. The platform is injected, so these run the same on every CI host.
 * macOS keeps the inset title bar and the traffic lights; Linux takes the desktop's own frame (a hidden title bar
 * would leave it with no close, minimise or maximise controls); Windows is left exactly as it was.
 */
describe('windowChromeOptions', () => {
  it('darwin: the inset title bar, with the traffic lights centred on the top row', () => {
    expect(windowChromeOptions('darwin')).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: trafficLightPosition(),
    })
  })

  it('linux: the native frame, so no titleBarStyle and no trafficLightPosition at all', () => {
    const opts = windowChromeOptions('linux')
    expect(opts).toEqual({})
    expect('titleBarStyle' in opts).toBe(false)
    expect('trafficLightPosition' in opts).toBe(false)
  })

  it('win32: unchanged from before, the same options macOS gets', () => {
    expect(windowChromeOptions('win32')).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: trafficLightPosition(),
    })
  })

  it('another unix (freebsd) is treated like linux: the native frame', () => {
    expect(windowChromeOptions('freebsd')).toEqual({})
  })

  it('main builds the window from it, not from inline options', () => {
    const main = readFileSync(join(__dirname, '../index.ts'), 'utf8')
    expect(main).toMatch(/\.\.\.windowChromeOptions\(process\.platform\)/)
    expect(main).not.toMatch(/^\s*titleBarStyle:/m)
    expect(main).not.toMatch(/^\s*trafficLightPosition:/m)
  })
})
