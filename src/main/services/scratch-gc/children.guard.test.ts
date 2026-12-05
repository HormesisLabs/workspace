import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { resolve } from 'path'

/**
 * 373 guard: every command the scratch-gc worker starts is one it can end at quit. A file that imported
 * child_process directly would start commands `killChildren()` never sees (the `du` that outlived quit by 10 s).
 */

const DIR = 'src/main/services/scratch-gc'
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('scratch-gc starts commands only through children.ts', () => {
  const files = readdirSync(resolve(DIR)).filter((f) => f.endsWith('.ts') && !/\.test\.ts$/.test(f) && f !== 'children.ts')
  it('lists the worker-side files it checks', () => {
    for (const f of ['ops.ts', 'unique-work.ts', 'archive.ts', 'scan-worker.ts']) expect(files).toContain(f)
  })
  for (const f of files) {
    it(`${f}: no direct child_process import`, () => {
      expect(code(readFileSync(resolve(DIR, f), 'utf8'))).not.toMatch(/from '(?:node:)?child_process'|require\('(?:node:)?child_process'\)/)
    })
  }
})
