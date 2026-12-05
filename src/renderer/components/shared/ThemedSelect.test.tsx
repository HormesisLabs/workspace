import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ThemedSelect } from './ThemedSelect'
const options = [{ value: 'a', label: 'Run 2 · Active' }, { value: 'b', label: 'Run 1 · Completed' }]
it('opens a themed list, selects by keyboard and restores the closed combobox', () => {
  const change = vi.fn()
  render(<ThemedSelect label="Run" value="a" options={options} onChange={change} />)
  const trigger = screen.getByRole('combobox')
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  expect(screen.getByRole('listbox')).toHaveClass('bg-[rgb(var(--bg-panel))]')
  expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  expect(change).toHaveBeenCalledWith('b')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(trigger).toHaveFocus()
})
it('dismisses without changing selection and keeps popup Escape out of the canvas', () => {
  const change = vi.fn(), parent = vi.fn()
  render(<div onKeyDown={parent}><ThemedSelect label="Run" value="a" options={options} onChange={change} /></div>)
  const trigger = screen.getByRole('combobox')
  fireEvent.click(trigger)
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(parent).not.toHaveBeenCalled()
  expect(screen.queryByRole('listbox')).toBeNull()
  fireEvent.click(trigger)
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(change).not.toHaveBeenCalled()
})
it('supports pointer selection and typeahead', () => {
  const change = vi.fn()
  render(<ThemedSelect label="Run" value="a" options={options} onChange={change} />)
  const trigger = screen.getByRole('combobox')
  fireEvent.keyDown(trigger, { key: 'r' })
  fireEvent.click(screen.getByRole('option', { name: 'Run 1 · Completed' }))
  expect(change).toHaveBeenCalledWith('b')
})
