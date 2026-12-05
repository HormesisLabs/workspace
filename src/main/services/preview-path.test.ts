import { describe, it, expect } from 'vitest'
import { salvageMissingPath } from './preview-path'

const ROOTS = [
  '/Users/x/Work/HormesisWorkspace',
  '/Users/x/Work/HomeroomMarketing',
]

const fsOf = (files: string[]) => (p: string) => files.includes(p)

describe('salvageMissingPath', () => {
  it('returns the path untouched when it exists', () => {
    const p = '/Users/x/Work/HormesisWorkspace/README.md'
    expect(salvageMissingPath(p, ROOTS, fsOf([p]))).toBe(p)
  })

  it('re-roots a mis-rooted absolute path onto the project that has it', () => {
    // The real incident: agent said Workspace, file lives in Marketing.
    const requested = '/Users/x/Work/HormesisWorkspace/demo-kit/CUE-CARD.txt'
    const actual = '/Users/x/Work/HomeroomMarketing/demo-kit/CUE-CARD.txt'
    expect(salvageMissingPath(requested, ROOTS, fsOf([actual]))).toBe(actual)
  })

  it('resolves a project-relative path against a root that has it', () => {
    const actual = '/Users/x/Work/HomeroomMarketing/demo-kit/CUE-CARD.txt'
    expect(salvageMissingPath('demo-kit/CUE-CARD.txt', ROOTS, fsOf([actual]))).toBe(actual)
  })

  it('prefers the longest surviving tail (most specific match)', () => {
    const requested = '/wrong/a/b/notes.md'
    const specific = '/Users/x/Work/HormesisWorkspace/a/b/notes.md'
    const loose = '/Users/x/Work/HomeroomMarketing/notes.md'
    expect(salvageMissingPath(requested, ROOTS, fsOf([specific, loose]))).toBe(specific)
  })

  it('returns the original when nothing matches anywhere', () => {
    const requested = '/nowhere/else/missing.txt'
    expect(salvageMissingPath(requested, ROOTS, fsOf([]))).toBe(requested)
  })
})
