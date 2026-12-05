import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 306 guard: the value's only path is renderer input → preload → IPC SECRETS_SUBMIT → main → store/child.
 * A future edit that logs it, sends it over HTTP or puts it in a spawn's argv fails here, not in a review.
 */
const ROOT = resolve(__dirname, '../../../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const code = (text: string) => text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
const DIR = 'src/main/services/secrets'
const sources = readdirSync(join(ROOT, DIR)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => [`${DIR}/${f}`, read(`${DIR}/${f}`)] as const)

describe('306 secrets guard: no value in logs, HTTP or argv', () => {
  it('reads the module (a missing directory would pass vacuously)', () => {
    expect(sources.map(([f]) => f)).toEqual(expect.arrayContaining([`${DIR}/host.ts`, `${DIR}/routes.ts`, `${DIR}/store.ts`, `${DIR}/exec.ts`, `${DIR}/railway-set.ts`, `${DIR}/env-file.ts`, `${DIR}/redactor.ts`]))
  })

  it('no log, console or toast call in the secrets module names a value, the decrypted map or an IPC params object', () => {
    const hits = sources.flatMap(([f, text]) => code(text)
      .filter((l) => /(logger|log|console)\.(info|warn|error|debug|log)\(|h\.log\(|pushToast\(/.test(l))
      .filter((l) => /\bvalue\b|\bvalues\b|\bplain\b|\bparams\b|use\.values|input\.value/.test(l))
      .map((l) => `${f}: ${l.trim()}`))
    expect(hits).toEqual([])
  })

  it('no route reads a value from an HTTP body', () => {
    const routes = code(read(`${DIR}/routes.ts`)).join('\n')
    expect(routes).not.toMatch(/body\.value|body\.secret\b|req\.body\.value/)
  })

  it('every spawn argv is built without the value', () => {
    const railway = code(read(`${DIR}/railway-set.ts`)).join('\n')
    expect(railway).toMatch(/spawn\('railway', railwayArgs\(input\)/)
    expect(railway).toMatch(/railwayArgs\(input: Pick<RailwaySetInput, 'key' \| 'service' \| 'environment' \| 'skipDeploys'>\)/)
    const exec = code(read(`${DIR}/exec.ts`)).join('\n')
    expect(exec).toMatch(/\['\/bin\/sh', \['-c', input\.command\]\]/)
    // 533: only the fixed Electron runtime flag accompanies secret env values. 587: and the PATHS of file secrets' private
    // copies (materialiseSecretFiles returns NAME → path; a file's content never enters an environment).
    expect(exec).toContain("env: { ...input.env, ...input.secrets, ...fileRun?.env, ...(input.supervised ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }")
    expect(code(read(`${DIR}/secret-files.ts`)).join('\n')).toMatch(/env\[name\] = path\n/)
    expect(exec).toContain("[process.execPath, ['-e', EXEC_SUPERVISOR]]")
    expect(read(`${DIR}/exec-supervisor.ts`)).not.toContain('${')
  })

  it('the value enters main only through SECRETS_SUBMIT, and preload sends it nowhere else', () => {
    const preload = read('src/preload/index.ts')
    const block = preload.slice(preload.indexOf('  secrets: {'), preload.indexOf('\n  },', preload.indexOf('  secrets: {')))
    expect(block).toMatch(/submit: \(params: \{ requestId: string; value: string \}\) =>\s*ipcRenderer\.invoke\(IPC\.SECRETS_SUBMIT, params\)/)
    expect(block.match(/value/g)?.length).toBe(1)
  })

  it('the dialog keeps the value out of React state and clears the input', () => {
    const ui = code(read('src/renderer/components/shared/SecretPrompt.tsx')).join('\n')
    expect(ui).toMatch(/type="password"/)
    expect(ui).toMatch(/autoComplete="off"/)
    expect(ui).not.toMatch(/useState<string>\(\)[^\n]*value|setValue|value=\{/)
    expect(ui).toMatch(/input\.current\.value = ''/)
    expect(ui).not.toMatch(/console\./)
  })
})
