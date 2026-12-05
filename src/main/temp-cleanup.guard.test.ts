import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { uncleanTempAllocations } from './test-support/temp-cleanup-audit'

function tests(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? tests(join(dir, e.name)) : /\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name) ? [join(dir, e.name)] : [])
}

describe('test temporary directories have an owner and cleanup', () => {
  it('checks every test allocation, including aliases and nested mkdtemp calls', () => {
    const failures = tests(join(process.cwd(), 'src')).flatMap(file =>
      uncleanTempAllocations(readFileSync(file, 'utf8'), file).map(line => `${relative(process.cwd(), file)}:${line}`))
    expect(failures, 'Register each temp root with trackTempDir or remove it in a lifecycle hook/finally').toEqual([])
  }, 30_000)

  it('rejects unrelated cleanup, comments, exit hooks and a second unowned allocation', () => {
    expect(uncleanTempAllocations(`const dir = mkdtempSync(join(tmpdir(), 'hw-a-')); afterAll(() => rmSync(other, {recursive:true}))`)).toHaveLength(1)
    expect(uncleanTempAllocations(`const dir = mkdtempSync('prefix'); // rmSync(dir, {recursive:true})`)).toHaveLength(1)
    expect(uncleanTempAllocations(`const dir = mkdtempSync('prefix'); process.on('exit', () => rmSync(dir, {recursive:true}))`)).toHaveLength(1)
    expect(uncleanTempAllocations(`const dir = mkdtempSync('a'); const leak = mkdtempSync('b'); afterAll(() => rmSync(dir, {recursive:true}))`)).toHaveLength(1)
    expect(uncleanTempAllocations(`const {mkdtempSync:m}=fs; join(m('prefix'), 'file')`)).toHaveLength(1)
    expect(uncleanTempAllocations(`it('a', () => { const dir=mkdtempSync('a') }); it('b', () => { const dir='other'; try {} finally { rmSync(dir,{recursive:true}) } })`)).toHaveLength(1)
  })

  it('accepts lifecycle/finally cleanup and explicit tracked ownership', () => {
    expect(uncleanTempAllocations(`const dir = mkdtempSync('prefix'); afterAll(() => rmSync(dir, {recursive:true}))`)).toEqual([])
    expect(uncleanTempAllocations(`const dir = await mkdtemp('prefix'); try {} finally { await rm(dir, {recursive:true}) }`)).toEqual([])
    expect(uncleanTempAllocations(`join(trackTempDir(mkdtempSync('prefix')), 'file')`)).toEqual([])
  })
})
