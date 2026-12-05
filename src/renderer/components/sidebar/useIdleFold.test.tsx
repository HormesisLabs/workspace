import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useIdleFold } from './useIdleFold'
import { FOLD_HOLD_MS } from './idle-roll-up'
import type { TerminalTab } from '../../stores/terminalStore'
import type { AgentPaneState } from '../../../shared/agent-busy'

const tab = (id: string): TerminalTab => ({ id, domainId: 'd', cwd: '/w', title: id, tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s`, paneKind: 'claude' } as TerminalTab['tree'], activePaneId: `${id}-p` })
const tabs = ['sam', 'kip', 'mia', 'rex'].map(tab)
function Group({ states }: { states: Record<string, AgentPaneState> }) {
  const { fold, handlers } = useIdleFold(tabs, states, {})
  return <div data-testid="group" {...handlers}>{fold.shown.map(t => <span key={t.id}>{t.id}</span>)}<i data-testid="hidden">{fold.hidden}</i></div>
}
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('useIdleFold', () => {
  it('does not fold or unfold a row while the pointer is inside the group; applies on leave', () => {
    const idle: Record<string, AgentPaneState> = { 'sam-s': 'working', 'kip-s': 'idle', 'mia-s': 'idle', 'rex-s': 'idle' }
    const r = render(<Group states={idle} />)
    expect(screen.getByTestId('hidden')).toHaveTextContent('2')
    fireEvent.pointerEnter(screen.getByTestId('group'))
    // Mia starts working under the pointer: her row must not appear yet.
    r.rerender(<Group states={{ ...idle, 'mia-s': 'working' }} />)
    expect(screen.queryByText('mia')).toBeNull()
    expect(screen.getByTestId('hidden')).toHaveTextContent('2')
    fireEvent.pointerLeave(screen.getByTestId('group'))
    expect(screen.getByText('mia')).toBeInTheDocument()
    expect(screen.getByTestId('hidden')).toHaveTextContent('1')
  })
  it('holds for FOLD_HOLD_MS after a press inside, then applies', () => {
    vi.useFakeTimers()
    const idle: Record<string, AgentPaneState> = { 'sam-s': 'working', 'kip-s': 'idle', 'mia-s': 'idle', 'rex-s': 'idle' }
    const r = render(<Group states={idle} />)
    fireEvent.pointerDown(screen.getByTestId('group'))
    r.rerender(<Group states={{ ...idle, 'rex-s': 'working' }} />)
    expect(screen.queryByText('rex')).toBeNull()
    act(() => { vi.advanceTimersByTime(FOLD_HOLD_MS + 10) })
    expect(screen.getByText('rex')).toBeInTheDocument()
  })
})
