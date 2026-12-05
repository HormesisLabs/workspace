import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { BUG_REPORT_ADDRESS, bugReportMailto } from '../../shared/bug-report'
import { ErrorBoundary } from './ErrorBoundary'

/** 401: the crash screen offers "Report a bug": a mail draft with the empty template, never the error's own text. */
const Boom = (): never => { throw new Error('ENOENT: /Users/dana/Work/BirdBite/secret.json') }

afterEach(cleanup)

describe('401: crash screen', () => {
  it('has a Report a bug link to the mail draft, beside Try again and Reload app', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { getByText } = render(<ErrorBoundary><Boom /></ErrorBoundary>)
    quiet.mockRestore()
    expect(getByText('Try again')).toBeTruthy()
    expect(getByText('Reload app')).toBeTruthy()
    const link = getByText('Report a bug') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe(bugReportMailto(null))
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('href')).toContain(`mailto:${BUG_REPORT_ADDRESS}?`)
  })

  it('the link does not carry the error message or its path', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { getByText } = render(<ErrorBoundary><Boom /></ErrorBoundary>)
    quiet.mockRestore()
    const href = decodeURIComponent((getByText('Report a bug') as HTMLAnchorElement).getAttribute('href')!)
    expect(href).not.toContain('ENOENT')
    expect(href).not.toContain('dana')
    expect(href).not.toContain('BirdBite')
  })
})
