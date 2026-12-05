import { expect, it } from 'vitest'
import { codexStartScreen } from './codex-start-screen'

it('redacts token-shaped strings before clipping the last visible lines', () => {
  expect(codexStartScreen(['loading', 'sk-example-123456789012345678901234567890', 'password: shortsecret']))
    .not.toMatch(/123456|shortsecret/)
  expect(codexStartScreen(['loading', 'token: sk-example-1234567890', '123456789012345678901234567890']))
    .not.toMatch(/123456/)
  expect(codexStartScreen(['', '  Choose an option ', ''])).toBe('Choose an option')
  expect(codexStartScreen([])).toBe('Startup screen has not cleared')
})
