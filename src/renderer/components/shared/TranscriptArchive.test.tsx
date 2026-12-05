import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TranscriptArchiveHealth, TranscriptArchiveSettings } from './TranscriptArchive'
import { TRANSCRIPT_ARCHIVE_DEFAULTS } from '../../../shared/transcript-archive'
let policy = { ...TRANSCRIPT_ARCHIVE_DEFAULTS }
const status = { archivedBytes: 2e9, savedBytes: 1.8e9, failures: 1, mergedSplits: 1, lastRun: 1, paused: false, activeDaysRecorded: 12 }
const api = { status: vi.fn(async () => ({ policy, status })), setPolicy: vi.fn(async (p: Record<string, unknown>) => (policy = { ...policy, ...p })), dryRun: vi.fn(async () => [{ path: '/test/projects/session.jsonl', bytes: 1e9, level: 9, idleActiveDays: 8 }]) }
beforeEach(() => { policy = { ...TRANSCRIPT_ARCHIVE_DEFAULTS, enabled: false }; vi.clearAllMocks(); vi.stubGlobal('workspace', { transcriptArchive: api }) })
afterEach(() => vi.unstubAllGlobals())
it('starts off, offers only active-day choices and saves explicit opt-in', async () => {
  render(<TranscriptArchiveSettings />)
  const toggle = screen.getByRole('button', { name: /^Archive old agent logs/ })
  await waitFor(() => expect(toggle).toHaveTextContent('Off'))
  const age = screen.getByRole('combobox', { name: 'Archive after days without use' })
  expect(age).toHaveValue('7')
  expect(age).toBeDisabled()
  expect(screen.getAllByRole('option').map(o => (o as HTMLOptionElement).value)).toEqual(['2', '3', '7', '14', '30'])
  expect(screen.queryByRole('spinbutton')).toBeNull()
  fireEvent.click(toggle)
  await waitFor(() => expect(api.setPolicy).toHaveBeenCalledWith({ enabled: true }))
  await waitFor(() => expect(toggle).toHaveTextContent('On'))
  expect(age).toBeEnabled()
  fireEvent.change(age, { target: { value: '14' } })
  await waitFor(() => expect(api.setPolicy).toHaveBeenCalledWith({ afterActiveDays: 14 }))
  expect(screen.getByText(/Days away don't count/)).toBeVisible()
  expect(screen.getByText(/Leads and agents on the map are never archived/)).toBeVisible()
})
it('previews candidate sizes and active days without exposing compression levels', async () => {
  render(<TranscriptArchiveSettings />)
  fireEvent.click(screen.getByRole('button', { name: 'Preview archive candidates' }))
  await screen.findByText('1 transcripts · 1.00 GB eligible')
  expect(screen.getByText(/8 of your active days/)).toBeVisible()
  expect(screen.queryByText(/gzip -/)).toBeNull()
})
it('Health reports Off instead of pending work, along with the returned active-day threshold', async () => {
  render(<TranscriptArchiveHealth />)
  await screen.findByText('Off')
  expect(screen.getByText('Archive after 7 of your active days')).toBeVisible()
  expect(screen.queryByText('First run pending')).toBeNull()
})
it('Health uses the returned policy rather than a fixed threshold', async () => {
  policy = { ...policy, enabled: true, afterActiveDays: 14 }
  render(<TranscriptArchiveHealth />)
  await screen.findByText('Archive after 14 of your active days')
  expect(screen.getByText('2.00 GB archived · 1.80 GB estimated saved · 1 failures')).toBeVisible()
  expect(screen.getByText(/Last run/)).toBeVisible()
  expect(screen.getByText('1 split transcript merged')).toBeVisible()
})
