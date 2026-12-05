import { describe, expect, it } from 'vitest'
import { cspHeadersFor } from './csp-headers'

const APP = "default-src 'self'; script-src 'self'"

describe('cspHeadersFor', () => {
  it('stamps the app policy on app and hw-file responses', () => {
    expect(cspHeadersFor('file:///C:/app/index.html', {}, APP)['Content-Security-Policy']).toEqual([APP])
    expect(cspHeadersFor('hw-file://local/C%3A/x.pdf', { 'Content-Type': ['application/pdf'] }, APP)).toEqual({
      'Content-Type': ['application/pdf'],
      'Content-Security-Policy': [APP],
    })
  })

  it('leaves the PDF viewer and other Chromium pages alone', () => {
    // The viewer page and the chrome://resources scripts it loads: with the app
    // policy on them every script was blocked and the PDF rendered blank.
    for (const url of [
      'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html',
      'chrome://resources/js/assert.js',
      'devtools://devtools/bundled/inspector.html',
    ]) {
      const own = { 'content-security-policy': ["script-src chrome://resources 'self'"] }
      expect(cspHeadersFor(url, own, APP)).toEqual(own)
      expect(cspHeadersFor(url, undefined, APP)).toEqual({})
    }
  })

  it('keeps a surface its own strict policy', () => {
    const h = cspHeadersFor('hw-surface://surface/a/1', { 'content-security-policy': ["default-src 'none'"] }, APP)
    expect(h).toEqual({ 'Content-Security-Policy': ["default-src 'none'"] })
  })

  it('does not exempt another extension, or a look-alike of the viewer id', () => {
    for (const url of [
      'chrome-extension://aapbdbdomjkkjkaonfhkkikfgjllcleb/index.html',
      'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjaix/index.html',
    ]) expect(cspHeadersFor(url, {}, APP)['Content-Security-Policy']).toEqual([APP])
  })

  it('does not exempt a look-alike scheme', () => {
    expect(cspHeadersFor('xchrome://x', {}, APP)['Content-Security-Policy']).toEqual([APP])
  })
})
