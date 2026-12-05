import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * Security hardening (359, Codex Astra's review BLOCKER table): what the privileged main window may do in a packaged
 * app. The fixes live in `window-safety.ts`; `index.ts` only calls them.
 */

const INDEX = readFileSync(resolve('src/main/index.ts'), 'utf8')
/** The fix's module, loaded by name so the base (where it does not exist) fails on behaviour, not on the import. */
const safety = async (): Promise<Record<string, unknown>> => { const name = './window-safety'; return import(/* @vite-ignore */ name).catch(() => ({})) }

describe('SEC-H1 · the startup window recorder never runs in a packaged app', () => {
  it('a packaged app ignores HW_REPLAY_FRAMES_DIR; a dev run keeps it', async () => {
    const { bootFramesDir } = await safety() as { bootFramesDir?: (env: NodeJS.ProcessEnv, packaged: boolean) => string | null }
    expect(typeof bootFramesDir, 'the recorder asks bootFramesDir whether it may run').toBe('function')
    expect(bootFramesDir!({ HW_REPLAY_FRAMES_DIR: '/tmp/frames' }, true)).toBeNull()
    expect(bootFramesDir!({ HW_REPLAY_FRAMES_DIR: '/tmp/frames' }, false)).toBe('/tmp/frames')
    expect(bootFramesDir!({}, false)).toBeNull()
    expect(bootFramesDir!({ HW_REPLAY_FRAMES_DIR: '' }, false)).toBeNull()
  })
  it('index.ts reads the setting only through bootFramesDir, with the real packaged flag', () => {
    expect(INDEX).toContain('bootFramesDir(process.env, app.isPackaged)')
    expect(INDEX.match(/HW_REPLAY_FRAMES_DIR/g)?.length ?? 0, 'no direct read of the setting').toBeLessThanOrEqual(1)
    expect(INDEX).not.toMatch(/process\.env\.HW_REPLAY_FRAMES_DIR/)
  })
})
