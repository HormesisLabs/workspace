import { render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAutoReveal, ROW_APPEAR_GRACE_MS } from './auto-reveal'

/**
 * The reveal that "didn't work in Projects": the row is often one frame
 * BEHIND the active-tab change — the destination project's tree renders (and
 * its ancestor folders expand) just after the trigger — and the old hook
 * gated on presence at trigger time, silently dropping exactly those reveals.
 * These pin the retry window and the collapsed-project fallback.
 */

function Harness({
  getRow,
  getFallbackRow,
  tabId,
}: {
  getRow: (tabId: string) => HTMLElement | null
  getFallbackRow?: (tabId: string) => HTMLElement | null
  tabId: string
}) {
  useAutoReveal({
    enabled: true,
    activeTabId: tabId,
    activationSource: 'human',
    getRow,
    getFallbackRow,
  })
  return null
}

function rowEl(): HTMLElement {
  const el = document.createElement('div')
  el.scrollIntoView = vi.fn()
  return el
}

describe('useAutoReveal — rows that arrive late', () => {
  it('scrolls a row that appears AFTER the trigger (tree rendered a beat behind)', async () => {
    const row = rowEl()
    let present = false
    render(<Harness tabId="t1" getRow={() => (present ? row : null)} />)
    expect(row.scrollIntoView).not.toHaveBeenCalled()
    // The tree finishes rendering ~a frame later.
    setTimeout(() => {
      present = true
    }, 40)
    await waitFor(() => expect(row.scrollIntoView).toHaveBeenCalled(), { timeout: 2000 })
  })

  it('falls back to the PROJECT row when the tab row never comes (collapsed project)', async () => {
    const projectRow = rowEl()
    render(
      <Harness tabId="t1" getRow={() => null} getFallbackRow={() => projectRow} />,
    )
    await waitFor(() => expect(projectRow.scrollIntoView).toHaveBeenCalled(), {
      // the fallback fires only once the appear-grace expires
      timeout: ROW_APPEAR_GRACE_MS + 2000,
    })
  })

  it('never scrolls anything for an agent-driven activation, however long it waits', async () => {
    const row = rowEl()
    function AgentHarness() {
      useAutoReveal({
        enabled: true,
        activeTabId: 't1',
        activationSource: 'agent',
        getRow: () => row,
      })
      return null
    }
    render(<AgentHarness />)
    await new Promise((r) => setTimeout(r, 150))
    expect(row.scrollIntoView).not.toHaveBeenCalled()
  })
})
