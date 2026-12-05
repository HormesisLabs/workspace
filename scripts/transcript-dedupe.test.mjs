import { test } from 'node:test'
import assert from 'node:assert/strict'
import { realpathSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync, readdirSync, symlinkSync, utimesSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import * as dedupe from './transcript-dedupe.mjs'
import { planDedupe, applyDedupe } from './transcript-dedupe.mjs'
import { nominateSources } from './transcript-dedupe-run.mjs'

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw-466-dedupe-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const roots = ['a', 'b', 'c'].map(a => join(dir, a, 'projects'))
  for (const r of roots) mkdirSync(join(r, 'repo'), { recursive: true })
  const files = roots.map(r => join(r, 'repo', 'session.jsonl'))
  for (const f of files) { writeFileSync(f, 'same transcript\n'); utimesSync(f, new Date(0), new Date(0)) }
  const opts = { quiescent: true, sourcePaths: [files[1]], assertQuiescent: () => {},
    clone: (a, b) => { if (process.platform === 'darwin') return execFileSync('/bin/cp', ['-c', a, b], { env: { PATH: '/usr/bin:/bin' } }); return copyFileSync(a, b) } }
  return { dir, roots, files, opts }
}

test('dry-run is read-only, counts cross-account identical files, excludes unequal hashes, links and non-transcripts', t => {
  const { dir, roots, files } = fixture(t)
  writeFileSync(files[2], 'DIFF transcript\n') // same size, different digest
  writeFileSync(join(roots[0], 'repo', 'settings.json'), 'not a transcript')
  symlinkSync(files[0], join(roots[1], 'repo', 'link.jsonl'))
  symlinkSync(join(roots[0], 'repo'), join(roots[1], 'linked'))
  const before = files.map(f => statSync(f).ino)
  const plan = planDedupe(roots, [files[1]])
  assert.equal(plan.groups.length, 1)
  assert.equal(plan.groups[0].source, files[1])
  assert.equal(plan.potentialBytes, statSync(files[0]).size)
  assert.deepEqual(files.map(f => statSync(f).ino), before)
  assert.equal(readdirSync(dir).length, 3)
})

test('APFS apply retains every path, bytes, target mtime/mode, and independent inodes; live source untouched', t => {
  const { roots, files, opts } = fixture(t)
  const past = new Date(Date.now() - 120 * 60_000)
  for (const f of files) utimesSync(f, past, past)
  const before = files.map(f => statSync(f))
  const plan = planDedupe(roots, opts.sourcePaths)
  const result = applyDedupe(plan, opts)
  assert.deepEqual(result.replaced.sort(), [files[0], files[2]].sort())
  assert.equal(statSync(files[1]).ino, before[1].ino)
  for (const [i, f] of files.entries()) {
    assert.equal(readFileSync(f, 'utf8'), 'same transcript\n')
    assert.equal(statSync(f).mtimeMs, before[i].mtimeMs)
    assert.equal(statSync(f).mode, before[i].mode)
    assert.equal(statSync(f).nlink, 1)
  }
  assert.equal(new Set(files.map(f => statSync(f).ino)).size, 3)
  writeFileSync(files[0], 'independent new turn')
  assert.equal(readFileSync(files[1], 'utf8'), 'same transcript\n')
})

test('refuses an unconfirmed maintenance window and skips unresolved canonical sources', t => {
  const { roots, files, opts } = fixture(t)
  const plan = planDedupe(roots)
  assert.throws(() => applyDedupe(plan), /stop transcript writers/)
  assert.deepEqual(applyDedupe(plan, { ...opts, sourcePaths: [] }).replaced, [])
  assert.deepEqual(applyDedupe(plan, { ...opts, sourcePaths: files }).replaced, [])
  assert.throws(() => applyDedupe(plan, { ...opts, assertQuiescent: () => { throw new Error('writer active') } }), /writer active/)
})

test('stale dry-run and clone failure preserve original destination and clean temporary files', t => {
  const { roots, files, opts } = fixture(t)
  const plan = planDedupe(roots)
  const inode = statSync(files[0]).ino
  assert.match(applyDedupe(plan, { ...opts, clone: (_a, b) => { writeFileSync(b, 'partial'); throw new Error('clone failed') } }).failed[0].reason, /clone failed/)
  assert.equal(statSync(files[0]).ino, inode)
  assert.deepEqual(readdirSync(join(roots[0], 'repo')), ['session.jsonl'])
  writeFileSync(files[0], 'new turn')
  utimesSync(files[0], new Date(0), new Date(0))
  assert.match(applyDedupe(plan, opts).failed[0].reason, /stale plan/)
  assert.equal(readFileSync(files[0], 'utf8'), 'new turn')
})

test('detects a writer during cloning and refuses a corrupt clone', t => {
  const { roots, files, opts } = fixture(t)
  const plan = planDedupe(roots)
  assert.match(applyDedupe(plan, { ...opts, clone: (_a, b) => writeFileSync(b, 'wrong') }).failed[0].reason, /hash mismatch/)
  assert.match(applyDedupe(plan, { ...opts, clone: (a, b) => { opts.clone(a, b); writeFileSync(files[0], 'writer was here') } }).failed[0].reason, /changed before replacement/)
  assert.equal(readFileSync(files[0], 'utf8'), 'writer was here')
  assert.deepEqual(readdirSync(join(roots[0], 'repo')), ['session.jsonl'])
})


test('full command census blocks Workspace, native Claude and npm Claude; census failure fails closed', () => {
  for (const line of ['/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace', '/bin/node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', '/Users/me/.local/bin/claude --resume abc']) {
    assert.throws(() => dedupe.assertQuiescent((bin, args) => { assert.equal(bin, '/bin/ps'); assert.deepEqual(args, ['-axo', 'command=']); return line }), /running/)
  }
  assert.doesNotThrow(() => dedupe.assertQuiescent(() => '/bin/zsh\n/usr/bin/node /tmp/transcript-dedupe.mjs'))
  assert.throws(() => dedupe.assertQuiescent(() => { throw new Error('ps denied') }), /ps denied/)
})

test('apply skips the entire group if ANY current member was written within 60 minutes', t => {
  const { roots, files, opts } = fixture(t)
  const plan = planDedupe(roots)
  utimesSync(files[2], new Date(), new Date())
  const before = files.map(f => statSync(f).ino)
  const result = applyDedupe(plan, opts)
  assert.equal(result.skippedRecent, 1)
  assert.equal(result.replaced.length, 0)
  assert.equal(result.outcomes[0].status, 'skippedRecent')
  assert.deepEqual(files.map(f => statSync(f).ino), before)
})

test('source aliases resolve and progress is printed before any clone', t => {
  const { dir, roots, files, opts } = fixture(t)
  const alias = join(dir, 'alias'); symlinkSync(roots[1], alias)
  let printed = false
  const result = applyDedupe(planDedupe(roots), { ...opts, sourcePaths: [join(alias, 'repo', 'session.jsonl')],
    reportProgress: text => { assert.equal(text, '1 of 1 groups resolved'); printed = true },
    clone: (a,b) => { assert.equal(printed, true); opts.clone(a,b) } })
  assert.equal(result.resolvedGroups, 1)
  assert.equal(result.replaced.length, 2)
})

test('failed group does not stop later groups; partial replacements and bytes are reported', t => {
  const { roots, files, opts } = fixture(t)
  const next = roots.map(r => join(r, 'repo', 'second.jsonl'))
  for (const f of next) { writeFileSync(f, 'second'); utimesSync(f, new Date(0), new Date(0)) }
  let calls = 0
  const plan = planDedupe(roots)
  // Force a stable order and fail the second target in the first group.
  plan.groups.sort((a,b) => b.files[0].path.localeCompare(a.files[0].path))
  const result = applyDedupe(plan, { ...opts, sourcePaths: [files[1], next[1]], clone: (a,b) => {
    if (++calls === 2) throw new Error('disk full')
    opts.clone(a,b)
  } })
  assert.equal(result.failed.length, 1)
  assert.equal(result.outcomes.length, 2)
  assert.equal(result.outcomes[0].replaced.length, 1)
  assert.equal(result.outcomes[1].status, 'replaced')
  assert.equal(result.replaced.length, 3)
  assert.equal(result.replacedBytes, statSync(files[0]).size + 12)
})

test('canonical nomination uses pane account, else newest across all copies, including diverged copies', t => {
  const { roots, files } = fixture(t)
  writeFileSync(files[2], 'a newer diverged transcript')
  const plan = planDedupe(roots)
  assert.equal(plan.groups.length, 1) // only a and b match
  assert.deepEqual(nominateSources(plan, []), [files[2]])
  assert.deepEqual(nominateSources(plan, [{ sessionId: 'session', accountProfileId: 'b' }]), [files[1]])
  assert.deepEqual(nominateSources(plan, [{ sessionId: 'session', accountProfileId: 'c' }]), [files[2]])
  assert.deepEqual(nominateSources(plan, [{ sessionId: 'session', accountProfileId: 'missing' }]), [])
  assert.deepEqual(nominateSources(plan, [{ sessionId: 'session', accountProfileId: 'a' }, { sessionId: 'session', accountProfileId: 'b' }]), [])
})

test('subagent nomination inherits its parent session pane account', t => {
  const { roots } = fixture(t)
  for (const root of roots) {
    mkdirSync(join(root, 'repo', 'parent', 'subagents'), { recursive: true })
    writeFileSync(join(root, 'repo', 'parent', 'subagents', 'agent.jsonl'), 'subagent')
  }
  const plan = planDedupe(roots)
  const sources = nominateSources(plan, [{ sessionId: 'parent', accountProfileId: 'b' }])
  assert.ok(sources.includes(join(roots[1], 'repo', 'parent', 'subagents', 'agent.jsonl')))
})
