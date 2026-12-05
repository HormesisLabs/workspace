import { existsSync } from 'fs'
import { spawnSync } from 'child_process'
import { join, dirname, delimiter, win32 as pathWin32 } from 'path'
import { tmpdir } from 'os'
import { app } from 'electron'
import { getApiKey } from './api-auth'
import { getLoginPath } from './login-env'

/**
 * One source of truth for the workspace MCP server entry — the absolute
 * node command, the on-disk server.js path, and the HORMESIS_API_KEY env —
 * shared by every agent CLI we self-install into (Claude's ~/.claude.json,
 * Codex's ~/.codex/config.toml). Keeping the resolution here means a fix
 * for one CLI's "MCP not connected" covers all of them.
 */

/**
 * Resolve an absolute path to a Node-capable executable. Shared by BOTH the
 * MCP server entries and the Notification/Stop hook commands so a single fix
 * covers both.
 *
 * A bare `node` fails wherever node isn't on the *consumer's* PATH:
 *   - an agent CLI's MCP spawn inherits a near-default env, so a bare
 *     `command:"node"` silently fails to launch and every session reports
 *     "MCP not connected".
 *   - the hook shell of a standalone `claude.exe` install — which bundles its
 *     own Node internally but never exposes it on PATH — reports "node is not
 *     recognized", and the toast silently never fires (no error reaches the
 *     user; the failure is inside the CLI's hook shell).
 * We resolve an absolute path at install time, from the workspace's own full
 * login environment, so the consumer's thin PATH no longer matters.
 *
 * Order: dev execPath → well-known install dirs → `where/which node` + PATH
 * scan → claude's own bundled-node dir → bare `node` (last resort; the install
 * report surfaces a failure).
 */
export function resolveNodeCommand(): string {
  // 5. Last resort — a bare `node`. 411: no installer writes it any more (node-runtime.ts `noteNodeCommand`); a
  //    caller that gets it has no Node to run with and says so.
  return findNodeCommand() ?? 'node'
}

/** 411: steps 1 to 4 of the order above; null when this machine has no Node that Workspace can find. */
export function findNodeCommand(): string | null {
  // 1. Unpackaged dev: Electron itself was launched via Node, so execPath is node.
  if (!app.isPackaged && /(^|[\\/])node(\.exe)?$/i.test(process.execPath)) {
    return process.execPath
  }
  // 2. Well-known absolute install locations for the platform.
  for (const p of nodeCandidatePaths(process.platform, process.env)) {
    if (existsSync(p)) return p
  }
  // 3. Ask the OS (`where`/`which`) and scan every PATH entry ourselves —
  //    covers nvm, fnm, volta, asdf and any custom install.
  const onPath = probeNodeOnPath()
  if (onPath) return onPath
  // 4. The Node a standalone `claude` install bundles beside its own binary.
  return probeClaudeBundledNode()
}

/**
 * 411: the PATH to search. The app's own, then the user's LOGIN PATH (login-env.ts): an app opened from the Dock has
 * only /usr/bin:/bin, so a Node that lives in a version manager's folder (nvm, fnm, volta, asdf) was invisible here.
 * That did not matter while a bare `node` was written (the pane's shell found it); it does now that none is.
 */
function searchPath(): string {
  const own = process.env['PATH'] ?? process.env['Path'] ?? ''
  let login = ''
  try { login = getLoginPath() ?? '' } catch { /* no capture yet */ } // G1b A11: the saved PATH before this run's capture
  return [own, login].filter(Boolean).join(delimiter)
}

/** Well-known absolute node locations for a platform, most-likely first. Pure
 *  (platform + env in, no I/O) so it can be unit-tested — it closes the Windows
 *  gap that the old Unix-only list left open (which broke MCP too, not just
 *  hooks). The caller checks each for existence. */
export function nodeCandidatePaths(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): string[] {
  const out: string[] = []
  if (platform === 'win32') {
    // Join with the Windows separator explicitly (pathWin32) so the candidates
    // are correct even when resolving win32 paths from a non-Windows host — the
    // default `join` uses the RUNNING OS separator, which yields forward slashes
    // on macOS/Linux and mismatches real Windows paths.
    // The nodejs MSI installs here and adds it to PATH; we list it explicitly
    // so we find it even when the consumer's PATH is stripped.
    for (const key of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
      const dir = env[key]
      if (dir) out.push(pathWin32.join(dir, 'nodejs', 'node.exe'))
    }
    const localAppData = env['LOCALAPPDATA']
    if (localAppData) out.push(pathWin32.join(localAppData, 'Programs', 'nodejs', 'node.exe'))
  } else {
    // ~/.local/bin and version managers (nvm/fnm/…) are caught by the PATH
    // scan; these are the canonical system install spots.
    out.push('/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node')
  }
  return out
}

/** Run a `where`/`which`-style lookup and return the first result that exists. */
export function firstExistingFrom(cmd: string, args: string[], PATH?: string): string | null {
  try {
    const res = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 3000, ...(PATH ? { env: { ...process.env, PATH } } : {}) })
    if (res.status !== 0 || !res.stdout) return null
    for (const line of res.stdout.split(/\r?\n/)) {
      const p = line.trim()
      if (p && existsSync(p)) return p
    }
  } catch {
    /* `where`/`which` missing or errored — treat as not found. */
  }
  return null
}

/** `where node` / `which node`, then a manual scan of every PATH entry. */
function probeNodeOnPath(): string | null {
  const isWin = process.platform === 'win32'
  const pathVar = searchPath()
  const viaWhich = firstExistingFrom(isWin ? 'where' : 'which', ['node'], pathVar)
  if (viaWhich) return viaWhich
  const names = isWin ? ['node.exe', 'node'] : ['node']
  for (const dir of pathVar.split(isWin ? ';' : ':')) {
    if (!dir) continue
    for (const n of names) {
      const p = join(dir, n)
      if (existsSync(p)) return p
    }
  }
  return null
}

/** Best-effort: locate the Node a standalone `claude` install bundles. We ask
 *  `where`/`which claude` for its dir, then look for a sibling node (some builds
 *  ship it beside claude or under node/ or bin/). Returns null when claude
 *  embeds Node in a single executable — nothing separate to point at. */
function probeClaudeBundledNode(): string | null {
  const isWin = process.platform === 'win32'
  const claudePath = firstExistingFrom(isWin ? 'where' : 'which', ['claude'], searchPath())
  if (!claudePath) return null
  const dir = dirname(claudePath)
  const name = isWin ? 'node.exe' : 'node'
  for (const p of [join(dir, name), join(dir, 'node', name), join(dir, 'bin', name)]) {
    if (existsSync(p)) return p
  }
  return null
}

/** Resolve the on-disk MCP server entry. In packaged builds the server is
 *  bundled inside app.asar where plain Node can't read it, so we use
 *  electron-builder's `asarUnpack` to copy it out to
 *  `app.asar.unpacked/dist/mcp-server/server.js`. In dev the dist/ path
 *  on the repo works directly. Both produce a stable on-disk file. */
export function mcpServerArgsPath(): string {
  const appPath = app.getAppPath()
  if (!app.isPackaged) {
    // appPath is the repo root; dist/ is where electron-vite writes it.
    return join(appPath, 'dist/mcp-server/server.js')
  }
  // appPath is `…/Hormesis Workspace.app/Contents/Resources/app.asar`.
  // The asarUnpack glob copies the same tree to `app.asar.unpacked`.
  // join(), not `+ '/dist/...'`: on Windows appPath is
  // `…\resources\app.asar`, and concatenating a POSIX tail produced the
  // mixed-separator `…\app.asar.unpacked/dist/mcp-server/server.js`. That
  // string is handed to a spawned `node` AND written verbatim into
  // `.claude.json`, so it must be a path the platform spells the way it
  // spells every other one.
  return join(appPath.replace(/\.asar$/, '.asar.unpacked'), 'dist', 'mcp-server', 'server.js')
}

/**
 * 549 (#129): may an installed app take over a WORKING MCP entry at boot (the "only if missing" install keeps working
 * entries)? On Windows, and only one that runs a development checkout's server, `<checkout>/dist/mcp-server/server.js`,
 * which a dev run wrote: left there, every agent's tools follow whatever that checkout's dist/ holds (cleaned, rebuilt,
 * another branch) instead of the app that is running. Kept as they are:
 *   - everything off Windows (549 r2): on a Mac a packaged primary can run from a release tree under /private/tmp, and
 *     must not move the human's own entries onto a folder that goes away;
 *   - everything when this app itself runs from a temp folder (%TEMP%, %TMP%, the OS temp dir): the same reason;
 *   - any other server path: one the human pointed at on purpose (claude-config.mcp-route.test.ts, F4d);
 *   - another installed copy's server (inside an app.asar.unpacked): it works and is a release too;
 *   - everything in a dev run (`packaged` false), so `npm run dev` beside an installed app does not take its agents.
 * Paths compare the way Windows does: separators either way, any case.
 */
export function reclaimsDevServerEntry(
  existingServer: string,
  ownServer: string,
  opts: { packaged: boolean; platform: NodeJS.Platform; tempDirs?: Array<string | undefined> },
): boolean {
  if (!opts.packaged || opts.platform !== 'win32') return false
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const existing = norm(existingServer)
  const own = norm(ownServer)
  if (existing === own) return false
  const temps = (opts.tempDirs ?? [tmpdir(), process.env.TEMP, process.env.TMP]).filter((t): t is string => !!t).map(norm)
  if (temps.some((t) => own.startsWith(`${t}/`))) return false
  if (/\/app\.asar\.unpacked\//.test(existing)) return false
  return /\/dist\/mcp-server\/server\.js$/.test(existing)
}

/** The {command, args, env} triple every agent CLI's MCP registry needs.
 *  Consumers add their own registry-specific fields on top (Claude requires
 *  `type: "stdio"`; Codex's TOML entry takes these three as-is). */
export function mcpServerCommand(): {
  command: string
  args: string[]
  env: Record<string, string>
} {
  return {
    command: resolveNodeCommand(),
    args: [mcpServerArgsPath()],
    // The MCP server uses this to authenticate write calls to /api/*.
    // Passing via env is preferred over disk read (no race with key
    // rotation, no risk of stale value if userData ever moves).
    env: { HORMESIS_API_KEY: getApiKey() },
  }
}
