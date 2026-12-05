import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync, renameSync, symlinkSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync, fork } from 'child_process'
import { build } from 'esbuild'
import { sealTreeRecord, treeGeneration } from './sweep'
import { Reclaimer, type ReclaimLane, type ReclaimPorts } from './reclaim'
import { assertTreeFree, holdTreeRemoval, treeUnderRemoval } from './lock'
import { gitEnv } from './git-env'
import * as reclaimFiles from './reclaim-files'

const roots: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-611-fixture-'))); roots.push(root)
  const main = join(root, 'repo'), base = join(root, 'app'), tree = join(base, 'worker-trees', 'project', 'finished-611')
  mkdirSync(main); mkdirSync(join(base, 'worker-trees', 'project'), { recursive: true })
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(main, 'init', '-b', 'main'); git(main, 'config', 'user.name', 'Fixture'); git(main, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(main, 'file'), 'base'); writeFileSync(join(main, '.gitignore'), 'node_modules/\nignored\n')
  git(main, 'add', '.'); git(main, 'commit', '-m', 'base')
  git(main, 'worktree', 'add', '-b', 'hw/611', tree)
  const head = git(tree, 'rev-parse', 'HEAD')
  const record = { tree, main, branch: 'hw/611', baseBranch: 'main', baseSha: head, createdAt: 1, gen: treeGeneration(tree, 'hw/611')! }
  sealTreeRecord(base, record)
  let lane: ReclaimLane | null = { id: '611', owner: 'fixture', state: 'shipped', proof: head }
  let panes: string[] | null = []
  const ports: ReclaimPorts = { base, now: Date.now, paneCwds: () => panes, lane: () => lane, openFiles: async () => false, freeBytes: async () => 1e12 }
  const reclaimer = new Reclaimer(ports)
  return { root, main, base, tree, head, git, record, ports, reclaimer, setLane: (value: typeof lane) => { lane = value }, setPanes: (value: string[] | null) => { panes = value } }
}

it('list coalesces concurrent callers without reading payloads or issuing grants; preview still verifies', async () => {
  const f = fixture()
  mkdirSync(join(f.tree, 'node_modules')); writeFileSync(join(f.tree, 'node_modules', 'payload'), Buffer.alloc(1024 * 1024))
  const inventory = vi.spyOn(reclaimFiles, 'inventory'), git = vi.spyOn(reclaimFiles, 'git')
  const openFiles = vi.fn(f.ports.openFiles); f.ports.openFiles = openFiles
  const lane = vi.fn(f.ports.lane); f.ports.lane = lane
  const first = f.reclaimer.list(), concurrent = f.reclaimer.list()
  expect(first).toBe(concurrent)
  let yielded = false
  setImmediate(() => { yielded = true })
  const rows = await first
  expect(yielded).toBe(true)
  expect(rows).toMatchObject([{ tree: f.tree, eligible: true, token: null }])
  expect(rows[0].bytes).toBeUndefined()
  expect(inventory).not.toHaveBeenCalled(); expect(git).not.toHaveBeenCalled(); expect(openFiles).not.toHaveBeenCalled()
  expect(lane).toHaveBeenCalledTimes(2) // initial policy and ready recheck, once for both callers
  expect((await f.reclaimer.execute(f.tree, rows[0].token as unknown as string)).ok).toBe(false)
  const preview = await f.reclaimer.preview(f.tree)
  expect(preview.eligible, preview.reason).toBe(true); expect(preview.token).toBeTruthy()
  expect(inventory).toHaveBeenCalledTimes(2); expect(git).toHaveBeenCalled(); expect(openFiles).toHaveBeenCalled()
  f.setPanes([f.tree])
  const fresh = f.reclaimer.list()
  expect(fresh).not.toBe(first)
  expect(await fresh).toMatchObject([{ eligible: false, token: null }])
})

it('a cheap candidate never bypasses proof or open-file checks at the selected preview', async () => {
  const f = fixture()
  f.git(f.tree, 'commit', '--allow-empty', '-m', 'work after shipment')
  expect(await f.reclaimer.list()).toMatchObject([{ eligible: true, token: null }])
  expect((await f.reclaimer.preview(f.tree)).eligible).toBe(false)
  f.git(f.tree, 'reset', '--hard', f.head)
  f.ports.openFiles = async () => true
  expect(await f.reclaimer.list()).toMatchObject([{ eligible: true, token: null }])
  expect((await f.reclaimer.preview(f.tree)).eligible).toBe(false)
  expect(existsSync(f.tree)).toBe(true)
})

it('list keeps open lanes and unreadable owners without inspecting file contents', async () => {
  const f = fixture(), inventory = vi.spyOn(reclaimFiles, 'inventory')
  f.setPanes(null)
  expect(await f.reclaimer.list()).toMatchObject([{ eligible: false, token: null }])
  f.setPanes([]); f.setLane({ id: '611', owner: 'fixture', state: 'working', proof: f.head })
  expect(await f.reclaimer.list()).toMatchObject([{ eligible: false, token: null }])
  expect(inventory).not.toHaveBeenCalled()
})

it('611 named fixture: rescues every byte and Git history before reclaim, independently of shared Git GC', async () => {
  const f = fixture()
  f.git(f.tree, 'checkout', '--detach')
  writeFileSync(join(f.tree, 'file'), 'detached'); f.git(f.tree, 'commit', '-am', 'detached')
  const lost = f.git(f.tree, 'rev-parse', 'HEAD'); f.git(f.tree, 'checkout', 'hw/611')
  writeFileSync(join(f.tree, 'file'), 'staged'); f.git(f.tree, 'add', 'file'); writeFileSync(join(f.tree, 'file'), 'unstaged')
  writeFileSync(join(f.tree, 'untracked'), 'new'); writeFileSync(join(f.tree, 'ignored'), 'ignored bytes')
  mkdirSync(join(f.tree, 'node_modules')); writeFileSync(join(f.tree, 'node_modules', 'patched'), 'dependency edits')
  const other = join(f.root, 'other'); f.git(f.main, 'worktree', 'add', '-b', 'other', other)
  const otherAdmin = f.git(other, 'rev-parse', '--absolute-git-dir')
  const preview = await f.reclaimer.preview(f.tree)
  expect(preview.eligible, preview.reason).toBe(true)
  const result = await f.reclaimer.execute(f.tree, preview.token!)
  expect(result.ok, result.reason).toBe(true); expect(existsSync(f.tree)).toBe(false)
  expect(existsSync(otherAdmin)).toBe(true); expect(readFileSync(join(other, 'file'), 'utf8')).toBe('base')
  f.git(f.main, 'reflog', 'expire', '--expire=now', '--all'); f.git(f.main, 'gc', '--prune=now')
  const restored = join(f.root, 'restored')
  await f.reclaimer.restore(result.rescue!, restored)
  expect(readFileSync(join(restored, 'file'), 'utf8')).toBe('unstaged')
  expect(f.git(restored, 'show', ':file')).toBe('staged')
  expect(f.git(restored, 'show', `${lost}:file`)).toBe('detached')
  for (const [name, bytes] of [['untracked', 'new'], ['ignored', 'ignored bytes'], ['node_modules/patched', 'dependency edits']]) expect(readFileSync(join(restored, name), 'utf8')).toBe(bytes)
  expect(result.deltaBytes).toBe(0)
}, 30_000)

it.each(['live', 'unreadable', 'missing lane', 'open lane', 'dropped without bundle', 'symlink', 'protected', 'open files'])('keeps %s', async kind => {
  const f = fixture()
  if (kind === 'live') f.setPanes([f.tree])
  if (kind === 'unreadable') f.setPanes(null)
  if (kind === 'missing lane') f.setLane(null)
  if (kind === 'open lane') f.setLane({ id: '611', owner: 'fixture', state: 'working', proof: f.head })
  if (kind === 'dropped without bundle') f.setLane({ id: '611', owner: 'fixture', state: 'dropped', proof: f.head })
  if (kind === 'open files') f.ports.openFiles = async () => true
  let tree = f.tree
  if (kind === 'symlink') { renameSync(tree, tree + '-real'); symlinkSync(tree + '-real', tree) }
  if (kind === 'protected') { tree = join(f.base, 'worker-trees', 'project', 'founder-integrator'); f.git(f.main, 'worktree', 'move', f.tree, tree); sealTreeRecord(f.base, { ...f.record, tree, gen: treeGeneration(tree, f.record.branch)! }) }
  expect((await f.reclaimer.preview(tree)).eligible).toBe(false)
  expect(existsSync(tree)).toBe(true)
})

it.each(['bytes', 'index', 'HEAD', 'generation', 'owner', 'lane', 'low disk', 'replay'])('refuses %s mutation after preview', async kind => {
  const f = fixture(), preview = await f.reclaimer.preview(f.tree)
  expect(preview.eligible, preview.reason).toBe(true)
  if (kind === 'bytes') writeFileSync(join(f.tree, 'file'), 'changed')
  if (kind === 'index') { writeFileSync(join(f.tree, 'file'), 'staged'); f.git(f.tree, 'add', '.') }
  if (kind === 'HEAD') f.git(f.tree, 'checkout', '--detach')
  if (kind === 'generation') { renameSync(f.tree, f.tree + '-old'); mkdirSync(f.tree) }
  if (kind === 'owner') f.setPanes([f.tree])
  if (kind === 'lane') f.setLane({ id: '611', owner: 'fixture', state: 'working', proof: f.head })
  if (kind === 'low disk') f.ports.freeBytes = async () => 1
  if (kind === 'replay') await f.reclaimer.execute(f.tree + '-wrong', preview.token!)
  const result = await f.reclaimer.execute(f.tree, preview.token!)
  expect(result.ok, result.reason).toBe(false); expect(existsSync(f.tree)).toBe(true)
})

it.each(['reopen', 'write', 'corrupt', 'interruption'])('keeps tree on %s during rescue and releases the reservation', async kind => {
  const f = fixture(), preview = await f.reclaimer.preview(f.tree)
  const restore = f.reclaimer.restore.bind(f.reclaimer)
  vi.spyOn(f.reclaimer, 'restore').mockImplementation(async (rescue, dest) => {
    expect(() => assertTreeFree(f.tree)).toThrow('being removed')
    await restore(rescue, dest)
    if (kind === 'reopen') f.setPanes([f.tree])
    if (kind === 'write') writeFileSync(join(f.tree, 'late'), 'late bytes')
    if (kind === 'corrupt') writeFileSync(join(rescue, 'history.bundle'), 'broken')
    if (kind === 'interruption') throw new Error('simulated interruption before removal')
  })
  const result = await f.reclaimer.execute(f.tree, preview.token!)
  expect(result.ok, result.reason).toBe(false); expect(existsSync(f.tree)).toBe(true)
  expect(() => assertTreeFree(f.tree)).not.toThrow()
})

it.each(['open writer', 'late bytes'])('refuses %s after rescue verification, preserving the rescue receipt', async kind => {
  const f = fixture(), preview = await f.reclaimer.preview(f.tree)
  const original = f.ports.openFiles
  f.ports.openFiles = async path => {
    if (path.includes('.reclaim-')) {
      if (kind === 'open writer') return true
      writeFileSync(join(path, 'tree', 'late'), 'late bytes'); return false
    }
    return original(path)
  }
  const result = await f.reclaimer.execute(f.tree, preview.token!)
  expect(result.ok).toBe(false); expect(existsSync(f.tree)).toBe(true)
  expect(readdirSync(join(f.base, 'worker-tree-rescue')).length).toBe(1)
})

it('recovers detached HEAD and per-worktree refs independently', async () => {
  const f = fixture()
  f.git(f.tree, 'checkout', '--detach')
  f.git(f.tree, 'update-ref', 'refs/worktree/saved', f.head)
  const preview = await f.reclaimer.preview(f.tree)
  const result = await f.reclaimer.execute(f.tree, preview.token!)
  expect(result.ok, result.reason).toBe(true)
  const restored = join(f.root, 'detached-restored')
  await f.reclaimer.restore(result.rescue!, restored)
  expect(readFileSync(join(restored, '.git', 'HEAD'), 'utf8').trim()).toBe(f.head)
  expect(f.git(restored, 'rev-parse', 'refs/worktree/saved')).toBe(f.head)
})

it('releases the original reservation even if a refused tree was replaced by a symlink', () => {
  const f = fixture(), release = holdTreeRemoval(f.tree, 'worker tree')!
  renameSync(f.tree, f.tree + '-moved'); symlinkSync(f.tree + '-moved', f.tree)
  release()
  expect(treeUnderRemoval(f.tree)).toBeNull()
})

it('SIGKILL during partial deletion leaves a durable receipt and independently recoverable rescue', async () => {
  const f = fixture(), entry = join(f.root, 'interruption.cjs')
  const source = `
    import { Reclaimer } from './src/main/services/worker-trees/reclaim';
    import * as fs from 'fs/promises';
    const original = fs.rm;
    // Stop after deletion has really begun, not merely an exception before it.
    require('fs/promises').rm = async (path, options) => {
      if (path.includes('.reclaim-') && path.endsWith('/tree')) {
        await fs.unlink(path + '/file');
        process.send({ partial: path });
        await new Promise(() => {});
      }
      return original(path, options);
    };
    const service = new Reclaimer({base: ${JSON.stringify(f.base)}, now: Date.now, paneCwds: () => [],
      lane: () => ({id:'611',owner:'fixture',state:'shipped',proof:${JSON.stringify(f.head)}}),
      openFiles: async () => false, freeBytes: async () => 1e12});
    service.preview(${JSON.stringify(f.tree)}).then(p => service.execute(p.tree,p.token)).then(r => process.send({unexpected:r}));
  `
  await build({ stdin: { contents: source, resolveDir: process.cwd(), loader: 'ts' }, outfile: entry, bundle: true, platform: 'node', format: 'cjs',
    plugins: [{ name: 'unused-trash-trust', setup(b) { b.onResolve({ filter: /accounts\/folder-trust$/ }, () => ({ path: 'unused', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const forgetWorkspaceFolder = () => {}' })) } }] })
  const child = fork(entry, [], { env: gitEnv(), stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let errors = ''; child.stderr!.on('data', chunk => { errors += String(chunk) })
  try {
    const partial = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('interruption probe timed out: ' + errors)), 20_000)
      child.once('message', (message: { partial?: string }) => { clearTimeout(timer); message.partial ? resolve(message.partial) : reject(new Error(JSON.stringify(message))) })
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`child exited ${code}: ${errors}`)) })
    })
    const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGKILL'); await exited
    expect(existsSync(f.tree)).toBe(false); expect(existsSync(join(partial, 'file'))).toBe(false)
    const receipt = JSON.parse(readFileSync(join(partial, '..', 'receipt.json'), 'utf8'))
    f.git(f.main, 'reflog', 'expire', '--expire=now', '--all'); f.git(f.main, 'gc', '--prune=now')
    const restored = join(f.root, 'after-kill')
    await f.reclaimer.restore(receipt.rescue, restored)
    expect(readFileSync(join(restored, 'file'), 'utf8')).toBe('base')
    expect(f.git(restored, 'rev-parse', 'HEAD')).toBe(f.head)
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }
}, 30_000)
