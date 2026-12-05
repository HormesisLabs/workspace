// 506: the patch-node-pty CLI as `postinstall`, a worker tree and a lane copy run it: from a path with a space,
// reached through a linked temp folder, and with --ensure on a clone. The source transform itself is pinned by
// src/main/services/pty-ptmx-leak.test.ts; the rebuild here is a fake `npx` that writes the binary.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, existsSync, rmSync, realpathSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { hermeticEnv } from './hermetic-env.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const UNPATCHED = `#if defined(__APPLE__)
static void
pty_posix_spawn(char** argv) {
  int low_fds[3];
  size_t count = 0;
  *master = posix_openpt(O_RDWR);
  if (*master == -1) {
    return;
  }
done:
  for (; count > 0; count--) {
    close(low_fds[count]);
  }
}
#endif
`
// `npx node-gyp rebuild` stand-in: records the call, writes a binary whose bytes say which build made it.
const NPX = `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify(process.argv.slice(2)) + '\\n')
fs.mkdirSync(path.join(process.cwd(), 'build/Release'), { recursive: true })
fs.writeFileSync(path.join(process.cwd(), 'build/Release/pty.node'), 'built ' + Date.now() + ' ' + Math.random())
`

/** A temp folder whose path has a space and is reached through tmpdir() as given (on macOS a link: /var → /private/var). */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hw 506 pty '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const script = join(root, 'scripts dir', 'patch-node-pty.mjs')
  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(resolve(HERE, 'patch-node-pty.mjs'), script)
  const dir = join(root, 'node modules', 'node-pty')
  mkdirSync(join(dir, 'src/unix'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"version":"1.1.0"}\n')
  writeFileSync(join(dir, 'src/unix/pty.cc'), UNPATCHED)
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin/npx'), NPX)
  chmodSync(join(root, 'bin/npx'), 0o755)
  const calls = join(root, 'calls.jsonl')
  const run = (...args) => {
    const r = spawnSync(process.execPath, [script, '--dir', dir, ...args], { encoding: 'utf8', cwd: root, env: { ...hermeticEnv(process.env), PATH: `${join(root, 'bin')}:${process.env.PATH}`, FAKE_CALLS: calls } })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    return r.stdout
  }
  const rebuilds = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0
  return { root, dir, run, rebuilds, source: () => readFileSync(join(dir, 'src/unix/pty.cc'), 'utf8') }
}

test('506: the CLI runs from a path with a space reached through a linked temp folder, and patches its target', (t) => {
  const f = fixture(t)
  assert.ok(f.root.includes(' '))
  if (process.platform === 'darwin') assert.notEqual(realpathSync(f.root), f.root, 'tmpdir() is the /var link here, as node leaves it in argv')
  f.run('--no-rebuild')
  assert.match(f.source(), /HW-PTMX-LEAK-FIX/, 'the CLI did nothing: the entry check missed this path')
  assert.equal(f.rebuilds(), 0)
})

test('506: --ensure rebuilds a clone with no stamp, then trusts the stamp only while source and binary are the ones it names', (t) => {
  const f = fixture(t)
  assert.match(f.run('--ensure'), /patched .*\n.*rebuilt/s)
  assert.equal(f.rebuilds(), 1, 'unpatched source: patched and rebuilt')
  assert.match(f.run('--ensure'), /verified by its stamp/)
  assert.equal(f.rebuilds(), 1, 'stamp proves this binary: no rebuild')
  f.run()
  assert.equal(f.rebuilds(), 2, 'without --ensure (postinstall, patch:pty) it always rebuilds')
  writeFileSync(join(f.dir, 'build/Release/pty.node'), 'a binary from somewhere else')
  f.run('--ensure')
  assert.equal(f.rebuilds(), 3, 'binary no longer the stamped one: rebuild')
  writeFileSync(join(f.dir, 'src/unix/pty.cc'), f.source() + '// edited\n')
  f.run('--ensure')
  assert.equal(f.rebuilds(), 4, 'source no longer the stamped one: rebuild')
  rmSync(join(f.dir, 'build/.hw-ptmx-patch.json'))
  f.run('--ensure')
  assert.equal(f.rebuilds(), 5, 'patched source but no stamp (a tree patched before 506): rebuild once')
  f.run('--ensure')
  assert.equal(f.rebuilds(), 5)
})
