import { render, screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchivePreviewOverlay, ArchivePreviewHost, openArchivePreview } from './ArchivePreviewOverlay'
import { useDomainStore } from '../../stores/domainStore'
import type { ArchivePreview, ArchivePreviewItem } from '../../../shared/pane-archive'
import type { Domain } from '../../../shared/types'

/**
 * The archive preview is the GC made transparent. Its contract:
 *   - DRY RUN: opening it archives nothing;
 *   - three groups with counts — Will archive / Keeping / Archived recently —
 *     each item carrying its reasons;
 *   - kept panes grouped by their first keep reason, with counts;
 *   - the primary button archives exactly the previewed plan and reports each
 *     pane's outcome; Unarchive is one click.
 */

function item(over: Partial<ArchivePreviewItem> & { paneId: string }): ArchivePreviewItem {
  return {
    tabId: `tab-${over.paneId}`,
    title: over.paneId,
    projectId: 'd1',
    group: null,
    kind: 'claude',
    state: 'idle',
    idleMs: 3 * 3600_000,
    reasons: [],
    keeps: [],
    ...over,
  }
}

function makePreview(planId = 'plan-1'): ArchivePreview {
  return {
    planId,
    tier: 2,
    olderThanMs: 30 * 60_000,
    pty: { used: 412, max: 511, level: 'high' },
    summary: 'Terminal pressure: 2 idle panes can be archived; 3 are kept.',
    willArchive: [
      item({ paneId: 'old-scraper', title: 'old scraper', group: 'Backend', keepScore: 1.5, reasons: ['idle 3h', 'no open obligations'] }),
      item({ paneId: 'docs-pass', title: 'docs pass', keepScore: 2.25, reasons: ['idle 5h'] }),
    ],
    keeping: [
      item({ paneId: 'lead', title: 'lead', keeps: [{ code: 'visible', detail: 'on screen' }] }),
      item({ paneId: 'lead-2', title: 'second lead', keeps: [{ code: 'visible', detail: 'split' }, { code: 'coordinator', detail: 'run 42' }] }),
      item({ paneId: 'draft', title: 'draft pane', keeps: [{ code: 'human-input', detail: '12 chars unsent' }] }),
    ],
    archivedRecently: [
      { paneId: 'reels', tabId: 'tab-reels', title: 'reels agent', projectId: 'd1', group: null, kind: 'codex', archivedAt: Date.now() - 5 * 60_000, reason: 'idle' },
    ],
  }
}

let preview: ReturnType<typeof vi.fn>
let run: ReturnType<typeof vi.fn>
let unarchivePane: ReturnType<typeof vi.fn>

beforeEach(() => {
  useDomainStore.setState({ domains: [{ id: 'd1', name: 'BirdBite', isActive: true } as Domain] })
  let n = 0
  preview = vi.fn(async () => makePreview(`plan-${++n}`))
  run = vi.fn(async () => ({
    ok: true,
    results: [
      { paneId: 'old-scraper', title: 'old scraper', outcome: 'archived', detail: 'archived' },
      { paneId: 'docs-pass', title: 'docs pass', outcome: 'skipped', detail: 'became busy', keeps: [{ code: 'live-state', detail: 'working' }] },
    ],
  }))
  unarchivePane = vi.fn(async () => ({ ok: true, sessionId: 'fresh' }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    archive: { preview, run, counts: vi.fn(async () => null) },
    tabs: { unarchivePane },
  }
})

afterEach(() => cleanup())

describe('ArchivePreviewOverlay', () => {
  it('loads a scoped preview and renders the three groups with counts and reasons', async () => {
    render(<ArchivePreviewOverlay projectId="d1" onClose={() => {}} />)
    expect(await screen.findByText('Will archive (2)')).toBeTruthy()
    expect(preview).toHaveBeenCalledWith({ projectId: 'd1' })
    expect(screen.getByText('Keeping (3)')).toBeTruthy()
    expect(screen.getByText('Archived recently (1)')).toBeTruthy()
    expect(screen.getByText('Terminal pressure: 2 idle panes can be archived; 3 are kept.')).toBeTruthy()
    expect(screen.getByText('Terminals 412/511')).toBeTruthy()
    // Candidate detail: reasons, idle time, keep-score, project / group.
    expect(screen.getByText('no open obligations')).toBeTruthy()
    expect(screen.getByText('keep-score 1.5')).toBeTruthy()
    expect(screen.getAllByText(/BirdBite \/ Backend/).length).toBeGreaterThan(0)
    // Dry run: nothing archived just by looking.
    expect(run).not.toHaveBeenCalled()
  })

  it('groups kept panes by their first keep reason, expandable to every reason', async () => {
    render(<ArchivePreviewOverlay projectId={null} onClose={() => {}} />)
    const onScreen = await screen.findByRole('button', { name: /On screen\s*\(2\)/ })
    expect(screen.getByRole('button', { name: /Unsent draft\s*\(1\)/ })).toBeTruthy()
    expect(preview).toHaveBeenCalledWith({})
    // Collapsed by default — a scan, not a wall.
    expect(screen.queryByText('second lead')).toBeNull()
    fireEvent.click(onScreen)
    expect(screen.getByText('second lead')).toBeTruthy()
    expect(screen.getByText('Coordinates a running run')).toBeTruthy()
    expect(screen.getByText(/run 42/)).toBeTruthy()
  })

  it('Unarchive resumes that pane in one click and refreshes', async () => {
    render(<ArchivePreviewOverlay projectId="d1" onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Unarchive reels agent' }))
    await waitFor(() => expect(unarchivePane).toHaveBeenCalledWith('tab-reels', 'reels'))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
  })

  it('"Archive N panes" runs exactly the previewed plan and shows per-pane outcomes', async () => {
    render(<ArchivePreviewOverlay projectId="d1" onClose={() => {}} />)
    const button = await screen.findByRole('button', { name: 'Archive 2 panes' })
    fireEvent.click(button)
    await waitFor(() => expect(run).toHaveBeenCalledWith('plan-1', ['old-scraper', 'docs-pass']))
    const outcomes = await screen.findByRole('region', { name: 'Last archive run' })
    expect(within(outcomes).getByText(/Archived 1 · skipped 1/)).toBeTruthy()
    expect(within(outcomes).getByText(/Working, blocked or asking \(working\)/)).toBeTruthy()
    // The spent plan is replaced by a fresh preview.
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
  })

  it('disables the primary button when nothing would be archived', async () => {
    preview.mockResolvedValue({ ...makePreview(), willArchive: [] })
    render(<ArchivePreviewOverlay projectId="d1" onClose={() => {}} />)
    const button = await screen.findByRole('button', { name: 'Archive 0 panes' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows a load error instead of spinning forever', async () => {
    preview.mockRejectedValue(new Error('main not ready'))
    render(<ArchivePreviewOverlay projectId="d1" onClose={() => {}} />)
    expect((await screen.findByRole('alert')).textContent).toContain('main not ready')
  })

  it('closes on Escape', async () => {
    const onClose = vi.fn()
    render(<ArchivePreviewOverlay projectId="d1" onClose={onClose} />)
    await screen.findByText('Will archive (2)')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('the host opens on openArchivePreview, scoped to the given project', async () => {
    render(<ArchivePreviewHost />)
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => openArchivePreview('d1'))
    expect(await screen.findByRole('dialog', { name: 'Archive idle panes' })).toBeTruthy()
    expect(preview).toHaveBeenCalledWith({ projectId: 'd1' })
  })
})
