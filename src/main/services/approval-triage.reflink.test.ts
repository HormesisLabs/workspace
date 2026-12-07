import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { APPROVAL_TRIAGE_RULES, triageApproval, type TriageRequest } from './approval-triage'

// The triage only reads the command text and the filesystem; nothing here runs cp, so no platform is involved.
let base: string, tree: string
const req = (command: string): TriageRequest => ({ command, tree, cwd: tree, briefPath: null })
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'hw-reflink-triage-')); tree = join(base, 'tree')
  mkdirSync(tree, { recursive: true })
  writeFileSync(join(tree, 'source.txt'), '')
  mkdirSync(join(base, 'outside')); symlinkSync(join(base, 'outside'), join(tree, 'escape'), 'dir')
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

it('clone-file settles the GNU form: exactly --reflink=auto, one source, one destination', async () => {
  expect(await triageApproval(req('cp --reflink=auto source.txt output.txt'))).toMatchObject({ outcome: 'allow', tier: 1, rule: 'clone-file' })
  expect(APPROVAL_TRIAGE_RULES.find((r) => r.id === 'clone-file')!.pattern.test('cp --reflink=auto source.txt output.txt')).toBe(true)
})
it('the macOS form still settles', async () => {
  expect(await triageApproval(req('cp -c source.txt output.txt'))).toMatchObject({ outcome: 'allow', tier: 1, rule: 'clone-file' })
})
it.each([
  'cp --reflink=always source.txt output.txt',
  'cp --reflink source.txt output.txt',
  'cp --reflink=auto -R source.txt output.txt',
  'cp --reflink=auto -f source.txt output.txt',
  'cp --reflink=auto --force source.txt output.txt',
  'cp --reflink=auto source.txt a.txt b.txt',
  'cp --reflink=auto source.txt',
  'cp --reflink=auto .env out',
  'cp --reflink=auto escape/file out',
])('stays as strict as the -c form: %s is not auto-allowed', async (command) => {
  expect(await triageApproval(req(command))).not.toMatchObject({ outcome: 'allow' })
})
it('a --reflink=auto clone onto an existing file escalates (it would overwrite)', async () => {
  writeFileSync(join(tree, 'output.txt'), 'KEEP')
  expect(await triageApproval(req('cp --reflink=auto source.txt output.txt'))).toMatchObject({ outcome: 'escalate' })
})
it('a --reflink=auto clone into a folder that already holds that name escalates', async () => {
  mkdirSync(join(tree, 'dir')); writeFileSync(join(tree, 'dir', 'source.txt'), 'KEEP')
  expect(await triageApproval(req('cp --reflink=auto source.txt dir'))).toMatchObject({ outcome: 'escalate' })
})
