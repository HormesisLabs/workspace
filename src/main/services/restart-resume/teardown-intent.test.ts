import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ app: { quit: vi.fn(), relaunch: vi.fn() } }))
vi.mock('electron', () => electron)

import { __resetTeardownIntent, clearTeardownIntent, currentTeardownIntent, requestRelaunch, setTeardownIntent, takeRelaunchOnQuit } from './teardown-intent'
import * as intents from './teardown-intent'

beforeEach(() => { __resetTeardownIntent(); vi.clearAllMocks() })

it('update installation waits for guarded teardown and cancels cleanly', () => {
  const api = intents as unknown as { requestUpdateInstall: (fn: () => void) => void; takeUpdateInstallOnQuit: () => (() => void) | null }
  expect(api.requestUpdateInstall).toBeTypeOf('function')
  const install = vi.fn()
  api.requestUpdateInstall(install)
  expect(electron.app.quit).toHaveBeenCalledOnce()
  expect(install).not.toHaveBeenCalled()
  expect(currentTeardownIntent().label).toBe('restart')
  clearTeardownIntent()
  expect(api.takeUpdateInstallOnQuit()).toBeNull()
  api.requestUpdateInstall(install)
  currentTeardownIntent().perform() // Wait completes through app.quit, too.
  expect(install).not.toHaveBeenCalled()
  api.takeUpdateInstallOnQuit()?.()
  expect(install).toHaveBeenCalledOnce()
  expect(api.takeUpdateInstallOnQuit()).toBeNull()
})

describe('teardown intent', () => {
  it('defaults to a plain quit', () => {
    const i = currentTeardownIntent()
    expect(i.label).toBe('quit')
    i.perform()
    expect(electron.app.quit).toHaveBeenCalled()
    expect(takeRelaunchOnQuit()).toBe(false)
  })

  it('requestRelaunch quits through the guard and relaunches only when that quit goes through', () => {
    requestRelaunch()
    expect(electron.app.quit).toHaveBeenCalledTimes(1)
    expect(electron.app.relaunch).not.toHaveBeenCalled()
    expect(currentTeardownIntent().label).toBe('restart')
    expect(takeRelaunchOnQuit()).toBe(true)
    expect(takeRelaunchOnQuit()).toBe(false) // read once
  })

  it('a cancelled restart does not relaunch on the next plain quit', () => {
    requestRelaunch()
    clearTeardownIntent()
    expect(currentTeardownIntent().label).toBe('quit')
    expect(takeRelaunchOnQuit()).toBe(false)
  })

  it('a deferred restart performs the same intent later (install keeps its installer)', () => {
    const install = vi.fn()
    setTeardownIntent({ label: 'restart', perform: install })
    const i = currentTeardownIntent()
    i.perform()
    expect(install).toHaveBeenCalledTimes(1)
    // A deferred requestRelaunch re-arms the relaunch flag when performed.
    requestRelaunch()
    takeRelaunchOnQuit()
    currentTeardownIntent().perform()
    expect(takeRelaunchOnQuit()).toBe(true)
  })
})
