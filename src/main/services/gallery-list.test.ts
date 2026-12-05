import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { listImagesInDir } from './gallery-list'

/**
 * Gallery listing — the guarantees this file locks:
 *   - Absolute-path only (rejects relative / empty).
 *   - Non-file entries (subdirs, symlinks-to-dirs) are excluded.
 *   - Extension allowlist is intersected with VIEWER_OPEN_EXTS.
 *   - Natural numeric sort so img-2.png precedes img-10.png.
 *   - Errors from readdir surface as `{ ok: false, error }`, not a throw.
 */

describe('gallery-list', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hw-gallery-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('rejects a relative path (no cwd-based resolution)', async () => {
    const r = await listImagesInDir('relative/path')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/absolute/i)
  })

  it('rejects an empty path', async () => {
    const r = await listImagesInDir('')
    expect(r.ok).toBe(false)
  })

  it('surfaces readdir errors as ok:false instead of throwing', async () => {
    const missing = join(dir, 'does-not-exist')
    const r = await listImagesInDir(missing)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBeTruthy()
  })

  it('returns absolute paths of images only, sorted naturally', async () => {
    // Deliberately out of alphabetical AND out of insertion order so we
    // test the sort, not readdir's happenstance ordering.
    writeFileSync(join(dir, 'img-10.png'), '')
    writeFileSync(join(dir, 'img-2.png'), '')
    writeFileSync(join(dir, 'img-1.png'), '')
    writeFileSync(join(dir, 'A.jpg'), '')
    const r = await listImagesInDir(dir)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.files).toEqual([
      join(dir, 'A.jpg'),
      join(dir, 'img-1.png'),
      join(dir, 'img-2.png'),
      join(dir, 'img-10.png'), // 10 AFTER 2 — the "natural numeric" property
    ])
  })

  it('accepts every image extension in the allowlist', async () => {
    // Trip-wire: if someone adds a new format to IMAGE_EXTS without adding
    // it to VIEWER_OPEN_EXTS (or vice-versa), the intersection will drop it
    // and this test flags the drift.
    const exts = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tiff', '.tif', '.heic', '.svg', '.ico']
    for (const ext of exts) writeFileSync(join(dir, `img${ext}`), '')
    const r = await listImagesInDir(dir)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.files.length).toBe(exts.length)
  })

  it('excludes non-image files (source code, docs, executables, unknown)', async () => {
    writeFileSync(join(dir, 'ok.png'), '')
    writeFileSync(join(dir, 'source.ts'), '')      // source, not an image
    writeFileSync(join(dir, 'notes.md'), '')       // text, not an image
    writeFileSync(join(dir, 'archive.zip'), '')    // unknown
    writeFileSync(join(dir, 'exec.sh'), '')        // deliberately blocked
    writeFileSync(join(dir, 'movie.mp4'), '')      // video, not image
    const r = await listImagesInDir(dir)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.files).toEqual([join(dir, 'ok.png')])
  })

  it('excludes subdirectories (non-recursive by design)', async () => {
    writeFileSync(join(dir, 'top.png'), '')
    mkdirSync(join(dir, 'nested'))
    writeFileSync(join(dir, 'nested', 'buried.png'), '')
    // A subdirectory that happens to look like an image name (with a .png
    // extension) must still be excluded because isFile() is false.
    mkdirSync(join(dir, 'trap.png'))
    const r = await listImagesInDir(dir)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.files).toEqual([join(dir, 'top.png')])
  })

  it('case-insensitive on the extension check (.PNG works)', async () => {
    writeFileSync(join(dir, 'shouty.PNG'), '')
    writeFileSync(join(dir, 'mixed.JpG'), '')
    const r = await listImagesInDir(dir)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.files.length).toBe(2)
  })

  it('returns an empty array for a directory with no images (not an error)', async () => {
    writeFileSync(join(dir, 'a.txt'), '')
    writeFileSync(join(dir, 'b.md'), '')
    const r = await listImagesInDir(dir)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.files).toEqual([])
  })
})
