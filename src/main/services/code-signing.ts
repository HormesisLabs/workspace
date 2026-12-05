/**
 * What the running app is signed as (founder-signing lane, docs/RELEASE-CHECKLIST.md).
 *
 * macOS TCC keys Screen Recording / Accessibility / Files grants to the code
 * identity. An ad-hoc build has none that survives a rebuild (its designated
 * requirement is a per-build cdhash), so every install re-asks; a Developer ID
 * signature keeps them. Health reports the ad-hoc case as one amber line so the
 * re-ask is never a surprise. Read once per process from `codesign` itself —
 * the binary is the truth, not what the build claimed.
 */
import { execFile } from 'child_process'
import { app } from 'electron'

export interface CodeSigningState {
  /** Developer ID (or other real) signature with a Team ID. */
  signed: boolean
  adhoc: boolean
  identifier: string | null
  teamId: string | null
  authority: string | null
  hardenedRuntime: boolean
  checkedAt: number
  /** codesign could not be read; the state is unknown, not "unsigned". */
  error?: string
}

/** Parse `codesign -dv --verbose=2` output (it arrives on stderr). Twin of scripts/founder-signing.mjs. */
export function parseCodesignInfo(text: string, now = Date.now()): CodeSigningState {
  const get = (key: string) => text.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim() ?? null
  const teamRaw = get('TeamIdentifier')
  const teamId = teamRaw && teamRaw !== 'not set' ? teamRaw : null
  const adhoc = /^Signature=adhoc$/m.test(text)
  const flags = text.match(/\bflags=0x[0-9a-f]+\(([^)]*)\)/i)?.[1] ?? ''
  return {
    signed: !adhoc && teamId !== null,
    adhoc,
    identifier: get('Identifier'),
    teamId,
    authority: text.match(/^Authority=(.*)$/m)?.[1]?.trim() ?? null,
    hardenedRuntime: /\bruntime\b/.test(flags),
    checkedAt: now,
  }
}

/** The .app bundle that owns this process, from the executable path. */
export function bundlePathOf(exePath: string): string | null {
  const i = exePath.indexOf('.app/Contents/MacOS/')
  return i === -1 ? null : exePath.slice(0, i + 4)
}

let cached: Promise<CodeSigningState | null> | null = null

/**
 * The packaged macOS app's signing state, read once; null where it does not
 * apply (dev runs, other platforms) so Health has nothing to say there.
 */
export function codeSigningState(): Promise<CodeSigningState | null> {
  if (cached) return cached
  cached = (async () => {
    if (process.platform !== 'darwin' || !app.isPackaged) return null
    const bundle = bundlePathOf(app.getPath('exe'))
    if (!bundle) return null
    return new Promise<CodeSigningState>((resolve) => {
      execFile('codesign', ['-dv', '--verbose=2', bundle], { timeout: 5_000 }, (err, stdout, stderr) => {
        const text = `${stdout ?? ''}${stderr ?? ''}`
        if (err && !/^Identifier=/m.test(text)) {
          resolve({ signed: false, adhoc: false, identifier: null, teamId: null, authority: null, hardenedRuntime: false, checkedAt: Date.now(), error: err.message })
          return
        }
        resolve(parseCodesignInfo(text))
      })
    })
  })()
  return cached
}

/** Test seam. */
export function resetCodeSigningCache(): void { cached = null }
