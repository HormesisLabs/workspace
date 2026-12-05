import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarTabMenu } from './SidebarTabMenu'
import type { TerminalTab } from '../../stores/terminalStore'
import type { LeafNode, SplitNode } from '../../utils/splitTree'

/**
 * The tab menu's archive items. Each appears only when it can do something,
 * acts on the tab's ARCHIVABLE panes (claude / codex / shell — never a view or
 * SSH), and a refusal is explained in the menu rather than swallowed.
 */

let archivePane: ReturnType<typeof vi.fn>
let unarchivePane: ReturnType<typeof vi.fn>
let setKeepAlive: ReturnType<typeof vi.fn>

beforeEach(() => {
  archivePane = vi.fn(async (_tabId: string, paneId: string) => ({ paneId, outcome: 'archived', detail: 'ok' }))
  unarchivePane = vi.fn(async () => ({ ok: true, sessionId: 'fresh' }))
  setKeepAlive = vi.fn(async () => ({ ok: true }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    tabs: { archivePane, unarchivePane, setKeepAlive },
    archive: { counts: vi.fn(async () => null) },
  }
})

afterEach(() => cleanup())

function leaf(id: string, over: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', title: id, ...over } as LeafNode
}

function split(a: SplitNode, b: SplitNode): SplitNode {
  return { kind: 'branch', id: `b-${a.id}-${b.id}`, direction: 'right', a, b } as SplitNode
}

function tab(tree: SplitNode): TerminalTab {
  return { id: 't1', domainId: 'd1', cwd: '/w', title: 'agent tab', tree, activePaneId: 'p1' }
}

function menu(t: TerminalTab, extra: { onArchiveIdle?: () => void; onClose?: () => void } = {}) {
  return render(
    <SidebarTabMenu
      x={10}
      y={10}
      tab={t}
      groupNames={[]}
      onSetGroup={() => {}}
      onCloseTab={() => {}}
      onClose={extra.onClose ?? (() => {})}
      onArchiveIdle={extra.onArchiveIdle}
    />,
  )
}

const ARCHIVED = { at: Date.now(), reason: 'idle' as const }

describe('SidebarTabMenu — archive items', () => {
  it('a live tab offers Archive and Keep alive, not Unarchive', () => {
    menu(tab(leaf('p1')))
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Unarchive' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Keep alive' })).toBeTruthy()
  })

  it('a fully archived tab offers Unarchive and hides Archive', () => {
    menu(tab(leaf('p1', { archived: ARCHIVED })))
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Unarchive' })).toBeTruthy()
  })

  it('a mixed tab offers both', () => {
    menu(tab(split(leaf('p1', { archived: ARCHIVED }), leaf('p2', { paneKind: 'shell' }))))
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Unarchive' })).toBeTruthy()
  })

  it('a view-only tab has no archive items at all', () => {
    menu(tab(leaf('p1', { paneKind: 'view', viewKind: 'daily' })))
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Keep alive' })).toBeNull()
  })

  it('Archive archives each live archivable pane — skipping views, SSH and already-archived ones', async () => {
    const onClose = vi.fn()
    const t = tab(
      split(
        split(leaf('p1'), leaf('p2', { paneKind: 'shell' })),
        split(leaf('p3', { paneKind: 'view', viewKind: 'preview' }), split(leaf('p4', { paneKind: 'ssh' }), leaf('p5', { archived: ARCHIVED }))),
      ),
    )
    menu(t, { onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(archivePane.mock.calls.map((c) => c[1])).toEqual(['p1', 'p2'])
    expect(archivePane).toHaveBeenCalledWith('t1', 'p1')
  })

  it('when every pane is kept, shows why instead of closing', async () => {
    archivePane.mockImplementation(async (_t: string, paneId: string) => ({
      paneId,
      title: 'lead agent',
      outcome: 'skipped',
      detail: 'kept',
      keeps: [
        { code: 'live-state', detail: 'working' },
        { code: 'unanswered-handoff', detail: 'review for Backend' },
      ],
    }))
    const onClose = vi.fn()
    menu(tab(leaf('p1')), { onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    expect(await screen.findByText(/Not archived/)).toBeTruthy()
    expect(screen.getByText('Working, blocked or asking')).toBeTruthy()
    expect(screen.getByText('Unanswered handoff or review')).toBeTruthy()
    expect(screen.getByText(/review for Backend/)).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Unarchive resumes each archived pane', async () => {
    const onClose = vi.fn()
    menu(tab(split(leaf('p1', { archived: ARCHIVED }), leaf('p2', { archived: ARCHIVED }))), { onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(unarchivePane.mock.calls).toEqual([
      ['t1', 'p1'],
      ['t1', 'p2'],
    ])
  })

  it('Keep alive turns the tab-wide keep-alive on; Stop keeping alive turns it off', async () => {
    const r = menu(tab(leaf('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Keep alive' }))
    await waitFor(() => expect(setKeepAlive).toHaveBeenCalledWith('t1', null, true, expect.any(String)))
    r.unmount()

    menu(tab(leaf('p1', { keepAlive: { reason: 'demo', at: Date.now(), by: 'human' } })))
    fireEvent.click(screen.getByRole('button', { name: 'Stop keeping alive' }))
    await waitFor(() => expect(setKeepAlive).toHaveBeenCalledWith('t1', null, false, undefined))
  })

  it('an expired keep-alive reads as off', () => {
    menu(tab(leaf('p1', { keepAlive: { reason: 'demo', at: 0, until: Date.now() - 1000, by: 'agent' } })))
    expect(screen.getByRole('button', { name: 'Keep alive' })).toBeTruthy()
  })

  it('"Archive idle panes…" invokes its callback and closes the menu', () => {
    const onArchiveIdle = vi.fn()
    const onClose = vi.fn()
    menu(tab(leaf('p1')), { onArchiveIdle, onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Archive idle panes…' }))
    expect(onArchiveIdle).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalled()
  })

  it('omits "Archive idle panes…" when no callback is given', () => {
    menu(tab(leaf('p1')))
    expect(screen.queryByRole('button', { name: 'Archive idle panes…' })).toBeNull()
  })
})
