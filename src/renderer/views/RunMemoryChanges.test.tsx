import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RunMemoryChanges } from './RunMemoryChanges'

it('does not display a previous run response after navigation', async () => {
  let finishOld!: (value: unknown) => void
  const request = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
    .mockResolvedValue({ proposals: [] })
  const original = window.workspace
  Object.assign(window, { workspace: { ...original, memory: { request } } })
  const view = render(<RunMemoryChanges runId="old" visible />)
  try {
    view.rerender(<RunMemoryChanges runId="new" visible />)
    await act(async () => {
      finishOld({ proposals: [{ id: 'old', status: 'accepted', change: { title: 'Stale finding', content: 'old', sources: [] } }] })
    })
    expect(request).toHaveBeenLastCalledWith({ action: 'list', params: { runId: 'new' } })
    expect(screen.queryByText(/Stale finding/)).toBeNull()
    view.rerender(<RunMemoryChanges runId="new" visible={false} />)
    expect(request).toHaveBeenCalledTimes(2)
  } finally { view.unmount(); Object.assign(window, { workspace: original }) }
})
