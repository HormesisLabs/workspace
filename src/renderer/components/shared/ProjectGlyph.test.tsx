import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectGlyph, projectLetter, tileColor } from './ProjectGlyph'
import { SidebarProjectTile } from '../sidebar/SidebarProjectTile'
import { HomeDockHeader } from '../../layouts/HomeDockHeader'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { useDomainStore } from '../../stores/domainStore'
import type { Domain } from '../../../shared/types'

/** HW#111: one project glyph beside agent names — icon, else the sidebar's letter tile, else a neutral dot. */
afterEach(() => { cleanup(); useDomainStore.setState({ domains: [] }) })
const billy = { id: 'd-billy', name: 'BirdBite', iconDataUrl: 'data:image/png;base64,AAAA', colorId: null } as unknown as Domain
const lograven = { id: 'd-log', name: 'LogRaven', iconDataUrl: null, colorId: null } as unknown as Domain

describe('ProjectGlyph', () => {
  it('image when the project has one; letter tile in the sidebar colour when not; neutral dot without a project', () => {
    const { container, rerender } = render(<ProjectGlyph project={billy} />)
    expect(container.querySelector('.project-glyph')).toHaveAttribute('data-kind', 'image')
    rerender(<ProjectGlyph project={lograven} />)
    const tile = container.querySelector('.project-glyph')!
    expect(tile).toHaveAttribute('data-kind', 'letter')
    expect(tile).toHaveTextContent('L')
    expect(tileColor('LogRaven')).toMatch(/^hsl\(/)
    rerender(<ProjectGlyph project={null} />)
    expect(container.querySelector('.project-glyph')).toHaveAttribute('data-kind', 'none')
  })
  it('a broken image falls back to the letter tile', () => {
    const { container } = render(<ProjectGlyph project={billy} />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('.project-glyph')).toHaveAttribute('data-kind', 'letter')
  })
  it('the sidebar tile is the same component, so the fallbacks never differ', () => {
    const { container } = render(<SidebarProjectTile project={lograven} />)
    expect(container.querySelector('.project-glyph.sidebar-project-tile')).toHaveTextContent(projectLetter('LogRaven'))
  })
})

describe('dock title', () => {
  it('shows the tab project glyph left of the name, outside the editable field, while renaming', () => {
    useDomainStore.setState({ domains: [lograven] })
    const t: TerminalTab = { id: 't1', domainId: 'd-log', cwd: '/w', title: 'Lead', tree: { kind: 'leaf', id: 'p1', sessionId: 's1', paneKind: 'claude', title: 'Lead' }, activePaneId: 'p1' } as TerminalTab
    useTerminalStore.setState({ tabs: { t1: t } } as never)
    ;(window as unknown as { workspace: unknown }).workspace = { tabs: { renamePane: vi.fn(async () => {}) } }
    const { container } = render(<HomeDockHeader terminal={{ tabId: 't1', paneId: 'p1', title: 'Lead' }} />)
    const header = container.querySelector('header')!
    expect(header.firstElementChild).toHaveClass('project-glyph')
    act(() => { fireEvent.click(screen.getByTitle('Rename agent')) })
    const field = screen.getByRole('textbox', { name: 'Agent name' })
    expect(header.firstElementChild).toHaveClass('project-glyph')
    expect(field.contains(header.firstElementChild)).toBe(false)
    expect((field as HTMLInputElement).value).toBe('Lead')
  })
})
