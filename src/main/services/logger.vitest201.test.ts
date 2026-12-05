import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-logger-test' } }))

/**
 * 201: a test run must never write the founder's real log. Tests never call initLogger(), and electron-log's
 * default path is ~/Library/Logs/<productName>/main.log — the governor's "RED: 5 GB free on disk" fixtures landed
 * there and read as the machine (log-probe.sh: 9 lines per janitor.test run before, 0 after).
 */
describe('logger under vitest', () => {
  it('has no file transport', async () => {
    await import('./logger')
    const log = (await import('electron-log/main')).default
    expect(log.transports.file.level).toBe(false)
  })
})
