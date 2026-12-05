import { render, screen, act, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeafNode, SplitNode } from '../../utils/splitTree'

/**
 * The pane frame's archived branch, through the real split-tree renderer.
 *
 *   - an archived leaf NEVER mounts a TerminalPane (its sessionId is a dead PTY);
 *   - a live pane archived under the human's eyes stays archived (no auto-wake);
 *   - visible boot/reveal preserves archived panes until explicit resume;
 *   - once main resumes it (fresh sessionId, archived cleared), a TerminalPane
 *     mounts for the NEW session — a fresh spawn, curtain and all.
 */

const mountedSessions: string[] = []
vi.mock('./TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => {
    mountedSessions.push(sessionId)
    return <div data-testid="terminal">{sessionId}</div>
  },
}))

const { TerminalSplitTree } = await import('./TerminalSplitTree')

let unarchive: ReturnType<typeof vi.fn>

beforeEach(() => {
  mountedSessions.length = 0
  unarchive = vi.fn(async () => ({ ok: true, sessionId: 's2' }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    tabs: { unarchivePane: unarchive },
    archive: { counts: vi.fn(async () => null) },
  }
})

afterEach(() => cleanup())

function leaf(over: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', id: 'p1', sessionId: 's1', paneKind: 'claude', ...over } as LeafNode
}

function tree(node: SplitNode, visibleTab: boolean) {
  return (
    <TerminalSplitTree
      node={node}
      tabId="t1"
      visibleTab={visibleTab}
      activePaneId="p1"
      onActivatePane={() => {}}
      onClosePane={() => {}}
      onTitleChange={() => {}}
    />
  )
}

describe('TerminalSplitTree — archived leaves', () => {
  it('renders a placeholder without execution on visible mount, then resumes on explicit click', async () => {
    render(tree(leaf({ archived: { at: Date.now(), reason: 'idle' } }), true))
    expect(screen.queryByTestId('terminal')).toBeNull()
    expect(mountedSessions).toEqual([])
    expect(screen.getByRole('button', { name: /Resume|Resuming/ })).toBeTruthy()
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(unarchive).toHaveBeenCalledWith('t1', 'p1'))
  })

  it('mounts the selected active agent while two archived split siblings stay asleep through visibility changes', async () => {
    const split: SplitNode = { kind: 'branch', id: 'outer', direction: 'right',
      a: leaf(), b: { kind: 'branch', id: 'inner', direction: 'down',
        a: leaf({ id: 'p2', sessionId: 'old2', archived: { at: Date.now(), reason: 'suspend' } }),
        b: leaf({ id: 'p3', sessionId: 'old3', archived: { at: Date.now(), reason: 'startup' } }) } }
    const r = render(tree(split, true))
    await act(async () => {})
    expect(mountedSessions).not.toContain('old2')
    expect(mountedSessions).not.toContain('old3')
    expect(screen.getAllByTestId('terminal')).toHaveLength(1)
    expect(unarchive).not.toHaveBeenCalled()
    r.rerender(tree(split, false))
    r.rerender(tree(split, true))
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Resume' })[0])
    await waitFor(() => expect(unarchive).toHaveBeenCalledTimes(1))
    expect(unarchive).toHaveBeenCalledWith('t1', 'p2')
  })

  it('does not wake a pane that was archived while it was on screen', async () => {
    const r = render(tree(leaf(), true))
    expect(screen.getByTestId('terminal').textContent).toBe('s1')
    r.rerender(tree(leaf({ archived: { at: Date.now(), reason: 'manual' } }), true))
    await act(async () => {})
    expect(screen.queryByTestId('terminal')).toBeNull()
    expect(unarchive).not.toHaveBeenCalled()
  })

  it('mounts a TerminalPane for the fresh session once main resumes it', async () => {
    const r = render(tree(leaf({ archived: { at: Date.now(), reason: 'idle' } }), false))
    r.rerender(tree(leaf({ sessionId: 's2' }), true))
    expect(screen.getByTestId('terminal').textContent).toBe('s2')
    expect(mountedSessions).not.toContain('s1')
  })
})


describe('487 restoring pane visibility', () => {
  it('pauses hidden restoring spinners, resumes on reveal, and pauses again on hide', () => {
    const node = leaf({ restoring: true })
    const r = render(tree(node, false))
    const glyph = () => r.container.querySelector<HTMLElement>('.pane-restoring-glyph')!
    expect(glyph().style.animationPlayState).toBe('paused')
    r.rerender(tree(node, true))
    expect(glyph().style.animationPlayState).toBe('running')
    r.rerender(tree(node, false))
    expect(glyph().style.animationPlayState).toBe('paused')
    expect(mountedSessions).toEqual([])
  })
})
