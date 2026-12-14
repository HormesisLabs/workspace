import { describe, expect, it } from 'vitest'
import * as path from 'path'
import { REGISTRY, resolveExe, type EditorDef, type ProbeEnv } from './editors'

// Synthetic home and install layout. Nothing here touches the real filesystem.
const HOME = '/home/alex'

// Compare paths with forward slashes so Windows-style candidates resolve the
// same way on any CI host.
const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+/g, '/')

function fakeFiles(files: string[]): Pick<ProbeEnv, 'isFile' | 'listDir'> {
  const normFiles = files.map(norm)
  const set = new Set(normFiles)
  return {
    isFile: (p) => set.has(norm(p)),
    listDir: (dir) => {
      const prefix = norm(dir).replace(/\/$/, '') + '/'
      const out = new Set<string>()
      for (const f of normFiles) {
        if (f.startsWith(prefix)) out.add(f.slice(prefix.length).split('/')[0])
      }
      return [...out]
    },
  }
}

function probeFor(opts: {
  platform: NodeJS.Platform
  files?: string[]
  pathDirs?: string[]
  env?: Record<string, string>
}): ProbeEnv {
  return {
    platform: opts.platform,
    home: HOME,
    env: { ...(opts.env ?? {}), PATH: (opts.pathDirs ?? []).join(path.delimiter) },
    ...fakeFiles(opts.files ?? []),
  }
}

function def(id: string): EditorDef {
  const found = REGISTRY.find((d) => d.id === id)
  if (!found) throw new Error(`no registry entry for ${id}`)
  return found
}

describe('editor registry', () => {
  it('keeps the same editor ids (no editors added)', () => {
    expect(REGISTRY.map((d) => d.id)).toEqual([
      'vscode',
      'vscode-insiders',
      'cursor',
      'vscodium',
      'sublime',
      'zed',
      'notepadpp',
      'pycharm',
      'clion',
      'intellij',
      'webstorm',
      'goland',
      'rider',
      'phpstorm',
      'rubymine',
      'datagrip',
      'rustrover',
      'android-studio',
    ])
  })
})

describe('resolveExe on linux', () => {
  it('finds an editor that is on PATH', () => {
    const probe = probeFor({
      platform: 'linux',
      files: ['/opt/tools/bin/code'],
      pathDirs: ['/opt/tools/bin'],
    })
    expect(resolveExe(def('vscode'), probe)).toBe('/opt/tools/bin/code')
  })

  it('finds an editor only in a candidate location, not on PATH', () => {
    const probe = probeFor({
      platform: 'linux',
      files: ['/opt/VSCode-linux-x64/bin/code'],
      pathDirs: ['/usr/bin'],
    })
    expect(resolveExe(def('vscode'), probe)).toBe('/opt/VSCode-linux-x64/bin/code')
  })

  it('expands ~ in a candidate from the injected home directory', () => {
    const probe = probeFor({
      platform: 'linux',
      files: ['/home/alex/.local/share/JetBrains/Toolbox/scripts/pycharm'],
    })
    expect(resolveExe(def('pycharm'), probe)).toBe(
      '/home/alex/.local/share/JetBrains/Toolbox/scripts/pycharm',
    )
  })

  it('finds a Flatpak export under /var/lib/flatpak', () => {
    const probe = probeFor({
      platform: 'linux',
      files: ['/var/lib/flatpak/exports/bin/com.visualstudio.code'],
    })
    expect(resolveExe(def('vscode'), probe)).toBe(
      '/var/lib/flatpak/exports/bin/com.visualstudio.code',
    )
  })

  it('returns null when the editor is not installed anywhere', () => {
    const probe = probeFor({ platform: 'linux', files: ['/usr/bin/unrelated'] })
    expect(resolveExe(def('vscode'), probe)).toBeNull()
  })
})

describe('resolveExe on macOS and Windows is unchanged', () => {
  it('macOS ignores Linux candidate locations', () => {
    const probe = probeFor({ platform: 'darwin', files: ['/snap/bin/code'] })
    expect(resolveExe(def('vscode'), probe)).toBeNull()
  })

  it('macOS still resolves through PATH', () => {
    const probe = probeFor({
      platform: 'darwin',
      files: ['/Users/sam/bin/code'],
      pathDirs: ['/Users/sam/bin'],
    })
    expect(resolveExe(def('vscode'), probe)).toBe('/Users/sam/bin/code')
  })

  it('Windows expands %LOCALAPPDATA% candidates and ignores Linux candidates', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' }
    const winHit = probeFor({
      platform: 'win32',
      env,
      files: ['C:\\Users\\sam\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'],
    })
    const resolved = resolveExe(def('vscode'), winHit)
    expect(resolved).not.toBeNull()
    expect(resolved).toContain('Microsoft VS Code')
    expect(resolved!.endsWith('Code.exe')).toBe(true)

    const linuxOnly = probeFor({ platform: 'win32', env, files: ['/snap/bin/code'] })
    expect(resolveExe(def('vscode'), linuxOnly)).toBeNull()
  })
})
