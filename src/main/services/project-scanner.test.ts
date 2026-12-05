import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join, basename } from 'path'
import { scanForProjects, resolveScanRoot } from './project-scanner'

/**
 * Regression: the scanner derived a project's display name with
 * `dir.split('/').pop()`, which only splits on forward slashes. On Windows the
 * paths use backslashes, so the "name" came out as the entire path. The name
 * must be the folder's basename on every platform.
 */

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hw-scan-'))
  const proj = join(root, 'my-cool-project')
  await mkdir(proj, { recursive: true })
  await writeFile(join(proj, 'package.json'), '{}')
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('scanForProjects', () => {
  it('derives the project name from the folder basename, not the full path', async () => {
    const found = await scanForProjects({ root })
    const proj = found.find((p) => basename(p.path) === 'my-cool-project')
    expect(proj).toBeTruthy()
    expect(proj!.name).toBe('my-cool-project')
  })
})

describe('resolveScanRoot', () => {
  it('reports an existing root as exists:true and echoes the resolved path', async () => {
    const info = await resolveScanRoot({ root })
    expect(info.exists).toBe(true)
    expect(info.root).toBe(root)
  })

  it('reports a missing root as exists:false (lets the UI distinguish it from an empty scan)', async () => {
    const missing = join(root, 'does-not-exist-xyz')
    const info = await resolveScanRoot({ root: missing })
    expect(info.exists).toBe(false)
    expect(info.root).toBe(missing)
  })
})
