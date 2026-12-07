import { EventEmitter } from 'events'
import { beforeEach, expect, it, vi } from 'vitest'
import { usePlatform } from './platform.testutil'

const f = vi.hoisted(() => ({ signing: vi.fn(), exec: vi.fn(), check: vi.fn() }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('events')
  return { app: { getPath: () => '/Applications/Test.app/Contents/MacOS/Test' }, autoUpdater: Object.assign(new EventEmitter(), { checkForUpdates: f.check }) }
})
vi.mock('./code-signing', () => ({ codeSigningState: f.signing, bundlePathOf: () => '/Applications/Test.app' }))
vi.mock('child_process', async (original) => {
  const real = await original<typeof import('child_process')>()
  const { promisify } = await import('util')
  Object.assign(f.exec, { [promisify.custom]: (...args: unknown[]) => new Promise((resolve, reject) => f.exec(...args, (err: Error | null, stdout: string, stderr: string) => err ? reject(err) : resolve({ stdout, stderr }))) })
  const api = { ...real, execFile: f.exec }
  return { ...api, default: api }
})
import { autoUpdater } from 'electron'
import { assertTeamRequirement, verifyMacUpdate } from './update-signature'
const native = autoUpdater as unknown as EventEmitter
// Actual `codesign -d -r- /Applications/Hormesis Workspace.app` output.
const requirement = 'designated => identifier "com.hormesislabs.workspace" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = TEAMID0000'
it.each([requirement, requirement.replace('= TEAMID0000', '= "TEAMID0000"')])('accepts the actual Team ID with or without quotes: %s', line => {
  expect(() => assertTeamRequirement(line, 'TEAMID0000')).not.toThrow()
})
it.each(['XXXXXXXXXX', '"XXXXXXXXXX"', 'TEAMID0000EXTRA', 'PREFIXTEAMID0000', '"TEAMID0000EXTRA"', '"TEAMID0000"EXTRA', '"TEAMID0000', 'TEAMID0000"'])('refuses different, partial or malformed Team ID: %s', team => {
  expect(() => assertTeamRequirement(requirement.replace('= TEAMID0000', `= ${team}`), 'TEAMID0000')).toThrow(/Team ID/)
})
usePlatform('darwin') // the updater is macOS-only by design; these tests are about that behaviour
beforeEach(() => {
  vi.clearAllMocks()
  native.removeAllListeners()
  f.signing.mockResolvedValue({ signed: true, teamId: 'TEAMID0000', authority: 'Developer ID Application: Example (TEAMID0000)' })
  f.exec.mockImplementation((_file, _args, _options, cb) => cb(null, '', requirement))
})
it('requires the running Team ID and rejects alternate-team disjunctions', () => {
  expect(() => assertTeamRequirement(requirement, 'TEAMID0000')).not.toThrow()
  expect(() => assertTeamRequirement(requirement, 'XXXXXXXXXX')).toThrow(/Team ID/)
  expect(() => assertTeamRequirement(requirement + ' or true', 'TEAMID0000')).toThrow(/Team ID/)
})
it('does not resolve until native Squirrel validates the candidate', async () => {
  let finished = false
  const result = verifyMacUpdate().then(() => { finished = true })
  await vi.waitFor(() => expect(f.check).toHaveBeenCalledOnce())
  expect(finished).toBe(false)
  native.emit('update-downloaded')
  await result
  expect(finished).toBe(true)
  expect(native.listenerCount('error')).toBe(0)
})
it('rejects native signature mismatch and cleans its listeners', async () => {
  const result = verifyMacUpdate()
  const assertion = expect(result).rejects.toThrow('signature mismatch')
  await vi.waitFor(() => expect(f.check).toHaveBeenCalledOnce())
  native.emit('error', new Error('signature mismatch'))
  await assertion
  expect(native.listenerCount('update-downloaded')).toBe(0)
})
it('rejects unsigned running apps without invoking native staging', async () => {
  f.signing.mockResolvedValue({ signed: false })
  await expect(verifyMacUpdate()).rejects.toThrow(/Developer ID/)
  expect(f.check).not.toHaveBeenCalled()
})
