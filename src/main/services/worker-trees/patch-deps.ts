import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { FEATURES } from '../../../shared/feature-flags'

/**
 * 506: node-pty 1.1.0 leaks a /dev/ptmx per spawn on macOS, and Hormesis Workspace's `scripts/patch-node-pty.mjs`
 * (its `postinstall`) patches the source and rebuilds the addon. A clone of `node_modules` is only as patched as what
 * it was cloned from: the main checkout's was installed before the patch existed, so every worker tree leaked
 * (`workspace-health/terminals.pty.test.ts`: 6 ptmx where 3 are modelled). The tree's own script runs on the private
 * clone with `--ensure` before the clone is placed (worker tree) or published (lane-copy store): a clone whose stamp
 * proves a patched build costs two hashes; any other is patched and rebuilt once (~5-12 s measured, 26 Oct).
 * Only for the Hormesis Workspace repository; other projects keep their own setup.
 */

/** The tree's patch script, when the tree is the Hormesis Workspace repository; else null. */
export function ptyPatchScript(tree: string): string | null {
  // G1 A3: the script is the checkout's own code, run in the app's environment. A public build never runs a
  // project-supplied script while it copies dependencies (a contributor runs `npm run patch:pty` themselves).
  if (!FEATURES.founderTools) return null
  if (process.platform === 'win32') return null // the script skips Windows itself (prebuilds, no leak); spawn nothing
  try {
    if (JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8')).name !== 'hormesis-workspace') return null
  } catch { return null }
  const script = join(tree, 'scripts', 'patch-node-pty.mjs')
  return existsSync(script) ? script : null
}

/** A lane-copy store key: the lockfile's, plus the patch it was built with. A shared store is never rebuilt in place
 *  under running lanes, and one made before 506 (cloned from an unpatched repo) is never reused as patched. */
export function patchedStoreSha(tree: string, lockSha: string | null): string | null {
  const script = ptyPatchScript(tree)
  if (!script || !lockSha) return lockSha
  return createHash('sha256').update(lockSha).update(readFileSync(script)).update(process.platform).update(process.arch).digest('hex')
}

/** The app's own PATH lacks Homebrew's when it is opened from the Dock: the rebuild's `npx` and compiler need the
 *  user's login environment (login-env.ts), as a pane's shell gets it. */
async function patchEnv(): Promise<NodeJS.ProcessEnv> {
  let login: Record<string, string> | null = null
  try { login = (await import('../login-env')).getCachedLoginEnv() } catch { /* no capture yet: the app's own */ }
  return { ...process.env, ...(login ?? {}), ELECTRON_RUN_AS_NODE: '1' }
}

export type PatchDepsFn = (tree: string, nodeModules: string) => Promise<void>

/** Patch `<nodeModules>/node-pty` with the tree's own script. Throws, with the script's last words, when it fails. */
export const patchClonedDeps: PatchDepsFn = async (tree, nodeModules) => {
  const script = ptyPatchScript(tree)
  if (!script) return
  const env = await patchEnv()
  await new Promise<void>((resolve, reject) => {
    execFile(process.execPath, [script, '--dir', join(nodeModules, 'node-pty'), '--ensure'], { cwd: tree, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
      (error, _stdout, stderr) => (error ? reject(new Error(`the node-pty patch failed: ${String(stderr || error.message).trim().slice(-300)}`)) : resolve()))
  })
}
