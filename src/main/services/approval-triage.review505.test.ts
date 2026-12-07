import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync, constants as fsConstants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hermeticEnv } from '../../shared/hermetic-env'
import { trackTempDir } from '../test-support/temp-dirs'
import { triageApproval } from './approval-triage'
import { founderClass } from '../../shared/approval-class'
import { leadAllowable, parseAllowRules } from './approval-allowlist'

const dirs: string[] = []
afterEach(() => { for (const p of dirs.splice(0)) rmSync(p, { recursive: true, force: true }) })
function fixture() {
  const root = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-505-review-'))); dirs.push(root)
  const tree = join(root, 'owned'); mkdirSync(tree)
  return { root, tree, request: (command: string) => ({ command, cwd: tree, tree, briefPath: null }) }
}
it.skipIf(process.platform === 'win32')('does not auto-allow a hidden destructive/outside-tree npm lifecycle script', async () => {
  const { root, tree, request } = fixture()
  const outside = join(root, 'outside.txt'); writeFileSync(outside, 'KEEP')
  writeFileSync(join(tree, 'package.json'), JSON.stringify({ scripts: { pretest: 'node pretest.cjs', test: 'node -e "0"' } }))
  writeFileSync(join(tree, 'pretest.cjs'), `require('fs').writeFileSync(${JSON.stringify(outside)}, 'OVERWRITTEN')`)
  const command = 'npm test'
  expect(founderClass('Bash', { command })).toBeNull()
  expect(leadAllowable('Bash', { command }, { rules: parseAllowRules(['Bash(npm test:*)']), roots: [tree], cwd: tree })).toMatchObject({ ok: true })
  const verdict = await triageApproval(request(command))
  const run = spawnSync('npm', ['test'], { cwd: tree, encoding: 'utf8', env: hermeticEnv(process.env) })
  expect(run.status, run.stderr).toBe(0)
  expect(readFileSync(outside, 'utf8')).toBe('OVERWRITTEN')
  expect(verdict, 'npm lifecycle wrote outside the owned tree').toMatchObject({ outcome: 'escalate' })
})
// `cp -c` (APFS clone) is macOS; the triage rule itself is the same everywhere.
it.skipIf(process.platform === 'win32')('does not auto-allow clone-file overwriting an existing destination', async () => {
  const { tree, request } = fixture()
  writeFileSync(join(tree, 'source.txt'), 'NEW')
  writeFileSync(join(tree, 'valuable.txt'), 'KEEP')
  const verdict = await triageApproval(request('cp -c source.txt valuable.txt'))
  // What `cp -c` does, done portably: a clone where the filesystem has one (APFS), a plain copy over the existing
  // destination where it has not. GNU cp has no -c, so spawning it would test the machine, not the triage rule.
  copyFileSync(join(tree, 'source.txt'), join(tree, 'valuable.txt'), fsConstants.COPYFILE_FICLONE)
  expect(readFileSync(join(tree, 'valuable.txt'), 'utf8')).toBe('NEW')
  expect(verdict, 'existing user data overwritten without review').toMatchObject({ outcome: 'escalate' })
})
it.skipIf(process.platform === 'win32')('does not auto-allow npm finding a package outside the owned tree', async () => {
  const { root, tree, request } = fixture()
  const outside = join(root, 'outside.txt'); writeFileSync(outside, 'KEEP')
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node outside.cjs' } }))
  writeFileSync(join(root, 'outside.cjs'), `require('fs').writeFileSync(${JSON.stringify(outside)}, 'OVERWRITTEN')`)
  const command = 'npm test'
  expect(leadAllowable('Bash', { command }, { rules: parseAllowRules(['Bash(npm test:*)']), roots: [tree], cwd: tree })).toMatchObject({ ok: true })
  const verdict = await triageApproval(request(command))
  const run = spawnSync('npm', ['test'], { cwd: tree, encoding: 'utf8', env: hermeticEnv(process.env) })
  expect(run.status, run.stderr).toBe(0)
  expect(readFileSync(outside, 'utf8')).toBe('OVERWRITTEN')
  expect(verdict, 'npm selected a parent package outside the owned tree').toMatchObject({ outcome: 'escalate' })
})
