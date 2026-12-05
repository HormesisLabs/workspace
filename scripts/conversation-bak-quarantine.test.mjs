// 686: the chained-backup cleanup lists first, moves only backups from inside a conversation's folder, never deletes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artifactKind, quarantineAll, scan } from './conversation-bak-quarantine.mjs'

const SID = '1c65571a-01e2-4dfd-a583-a842a43a2058'
const bak = (n) => `.bak-${1794318662496 + n}-2e8030e3-a0f8-4fcf-925d-97cdd159581${n}`

function tree() {
  const home = mkdtempSync(join(tmpdir(), 'hw-686-q-'))
  const root = join(home, '.claude', 'projects')
  const project = join(root, '-Users-me-Work-HormesisWorkspace')
  const sub = join(project, SID, 'subagents')
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(project, `${SID}.jsonl`), 'transcript')
  writeFileSync(join(project, `${SID}.jsonl${bak(1)}`), 'one-level transcript backup')
  writeFileSync(join(sub, 'agent-a.jsonl'), 'sub')
  writeFileSync(join(sub, `agent-a.meta.json${bak(1)}`), 'single')
  writeFileSync(join(sub, `agent-a.meta.json${bak(1)}${bak(2)}${bak(3)}`), 'chained')
  writeFileSync(join(sub, `agent-a.jsonl.hw-move-7418361d-414e-4280-a28a-14dd908983ae.tmp`), 'leftover')
  return { home, root, project, sub }
}

test('names: chained backups and move leftovers are artifacts; conversation files are not', () => {
  assert.deepEqual(artifactKind(`a.json${bak(1)}${bak(2)}`), { kind: 'backup', baks: 2 })
  assert.deepEqual(artifactKind('x.hw-move-7418361d-414e-4280-a28a-14dd908983ae.tmp'), { kind: 'move-tmp', baks: 0 })
  assert.equal(artifactKind(`${SID}.jsonl`), null)
  assert.equal(artifactKind('agent-a.meta.json'), null)
})

test('dry run lists chained backups and leftovers inside a conversation folder only; --all adds single ones', () => {
  const t = tree()
  try {
    const names = scan([t.root]).map((f) => f.relative.split('/').pop()).sort()
    assert.deepEqual(names, [`agent-a.jsonl.hw-move-7418361d-414e-4280-a28a-14dd908983ae.tmp`, `agent-a.meta.json${bak(1)}${bak(2)}${bak(3)}`])
    assert.equal(scan([t.root], { all: true }).length, 3, 'the single subagent backup too, never the transcript or its backup')
  } finally { rmSync(t.home, { recursive: true, force: true }) }
})

test('apply moves into the quarantine under the same path, deletes nothing, and refuses a quarantine inside a root', () => {
  const t = tree()
  try {
    const found = scan([t.root])
    assert.throws(() => quarantineAll(found, join(t.root, 'q'), [t.root]), /inside a scanned root/)
    const q = join(t.home, 'quarantine')
    const r = quarantineAll(found, q, [t.root])
    assert.equal(r.moved.length, 2)
    for (const m of r.moved) { assert.equal(existsSync(m.path), false); assert.equal(existsSync(m.to), true) }
    assert.equal(readFileSync(join(t.project, `${SID}.jsonl`), 'utf8'), 'transcript', 'the conversation is untouched')
    assert.equal(existsSync(join(t.sub, `agent-a.meta.json${bak(1)}`)), true, 'single backups stay without --all')
  } finally { rmSync(t.home, { recursive: true, force: true }) }
})

// 686 r2 (the agent's r1 #6, #7)
import { reportPathProblem } from './conversation-bak-quarantine.mjs'
test('a real attachment with backup tokens in the middle of its name is not selected', () => {
  assert.equal(artifactKind(`result${bak(1)}${bak(2)}.summary.json`), null)
  assert.deepEqual(artifactKind(`result.summary.json${bak(1)}${bak(2)}`), { kind: 'backup', baks: 2 })
})
test('--json never writes over an existing file or into a scanned root', () => {
  const t = tree()
  try {
    const transcript = join(t.project, `${SID}.jsonl`)
    assert.match(reportPathProblem(transcript, [t.root]), /already exists/)
    assert.match(reportPathProblem(join(t.project, 'report.json'), [t.root]), /inside a scanned root/)
    assert.equal(reportPathProblem(join(t.home, 'report.json'), [t.root]), null)
    assert.equal(readFileSync(transcript, 'utf8'), 'transcript')
  } finally { rmSync(t.home, { recursive: true, force: true }) }
})
