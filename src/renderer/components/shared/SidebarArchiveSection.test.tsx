/** hr-live-2 §15: ARCHIVE uses the shared section header — the same chevron, label and count column as RECENT /
 *  PROJECTS / WORK — and sits last, below WORK. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SidebarArchiveSection } from './SidebarArchiveSection'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('renders the shared section header with the archived count in the count column, and toggles the list', async () => {
  vi.stubGlobal('workspace', { listDomains: async () => [{ id: 'a', name: 'Live', isActive: true }, { id: 'b', name: 'OldSite', isActive: false, trashedAt: null }, { id: 'c', name: 'Gone', isActive: false, trashedAt: '2026-01-01' }], onDomainsUpdated: () => () => {} })
  render(<SidebarArchiveSection />)
  const toggle = await screen.findByRole('button', { name: /Archive/ })
  const head = toggle.closest('.sidebar-section-head')!
  expect(head).not.toBeNull()
  expect(head.querySelector('.sidebar-section-count')).toHaveTextContent('1')
  expect(toggle.querySelector('svg')).not.toBeNull()
  expect(screen.queryByText('OldSite')).toBeNull()
  fireEvent.click(toggle)
  await waitFor(() => expect(screen.getByText('OldSite')).toBeInTheDocument())
})

it('the sidebar mounts WORK before ARCHIVE (§15 order: RECENT, PROJECTS, WORK, ARCHIVE)', () => {
  const src = readFileSync(resolve(__dirname, '../../layouts/WorkspaceLayout.tsx'), 'utf8')
  expect(src.indexOf('className="home-work-sidebar-slot"')).toBeGreaterThan(0)
  expect(src.indexOf('<SidebarArchiveSection />')).toBeGreaterThan(src.indexOf('className="home-work-sidebar-slot"'))
})
