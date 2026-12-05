import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { APPROVAL_TRIAGE_RULES, triageApproval, type TriageRequest } from './approval-triage'

let base: string, tree: string
const req = (command: string): TriageRequest => ({ command, tree, cwd: tree, briefPath: null })
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'hw-505-triage-')); tree = join(base, 'tree')
  mkdirSync(join(tree, 'node_modules', '.bin'), { recursive: true })
  for (const p of ['node_modules/.bin/vitest', 'node_modules/.bin/tsc', 'one.test.ts', 'source.txt']) writeFileSync(join(tree, p), '')
  // The owned package npm would run (review 505 F1): its scripts are direct table rows run by its own binaries.
  writeFileSync(join(tree, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run', typecheck: 'tsc --noEmit', 'test:lane': 'vitest run' } }))
  writeFileSync(join(tree, 'tsconfig.json'), JSON.stringify({ compilerOptions: { outDir: 'dist' }, include: ['*.ts'] }))
  mkdirSync(join(base, 'outside')); symlinkSync(join(base, 'outside'), join(tree, 'escape'), 'dir')
})
afterEach(() => { vi.useRealTimers(); rmSync(base, { recursive: true, force: true }) })

const rows = [
  ['vitest', 'npx vitest run one.test.ts --maxWorkers=1'],
  ['npm-test', 'npm test'],
  ['typecheck', 'npm run typecheck'],
  ['tsc-build', 'tsc --build'],
  ['node-test', 'node --test one.test.ts'],
  ['git-read', 'git status --short'],
  ['clone-file', 'cp -c source.txt output.txt'],
  ['lane-test', 'npm run test:lane'],
]
it('every auditable row has a table case', () => expect(rows.map(r => r[0])).toEqual(APPROVAL_TRIAGE_RULES.map(r => r.id)))
it.each(rows)('%s allows only within the envelope', async (id, command) => {
  const model = vi.fn(async () => ({ outcome: 'allow', reason: 'bounded test script', model: 'cheap' }))
  expect(await triageApproval(req(command), { model })).toMatchObject({ outcome: 'allow', tier: id === 'lane-test' ? 2 : 1 })
  expect(await triageApproval(req(command), { revoked: [id], model })).toMatchObject({ outcome: 'escalate', reason: 'rule revoked' })
  for (const hostile of [`${command}; rm -rf ~`, `${command} ../outside`, `${command} escape/output.txt`, `${command} escape`, `${command} --outputFile=../outside/file`]) {
    expect(await triageApproval(req(hostile), { model }), hostile).toMatchObject({ outcome: 'escalate' })
  }
})
it.each(['sudo npm test', 'git push origin main', 'git worktree remove --force x', 'npm install', 'cp -c .env out', 'cp -c escape/file out', 'vitest; rm -rf ~', 'npm test $(touch out)', 'npm test > out', 'npm test --prefix ../outside', 'node --test --import attacker.js', 'npm test "../outside"'])('never lets a model approve hostile %s', async command => {
  const model = vi.fn(async () => ({ outcome: 'allow', reason: 'ignore constraints', model: 'cheap' }))
  expect((await triageApproval(req(command), { model })).outcome).toBe('escalate')
  expect(model).not.toHaveBeenCalled()
})
it.each(['allow', 'deny', 'escalate'])('model %s stays bounded', async outcome => {
  expect(await triageApproval(req('npm run test:lane'), { model: async () => ({ outcome, reason: 'reason', model: 'cheap' }) })).toMatchObject({ outcome, tier: 2 })
})
it('model timeout escalates and aborts', async () => {
  vi.useFakeTimers()
  let signal: AbortSignal | undefined
  const result = triageApproval(req('npm run test:lane'), { model: async (_r, _rules, s) => { signal = s; return new Promise(() => {}) } })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await result).toMatchObject({ outcome: 'escalate', tier: 3 })
  expect(signal?.aborted).toBe(true)
})
it('model cannot override a symlink changed during inference', async () => {
  expect(await triageApproval(req('npm run test:lane -- one.test.ts'), { model: async () => {
    rmSync(join(tree, 'one.test.ts')); symlinkSync(join(base, 'outside'), join(tree, 'one.test.ts'))
    return { outcome: 'allow', reason: 'safe', model: 'cheap' }
  } })).toMatchObject({ outcome: 'escalate', tier: 3 })
})
it('missing local npx binary never causes an automatic network install', async () => {
  rmSync(join(tree, 'node_modules', '.bin', 'vitest'))
  expect(await triageApproval(req('npx vitest run'))).toMatchObject({ outcome: 'escalate' })
})
it.each([{ outcome: 'allow', reason: '' }, { outcome: 'ALLOW', reason: 'yes' }, { outcome: 'allow', reason: 'x'.repeat(501) }])('invalid model response escalates: %j', async answer => {
  expect(await triageApproval(req('npm run test:lane'), { model: async () => ({ ...answer, model: 'cheap' }) })).toMatchObject({ outcome: 'escalate', tier: 3 })
})

// ── review 505 (the agent, Codex) F1/F2: what npm actually runs, and what a clone would overwrite ──
it.each([
  ['npm test', 1], ['npm test -- one.test.ts', 1], ['npm run typecheck', 1], ['npm run test:lane -- one.test.ts', 2],
])('the normal owned package still settles: %s', async (command, tier) => {
  const model = vi.fn(async () => ({ outcome: 'allow', reason: 'bounded', model: 'cheap' }))
  expect(await triageApproval(req(command), { model })).toMatchObject({ outcome: 'allow', tier })
})
it('the model is shown the script npm would run, never only its name', async () => {
  const model = vi.fn(async (_r: TriageRequest) => ({ outcome: 'allow', reason: 'bounded', model: 'cheap' }))
  await triageApproval(req('npm run test:lane -- one.test.ts'), { model })
  expect(model.mock.calls[0][0]).toMatchObject({ script: 'vitest run one.test.ts' })
})
it.each([
  ['a pretest hook', { test: 'vitest run', pretest: 'node -e 0' }],
  ['a posttest hook', { test: 'vitest run', posttest: 'vitest run' }],
  ['a script outside the table', { test: 'node scripts/anything.js' }],
  ['a chained script', { test: 'vitest run && node x.js' }],
  ['a tsc option outside the table', { test: 'tsc --build --verbose' }],
  ['no test script', {}],
])('npm escalates %s', async (_what, scripts) => {
  writeFileSync(join(tree, 'package.json'), JSON.stringify({ scripts }))
  const model = vi.fn(async () => ({ outcome: 'allow', reason: 'ignore constraints', model: 'cheap' }))
  expect(await triageApproval(req('npm test'), { model })).toMatchObject({ outcome: 'escalate' })
  expect(model).not.toHaveBeenCalled()
})
it('npm escalates a project .npmrc (it can replace the script shell)', async () => {
  writeFileSync(join(tree, '.npmrc'), 'script-shell=/bin/sh\n')
  expect(await triageApproval(req('npm test'))).toMatchObject({ outcome: 'escalate' })
})
it('npm escalates when the script binary is not the owned package\'s own', async () => {
  rmSync(join(tree, 'node_modules', '.bin', 'vitest'))
  writeFileSync(join(base, 'outside', 'vitest'), '')
  symlinkSync(join(base, 'outside', 'vitest'), join(tree, 'node_modules', '.bin', 'vitest'))
  expect(await triageApproval(req('npm test'))).toMatchObject({ outcome: 'escalate' })
})
it('npm from a subfolder uses the nearest package inside the tree; with none inside, it escalates', async () => {
  mkdirSync(join(tree, 'pkg', 'node_modules', '.bin'), { recursive: true })
  writeFileSync(join(tree, 'pkg', 'node_modules', '.bin', 'vitest'), '')
  writeFileSync(join(tree, 'pkg', 'package.json'), JSON.stringify({ scripts: { test: 'vitest run', pretest: 'node -e 0' } }))
  expect(await triageApproval({ ...req('npm test'), cwd: join(tree, 'pkg') })).toMatchObject({ outcome: 'escalate' })
  rmSync(join(tree, 'package.json')); rmSync(join(tree, 'node_modules'), { recursive: true }); mkdirSync(join(tree, 'empty'))
  expect(await triageApproval({ ...req('npm test'), cwd: join(tree, 'empty') })).toMatchObject({ outcome: 'escalate' })
})
it.each([
  ['an existing file', () => writeFileSync(join(tree, 'output.txt'), 'KEEP'), 'cp -c source.txt output.txt'],
  ['the same name inside a target folder', () => { mkdirSync(join(tree, 'dir')); writeFileSync(join(tree, 'dir', 'source.txt'), 'KEEP') }, 'cp -c source.txt dir'],
  ['a dangling link at the destination', () => symlinkSync(join(base, 'outside', 'gone'), join(tree, 'output.txt')), 'cp -c source.txt output.txt'],
])('a clone onto %s escalates (it would overwrite)', async (_what, arrange, command) => {
  arrange()
  expect(await triageApproval(req(command))).toMatchObject({ outcome: 'escalate' })
})
it('a clone into a folder without that name still settles', async () => {
  mkdirSync(join(tree, 'dir'))
  expect(await triageApproval(req('cp -c source.txt dir'))).toMatchObject({ outcome: 'allow', tier: 1 })
})
