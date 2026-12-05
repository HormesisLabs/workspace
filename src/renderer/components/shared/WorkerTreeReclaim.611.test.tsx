import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { WorkerTreeReclaim } from './WorkerTreeReclaim'

it('previews one exact tree before execute, then reports measured free space and rescue', async () => {
  const row = { tree: '/copies/finished', eligible: true, reason: 'Rescue required', token: 'list-token', bytes: 1e9, owner: 'Worker' }
  const reclaimPreview = vi.fn(async () => ({ ...row, token: 'fresh-token' }))
  const reclaimExecute = vi.fn(async () => ({ ok: true, tree: row.tree, reason: 'Removed exact tree', rescue: '/rescue/receipt', deltaBytes: 0 }))
  window.workspace = { storage: { workerTrees: async () => [row], reclaimPreview, reclaimExecute } } as never
  render(<WorkerTreeReclaim />)
  fireEvent.click(screen.getByText('Review finished copies'))
  fireEvent.click(await screen.findByText('Preview removal'))
  const confirm = await screen.findByText('Free disk: remove finished copies (kept as rescue bundles)')
  expect(reclaimExecute).not.toHaveBeenCalled()
  fireEvent.click(confirm)
  await screen.findByText('Removed exact tree')
  expect(reclaimExecute).toHaveBeenCalledExactlyOnceWith(row.tree, 'fresh-token')
  await screen.findByText('Measured free-space change: 0.00 GB.')
  await screen.findByText('Rescue and recovery manifest: /rescue/receipt')
})
