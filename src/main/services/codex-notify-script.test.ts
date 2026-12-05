import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { codexNotifyScript } from './codex-notify-script'

function notify(type: string, message: string) {
  let body: Record<string, unknown> = {}
  runInNewContext(codexNotifyScript('/key', 7020), {
    process: { env: { HORMESIS_PANE_ID: 'pty-session' }, argv: ['node', 'notify', JSON.stringify({ type, 'last-assistant-message': message })], cwd: () => '/repo', exit: () => {} },
    require: (name: string) => name === 'fs'
      ? { readFileSync: () => 'key' }
      : { request: () => ({ on: () => {}, end: (raw: string) => { body = JSON.parse(raw) } }) },
  })
  return body
}

it('preserves the final verdict beyond the short toast preview', () => {
  const message = 'Review details. '.repeat(30) + '\nVERDICT: PASS'
  const body = notify('agent-turn-complete', message)
  expect(body.lastMessage).toBe(message)
  expect(String(body.detail).length).toBeLessThan(205)
  expect(body.paneId).toBe('pty-session')
  expect(body.kind).toBe('stop')
})

it('does not treat an unknown notification as successful turn completion', () => {
  expect(notify('other-event', 'still working').kind).not.toBe('stop')
})
