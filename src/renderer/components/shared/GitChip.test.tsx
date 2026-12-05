import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitChipStatus, GitStatusChange } from '../../../shared/git-status'
import { gitStatusStore } from '../../stores/gitStatus'
import { GitChip, GitChipView, describeGit, worktreeName } from './GitChip'

/** Lane 261: the chip's content, and the store's cost contract — one read per path, one watch call per change of the
 *  visible set, no timers per chip; updates arrive only by main's push. */

const st = (over: Partial<GitChipStatus> = {}): GitChipStatus => ({ branch: 'main', ahead: 0, behind: 0, dirtyCount: 0, state: 'clean', root: '/r', worktree: false, ...over })

let push: ((c: GitStatusChange) => void) | null
let git: { status: ReturnType<typeof vi.fn>; watch: ReturnType<typeof vi.fn>; onChanged: ReturnType<typeof vi.fn> }
const byPath = new Map<string, GitChipStatus | null>()

beforeEach(() => {
  vi.useFakeTimers()
  gitStatusStore.reset()
  byPath.clear()
  push = null
  git = {
    status: vi.fn(async (p: string) => byPath.get(p) ?? null),
    watch: vi.fn(async () => {}),
    onChanged: vi.fn((cb: (c: GitStatusChange) => void) => { push = cb; return () => { push = null } }),
  }
  ;(window as unknown as { workspace: unknown }).workspace = { git }
})
afterEach(() => { cleanup(); vi.useRealTimers() })

async function settle() {
  await act(async () => { vi.advanceTimersByTime(100); await Promise.resolve(); await Promise.resolve() })
}

describe('GitChip (lane 261)', () => {
  it('shows branch, the dirty dot with its count, and ↑n/↓n; the full reading is in the label', async () => {
    byPath.set('/r', st({ branch: 'feature/git-chip', dirtyCount: 3, ahead: 2, behind: 1, state: 'dirty' }))
    const { container } = render(<GitChip path="/r" variant="sidebar" />)
    await settle()
    const chip = container.querySelector('.git-chip')!
    expect(chip.querySelector('.git-chip-branch')?.textContent).toBe('feature/git-chip')
    expect(chip.querySelector('.git-chip-dirty')?.textContent).toBe('3')
    expect(chip.querySelector('.git-chip-dot')).not.toBeNull()
    expect(chip.querySelector('.git-chip-ahead')?.textContent).toBe('↑2')
    expect(chip.querySelector('.git-chip-behind')?.textContent).toBe('↓1')
    expect(chip.getAttribute('aria-label')).toBe('Git: feature/git-chip · 3 changes · 2 ahead · 1 behind')
    expect(chip.getAttribute('style')).toBeNull() // CSS classes only
    expect(chip.getAttribute('title')).toBe('feature/git-chip · 3 changes · 2 ahead · 1 behind\nChanges as git lists them: a new folder counts once.')
  })

  it('a clean checkout shows only its branch; a non-repo (null) shows nothing', async () => {
    byPath.set('/r', st())
    const { container } = render(<><GitChip path="/r" variant="sidebar" /><GitChip path="/plain" variant="sidebar" /></>)
    await settle()
    expect(container.querySelectorAll('.git-chip')).toHaveLength(1)
    expect(container.querySelector('.git-chip-dirty, .git-chip-ab')).toBeNull()
  })

  it('an agent chip shows only for a linked worktree', async () => {
    byPath.set('/r', st())
    byPath.set('/r/.claude/worktrees/a', st({ branch: 'lane/a', root: '/r/.claude/worktrees/a', worktree: true }))
    const { container } = render(<><GitChip path="/r" variant="agent" worktreeOnly /><GitChip path="/r/.claude/worktrees/a" variant="agent" worktreeOnly /></>)
    await settle()
    expect([...container.querySelectorAll('.git-chip-branch')].map(e => e.textContent)).toEqual(['lane/a'])
    expect([...container.querySelectorAll('.git-chip-worktree')].map(e => e.textContent)).toEqual(['a'])
  })

  it('30 chips over 3 paths: 3 reads, ONE watch call with the deduped set, no polling afterwards', async () => {
    for (const p of ['/a', '/b', '/c']) byPath.set(p, st({ root: p }))
    const paths = Array.from({ length: 30 }, (_, i) => ['/a', '/b', '/c'][i % 3])
    render(<>{paths.map((p, i) => <GitChip key={i} path={p} variant="sidebar" />)}</>)
    await settle()
    expect(git.status).toHaveBeenCalledTimes(3)
    expect(git.watch).toHaveBeenCalledTimes(1)
    expect(git.watch).toHaveBeenCalledWith(['/a', '/b', '/c'])
    await act(async () => { vi.advanceTimersByTime(10 * 60_000) })
    expect(git.status).toHaveBeenCalledTimes(3)
  })

  it("main's push updates every chip in that checkout (including a subfolder path)", async () => {
    byPath.set('/r', st())
    byPath.set('/r/pkg', st())
    const { container } = render(<><GitChip path="/r" variant="sidebar" /><GitChip path="/r/pkg" variant="map" /></>)
    await settle()
    expect(container.querySelector('.git-chip-dirty')).toBeNull()
    act(() => push!({ root: '/r', status: st({ dirtyCount: 5, state: 'dirty' }) }))
    expect([...container.querySelectorAll('.git-chip-dirty')].map(e => e.textContent)).toEqual(['5', '5'])
  })

  it('r2: a subfolder pane recovers after a null status (git timeout/error) — the root association survives the null', async () => {
    byPath.set('/r/pkg', st({ root: '/r' }))
    const { container } = render(<GitChip path="/r/pkg" variant="agent" />)
    await settle()
    expect(container.querySelector('.git-chip-branch')?.textContent).toBe('main')
    act(() => push!({ root: '/r', status: null })) // git timed out
    expect(container.querySelector('.git-chip')).toBeNull()
    act(() => push!({ root: '/r', status: st({ branch: 'recovered', root: '/r' }) }))
    expect(container.querySelector('.git-chip-branch')?.textContent).toBe('recovered')
  })

  it('r2: a subfolder pane whose FIRST read failed is re-read when its checkout pushes', async () => {
    git.status.mockImplementationOnce(async () => { throw new Error('git timed out') })
    const { container } = render(<GitChip path="/r/pkg" variant="agent" />)
    await settle()
    expect(container.querySelector('.git-chip')).toBeNull()
    byPath.set('/r/pkg', st({ branch: 'late', root: '/r' }))
    await act(async () => { push!({ root: '/r', status: st({ branch: 'late', root: '/r' }) }); await Promise.resolve(); await Promise.resolve() })
    expect(container.querySelector('.git-chip-branch')?.textContent).toBe('late')
    // a push for an unrelated checkout never re-reads it
    const calls = git.status.mock.calls.length
    act(() => push!({ root: '/other', status: st({ root: '/other' }) }))
    act(() => push!({ root: '/r2', status: st({ root: '/r2' }) })) // '/r2' is not inside '/r'… nor '/r/pkg' inside '/r2'
    expect(git.status.mock.calls.length).toBe(calls)
  })

  it('unmounting the last chip of a path removes it from the watched set', async () => {
    byPath.set('/a', st({ root: '/a' }))
    byPath.set('/b', st({ root: '/b' }))
    const r = render(<><GitChip path="/a" variant="sidebar" /><GitChip path="/b" variant="sidebar" /></>)
    await settle()
    r.rerender(<GitChip path="/a" variant="sidebar" />)
    await settle()
    expect(git.watch).toHaveBeenLastCalledWith(['/a'])
    r.unmount()
    await settle()
    expect(git.watch).toHaveBeenLastCalledWith([])
  })

  it('describeGit names detached HEAD and worktrees', () => {
    expect(describeGit(st({ branch: null }))).toBe('detached HEAD · clean')
    // 383: the worktree is named (its folder).
    expect(describeGit(st({ worktree: true, dirtyCount: 1, root: '/w/BirdBite-wt/morning-card-agent' }))).toBe('main · 1 change · worktree morning-card-agent')
  })

  // 383: an agent in a worktree draws inside its repository's project, so its chip says which worktree it works in.
  describe('383: the worktree name on an agent chip', () => {
    const wt = (over: Partial<GitChipStatus> = {}) => st({ branch: 'feat/card', root: '/w/BirdBite-wt/morning-card-agent', worktree: true, ...over })
    const parts = (c: HTMLElement) => [...c.querySelectorAll('.git-chip-worktree, .git-chip-branch')].map(e => `${e.className}:${e.textContent}`)
    it('shows the worktree folder, then the branch', () => {
      const { container } = render(<GitChipView status={wt()} variant="agent" />)
      expect(parts(container)).toEqual(['git-chip-worktree:morning-card-agent', 'git-chip-branch:feat/card'])
      expect(container.querySelector('.git-chip-branch')?.hasAttribute('data-after-worktree')).toBe(true)
      expect(container.querySelector('.git-chip')?.getAttribute('aria-label')).toBe('Git: feat/card · clean · worktree morning-card-agent')
    })
    it('says a name once when the branch is named as the folder; a trailing slash and Windows separators are read', () => {
      expect(parts(render(<GitChipView status={wt({ branch: 'morning-card-agent' })} variant="agent" />).container)).toEqual(['git-chip-worktree:morning-card-agent'])
      expect(worktreeName(wt({ root: '/w/BirdBite-wt/morning-card-agent/' }))).toBe('morning-card-agent')
      expect(worktreeName(wt({ root: 'D:\\w\\BirdBite-wt\\card' }))).toBe('card')
      expect(worktreeName(st())).toBeNull()
    })
    it('a detached worktree still names itself', () => {
      expect(parts(render(<GitChipView status={wt({ branch: null })} variant="agent" />).container)).toEqual(['git-chip-worktree:morning-card-agent', 'git-chip-branch:detached'])
    })
    it('project chips (sidebar, map) are unchanged: the branch only', () => {
      for (const variant of ['sidebar', 'map'] as const) {
        const { container } = render(<GitChipView status={wt()} variant={variant} />)
        expect(parts(container)).toEqual(['git-chip-branch:feat/card'])
        expect(container.querySelector('.git-chip-branch')?.hasAttribute('data-after-worktree')).toBe(false)
      }
    })
  })
})
