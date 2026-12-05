import { app, autoUpdater as nativeUpdater } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { bundlePathOf, codeSigningState } from './code-signing'

const exec = promisify(execFile)

/** Squirrel validates the candidate against the running app's designated
 * requirement. Require that requirement to bind the actual Developer ID Team,
 * then wait for native validation, not electron-updater's earlier ZIP event.
 * There is deliberately no environment-variable unsigned bypass here. */
export async function verifyMacUpdate(): Promise<void> {
  if (process.platform !== 'darwin') return
  const state = await codeSigningState()
  const bundle = bundlePathOf(app.getPath('exe'))
  if (!bundle || !state?.signed || !state.teamId || !/^[A-Z0-9]{10}$/.test(state.teamId) || !state.authority?.startsWith('Developer ID Application:')) {
    throw new Error('Public updates require a Developer ID signed running app')
  }
  await exec('/usr/bin/codesign', ['--verify', '--strict', bundle], { timeout: 15_000 })
  const { stdout, stderr } = await exec('/usr/bin/codesign', ['-d', '-r-', bundle], { timeout: 5_000 })
  assertTeamRequirement(`${stdout}\n${stderr}`, state.teamId)
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      nativeUpdater.removeListener('update-downloaded', done)
      nativeUpdater.removeListener('error', failed)
    }
    const done = () => { cleanup(); resolve() }
    const failed = (error: Error) => { cleanup(); reject(error) }
    const timer = setTimeout(() => failed(new Error('Timed out validating the update signature')), 120_000)
    nativeUpdater.once('update-downloaded', done)
    nativeUpdater.once('error', failed)
    try { nativeUpdater.checkForUpdates() } catch (error) { failed(error as Error) }
  })
}

export function assertTeamRequirement(text: string, teamId: string): void {
  const requirement = text.split('\n').find(line => line.startsWith('designated => ')) ?? ''
  // A disjunction could accept a different team. Developer ID's standard
  // requirement is a conjunction; unusual custom requirements fail closed.
  // codesign prints alphabetic Team IDs unquoted, and may quote other IDs.
  // Match the whole token, with either paired quotes or none, never a prefix.
  const teamRequirement = new RegExp(`(?:^|[\\s(])certificate leaf\\[subject\\.OU\\] = ("?)${teamId}\\1(?=[\\s)]|$)`)
  if (!/^[A-Z0-9]{10}$/.test(teamId) || /\bor\b/.test(requirement) || !requirement.includes('anchor apple generic') ||
      !teamRequirement.test(requirement)) {
    throw new Error(`Running app requirement does not bind Team ID ${teamId}`)
  }
}
