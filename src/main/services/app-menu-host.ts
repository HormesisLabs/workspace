import { app, BrowserWindow, clipboard, dialog, Menu, shell } from 'electron'
import { writeFile } from 'fs/promises'
import { cpus, totalmem } from 'os'
import { FEATURES } from '../../shared/feature-flags'
import type { BugFacts, Diagnostics } from '../../shared/bug-report'
import { appMenuTemplate, type MenuPorts } from './app-menu'
import { getLogger } from './logger'

/** 401: the Electron side of app-menu.ts. The facts are read here and nowhere else; see shared/bug-report.ts. */
const logger = getLogger('app-menu')

function facts(): BugFacts {
  return {
    version: app.getVersion(),
    platform: process.platform,
    osVersion: process.getSystemVersion(),
    chip: cpus()[0]?.model ?? '',
    arch: process.arch,
  }
}

function diagnostics(): Diagnostics {
  return {
    ...facts(),
    memoryGb: totalmem() / 1024 ** 3,
    cores: cpus().length,
    translated: app.runningUnderARM64Translation === true,
    uptimeMinutes: process.uptime() / 60,
    windows: BrowserWindow.getAllWindows().length,
    flags: Object.entries(FEATURES).filter(([, on]) => on === true).map(([name]) => name),
  }
}

const parent = (): BrowserWindow | null => {
  const w = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
  return w && !w.isDestroyed() ? w : null
}

const ports: MenuPorts = {
  facts,
  diagnostics,
  openExternal: (url) => shell.openExternal(url),
  copy: (text) => clipboard.writeText(text),
  async messageBox(opts) {
    const o = { type: 'info' as const, ...opts }
    const w = parent()
    return (w ? await dialog.showMessageBox(w, o) : await dialog.showMessageBox(o)).response
  },
  async saveDialog(opts) {
    const w = parent()
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts)
    return r.canceled || !r.filePath ? null : r.filePath
  },
  writeFile: (path, text) => writeFile(path, text, 'utf8'),
  reveal: (path) => shell.showItemInFolder(path),
  // The error is logged by name only: a write error's message carries the path the user chose.
  warn: (message, err) => logger.warn(message, err instanceof Error ? err.name : ''),
}
// 426: founder builds only. The recorder's modules load on the first click, not at startup.
if (FEATURES.founderTools) {
  ports.recordProfile = async () => {
    const [{ recordPerformanceProfile }, { profilePorts }] = await Promise.all([import('./perf-profile'), import('./perf-profile-host')])
    return recordPerformanceProfile(profilePorts(ports))
  }
}

/** Call once after `ready`. */
export function installAppMenu(): void {
  if (process.platform === 'darwin') {
    app.setAboutPanelOptions({
      copyright: 'Copyright © 2026 Hormesis Labs',
      credits: 'Licensed under the Apache License, Version 2.0.',
    })
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(process.platform, ports)))
}
