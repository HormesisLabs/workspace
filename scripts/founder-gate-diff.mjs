/** Release-tree comparison and conservative import closure for isolated flake retries. */
import { readFileSync, readdirSync, lstatSync, existsSync, realpathSync } from 'node:fs'
import { resolve, relative, dirname, isAbsolute, sep, posix } from 'node:path'
import { createRequire, isBuiltin } from 'node:module'

const rel = (root, file) => relative(root, file).split(sep).join('/')
const inside = (root, file) => { const p = rel(root, file); return p && p !== '..' && !p.startsWith('../') && !isAbsolute(p) }
const inputDirs = ['src', 'scripts', 'mcp-server', 'resources', 'docs', '.hormesis']
const rootInput = name => /(?:\.config\.[cm]?[jt]s|\.config\.json|^tsconfig.*\.json)$/.test(name) || ['package.json', 'package-lock.json', 'electron-builder.yml', '.browserslistrc'].includes(name) || /^\.postcssrc/.test(name)
const globalInput = name => (!name.includes('/') && rootInput(name)) || /(?:^|\/)tsconfig[^/]*\.json$/.test(name)
const normalizedPath = value => posix.normalize(value.replace(/\\/g, '/')).replace(/^\.\//, '')

function paths(root) {
  const files = []
  const walk = path => {
    const stat = lstatSync(resolve(root, path))
    if (stat.isSymbolicLink()) throw new Error(`${path}: symbolic link`)
    if (stat.isFile()) files.push(path)
    else if (stat.isDirectory()) for (const name of readdirSync(resolve(root, path))) walk(`${path}/${name}`)
    else throw new Error(`${path}: not a regular input`)
  }
  for (const dir of inputDirs) if (existsSync(resolve(root, dir))) walk(dir)
  for (const name of readdirSync(root)) {
    if (/^\.env(?:\.|$)/.test(name)) throw new Error('environment file present; cannot prove identical test environment')
    if (rootInput(name)) walk(name)
  }
  return files
}

function contents(root, path) {
  const value = readFileSync(resolve(root, path))
  if (path !== 'package.json') return value
  const pkg = JSON.parse(value.toString())
  delete pkg.version // founder-build changes only this package field.
  return Buffer.from(JSON.stringify(pkg))
}

/** Named additions, removals and edits, without git metadata or build outputs. */
export function releaseDiff(root, previousRelease) {
  if (!previousRelease) return { files: null, problem: 'no --previous-release directory; flake forgiveness disabled' }
  try {
    root = realpathSync(root); previousRelease = realpathSync(previousRelease)
    if (root === previousRelease) throw new Error('previous release must be a separate tree')
    const current = new Set(paths(root)), previous = new Set(paths(previousRelease))
    const files = [...new Set([...current, ...previous])].filter(path => !current.has(path) || !previous.has(path) || !contents(root, path).equals(contents(previousRelease, path))).sort()
    return { files }
  } catch (err) { return { files: null, problem: `release comparison unavailable: ${err.message}` } }
}

// Vite aliases can shadow packages even when TS would resolve the package. Only
// literal absolute targets and node:path.resolve(literals) are understood here.
// An unsupported alias loses forgiveness instead of silently using TS's target.
function viteAliases(tree, ts) {
  const config = resolve(tree, 'vitest.config.ts')
  if (!existsSync(config)) return {}
  const ast = ts.createSourceFile(config, readFileSync(config, 'utf8'), ts.ScriptTarget.Latest, true)
  const resolvers = new Set(), aliases = {}
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) || !['path', 'node:path'].includes(node.moduleSpecifier.text)) continue
    const clause = node.importClause
    if (clause?.name) resolvers.add(`${clause.name.text}.resolve`)
    const bindings = clause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) resolvers.add(`${bindings.name.text}.resolve`)
    if (bindings && ts.isNamedImports(bindings)) for (const e of bindings.elements) if ((e.propertyName ?? e.name).text === 'resolve') resolvers.add(e.name.text)
  }
  const visit = node => {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast).replace(/['"]/g, '') === 'alias') {
      if (!ts.isObjectLiteralExpression(node.initializer)) throw new Error('nonliteral Vite aliases cannot be resolved safely')
      for (const entry of node.initializer.properties) {
        if (!ts.isPropertyAssignment(entry) || ts.isComputedPropertyName(entry.name)) throw new Error('computed Vite alias cannot be resolved safely')
        const key = ts.isStringLiteralLike(entry.name) ? entry.name.text : entry.name.getText(ast)
        const value = entry.initializer
        let target
        if (ts.isStringLiteralLike(value) && isAbsolute(value.text)) target = value.text
        else if (ts.isCallExpression(value) && resolvers.has(value.expression.getText(ast)) && value.arguments.every(ts.isStringLiteralLike)) target = resolve(tree, ...value.arguments.map(a => a.text))
        else throw new Error(`Vite alias ${key}: unresolved target`)
        if (!inside(tree, target)) throw new Error(`Vite alias ${key}: target leaves tree`)
        aliases[key] = target
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return aliases
}

/** Resolve both trees. Unknown local imports/dynamic expressions cost forgiveness, never turn red green. */
export function retryEligibility({ root, previousRelease, changedFiles, file }) {
  const no = reason => ({ eligible: false, reason })
  if (!previousRelease || !Array.isArray(changedFiles)) return no('no verified previous-release diff')
  if (!inside(root, resolve(root, file)) || !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)) return no('invalid failed test path')
  if (changedFiles.includes(file)) return no(`changed test: ${file}`)
  const config = changedFiles.find(globalInput)
  if (config) return no(`changed test configuration: ${config}`)
  try {
    root = realpathSync(root); previousRelease = realpathSync(previousRelease)
    if (root === previousRelease) return no('previous release must be a separate tree')
    const dependencies = new Set([file])
    // Load the parser only on a red full run, never during a green build or cache lookup.
    const ts = createRequire(import.meta.url)('typescript')
    for (const tree of [root, previousRelease]) {
      const aliases = viteAliases(tree, ts)
      const visited = new Set(), queue = [file], configs = new Map()
      if (existsSync(resolve(tree, 'vitest.config.ts'))) queue.push('vitest.config.ts')
      const optionsFor = path => {
        const preferred = path.startsWith('src/renderer/') ? 'tsconfig.web.json' : path.startsWith('mcp-server/') ? 'mcp-server/tsconfig.json' : 'tsconfig.node.json'
        const config = existsSync(resolve(tree, preferred)) ? preferred : 'tsconfig.json'
        if (!configs.has(config)) {
          const full = resolve(tree, config)
          const parsed = existsSync(full) ? ts.getParsedCommandLineOfConfigFile(full, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, ' ')) } }) : null
          const bad = parsed?.errors?.filter(d => d.code !== 18003) ?? []
          if (bad.length) throw new Error(`${config}: cannot resolve compiler options`)
          configs.set(config, { allowJs: true, moduleResolution: ts.ModuleResolutionKind.Bundler, ...parsed?.options })
        }
        return configs.get(config)
      }
      while (queue.length) {
        const path = queue.shift()
        if (visited.has(path)) continue
        visited.add(path); dependencies.add(path)
        const abs = resolve(tree, path)
        // Reject links along the entire path, including parent directories.
        const parts = path.split('/')
        for (let i = 1; i <= parts.length; i++) if (lstatSync(resolve(tree, ...parts.slice(0, i))).isSymbolicLink()) throw new Error(`${path}: symbolic link`)
        const source = readFileSync(abs, 'utf8')
        if (!/\.[cm]?[jt]sx?$/.test(path)) continue
        const ast = ts.createSourceFile(abs, source, ts.ScriptTarget.Latest, true)
        if (ast.parseDiagnostics.length) throw new Error(`${path}: cannot parse imports`)
        const specs = []
        const literals = []
        const add = node => {
          if (!node || !ts.isStringLiteralLike(node)) throw new Error(`${path}: nonliteral import`)
          specs.push(node.text)
        }
        const visit = node => {
          if (ts.isStringLiteralLike(node)) literals.push(normalizedPath(node.text))
          if (ts.isImportDeclaration(node) && ['node:module', 'module'].includes(node.moduleSpecifier.text)) {
            const bindings = node.importClause?.namedBindings
            if (bindings && ts.isNamedImports(bindings) && bindings.elements.some(e => (e.propertyName ?? e.name).text === 'createRequire')) throw new Error(`${path}: custom require binding cannot be resolved safely`)
          }
          if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText(ast) === 'createRequire') throw new Error(`${path}: custom require binding cannot be resolved safely`)
          if (path === 'vitest.config.ts' && ts.isPropertyAssignment(node) && ['setupFiles', 'globalSetup'].includes(node.name.getText(ast).replace(/['"]/g, ''))) {
            const entries = ts.isArrayLiteralExpression(node.initializer) ? [...node.initializer.elements] : [node.initializer]
            for (const entry of entries) {
              if (!ts.isStringLiteralLike(entry)) throw new Error('nonliteral test setup cannot be resolved safely')
              const setup = resolve(tree, entry.text)
              if (!inside(tree, setup)) throw new Error('test setup leaves the release tree')
              queue.push(rel(tree, setup))
            }
          }
          if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) add(node.moduleSpecifier)
          if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression)
          if (ts.isCallExpression(node)) {
            const expr = node.expression.getText(ast)
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword || ['require', 'module.require', 'require.resolve', 'import.meta.resolve'].includes(expr) || /^(?:vi|jest)\.(?:mock|doMock|importActual|importMock)$/.test(expr)) add(node.arguments[0])
            if (/(?:^|\.)createRequire$/.test(expr)) throw new Error(`${path}: custom require binding cannot be resolved safely`)
            if (/^import\.meta\.glob/.test(expr)) throw new Error(`${path}: glob imports cannot be resolved safely`)
          }
          ts.forEachChild(node, visit)
        }
        visit(ast)
        // Child-process subjects and fs reads are often data, not imports.
        // Fail closed for any changed path named anywhere in either closure.
        const named = changedFiles.find(changed => {
          const path = normalizedPath(changed)
          return literals.some(value => value && value !== '.' && (path === value || path.endsWith(`/${value}`)))
        })
        if (named) return no(`changed path named by test closure: ${named} (in ${path})`)
        for (const spec of specs) {
          const alias = Object.keys(aliases).find(key => spec === key || spec.startsWith(`${key}/`))
          if (!alias && isBuiltin(spec)) continue
          const lookup = alias ? aliases[alias] + spec.slice(alias.length) : spec
          const target = ts.resolveModuleName(lookup, abs, optionsFor(path), ts.sys).resolvedModule?.resolvedFileName
          let resolved = target
          if (!resolved && (lookup.startsWith('.') || isAbsolute(lookup))) {
            const candidate = resolve(dirname(abs), lookup.split('?')[0])
            if (existsSync(candidate) && lstatSync(candidate).isFile()) resolved = candidate
          }
          if (!resolved) {
            // Runtime packages may expose JS without type declarations; resolve those through Node.
            try { resolved = createRequire(abs).resolve(lookup) } catch { throw new Error(`${path}: unresolved import ${spec}`) }
          }
          if (!inside(tree, resolved)) throw new Error(`${path}: import ${spec} leaves the release tree`)
          const local = rel(tree, resolved)
          if (!local.startsWith('node_modules/')) {
            queue.push(local)
            // TS resolves declarations/source while Vite can prefer a sibling JS file.
            // Include every existing sibling implementation so a shadowing edit cannot escape the diff.
            if (/\.[cm]?[jt]sx?$/.test(local)) {
              const stem = local.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '')
              for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']) {
                const sibling = stem + ext
                if (existsSync(resolve(tree, sibling))) queue.push(sibling)
              }
            }
          }
        }
      }
    }
    // The build computes this diff BEFORE its temporary founder flag/version rewrite.
    // Comparing bytes here would mistake that rewrite for a release-source change.
    const touched = [...dependencies].find(path => changedFiles.includes(path))
    return touched ? no(`changed imported input: ${touched}`) : { eligible: true, dependencies: [...dependencies].sort() }
  } catch (err) { return no(`cannot prove unchanged imports: ${err.message}`) }
}
