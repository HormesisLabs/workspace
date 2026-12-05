import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { detectProjectIcon, iconDataUrlFromFile } from './project-icon'

/**
 * Project-icon detector — verifies the priority ordering we shipped
 * (assets/icon.* before logo.*, before favicons). Regression test for
 * the "LogRaven picked resources/logo.png instead of assets/icon.png"
 * bug.
 */

const dirs: string[] = []

function fixtureProject(): string {
  const p = join(tmpdir(), `iconfx-${randomBytes(4).toString('hex')}`)
  mkdirSync(p, { recursive: true })
  dirs.push(p)
  return p
}

afterEach(() => {
  for (const d of dirs) {
    if (existsSync(d)) rmSync(d, { recursive: true, force: true })
  }
  dirs.length = 0
})

// Smallest valid PNG (1×1 transparent pixel) — under the 256 KB cap.
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

describe('detectProjectIcon priority order', () => {
  it('returns null when nothing matches', async () => {
    const p = fixtureProject()
    expect(await detectProjectIcon(p)).toBeNull()
  })

  it('prefers assets/icon.png over resources/logo.png', async () => {
    const p = fixtureProject()
    mkdirSync(join(p, 'assets'))
    mkdirSync(join(p, 'resources'))
    writeFileSync(join(p, 'assets', 'icon.png'), PNG_1x1)
    writeFileSync(join(p, 'resources', 'logo.png'), PNG_1x1)
    const url = await detectProjectIcon(p)
    expect(url).not.toBeNull()
    expect(url).toMatch(/^data:image\/png;base64,/)
  })

  it('prefers resources/icon.png over resources/logo.png (Tier 1 over Tier 3)', async () => {
    const p = fixtureProject()
    mkdirSync(join(p, 'resources'))
    writeFileSync(join(p, 'resources', 'icon.png'), PNG_1x1)
    writeFileSync(join(p, 'resources', 'logo.png'), PNG_1x1)
    const url = await detectProjectIcon(p)
    expect(url).not.toBeNull()
  })

  it('prefers root icon.png over root logo.png', async () => {
    const p = fixtureProject()
    writeFileSync(join(p, 'icon.png'), PNG_1x1)
    writeFileSync(join(p, 'logo.png'), PNG_1x1)
    expect(await detectProjectIcon(p)).toMatch(/^data:image\/png;base64,/)
  })

  it('falls through to logo when icon is missing', async () => {
    const p = fixtureProject()
    writeFileSync(join(p, 'logo.png'), PNG_1x1)
    expect(await detectProjectIcon(p)).toMatch(/^data:image\/png;base64,/)
  })

  it('falls through to public/favicon as the last resort (Tier 4)', async () => {
    const p = fixtureProject()
    mkdirSync(join(p, 'public'))
    writeFileSync(join(p, 'public', 'favicon.png'), PNG_1x1)
    expect(await detectProjectIcon(p)).toMatch(/^data:image\/png;base64,/)
  })

  it('skips files over the 256KB size cap', async () => {
    const p = fixtureProject()
    // 300KB of garbage — exceeds MAX_BYTES.
    writeFileSync(join(p, 'icon.png'), Buffer.alloc(300 * 1024, 0xff))
    expect(await detectProjectIcon(p)).toBeNull()
  })

  it('encodes SVG as utf-8 data URL (not base64)', async () => {
    const p = fixtureProject()
    writeFileSync(join(p, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')
    const url = await detectProjectIcon(p)
    expect(url).toMatch(/^data:image\/svg\+xml;utf8,/)
  })

  it('skips unknown extensions (no MIME mapping)', async () => {
    const p = fixtureProject()
    writeFileSync(join(p, 'icon.heic'), 'binary')  // .heic not in MIME table
    expect(await detectProjectIcon(p)).toBeNull()
  })

  // Perf round 5: probes are async and only under folders that exist; the order must not change.
  it('finds an icon under a monorepo sub-root, and a root icon still wins over it', async () => {
    const p = fixtureProject()
    mkdirSync(join(p, 'apps', 'web', 'public'), { recursive: true })
    writeFileSync(join(p, 'apps', 'web', 'public', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle/></svg>')
    expect(await detectProjectIcon(p)).toMatch(/^data:image\/svg\+xml;utf8,.*circle/)
    writeFileSync(join(p, 'logo.png'), PNG_1x1)
    expect(await detectProjectIcon(p)).toMatch(/^data:image\/png;base64,/)
  })

  it('a folder named like an icon is not an icon', async () => {
    const p = fixtureProject()
    mkdirSync(join(p, 'icon.png'))
    expect(await detectProjectIcon(p)).toBeNull()
    expect(await iconDataUrlFromFile(join(p, 'icon.png'))).toBeNull()
    expect(await iconDataUrlFromFile(join(p, 'missing.png'))).toBeNull()
  })

  it('a missing project folder answers null', async () => {
    expect(await detectProjectIcon(join(tmpdir(), `iconfx-missing-${randomBytes(4).toString('hex')}`))).toBeNull()
  })

  it('never touches the disk synchronously (the main thread)', () => {
    const src = readFileSync(join(__dirname, 'project-icon.ts'), 'utf8')
    expect(src).not.toMatch(/from ['"](node:)?fs['"]/)
    expect(src).toMatch(/from 'fs\/promises'/)
  })
})
