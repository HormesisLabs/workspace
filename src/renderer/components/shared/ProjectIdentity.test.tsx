import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ProjectIdentity, projectInitials } from './ProjectIdentity'

const base = { name: 'BirdBite', icon: null, iconDataUrl: null, colorId: null }

it('shows the configured icon beside the readable name', () => {
  const { container } = render(<ProjectIdentity project={{ ...base, iconDataUrl: 'data:image/png;base64,AAAA' }} />)
  expect(screen.getByText('BirdBite')).toHaveAttribute('title', 'BirdBite')
  expect(container.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,AAAA')
})

it('falls back from a broken image to the monogram instead of an empty box', () => {
  const { container } = render(<ProjectIdentity project={{ ...base, iconDataUrl: 'data:image/png;base64,broken' }} />)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('.project-identity-icon .project-monogram')).toHaveAttribute('data-initials', 'BB')
  // The initials are drawn by CSS, never DOM text: whatever reads the identity's text still gets exactly the name.
  expect(container.textContent).toBe('BirdBite')
})

it('uses a configured emoji, then a monogram on the project colour, neutral when it has none', () => {
  const emoji = render(<ProjectIdentity project={{ ...base, icon: '🧾' }} />)
  expect(emoji.getByText('🧾')).toBeInTheDocument()
  emoji.unmount()
  const coloured = render(<ProjectIdentity project={{ ...base, colorId: 'teal' }} />)
  const tile = coloured.container.querySelector<HTMLElement>('.project-monogram')!
  expect(tile).toHaveAttribute('data-coloured')
  expect(tile.style.getPropertyValue('--monogram-rgb')).toMatch(/^\d+ \d+ \d+$/)
  coloured.unmount()
  // No colour of its own: a neutral tile, never amber (map-project-identity.test: no identity nobody chose).
  const { container } = render(<ProjectIdentity project={base} />)
  expect(container.querySelector('.project-monogram')).not.toHaveAttribute('data-coloured')
  expect(container.querySelector('.project-identity-icon')).toHaveAttribute('data-icon-kind', 'monogram')
})

it('takes up to two initials from words and camel-case humps', () => {
  expect(['HormesisWorkspace', 'Pine Research', 'DomOrbit', 'HomeroomFIN', 'GameBook', 'api', 'BirdBite', '/Users/x/removed-repo', '  ', 'été à paris'].map(projectInitials))
    .toEqual(['HW', 'PR', 'DO', 'HF', 'GB', 'A', 'BB', 'RR', '?', 'ÉÀ'])
})

it('names an unknown project rather than showing an icon alone', () => {
  render(<ProjectIdentity project={null} fallbackName="/Users/x/removed-repo" />)
  expect(screen.getByText('/Users/x/removed-repo')).toBeInTheDocument()
})
