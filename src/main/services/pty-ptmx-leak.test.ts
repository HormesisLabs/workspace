import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import { resolve, join } from 'path'

declare const require: NodeRequire

/**
 * D27's real cause, measured on a REAL pty: node-pty 1.1.0 leaked one
 * /dev/ptmx fd per spawn, so archiving a pane freed only half of what it held
 * and every wake leaked another. With scripts/patch-node-pty.mjs applied, an
 * archive → wake → archive cycle must leave this process's ptmx fd count
 * exactly where it started.
 *
 * The real-pty half runs against HW_NODE_PTY_DIR (a patched build) or the
 * installed node-pty, and is SKIPPED — loudly — when that node-pty is not
 * patched: asserting the leak away on an unpatched binary would only fail.
 */

const { PTY_DIR } = vi.hoisted(() => ({
  PTY_DIR: require('path').resolve(process.env.HW_NODE_PTY_DIR ?? 'node_modules/node-pty') as string,
}))
const ptySource = join(PTY_DIR, 'src', 'unix', 'pty.cc')
const patched = existsSync(ptySource) && readFileSync(ptySource, 'utf8').includes('HW-PTMX-LEAK-FIX')
const realPtyPlatform = process.platform === 'darwin' || process.platform === 'linux'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { getPath: () => '/tmp' } }))
// The real addon, loaded with node's own require (a native CJS package).
vi.mock('node-pty', () => require(PTY_DIR))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback: () => {}, readScrollback: () => Promise.resolve('') }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./login-env', () => ({ getCachedLoginEnv: () => null }))

describe('patch-node-pty source transform', () => {
  const load = async () => (await import(/* @vite-ignore */ resolve('scripts/patch-node-pty.mjs'))) as {
    patchPtySource: (src: string) => string | null
    shouldPatchNodePty: (platform?: NodeJS.Platform) => boolean
    PATCH_MARKER: string
  }
  const unpatched = `#if defined(__APPLE__)
static void
pty_posix_spawn(char** argv) {
  int low_fds[3];
  size_t count = 0;
  *master = posix_openpt(O_RDWR);
  if (*master == -1) {
    return;
  }
done:
  for (; count > 0; count--) {
    close(low_fds[count]);
  }
}
#endif`

  it('closes low_fds[0] and the fds leaked by the early return, once', async () => {
    const { patchPtySource, PATCH_MARKER } = await load()
    const out = patchPtySource(unpatched)!
    expect(out).toContain(PATCH_MARKER)
    expect(out).toContain('for (size_t i = 0; i <= count && i < 3; i++)')
    expect(out).not.toContain('for (; count > 0; count--)')
    expect(out.match(/close_low_fds\(low_fds, count\);/g)).toHaveLength(2)
    expect(patchPtySource(out)).toBeNull() // idempotent
  })

  it('refuses a source it does not recognise instead of silently shipping the leak', async () => {
    const { patchPtySource } = await load()
    expect(() => patchPtySource('int main() {}')).toThrow(/node-pty source changed/)
  })

  /**
   * This script is the repo's `postinstall`, so whatever it does on a platform
   * it does to `npm install` on that platform. It ends in
   * `npx node-gyp rebuild`, and electron-builder.yml records that rebuilding
   * node-pty from source FAILS on Windows — which made `npm install` itself
   * fail there, i.e. the repo could not be set up at all. The leak it fixes
   * lives inside `#if defined(__APPLE__)` and node-pty ships win32 prebuilds,
   * so skipping Windows costs nothing.
   *
   * Linux is deliberately NOT skipped: node-pty ships no linux prebuild, so a
   * linux install still has to build. Anyone tempted to widen the skip to
   * "not darwin" fails here.
   */
  it('runs everywhere except Windows — and Linux still builds, because it has no prebuild', async () => {
    const { shouldPatchNodePty } = await load()
    expect(shouldPatchNodePty('darwin')).toBe(true)
    expect(shouldPatchNodePty('linux')).toBe(true)
    expect(shouldPatchNodePty('win32')).toBe(false)
  })

  it('ships a win32 prebuild, which is what makes the Windows skip safe', () => {
    expect(existsSync(join(PTY_DIR, 'prebuilds', `win32-${process.arch === 'arm64' ? 'arm64' : 'x64'}`))).toBe(true)
  })
})

describe.skipIf(!realPtyPlatform || !patched)(`real pty: archive → wake leaves the ptmx fd count unchanged (${PTY_DIR})`, () => {
  let ptyManager: typeof import('./pty-manager').ptyManager
  let countPtmxFds: typeof import('./pty-budget').countPtmxFds

  beforeAll(async () => {
    ;({ ptyManager } = await import('./pty-manager'))
    ;({ countPtmxFds } = await import('./pty-budget'))
  })
  afterAll(() => {
    for (const s of ptyManager.listSessions()) ptyManager.kill(s.id)
  })

  const settle = () => new Promise((r) => setTimeout(r, 300))
  const spawnAgentHost = () =>
    // An agent pane as restore/unarchive spawns it: a shell holding a deferred
    // resume that never fires here (no claude is started).
    ptyManager.create({ cwd: '/', kind: 'claude', shell: '/bin/sh', autoCommand: 'claude --resume 33333333-3333-4333-8333-333333333333', deferAutoCommand: true })

  it('each live pane holds exactly one ptmx; release gives it back; repeated wakes do not ratchet', async () => {
    const base = countPtmxFds()
    expect(base).not.toBeNull()
    let id = spawnAgentHost()
    await settle()
    expect(countPtmxFds()).toBe(base! + 1)
    expect(ptyManager.getPtyUsage().used).toBeGreaterThanOrEqual(base! + 1)
    for (let cycle = 0; cycle < 3; cycle++) {
      ptyManager.release(id) // archive
      await settle()
      expect(countPtmxFds()).toBe(base)
      id = spawnAgentHost() // wake
      await settle()
      expect(countPtmxFds()).toBe(base! + 1)
    }
    ptyManager.release(id)
    await settle()
    expect(countPtmxFds()).toBe(base)
  }, 20_000)
})
