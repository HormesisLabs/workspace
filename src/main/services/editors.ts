/**
 * Editor discovery + launch for the Preview pane's "Open in editor" picker.
 *
 * We detect which GUI editors are actually installed (VS Code family, Sublime,
 * Zed, Notepad++, and the JetBrains IDEs) by probing the well-known install
 * locations plus PATH, then launch the chosen one with the right "goto
 * file:line" invocation. Everything is spawned via an argv array (never a
 * shell string), so an attacker-influenceable file path can't inject — the
 * path is always a single argv element.
 *
 * Detection is cached after the first probe; pass `force` to re-scan (the
 * EDITORS_LIST IPC does, so freshly-installed editors show up without a
 * restart of the renderer).
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { spawn } from 'child_process'

export interface DetectedEditor {
  id: string
  name: string
}

export interface EditorDef {
  id: string
  name: string
  /** Executable basenames to look for on PATH (Windows appends `.exe`). */
  pathBins: string[]
  /** Windows candidate paths — may contain `%ENV%` vars and `*` glob segments. */
  winCandidates?: string[]
  /** macOS candidate absolute paths. */
  macCandidates?: string[]
  /** Linux candidate paths: absolute, or `~/`-relative (expanded from the home
   *  dir). A `*` segment is a glob, as in the Windows candidates. */
  linuxCandidates?: string[]
  /** Build the argv (after the exe) to open `file` at `line`/`col`. */
  buildArgs: (file: string, line?: number, col?: number) => string[]
  /** Optional `scheme://file` deep link, tried if the exe isn't found. */
  deepLinkScheme?: string
}

const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'

// ---- goto-arg builders, by editor family --------------------------------

/** VS Code / Cursor / VSCodium: `-g file:line:col`. */
function vscodeArgs(file: string, line?: number, col?: number): string[] {
  if (!line) return [file]
  return ['-g', `${file}:${line}${col ? `:${col}` : ''}`]
}
/** Sublime / Zed: the `file:line:col` suffix is passed as a single argument. */
function suffixArgs(file: string, line?: number, col?: number): string[] {
  return [line ? `${file}:${line}${col ? `:${col}` : ''}` : file]
}
/** JetBrains IDEs: `--line N [--column M] file`. */
function jetbrainsArgs(file: string, line?: number, col?: number): string[] {
  if (!line) return [file]
  const args = ['--line', String(line)]
  if (col) args.push('--column', String(col))
  args.push(file)
  return args
}
/** Notepad++: `-nLINE file`. */
function notepadppArgs(file: string, line?: number): string[] {
  return line ? [`-n${line}`, file] : [file]
}

// ---- JetBrains registry helper ------------------------------------------

/** A JetBrains IDE installs the same launcher exe regardless of how it got
 *  there (Toolbox new/old layout, or the standalone installer), so we glob the
 *  handful of base dirs for `<exe>` once per IDE. */
function jetbrains(
  id: string,
  name: string,
  exe: string,
  pathBin: string,
  linuxDir: string = pathBin,
): EditorDef {
  const bases = [
    '%LOCALAPPDATA%\\Programs\\*\\bin',
    '%LOCALAPPDATA%\\JetBrains\\Toolbox\\apps\\*\\ch-*\\*\\bin',
    '%LOCALAPPDATA%\\JetBrains\\Toolbox\\apps\\*\\bin',
    '%PROGRAMFILES%\\JetBrains\\*\\bin',
    '%PROGRAMFILES(X86)%\\JetBrains\\*\\bin',
  ]
  return {
    id,
    name,
    pathBins: [pathBin],
    winCandidates: bases.map((b) => `${b}\\${exe}`),
    linuxCandidates: [
      `/usr/local/bin/${pathBin}`,
      `~/.local/share/JetBrains/Toolbox/scripts/${pathBin}`,
      `/opt/${linuxDir}*/bin/${pathBin}.sh`,
    ],
    buildArgs: jetbrainsArgs,
  }
}

// ---- the registry -------------------------------------------------------

export const REGISTRY: EditorDef[] = [
  {
    id: 'vscode',
    name: 'VS Code',
    pathBins: ['code'],
    winCandidates: [
      '%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe',
      '%PROGRAMFILES%\\Microsoft VS Code\\Code.exe',
    ],
    linuxCandidates: [
      '/usr/bin/code',
      '/usr/local/bin/code',
      '/snap/bin/code',
      '/opt/VSCode*/bin/code',
      '/var/lib/flatpak/exports/bin/com.visualstudio.code',
      '~/.local/share/flatpak/exports/bin/com.visualstudio.code',
    ],
    buildArgs: vscodeArgs,
    deepLinkScheme: 'vscode',
  },
  {
    id: 'vscode-insiders',
    name: 'VS Code Insiders',
    pathBins: ['code-insiders'],
    winCandidates: [
      '%LOCALAPPDATA%\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe',
      '%PROGRAMFILES%\\Microsoft VS Code Insiders\\Code - Insiders.exe',
    ],
    linuxCandidates: [
      '/usr/bin/code-insiders',
      '/usr/local/bin/code-insiders',
      '/snap/bin/code-insiders',
      '/opt/VSCode-Insiders*/bin/code-insiders',
    ],
    buildArgs: vscodeArgs,
    deepLinkScheme: 'vscode-insiders',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    pathBins: ['cursor'],
    winCandidates: ['%LOCALAPPDATA%\\Programs\\cursor\\Cursor.exe'],
    linuxCandidates: ['/usr/bin/cursor', '/usr/local/bin/cursor', '/opt/cursor*/cursor'],
    buildArgs: vscodeArgs,
    deepLinkScheme: 'cursor',
  },
  {
    id: 'vscodium',
    name: 'VSCodium',
    pathBins: ['codium'],
    winCandidates: [
      '%LOCALAPPDATA%\\Programs\\VSCodium\\VSCodium.exe',
      '%PROGRAMFILES%\\VSCodium\\VSCodium.exe',
    ],
    linuxCandidates: [
      '/usr/bin/codium',
      '/usr/local/bin/codium',
      '/snap/bin/codium',
      '/opt/VSCodium*/bin/codium',
      '/var/lib/flatpak/exports/bin/com.vscodium.codium',
      '~/.local/share/flatpak/exports/bin/com.vscodium.codium',
    ],
    buildArgs: vscodeArgs,
  },
  {
    id: 'sublime',
    name: 'Sublime Text',
    pathBins: ['subl', 'sublime_text'],
    winCandidates: [
      '%PROGRAMFILES%\\Sublime Text\\sublime_text.exe',
      '%PROGRAMFILES%\\Sublime Text 3\\sublime_text.exe',
    ],
    linuxCandidates: [
      '/usr/bin/subl',
      '/usr/local/bin/subl',
      '/snap/bin/sublime-text',
      '/opt/sublime_text/sublime_text',
      '/var/lib/flatpak/exports/bin/com.sublimetext.three',
      '~/.local/share/flatpak/exports/bin/com.sublimetext.three',
    ],
    buildArgs: suffixArgs,
  },
  {
    id: 'zed',
    name: 'Zed',
    pathBins: ['zed'],
    winCandidates: ['%LOCALAPPDATA%\\Programs\\Zed\\Zed.exe'],
    linuxCandidates: ['/usr/bin/zed', '/usr/local/bin/zed', '/opt/zed*/bin/zed'],
    buildArgs: suffixArgs,
  },
  {
    id: 'notepadpp',
    name: 'Notepad++',
    pathBins: [],
    winCandidates: [
      '%PROGRAMFILES%\\Notepad++\\notepad++.exe',
      '%PROGRAMFILES(X86)%\\Notepad++\\notepad++.exe',
    ],
    buildArgs: notepadppArgs,
  },
  jetbrains('pycharm', 'PyCharm', 'pycharm64.exe', 'pycharm'),
  jetbrains('clion', 'CLion', 'clion64.exe', 'clion'),
  jetbrains('intellij', 'IntelliJ IDEA', 'idea64.exe', 'idea'),
  jetbrains('webstorm', 'WebStorm', 'webstorm64.exe', 'webstorm'),
  jetbrains('goland', 'GoLand', 'goland64.exe', 'goland'),
  jetbrains('rider', 'Rider', 'rider64.exe', 'rider'),
  jetbrains('phpstorm', 'PhpStorm', 'phpstorm64.exe', 'phpstorm'),
  jetbrains('rubymine', 'RubyMine', 'rubymine64.exe', 'rubymine'),
  jetbrains('datagrip', 'DataGrip', 'datagrip64.exe', 'datagrip'),
  jetbrains('rustrover', 'RustRover', 'rustrover64.exe', 'rustrover'),
  jetbrains('android-studio', 'Android Studio', 'studio64.exe', 'studio', 'android-studio'),
]

// ---- filesystem probing -------------------------------------------------

/** Everything resolution reads from the host: platform, home, env, and the
 *  filesystem. Injected so tests can run on any CI host with a fake layout. */
export interface ProbeEnv {
  platform: NodeJS.Platform
  home: string
  env: NodeJS.ProcessEnv
  isFile: (p: string) => boolean
  listDir: (dir: string) => string[]
}

/** The real host probe, used when no fake is injected. */
export function defaultProbeEnv(): ProbeEnv {
  return {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
    isFile: (p) => {
      try {
        return fs.statSync(p).isFile()
      } catch {
        return false
      }
    },
    listDir: (dir) => {
      try {
        return fs.readdirSync(dir)
      } catch {
        return []
      }
    },
  }
}

/** Expand a leading `~/` from the probe's home directory (never the real one in tests). */
function expandHome(template: string, home: string): string {
  return template.startsWith('~/') ? home + template.slice(1) : template
}

/** Expand `%VAR%` references using the probe's environment. Unknown vars
 *  expand to empty, which makes the resulting path fail the existence check. */
function expandEnv(template: string, probe: ProbeEnv): string {
  return template.replace(/%([^%]+)%/g, (_m, name) => probe.env[name] ?? '')
}

/** Expand a path that may contain `*` glob segments into the set of existing
 *  matches. A segment without `*` is just appended; a `*` segment lists the
 *  parent directory and keeps entries matching the (case-insensitive) pattern. */
function expandGlob(pattern: string, probe: ProbeEnv): string[] {
  const segs = pattern.split(/[\\/]+/).filter((s) => s.length > 0)
  if (segs.length === 0) return []
  // First segment is the drive (`C:`) on Windows or `` (absolute root) on posix.
  let roots: string[] = [/^[A-Za-z]:$/.test(segs[0]) ? `${segs[0]}\\` : path.sep + segs[0]]
  for (let k = 1; k < segs.length; k++) {
    const seg = segs[k]
    const next: string[] = []
    if (seg.includes('*')) {
      const re = new RegExp(
        '^' + seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$',
        'i',
      )
      for (const r of roots) {
        for (const e of probe.listDir(r)) if (re.test(e)) next.push(path.join(r, e))
      }
    } else {
      for (const r of roots) next.push(path.join(r, seg))
    }
    roots = next
  }
  return roots.filter((p) => probe.isFile(p))
}

/** Find an editor binary on PATH, accepting only real executables (`.exe` on
 *  Windows — never a `.cmd`/`.bat` shim, which can't be spawned without a
 *  shell and would reintroduce an injection surface). */
function findOnPath(bins: string[], probe: ProbeEnv): string | null {
  if (bins.length === 0) return null
  const exts = probe.platform === 'win32' ? ['.exe'] : ['']
  const dirs = (probe.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const b of bins) {
    for (const d of dirs) {
      for (const ext of exts) {
        const p = path.join(d, b + ext)
        if (probe.isFile(p)) return p
      }
    }
  }
  return null
}

/** Resolve the launch executable for an editor def, or null if not installed. */
export function resolveExe(def: EditorDef, probe: ProbeEnv = defaultProbeEnv()): string | null {
  const candidates =
    probe.platform === 'win32'
      ? def.winCandidates
      : probe.platform === 'darwin'
        ? def.macCandidates
        : probe.platform === 'linux'
          ? def.linuxCandidates
          : undefined
  for (const c of candidates ?? []) {
    const expanded =
      probe.platform === 'linux' ? expandHome(c, probe.home) : expandEnv(c, probe)
    const matches = expandGlob(expanded, probe)
    if (matches.length > 0) return matches[0]
  }
  return findOnPath(def.pathBins, probe)
}

// ---- public API ---------------------------------------------------------

interface Cache {
  editors: DetectedEditor[]
  map: Map<string, { exe: string; def: EditorDef }>
}
let cache: Cache | null = null

/** Detect installed editors (cached). Pass `force` to re-scan the disk. */
export function detectEditors(force = false): Cache {
  if (cache && !force) return cache
  const map = new Map<string, { exe: string; def: EditorDef }>()
  const editors: DetectedEditor[] = []
  for (const def of REGISTRY) {
    const exe = resolveExe(def)
    if (exe) {
      editors.push({ id: def.id, name: def.name })
      map.set(def.id, { exe, def })
    }
  }
  cache = { editors, map }
  return cache
}

/** Spawn a fully-detached GUI process so it outlives this app. */
function launch(exe: string, args: string[]): void {
  const child = spawn(exe, args, { detached: true, stdio: 'ignore' })
  // Swallow async spawn errors (e.g. the exe vanished between detect & launch)
  // so they don't crash the main process; the caller's fallback chain handles
  // the failure path separately when it can detect it synchronously.
  child.on('error', () => undefined)
  child.unref()
}

/** Last-resort plain-text viewer when no real editor is found. */
function launchFallback(file: string): { ok: boolean; used: string } {
  if (isWin) {
    launch('notepad.exe', [file])
    return { ok: true, used: 'notepad' }
  }
  if (isMac) {
    launch('open', ['-t', file])
    return { ok: true, used: 'open' }
  }
  launch('xdg-open', [file])
  return { ok: true, used: 'xdg-open' }
}

export interface OpenInEditorParams {
  path: string
  line?: number
  col?: number
  /** Specific detected editor to use; omitted → first detected, then fallback. */
  editorId?: string
}

/** Open a file in the requested editor (or the best available), at line/col.
 *  Resolution order: chosen editor exe → chosen editor deep link → first
 *  detected editor → generic vscode/cursor deep link → Notepad/open/xdg-open. */
export async function openInEditor(
  params: OpenInEditorParams,
): Promise<{ ok: boolean; used?: string; error?: string }> {
  const { path: file, line, col, editorId } = params
  let { editors, map } = detectEditors()

  // A specific editor was requested but isn't in the cache → re-scan once
  // (it may have just been installed) before giving up on it.
  if (editorId && !map.has(editorId)) {
    ;({ editors, map } = detectEditors(true))
  }

  // 1) Exact editor by exe.
  const targetId = editorId ?? editors[0]?.id
  if (targetId) {
    const target = map.get(targetId)
    if (target) {
      try {
        launch(target.exe, target.def.buildArgs(file, line, col))
        return { ok: true, used: target.def.id }
      } catch {
        // fall through to deep links / fallback
      }
    }
  }

  // 2) Deep link for the requested (or any vscode-ish) editor.
  const { shell } = await import('electron')
  const abs = file.replace(/\\/g, '/')
  const gotoSuffix = line ? `:${line}${col ? `:${col}` : ''}` : ''
  const schemes: string[] = []
  const requestedDef = editorId ? REGISTRY.find((d) => d.id === editorId) : undefined
  if (requestedDef?.deepLinkScheme) schemes.push(requestedDef.deepLinkScheme)
  if (!editorId) schemes.push('vscode', 'cursor')
  for (const scheme of schemes) {
    try {
      await shell.openExternal(encodeURI(`${scheme}://file/${abs}${gotoSuffix}`))
      return { ok: true, used: scheme }
    } catch {
      // try the next scheme
    }
  }

  // 3) Last resort: a plain-text viewer (Notepad on Windows).
  return launchFallback(file)
}
