import { describe, expect, it } from 'vitest'
import { callerFromStack, describeInstance, describeTrigger, quitGuardLine, takeRigQuitConsent, trackQuitCalls } from './quit-trigger'

describe('654 takeRigQuitConsent', () => {
  it('a secondary instance launched with the flag has consent, and the flag is gone from its env', () => {
    const env: Record<string, string | undefined> = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_RIG_QUIT_CONSENT: '1' }
    expect(takeRigQuitConsent(env)).toBe(true)
    expect('HORMESIS_RIG_QUIT_CONSENT' in env).toBe(false)
  })
  it('the primary (the founder app) never has it, even with the flag set; the flag is removed anyway', () => {
    const env: Record<string, string | undefined> = { HORMESIS_RIG_QUIT_CONSENT: '1' }
    expect(takeRigQuitConsent(env)).toBe(false)
    expect('HORMESIS_RIG_QUIT_CONSENT' in env).toBe(false)
  })
  it('only the exact value 1 counts', () => {
    for (const v of ['true', 'yes', '0', '', ' 1']) expect(takeRigQuitConsent({ HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_RIG_QUIT_CONSENT: v })).toBe(false)
    expect(takeRigQuitConsent({ HORMESIS_SECONDARY_INSTANCE: '1' })).toBe(false)
  })
  it('read once: a second read (or a later write to the env) does not grant it again', () => {
    const env: Record<string, string | undefined> = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_RIG_QUIT_CONSENT: '1' }
    expect(takeRigQuitConsent(env)).toBe(true)
    expect(takeRigQuitConsent(env)).toBe(false)
  })
})

describe('654 trackQuitCalls', () => {
  it('notes the caller only for the length of the call, and keeps the original behaviour', () => {
    const seen: Array<string | undefined> = []
    const app = { quit: () => { seen.push(tracker.current()?.caller) } }
    const tracker = trackQuitCalls(app, () => 1)
    function themeRelaunch() { app.quit() }
    themeRelaunch()
    expect(seen[0]).toMatch(/^themeRelaunch /)
    expect(tracker.current()).toBeNull()
  })
  it('a nested call (before-quit re-firing app.quit) restores the outer caller, and a throw clears it', () => {
    const inner: Array<string | undefined> = []
    let depth = 0
    const app = { quit: () => { if (depth++ === 0) { function refire() { app.quit() } refire() } else inner.push(tracker.current()?.caller) } }
    const tracker = trackQuitCalls(app)
    function outer() { app.quit() }
    outer()
    expect(inner[0]).toMatch(/^refire /)
    expect(tracker.current()).toBeNull()
    const boom = { quit: () => { throw new Error('x') } }
    const t2 = trackQuitCalls(boom)
    expect(() => boom.quit()).toThrow('x')
    expect(t2.current()).toBeNull()
  })
})

describe('654 callerFromStack', () => {
  it('skips the wrapper (by name, the main bundle is one file), Electron and Node internals and builtins', () => {
    const stack = [
      'Error',
      '    at App.hwTrackedQuit (/Applications/Hormesis Workspace.app/Contents/Resources/app.asar/dist/main/index.js:900:17)',
      '    at Array.forEach (<anonymous>)',
      '    at node:electron/js2c/browser_init:2:1234',
      '    at requestRelaunch (/Applications/Hormesis Workspace.app/Contents/Resources/app.asar/dist/main/index.js:4321:7)',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
    ].join('\n')
    expect(callerFromStack(stack)).toBe('requestRelaunch (/Applications/Hormesis Workspace.app/Contents/Resources/app.asar/dist/main/index.js:4321:7)')
  })
  it('says so when nothing is left', () => {
    expect(callerFromStack(undefined)).toBe('unknown caller')
    expect(callerFromStack('Error\n    at App.hwTrackedQuit (x.js:1:1)')).toBe('unknown caller')
  })
})

describe('654 the words', () => {
  it('names each trigger', () => {
    expect(describeTrigger({ kind: 'window-close' })).toMatch(/^window close/)
    expect(describeTrigger({ kind: 'session-end' })).toMatch(/shutdown/)
    expect(describeTrigger({ kind: 'app-quit', caller: 'perform (index.js:1:1)', intent: 'restart' })).toBe('app.quit() from perform (index.js:1:1) (a restart: relaunch or update install)')
    expect(describeTrigger({ kind: 'native', appInFront: true })).toMatch(/app in front: ⌘Q/)
    expect(describeTrigger({ kind: 'native', appInFront: false })).toMatch(/app in background: .*SIGTERM/)
  })
  it('names the instance', () => {
    expect(describeInstance({ pid: 7, secondary: true, rigQuitConsent: true, apiPort: 54804, userData: '/rig/ud', packaged: false }))
      .toBe('secondary (rig, launched with quit consent) pid 7, API port 54804, dev build, data /rig/ud')
    expect(describeInstance({ pid: 8, secondary: false, rigQuitConsent: false, apiPort: 7020, userData: '/ud', packaged: true })).toMatch(/^primary pid 8, API port 7020, packaged build/)
  })
  it('one line per outcome', () => {
    const base = { trigger: { kind: 'window-close' } as const, instance: 'primary pid 1', busy: 2, runs: 1 }
    expect(quitGuardLine({ ...base, outcome: 'asking' })).toBe('quit guard: asking the human (sheet); trigger: window close (its close button, ⌘W or the window menu); 2 busy agent(s), 1 run(s) in flight; instance: primary pid 1')
    expect(quitGuardLine({ ...base, outcome: 'rig-consent' })).toMatch(/^quit guard: not asking: rig instance launched with quit consent;/)
    expect(quitGuardLine({ ...base, outcome: 'nothing-to-ask' })).toMatch(/^quit guard: not asking: nothing busy;/)
    expect(quitGuardLine({ ...base, outcome: 'session-end' })).toMatch(/^quit guard: not asking: the OS is ending the session;/)
  })
})
