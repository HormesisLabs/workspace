import { describe, it, expect } from 'vitest'
import { parseGithubRepo } from './github'

describe('parseGithubRepo', () => {
  it('parses SSH remotes', () => {
    expect(parseGithubRepo('git@github.com:alexmo/BirdBite.git')).toBe('alexmo/BirdBite')
  })

  it('parses HTTPS remotes with .git', () => {
    expect(parseGithubRepo('https://github.com/alexmo/BirdBite.git')).toBe('alexmo/BirdBite')
  })

  it('parses HTTPS remotes without .git', () => {
    expect(parseGithubRepo('https://github.com/alexmo/HormesisWorkspace')).toBe(
      'alexmo/HormesisWorkspace',
    )
  })

  it('tolerates trailing whitespace/newline (git output)', () => {
    expect(parseGithubRepo('https://github.com/alexmo/BirdBite.git\n')).toBe('alexmo/BirdBite')
  })

  it('handles repo names with dots and hyphens', () => {
    expect(parseGithubRepo('git@github.com:org/my-cool.repo.git')).toBe('org/my-cool.repo')
  })

  it('tolerates a trailing slash', () => {
    expect(parseGithubRepo('https://github.com/alexmo/BirdBite/')).toBe('alexmo/BirdBite')
  })

  it('returns null for non-github remotes', () => {
    expect(parseGithubRepo('git@gitlab.com:org/repo.git')).toBeNull()
    expect(parseGithubRepo('https://bitbucket.org/org/repo.git')).toBeNull()
    expect(parseGithubRepo('')).toBeNull()
  })
})
