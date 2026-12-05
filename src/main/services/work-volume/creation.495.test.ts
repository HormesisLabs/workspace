import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, lstatSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const f = vi.hoisted(() => ({ root: '' }))
vi.mock('./disk', () => ({ isSsdWorkPath: () => true, safeWorkPath: () => true }))
import { captureWorkDrive, assertWorkDrive } from './creation'
afterEach(() => rmSync(f.root, { recursive: true, force: true }))
it.each(['mount', 'directory', 'symlink'])('495 detects replaced %s identity before success', (kind) => {
  f.root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-495-identity-')))
  const volume = join(f.root, 'volume'), target = join(volume, 'tree')
  mkdirSync(target, { recursive: true })
  const drive = captureWorkDrive(volume), made = lstatSync(target)
  assertWorkDrive(drive, target, made)
  if (kind === 'mount') { renameSync(volume, join(f.root, 'old')); mkdirSync(target, { recursive: true }) }
  else { renameSync(target, join(volume, 'old')); if (kind === 'directory') mkdirSync(target); else symlinkSync(join(volume, 'old'), target) }
  expect(() => assertWorkDrive(drive, target, made)).toThrow(/mount, device or path changed/)
})
