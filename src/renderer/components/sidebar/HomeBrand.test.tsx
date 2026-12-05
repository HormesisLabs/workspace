import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { HomeBrand } from './HomeBrand'

it('is the one labelled Home destination, marks Home as current, and opens it by click or keyboard', () => {
  const onOpen = vi.fn()
  const { rerender } = render(<HomeBrand variant="expanded" open={false} onOpen={onOpen} />)
  const brand = screen.getByRole('button', { name: 'Hormesis Workspace — Home' })
  // 729 (founder): the brand reads its name again; the label keeps 557's point (it opens Home) and contains the visible
  // words, so voice control's "click Hormesis Workspace" finds it. Fit and the no-ellipsis rule: brand-fit.729.layout.
  expect(brand).toHaveTextContent(/^Hormesis Workspace$/)
  expect(brand).toHaveAttribute('title', 'Hormesis Workspace — Home')
  expect(brand).not.toHaveAttribute('aria-current')
  expect(brand.querySelector('svg')).not.toBeNull() // the existing Sigil asset
  fireEvent.click(brand)
  expect(onOpen).toHaveBeenCalledTimes(1)
  brand.focus()
  expect(document.activeElement).toBe(brand)
  expect(brand.tagName).toBe('BUTTON') // native Enter/Space activation
  rerender(<HomeBrand variant="expanded" open onOpen={onOpen} />)
  expect(screen.getByRole('button', { name: 'Hormesis Workspace — Home' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('button', { name: 'Hormesis Workspace — Home' })).toHaveAttribute('data-selected', 'true')
})

it('shows only the mark in the collapsed rail', () => {
  render(<HomeBrand variant="rail" open={false} onOpen={vi.fn()} />)
  const brand = screen.getByRole('button', { name: 'Hormesis Workspace — Home' })
  expect(brand).toHaveTextContent(/^$/)
  expect(brand).toHaveAttribute('data-variant', 'rail')
})
