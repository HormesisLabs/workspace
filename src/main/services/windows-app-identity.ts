import { execFile } from 'child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { nativeImage } from 'electron'

/**
 * Windows toast identity — why our notifications said "Electron".
 *
 * Windows attributes every toast to an AppUserModelID (AUMID) and takes the
 * name + logo it prints in the toast header from how that AUMID is registered
 * with the shell — NOT from the running executable or from anything in the
 * Notification itself. Electron's default AUMID is `electron.app.Electron`,
 * which is exactly what the header was showing, atom icon included.
 *
 * Fixing it takes two halves; either one alone does nothing:
 *
 *   1. `app.setAppUserModelId(APP_USER_MODEL_ID)` — claim our own AUMID.
 *      Must happen before the first Notification is shown, so it lives at the
 *      top of main/index.ts rather than in here.
 *
 *   2. Tell the shell what that AUMID *is*. A packaged install learns it from
 *      the Start Menu shortcut — electron-builder's NSIS script stamps the
 *      shortcut with `WinShell::SetLnkAUMI "${APP_ID}"`. Running unpackaged
 *      (i.e. `npm run dev`) there is no shortcut at all, so the AUMID resolves
 *      to nothing and Windows falls back to the exe. The documented escape
 *      hatch for desktop apps is to register the AUMID directly under
 *      HKCU\Software\Classes\AppUserModelId\<id> with `DisplayName` and
 *      `IconUri` — the same two values Spotify ships. We write them on every
 *      Windows launch, packaged or not, so the branding never depends on a
 *      Start Menu shortcut the user may have moved or deleted.
 *
 * APP_USER_MODEL_ID MUST stay in sync with `appId` in electron-builder.yml. If
 * they drift, an installed build takes its name from the shortcut under one
 * identity and its icon from the registry under another, and Windows shows
 * neither reliably.
 */

/** Must equal `appId` in electron-builder.yml. */
export const APP_USER_MODEL_ID = 'com.hormesislabs.workspace'
export const TOAST_DISPLAY_NAME = 'Hormesis Workspace'

const REGISTRY_KEY = `HKCU\\Software\\Classes\\AppUserModelId\\${APP_USER_MODEL_ID}`

/** Windows draws the toast logo at 48x48 (16x16 in the Action Center list).
 *  Our source art is 1024x1024 — well past what the shell will happily scale,
 *  so we bake a small copy rather than pointing IconUri at the original. */
const TOAST_ICON_PX = 256

export interface ToastIdentityOptions {
  /** App root. resources/icon.png lives under it — inside app.asar when packaged. */
  appPath: string
  /** Writable dir for the generated icon. IconUri cannot point inside app.asar,
   *  so the icon has to be materialised on the real filesystem. */
  userDataPath: string
  /** Injectable for tests. */
  platform?: NodeJS.Platform
}

export type ToastIdentityResult =
  /** Nothing to do: not Windows, or the bundled source icon is missing. */
  | { status: 'skipped'; reason: 'not-windows' | 'no-source-icon' }
  /** Registry already held the values we want — no write performed. */
  | { status: 'unchanged'; iconPath: string }
  | { status: 'registered'; iconPath: string }

export function toastIconPath(userDataPath: string): string {
  return join(userDataPath, 'branding', 'toast-icon.png')
}

/** Parse `reg query <key>` output into a name → value map. Lines look like:
 *      DisplayName    REG_SZ    Hormesis Workspace
 *  Values can contain spaces, so only the first two columns are delimited. */
export function parseRegQuery(stdout: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+REG_[A-Z_]+\s+(.*)$/.exec(line)
    if (m) out[m[1]] = m[2].trim()
  }
  return out
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true }, (err, stdout) => {
      if (err) reject(err)
      else resolve(stdout)
    })
  })
}

/** Write the 256px toast logo next to our other user data, returning its path.
 *  Byte-compared before writing so a boot that changes nothing touches nothing. */
function writeToastIcon(opts: ToastIdentityOptions): string | null {
  const source = join(opts.appPath, 'resources', 'icon.png')
  if (!existsSync(source)) return null

  const target = toastIconPath(opts.userDataPath)
  const img = nativeImage.createFromPath(source)
  if (img.isEmpty()) return null
  const bytes = img.resize({ width: TOAST_ICON_PX, height: TOAST_ICON_PX, quality: 'best' }).toPNG()

  if (existsSync(target)) {
    try {
      if (readFileSync(target).equals(bytes)) return target
    } catch {
      // Unreadable — fall through and rewrite rather than trust it.
    }
  }
  mkdirSync(join(opts.userDataPath, 'branding'), { recursive: true })
  writeFileSync(target, bytes)
  return target
}

/**
 * Register this app's AUMID with the Windows shell so toasts carry our name
 * and logo. Idempotent: reads the existing values first and only writes when
 * they differ. Safe to call on every boot, and a no-op off Windows.
 */
export async function ensureWindowsToastIdentity(
  opts: ToastIdentityOptions,
): Promise<ToastIdentityResult> {
  if ((opts.platform ?? process.platform) !== 'win32') {
    return { status: 'skipped', reason: 'not-windows' }
  }

  const iconPath = writeToastIcon(opts)
  if (!iconPath) return { status: 'skipped', reason: 'no-source-icon' }

  let current: Record<string, string> = {}
  try {
    current = parseRegQuery(await run('reg', ['query', REGISTRY_KEY]))
  } catch {
    // Key doesn't exist yet (first run) — `reg query` exits non-zero. Fall
    // through to the write with an empty map.
  }
  if (current.DisplayName === TOAST_DISPLAY_NAME && current.IconUri === iconPath) {
    return { status: 'unchanged', iconPath }
  }

  await run('reg', ['add', REGISTRY_KEY, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', TOAST_DISPLAY_NAME, '/f'])
  await run('reg', ['add', REGISTRY_KEY, '/v', 'IconUri', '/t', 'REG_SZ', '/d', iconPath, '/f'])
  return { status: 'registered', iconPath }
}
