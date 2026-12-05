import { expect, it } from 'vitest'
import { PtyOutputAudience } from './pty-output-audience'

it('routes each stream only to its owning windows and preserves retained hidden terminals', () => {
  const a = new PtyOutputAudience()
  a.report(1, 'pane-a', true)
  a.report(2, 'pane-b', true)
  expect([1, 2, 3].filter(w => a.contains(w, 'pane-a'))).toEqual([1])
  a.report(1, 'pane-a', false)
  expect(a.contains(1, 'pane-a')).toBe(true)
  expect(a.visible('pane-a')).toBe(false)
  a.report(2, 'pane-a', true)
  expect(a.visible('pane-a')).toBe(true)
  a.forgetWindow(2)
  expect(a.visible('pane-a')).toBe(false)
  expect(a.contains(2, 'pane-a')).toBe(false)
  a.forgetSession('pane-a')
  expect(a.contains(1, 'pane-a')).toBe(false)
})
