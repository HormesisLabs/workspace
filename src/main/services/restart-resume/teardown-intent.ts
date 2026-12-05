/**
 * What the human is doing when the teardown guard asks: quitting, or
 * restarting (relaunch, install). The guard words its buttons from this and,
 * on "Wait for runs to finish", performs exactly this intent later.
 *
 * Every restart path sets its intent here BEFORE app.quit(), so the before-quit
 * guard (which cannot know who called it) can defer or cancel it correctly:
 * a cancelled restart must not relaunch on the next quit, and a deferred
 * install must still install.
 */
import { app } from 'electron'

export type TeardownIntent = { label: 'quit' | 'restart'; perform: () => void }

let current: TeardownIntent | null = null
let relaunchOnQuit = false
let updateInstallOnQuit: (() => void) | null = null

/** The intent the guard should word and defer. Plain quit when none was set. */
export function currentTeardownIntent(): TeardownIntent {
  return current ?? { label: 'quit', perform: () => app.quit() }
}

export function setTeardownIntent(intent: TeardownIntent): void {
  current = intent
}

/** The human cancelled: forget the restart, so a later plain quit stays a quit. */
export function clearTeardownIntent(): void {
  current = null
  relaunchOnQuit = false
  updateInstallOnQuit = null
}

/** Ask the usual busy-agent question and flush sessions before invoking the
 * updater. Calling quitAndInstall first lets Squirrel race the async guard. */
export function requestUpdateInstall(install: () => void): void {
  const perform = () => { updateInstallOnQuit = install; app.quit() }
  relaunchOnQuit = false
  setTeardownIntent({ label: 'restart', perform })
  perform()
}

/** Called only at will-quit, after the main process has completed teardown. */
export function takeUpdateInstallOnQuit(): (() => void) | null {
  const install = updateInstallOnQuit
  updateInstallOnQuit = null
  return install
}

/** Relaunch through the guarded quit path (never app.exit, which skips the
 *  guard and every teardown step). will-quit relaunches when this quit goes through. */
export function requestRelaunch(): void {
  updateInstallOnQuit = null
  setTeardownIntent({ label: 'restart', perform: () => { relaunchOnQuit = true; app.quit() } })
  relaunchOnQuit = true
  app.quit()
}

/** Read-and-clear, from will-quit: relaunch only if a restart was asked for
 *  and not cancelled since. */
export function takeRelaunchOnQuit(): boolean {
  const r = relaunchOnQuit
  relaunchOnQuit = false
  return r
}

/** Test seam. */
export function __resetTeardownIntent(): void { clearTeardownIntent() }
