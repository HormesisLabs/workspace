import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaneArchived } from './PaneArchived'

/**
 * Rendering saved panes never starts execution. Explicit clicks resume one
 * agent; failed resumes explain why and allow retry.
 */

let unarchive: ReturnType<typeof vi.fn>

beforeEach(() => {
  unarchive = vi.fn(async () => ({ ok: true, sessionId: 'fresh' }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    tabs: { unarchivePane: unarchive },
    archive: { counts: vi.fn(async () => ({ total: 0, byProject: {}, pty: { used: 1, max: 10, level: 'ok' } })) },
  }
})

afterEach(() => cleanup())

const ARCHIVED = { at: Date.now() - 3 * 60_000, reason: 'idle' as const }

function mount(props: { visible: boolean; archivedOnScreen?: boolean; active?: boolean }) {
  return render(<PaneArchived tabId="t1" paneId="p1" archived={ARCHIVED} {...props} />)
}

describe('PaneArchived', () => {
  it('shows when and why it was archived, with a Resume button', () => {
    mount({ visible: false })
    expect(screen.getByText('Archived 3m ago · idle')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy()
    expect(unarchive).not.toHaveBeenCalled()
  })

  it('does not execute agents when a saved tab mounts visible or changes visibility', async () => {
    const r = mount({ visible: true })
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
    r.rerender(<PaneArchived tabId="t1" paneId="p1" archived={ARCHIVED} visible={false} />)
    r.rerender(<PaneArchived tabId="t1" paneId="p1" archived={ARCHIVED} visible />)
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(unarchive).toHaveBeenCalledTimes(1))
    expect(unarchive).toHaveBeenCalledWith('t1', 'p1')
  })

  it('does NOT auto-wake a pane archived while on screen — until a click', async () => {
    mount({ visible: true, archivedOnScreen: true })
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(unarchive).toHaveBeenCalledTimes(1))
  })

  it('a pane archived on screen stays asleep after a hide → reveal', async () => {
    const r = mount({ visible: true, archivedOnScreen: true })
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
    r.rerender(<PaneArchived tabId="t1" paneId="p1" archived={ARCHIVED} visible={false} archivedOnScreen />)
    r.rerender(<PaneArchived tabId="t1" paneId="p1" archived={ARCHIVED} visible archivedOnScreen />)
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
  })

  it('clicking anywhere on the body resumes it', async () => {
    const { container } = mount({ visible: false })
    fireEvent.click(container.querySelector('[data-pane-archived]')!)
    await waitFor(() => expect(unarchive).toHaveBeenCalledTimes(1))
  })

  it('never makes a second call while one is in flight', async () => {
    let resolve!: (v: { ok: boolean }) => void
    unarchive.mockImplementation(() => new Promise((r) => (resolve = r)))
    const { container } = mount({ visible: false })
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    fireEvent.click(container.querySelector('[data-pane-archived]')!)
    expect(unarchive).toHaveBeenCalledTimes(1)
    await act(async () => resolve({ ok: true }))
  })

  it('shows the error and retries when the resume fails', async () => {
    unarchive.mockResolvedValueOnce({ ok: false, error: 'Out of terminals: 511/511, archive idle panes…' })
    mount({ visible: true })
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Out of terminals: 511/511, archive idle panes…',
    )
    const retry = screen.getByRole('button', { name: 'Retry' })
    fireEvent.click(retry)
    await waitFor(() => expect(unarchive).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })
})

describe('653 · asleep on screen (critical memory): a key typed into it wakes it', () => {
  it('takes the keyboard when it replaces the pane the human was in; a shortcut does not wake it, a typed key does', async () => {
    const { container } = mount({ visible: true, archivedOnScreen: true, active: true })
    const root = container.querySelector('[data-pane-archived]') as HTMLElement
    expect(document.activeElement).toBe(root)
    fireEvent.keyDown(root, { key: 'Meta', metaKey: true })
    fireEvent.keyDown(root, { key: 'k', metaKey: true })
    fireEvent.keyDown(root, { key: 'Tab' })
    fireEvent.keyDown(root, { key: 'Shift', shiftKey: true })
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
    fireEvent.keyDown(root, { key: 'y' })
    await waitFor(() => expect(unarchive).toHaveBeenCalledTimes(1))
    expect(unarchive).toHaveBeenCalledWith('t1', 'p1')
  })

  it('Enter wakes it too, once, even typed twice', async () => {
    const { container } = mount({ visible: true, archivedOnScreen: true, active: true })
    const root = container.querySelector('[data-pane-archived]') as HTMLElement
    fireEvent.keyDown(root, { key: 'Enter' })
    fireEvent.keyDown(root, { key: 'Enter' })
    await waitFor(() => expect(unarchive).toHaveBeenCalledTimes(1))
  })

  it('never takes focus from anything else, nor for a pane that was not the one the human was in', async () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    try {
      mount({ visible: true, archivedOnScreen: true, active: true })
      expect(document.activeElement).toBe(input)
    } finally { input.remove() }
    cleanup()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    const { container } = mount({ visible: true, archivedOnScreen: true, active: false })
    expect(document.activeElement).not.toBe(container.querySelector('[data-pane-archived]'))
    await act(async () => {})
    expect(unarchive).not.toHaveBeenCalled()
  })
})
