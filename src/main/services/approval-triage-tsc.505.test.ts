import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { triageApproval, type TriageRequest } from './approval-triage'

// 505 (founder via the agent, 26 Oct): `tsc --build` (this repo's `npm run typecheck`) is a direct row, allowed only when
// every project of its reference chain, extends included, writes its outDir and tsbuildinfo inside the owned tree.
let base: string, tree: string
const req = (command: string, cwd = tree): TriageRequest => ({ command, tree, cwd, briefPath: null })
const json = (path: string, value: unknown) => writeFileSync(join(tree, path), typeof value === 'string' ? value : JSON.stringify(value))
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'hw-505-tsc-')); tree = join(base, 'tree')
  mkdirSync(join(tree, 'node_modules', '.bin'), { recursive: true }); mkdirSync(join(base, 'outside'))
  writeFileSync(join(tree, 'node_modules', '.bin', 'tsc'), '')
  // This repo's shape: a solution root, two composite projects writing to dist, bases from a package in node_modules.
  mkdirSync(join(tree, 'node_modules', '@kit', 'tsconfig'), { recursive: true })
  json('node_modules/@kit/tsconfig/tsconfig.json', { compilerOptions: { strict: true } })
  json('node_modules/@kit/tsconfig/tsconfig.node.json', { extends: './tsconfig.json', compilerOptions: { types: ['node'] } })
  json('tsconfig.json', '{\n  // a solution\n  "files": [],\n  "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.web.json" },],\n}\n')
  json('tsconfig.node.json', { extends: '@kit/tsconfig/tsconfig.node.json', compilerOptions: { outDir: 'dist', composite: true }, include: ['src/**/*'] })
  json('tsconfig.web.json', { extends: '@kit/tsconfig/tsconfig.node.json', compilerOptions: { outDir: 'dist', composite: true, jsx: 'react-jsx' }, include: ['web/**/*'] })
  json('package.json', { scripts: { typecheck: 'tsc --build' } })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

it.each(['tsc --build', 'tsc -b', 'npx tsc --build', 'npx --no-install tsc -b tsconfig.json', 'npm run typecheck'])('a chain that writes inside the tree settles: %s', async command => {
  expect(await triageApproval(req(command))).toMatchObject({ outcome: 'allow', tier: 1 })
})
it('this repository\'s own `npm run typecheck` settles (tsconfig.node/web write dist/)', async () => {
  const repo = process.cwd()
  expect(await triageApproval({ command: 'npm run typecheck', cwd: repo, tree: repo, briefPath: null })).toMatchObject({ outcome: 'allow', tier: 1 })
})
it.each([
  ['an outDir outside the tree', () => json('tsconfig.node.json', { compilerOptions: { outDir: '../outside/dist', composite: true } })],
  ['a tsBuildInfoFile outside the tree', () => json('tsconfig.web.json', { compilerOptions: { outDir: 'dist', composite: true, tsBuildInfoFile: '../outside/x.tsbuildinfo' } })],
  ['a declarationDir outside the tree', () => json('tsconfig.web.json', { compilerOptions: { outDir: 'dist', declaration: true, declarationDir: '../outside/types' } })],
  ['an outFile outside the tree', () => json('tsconfig.web.json', { compilerOptions: { outFile: '../outside/all.js' } })],
  ['a reference that points outside', () => { writeFileSync(join(base, 'outside', 'tsconfig.json'), JSON.stringify({ compilerOptions: { outDir: 'dist' } })); json('tsconfig.json', { files: [], references: [{ path: '../outside' }] }) }],
  ['a reference through a symlink out of the tree', () => { writeFileSync(join(base, 'outside', 'tsconfig.json'), JSON.stringify({ compilerOptions: { outDir: 'dist' } })); symlinkSync(join(base, 'outside'), join(tree, 'linked')); json('tsconfig.json', { files: [], references: [{ path: './linked' }] }) }],
  ['an extends base outside the tree', () => { writeFileSync(join(base, 'outside', 'base.json'), JSON.stringify({ compilerOptions: { outDir: 'dist' } })); json('tsconfig.node.json', { extends: '../outside/base.json', compilerOptions: { composite: true } }) }],
  ['a base inside whose outDir points out (relative to the base)', () => { mkdirSync(join(tree, 'cfg')); json('cfg/base.json', { compilerOptions: { outDir: '../../outside/dist' } }); json('tsconfig.node.json', { extends: './cfg/base.json', compilerOptions: { composite: true } }) }],
  ['a package base not installed in the tree', () => json('tsconfig.node.json', { extends: '@missing/tsconfig', compilerOptions: { outDir: 'dist' } })],
  ['a project that emits beside its sources', () => json('tsconfig.web.json', { compilerOptions: { composite: true }, include: ['web/**/*'] })],
  ['an unreadable tsconfig', () => json('tsconfig.web.json', '{ not json')],
])('must not allow %s', async (_what, arrange) => {
  arrange()
  for (const command of ['tsc --build', 'npm run typecheck']) expect(await triageApproval(req(command)), command).toMatchObject({ outcome: 'escalate' })
})
it.each(['tsc --build --outDir dist2', 'tsc --build --outDir ../outside', 'tsc -b --tsBuildInfoFile x', 'tsc --build ../outside', 'npm run typecheck -- --outDir ../outside'])('must not allow a command-line override: %s', async command => {
  writeFileSync(join(base, 'outside', 'tsconfig.json'), JSON.stringify({ compilerOptions: { outDir: 'dist' } }))
  expect(await triageApproval(req(command))).toMatchObject({ outcome: 'escalate' })
})
it('a noEmit project needs no outDir', async () => {
  json('tsconfig.web.json', { compilerOptions: { noEmit: true }, include: ['web/**/*'] })
  expect(await triageApproval(req('tsc --build'))).toMatchObject({ outcome: 'allow', tier: 1 })
})

// Review 505 r2 (the agent): tsc derives the build-info path when tsBuildInfoFile is absent: outDir + the config path
// relative to rootDir (TypeScript getTsBuildInfoEmitOutputFilePath). {composite, rootDir: 'src/deep', outDir: 'out'} at
// TREE/tsconfig.json writes TREE/../tsconfig.tsbuildinfo, outside the tree.
it.each(['tsc --build', 'npm run typecheck'])('must not allow an implicit build-info path outside the tree (rootDir/outDir): %s', async command => {
  json('tsconfig.json', { compilerOptions: { composite: true, rootDir: 'src/deep', outDir: 'out' }, include: ['src/**/*'] })
  expect(await triageApproval(req(command))).toMatchObject({ outcome: 'escalate' })
})
it('must not allow an implicit build-info path inherited through extends (rootDir set by the base, relative to the base)', async () => {
  mkdirSync(join(tree, 'cfg'))
  json('cfg/base.json', { compilerOptions: { rootDir: '../src/a/b' } })
  json('tsconfig.json', { extends: './cfg/base.json', compilerOptions: { composite: true, outDir: 'out' }, include: ['src/**/*'] })
  expect(await triageApproval(req('tsc --build'))).toMatchObject({ outcome: 'escalate' })
})
it.each([
  ['outDir only (build info in outDir)', { composite: true, outDir: 'out' }],
  ['rootDir and outDir inside', { composite: true, rootDir: '.', outDir: 'out' }],
  ['outFile inside', { composite: true, outFile: 'out/all.js' }],
])('an implicit build-info path inside the tree still settles: %s', async (_what, compilerOptions) => {
  json('tsconfig.json', { compilerOptions, include: ['src/**/*'] })
  expect(await triageApproval(req('tsc --build'))).toMatchObject({ outcome: 'allow', tier: 1 })
})
