import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

// Inspect executable AST nodes, not shell examples, shebang fixture text or
// mocked process tables. Every real Unix invocation needs a Windows exclusion
// at its execution site (a skipped test/suite or a guarded helper).
function unguardedUnix(source: string): number[] {
  const file = ts.createSourceFile('test.ts', source, ts.ScriptTarget.Latest, true)
  const vars = new Map<string, ts.Expression>()
  const names = new Set<string>()
  const visit = (node: ts.Node, fn: (n: ts.Node) => void) => { fn(node); ts.forEachChild(node, (n) => visit(n, fn)) }
  const realModule = (text: string) => ['child_process', 'node-pty'].some((mod) =>
    text.includes(mod) && !new RegExp(`vi\\.mock\\(['"](?:node:)?${mod}['"]`).test(source))
  const binding = (original: string, alias: string) => {
    if (/^(spawn|spawnSync|exec|execSync|execFile|execFileSync)$/.test(original)) names.add(alias)
  }
  visit(file, (n) => {
    if (ts.isImportDeclaration(n) && realModule(n.moduleSpecifier.getText(file))) {
      const c = n.importClause
      if (c?.name) names.add(c.name.text)
      if (c?.namedBindings && ts.isNamespaceImport(c.namedBindings)) names.add(c.namedBindings.name.text)
      else if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) binding(e.propertyName?.text ?? e.name.text, e.name.text)
    }
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isIdentifier(n.name)) vars.set(n.name.text, n.initializer)
      if (realModule(n.initializer.getText(file))) {
        if (ts.isObjectBindingPattern(n.name)) for (const e of n.name.elements) binding(e.propertyName?.getText(file) ?? e.name.getText(file), e.name.getText(file))
        else if (ts.isIdentifier(n.name)) names.add(n.name.text)
      }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && realModule(n.right.getText(file))) names.add(n.left.text)
  })
  const value = (n: ts.Expression, seen = new Set<string>()): unknown => {
    if (n.getText(file) === 'process.platform') return 'win32'
    if (ts.isParenthesizedExpression(n)) return value(n.expression, seen)
    if (ts.isStringLiteral(n)) return n.text
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false
    if (ts.isIdentifier(n) && vars.has(n.text) && !seen.has(n.text)) return value(vars.get(n.text)!, new Set([...seen, n.text]))
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) { const v = value(n.operand, seen); return v === undefined ? undefined : !v }
    if (ts.isBinaryExpression(n)) {
      const a = value(n.left, seen), b = value(n.right, seen)
      switch (n.operatorToken.kind) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken: return a === undefined || b === undefined ? undefined : a === b
        case ts.SyntaxKind.ExclamationEqualsEqualsToken: return a === undefined || b === undefined ? undefined : a !== b
        case ts.SyntaxKind.AmpersandAmpersandToken: return a === false || b === false ? false : a === undefined || b === undefined ? undefined : Boolean(a && b)
        case ts.SyntaxKind.BarBarToken: return a === true || b === true ? true : a === undefined || b === undefined ? undefined : Boolean(a || b)
      }
    }
    return undefined
  }
  // Resolve aliases and small wrappers (promisify(execFile), run(cmd, args),
  // require('node-pty').spawn). Their call sites still need their own guard.
  for (let pass = 0; pass < 4; pass++) visit(file, (n) => {
    if ((ts.isVariableDeclaration(n) && n.initializer) || ts.isFunctionDeclaration(n)) {
      const name = n.name && ts.isIdentifier(n.name) ? n.name.text : null
      const body = ts.isVariableDeclaration(n) ? n.initializer! : n.body
      if (name && body && [...names].some((f) => new RegExp(`\\b${f}\\b`).test(body.getText(file)))) names.add(name)
    }
  })
  const skipped = (expression: ts.Expression): boolean => {
    if (ts.isIdentifier(expression) && vars.has(expression.text)) return skipped(vars.get(expression.text)!)
    if (ts.isConditionalExpression(expression)) {
      const v = value(expression.condition)
      return v === true ? skipped(expression.whenTrue) : v === false ? skipped(expression.whenFalse) : false
    }
    if (ts.isPropertyAccessExpression(expression)) return expression.name.text === 'skip'
    if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)) {
      const kind = expression.expression.name.text, v = expression.arguments[0] && value(expression.arguments[0])
      return kind === 'skipIf' && v === true || kind === 'runIf' && v === false
    }
    return false
  }
  const excluded = (node: ts.Node): boolean => {
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      if (ts.isCallExpression(n)) {
        if (skipped(n.expression)) return true
        // node:test's { skip: process.platform === 'win32' } option.
        if (/^(test|it)$/.test(n.expression.getText(file)) && n.arguments.some((a) => ts.isObjectLiteralExpression(a) && a.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText(file) === 'skip' && value(p.initializer) === true))) return true
      }
      if (n.parent && ts.isIfStatement(n.parent)) {
        const v = value(n.parent.expression)
        if (n === n.parent.thenStatement && v === false || n === n.parent.elseStatement && v === true) return true
      }
      if (ts.isBlock(n) || ts.isSourceFile(n)) {
        for (const s of n.statements) {
          if (s.pos >= node.pos) break
          if (ts.isIfStatement(s) && value(s.expression) === true && (ts.isThrowStatement(s.thenStatement) || ts.isReturnStatement(s.thenStatement))) return true
        }
      }
    }
    return false
  }
  const unix = /^(?:\/(?:usr\/)?bin\/|(?:sh|bash|zsh|lsof|ps|find|diff|patch)(?:\s|$)|cp\s+-[^\s]*c)/
  const hits: number[] = []
  visit(file, (n) => {
    if (!ts.isCallExpression(n)) return
    const callee = n.expression.getText(file).replace(/!$/, '').split('.')[0]
    const direct = realModule(n.expression.getText(file)) && /\.(spawn|spawnSync|exec|execSync|execFile|execFileSync)$/.test(n.expression.getText(file))
    if (!names.has(callee) && !direct) return
    const first = n.arguments[0]
    const resolved = first && value(first)
    const text = typeof resolved === 'string' ? resolved : first && (ts.isStringLiteralLike(first) ? first.text : ts.isTemplateExpression(first) ? first.head.text : '')
    const clone = text === 'cp' && n.arguments[1] && /['"]-[^'"]*c/.test(n.arguments[1].getText(file))
    const shell = n.arguments.some((a) => ts.isObjectLiteralExpression(a) && a.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText(file) === 'shell' && ts.isStringLiteralLike(p.initializer) && unix.test(p.initializer.text)))
    if ((text && unix.test(text) || shell || clone) && !excluded(n)) hits.push(file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1)
  })
  return hits
}

function tests(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = join(dir, entry.name)
    return entry.isDirectory() ? tests(p) : /\.(?:test|spec)\.(?:ts|tsx|mjs|js)$/.test(p) ? [p] : []
  })
}

// Parses every test file in the repo (about 5 s idle): the default 5 s limit timed out under load.
it('tests do not execute Unix-only commands on Windows', () => {
  const files = ['src', 'scripts'].flatMap(tests).filter((p) => resolve(p) !== resolve('src/main/windows-test-exec.guard.test.ts'))
  expect(files.length).toBeGreaterThan(100)
  expect(files.flatMap((p) => unguardedUnix(readFileSync(p, 'utf8')).map((line) => `${relative('.', p)}:${line}`))).toEqual([])
}, 20_000)

it('detects direct, aliased, dynamic, wrapped and shell-option executions, not fixture strings', () => {
  const head = "import { execFileSync as run } from 'node:child_process';\n"
  for (const command of ['/bin/sh', 'zsh', 'lsof', 'ps', 'cp -c -R a b']) expect(unguardedUnix(head + `run('${command}', [])`)).toHaveLength(1)
  expect(unguardedUnix("const { execFileSync } = await import('child_process'); execFileSync('/bin/sh', [])")).toHaveLength(1)
  expect(unguardedUnix("import { execSync } from 'child_process'; execSync(cmd, { shell: '/bin/sh' })")).toHaveLength(1)
  expect(unguardedUnix(head + "const helper = (c) => run(c, []); helper('ps')")).toHaveLength(1)
  expect(unguardedUnix(head + "run('cp', ['-c', '-R', a, b])")).toHaveLength(1)
  expect(unguardedUnix("require('child_process').execFileSync('lsof', [])")).toHaveLength(1)
  expect(unguardedUnix(head + "const cmd = '/bin/sh'; run(cmd, [])")).toHaveLength(1)
  expect(unguardedUnix(head + `const fixture = "run('/bin/sh', [])"`)).toEqual([])
  expect(unguardedUnix("vi.mock('child_process', () => ({})); " + head + "run('ps', [])")).toEqual([])
})

it('requires an exclusion enclosing the call, not an unrelated platform check', () => {
  const head = "import { execFileSync as run } from 'child_process';\n"
  expect(unguardedUnix(head + "it.skipIf(process.platform === 'win32')('posix', () => run('/bin/sh', []))")).toEqual([])
  expect(unguardedUnix(head + "function helper() { if (process.platform === 'win32') throw Error('POSIX only'); return run('ps', []) }")).toEqual([])
  expect(unguardedUnix(head + "test('posix', { skip: process.platform === 'win32' }, () => run('ps', []))")).toEqual([])
  expect(unguardedUnix(head + "if (process.platform !== 'win32') { run('lsof', []) }")).toEqual([])
  expect(unguardedUnix(head + "it.skipIf(process.platform === 'win32')('other', () => {}); it('bad', () => run('ps', []))")).toHaveLength(1)
})
