import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { salvageMissingPath } from './preview-path'

/** 528 (FINDINGS P1, preview-path.ts:19–35): a missing path was re-rooted under any project with the same tail, so a
 *  file on an unplugged drive opened ANOTHER project's same-named file. A path whose drive is gone is never salvaged:
 *  the preview shows that path, unavailable. Mis-rooted paths on a connected disk are still salvaged. */
const SSD = '/Volumes/HormesisSSD0/BirdBite'
const ROOTS = [SSD, '/Users/x/Work/HormesisWorkspace']
const fsOf = (files: string[]) => (p: string) => files.includes(p)
const unplugged = (p: string) => (p.startsWith('/Volumes/HormesisSSD0/') ? 'Drive not connected: /Volumes/HormesisSSD0. Reconnect it and retry; your project and panes are kept.' : null)

describe('528: previews never re-root a path from an unplugged drive', () => {
  it('the unplugged drive\'s docs/PLAN.md stays itself, though another project has docs/PLAN.md', () => {
    const requested = `${SSD}/docs/PLAN.md`
    const other = '/Users/x/Work/HormesisWorkspace/docs/PLAN.md'
    expect(salvageMissingPath(requested, ROOTS, fsOf([other]), unplugged)).toBe(requested)
  })

  it('a mis-rooted path on the internal disk is still salvaged (the 413 incident)', () => {
    const requested = '/Users/x/Work/HormesisWorkspace/demo-kit/CUE-CARD.txt'
    const actual = '/Users/x/Work/HomeroomMarketing/demo-kit/CUE-CARD.txt'
    expect(salvageMissingPath(requested, [...ROOTS, '/Users/x/Work/HomeroomMarketing'], fsOf([actual]), unplugged)).toBe(actual)
  })

  it('the preview route asks the drive before salvaging, and says why the file is not there', () => {
    const api = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
    const at = api.indexOf('salvageMissingPath(previewPath')
    expect(api.slice(at, at + 120)).toMatch(/salvageMissingPath\(previewPath, ordered, existsSync, externalPathIssue\)/)
    expect(api.slice(at, api.indexOf('res.json({ ok: true, tabId: r.tabId', at) + 200)).toMatch(/unavailable/)
  })
})
