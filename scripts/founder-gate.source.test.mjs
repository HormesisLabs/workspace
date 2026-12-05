import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { sourceCommit } from './founder-gate.mjs'
import { hermeticEnv } from './hermetic-env.mjs'

test('717: a clean tree names its commit; a changed, untracked-file or unreadable one names none', () => {
  const root = mkdtempSync(join(tmpdir(), 'hw-717-source-'))
  try {
    assert.equal(sourceCommit(root), '')
    const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env: hermeticEnv(process.env) }).trim()
    git('init', '-q'); writeFileSync(join(root, 'f'), 'a'); writeFileSync(join(root, '.gitignore'), 'ignored/\n'); git('add', 'f', '.gitignore')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'one')
    const head = git('rev-parse', 'HEAD')
    assert.equal(sourceCommit(root), head)
    // 349 RC review (the agent): an untracked file in a packaged folder is built too, so no commit names the build.
    mkdirSync(join(root, 'resources', 'agent-handbook'), { recursive: true })
    writeFileSync(join(root, 'resources', 'agent-handbook', 'extra.md'), 'x')
    assert.equal(sourceCommit(root), '')
    rmSync(join(root, 'resources'), { recursive: true, force: true })
    assert.equal(sourceCommit(root), head)
    mkdirSync(join(root, 'ignored')); writeFileSync(join(root, 'ignored', 'x'), 'x')
    assert.equal(sourceCommit(root), head, 'an ignored file is not a build input')
    writeFileSync(join(root, 'f'), 'b')
    assert.equal(sourceCommit(root), '')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
