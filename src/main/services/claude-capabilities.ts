/**
 * 421 r3: what the INSTALLED Claude Code is known to accept in the user's settings.
 *
 * `~/.claude/settings.json` is the user's file and every Claude session reads it. A hook event an older Claude Code
 * does not know may be ignored, or may make it reject the file (and with it the user's other hooks): which, for which
 * version, is not something this build can prove. So an event is merged only for a version it was SEEN to load in:
 * unknown version, or older, and the event is not written. Nothing is lost by that: the Stop hook reads the same
 * refusals in the transcript (hook-toast-script.ts), on every version.
 */
import { execFile } from 'child_process'
import { getLogger } from './logger'

/** The oldest Claude Code on which `hooks.PermissionDenied` was seen to load and the session to run (13 Oct). */
export const PERMISSION_DENIED_MIN = '2.1.296'

/** "2.1.296 (Claude Code)" → [2, 1, 296]; null for anything that is not a plain x.y.z version. */
export function parseClaudeVersion(text: unknown): [number, number, number] | null {
  const m = typeof text === 'string' ? /^\s*v?(\d{1,4})\.(\d{1,4})\.(\d{1,6})(?![\d.])/.exec(text) : null
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** true / false for a known version; null when the version is unknown (nothing is then added or removed). */
export function supportsPermissionDenied(version: string | null | undefined): boolean | null {
  const have = parseClaudeVersion(version)
  if (!have) return null
  const need = parseClaudeVersion(PERMISSION_DENIED_MIN)!
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i] > need[i]
  return true
}

let probe: () => Promise<string | null> = runClaudeVersion

/** `claude --version` of the CLI panes will run, or null (not found, slow, or it printed something else). */
export async function installedClaudeVersion(): Promise<string | null> {
  try { return await probe() } catch { return null }
}

async function runClaudeVersion(): Promise<string | null> {
  // A test never runs the user's real CLI: the version is unknown there unless the test sets it.
  if (process.env.VITEST) return null
  const { getAvailability } = await import('./agent-adapters')
  const binary = (await getAvailability()).find((a) => a.name === 'claude')?.binaryPath
  if (!binary) return null
  return new Promise((resolve) => {
    execFile(binary, ['--version'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      const text = err ? null : String(stdout).trim().split(/\r?\n/)[0]
      if (!parseClaudeVersion(text)) getLogger('claude-config').info('claude --version gave no version: the PermissionDenied hook is left as it is')
      resolve(parseClaudeVersion(text) ? text : null)
    })
  })
}

/** Test seam. */
export function _setClaudeVersionProbeForTests(next: (() => Promise<string | null>) | null): void {
  probe = next ?? runClaudeVersion
}
