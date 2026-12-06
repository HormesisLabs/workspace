import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve, sep } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * What Windows and Linux users read must not name Mac keys or Mac apps. `kbd('⌘K')` and `fileManager`
 * (lib/platform.ts) say the right thing on each platform and are the identity on the Mac, so a label never needs the
 * raw form. The raw form kept coming back because it looks right on the machine it is written on.
 */
const ROOT = resolve('src/renderer')

/** Raw on purpose, with the reason. */
const ALLOW: Record<string, string> = {
  'views/Preview.tsx': '⌘ is the picture on the "Copy path" button, not a key.',
  'components/shared/PerfSnapshot.tsx': 'Both arms of an isMac choice.',
  'layouts/dock-esc.ts': 'Both arms of an isMacPlatform() choice.',
  'components/judge/ZoomView.tsx': 'WHEEL_KEYS: both arms of an isMac choice.',
  'components/shared/statusbar-resize.ts': 'Self-contained (runs on its own in a page): both arms of its own platform check.',
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return files(p)
    return /\.tsx?$/.test(name) && !/\.(test|spec|cases|fixture)\.tsx?$/.test(name) ? [p] : []
  })
}

/** Source without comments (line numbers kept), and without what is already translated. */
function labels(src: string): string[] {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .map((l) => l.replace(/(^|\s)\/\/.*$/, '').replace(/\b(?:kbd|formatShortcut)\((?:[^()]|\([^()]*\))*\)/g, ''))
}

describe('labels name this platform\'s keys and apps', () => {
  const hits = files(ROOT).flatMap((file) => {
    const rel = relative(ROOT, file).split(sep).join('/')
    if (ALLOW[rel] || rel === 'lib/platform.ts') return []
    return labels(readFileSync(file, 'utf8')).flatMap((line, i) =>
      /[⌘⌥⌃]/.test(line) || /\b(?:in|to) Finder\b/.test(line) ? [`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])
  })

  it('no raw Mac key or "in Finder"', () => {
    expect(hits).toEqual([])
  })

  it('every exemption still has something to exempt', () => {
    for (const rel of Object.keys(ALLOW)) expect(labels(readFileSync(join(ROOT, rel), 'utf8')).join('\n'), rel).toMatch(/[⌘⌥⌃]|in Finder/)
  })
})
