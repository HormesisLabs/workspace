import log from 'electron-log/main'
import { app } from 'electron'
import { join } from 'path'
import { redactLogData } from './secrets/redactor'

// ── Configure electron-log ──────────────────────────────────
// File: ~/Library/Logs/HormesisWorkspace/main.log on macOS
// Renderer process logs auto-bridge through preload (see preload/index.ts).

let initialized = false

// Tests never call initLogger(), and electron-log's DEFAULT file path is the real app's log
// (~/Library/Logs/<productName>/main.log). Every vitest run appended its fixtures there — the
// governor's "RED: 5 GB free on disk" test lines read as the founder's machine (201).
if (process.env.VITEST) log.transports.file.level = false

// 306: every log line, from every scope and the renderer bridge, is redacted of stored secret values before any
// transport writes it. Free while nothing is stored.
// electron-log's main instance always has hooks; plain-Node tool bundles (the delivery-soak installer) stub it without.
log.hooks?.push((message) => {
  const data = redactLogData(message.data)
  return data === message.data ? message : { ...message, data }
})

export function initLogger(): void {
  if (initialized) return
  initialized = true

  log.transports.file.resolvePathFn = () =>
    join(app.getPath('logs'), 'main.log')

  log.transports.file.level = 'debug'
  log.transports.file.maxSize = 5 * 1024 * 1024 // 5 MB before rotating
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {scope} {text}'

  log.transports.console.format = '{h}:{i}:{s} [{scope}] {text}'
  log.transports.console.level = 'info'

  // Allow renderer to call electron-log via IPC
  log.initialize()

  // Redirect uncaught errors to log
  log.errorHandler.startCatching({
    showDialog: false,
    onError({ error }) {
      log.scope('uncaught').error(error)
    },
  })

  log.scope('main').info(`Logger ready — writing to ${log.transports.file.getFile().path}`)
}

export function getLogger(scope?: string) {
  return scope ? log.scope(scope) : log
}

export function getLogPath(): string {
  return log.transports.file.getFile().path
}
