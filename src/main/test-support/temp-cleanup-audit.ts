import ts from 'typescript'

/** Conservative source guard: every allocation needs a specific disposal path.
 * Prefer trackTempDir for nested/returned allocations this small audit cannot follow.
 * Strings and comments are never evidence of cleanup. */
export function uncleanTempAllocations(source: string, file = 'test.ts'): number[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const nodes: ts.Node[] = []
  const walk = (n: ts.Node) => { nodes.push(n); ts.forEachChild(n, walk) }
  walk(tree)
  const name = (n: ts.Node) => ts.isPropertyAccessExpression(n) ? n.name.text : ts.isIdentifier(n) ? n.text : ''
  const ancestors = (n: ts.Node): ts.Node[] => { const out: ts.Node[] = []; for (let p = n.parent; p; p = p.parent) out.push(p); return out }
  const calls = nodes.filter(ts.isCallExpression)
  const aliases = new Set(['mkdtemp', 'mkdtempSync'])
  for (const n of nodes) {
    if (ts.isImportSpecifier(n) && /^(mkdtemp|mkdtempSync)$/.test(n.propertyName?.text ?? n.name.text)) aliases.add(n.name.text)
    if (ts.isBindingElement(n) && n.propertyName && /^(mkdtemp|mkdtempSync)$/.test(n.propertyName.getText(tree))) aliases.add(n.name.getText(tree))
  }
  const guaranteed = (n: ts.Node) => ancestors(n).some(p =>
    ts.isCallExpression(p) && ['afterEach', 'afterAll', 'beforeEach'].includes(name(p.expression)) ||
    ts.isBlock(p) && ts.isTryStatement(p.parent) && p.parent.finallyBlock === p)
  const removals = calls.filter(n => ['rm', 'rmSync'].includes(name(n.expression)) &&
    n.arguments[1] && /recursive\s*:\s*true/.test(n.arguments[1].getText(tree)) && guaranteed(n))
  const cleaned = (target: string, scope: ts.Node) => removals.some(n =>
    n.arguments[0]?.getText(tree) === target && (scope === tree || ancestors(n).includes(scope)))
  const collections = calls.filter(n => ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'push')
  return calls.filter(n => aliases.has(name(n.expression))).filter(n => {
    if (ancestors(n).some(p => ts.isCallExpression(p) && name(p.expression) === 'trackTempDir')) return false
    let value: ts.Node = n
    while (ts.isAwaitExpression(value.parent) || ts.isParenthesizedExpression(value.parent) ||
      ts.isCallExpression(value.parent) && name(value.parent.expression) === 'realpathSync') value = value.parent
    const parent = value.parent
    let target = '', scope: ts.Node = tree
    if (ts.isVariableDeclaration(parent)) {
      target = parent.name.getText(tree)
      // Locals in individual tests cannot borrow another test's similarly named cleanup.
      scope = ancestors(parent).find(p => ts.isBlock(p)) ?? tree
      if (ancestors(parent).some(p => ts.isCallExpression(p) && name(p.expression) === 'hoisted')) scope = tree
    } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) target = parent.left.getText(tree)
    else if (ts.isPropertyAssignment(parent)) target = parent.name.getText(tree)
    if (!target) return true
    if (cleaned(target, scope)) return false
    // A lifecycle hook can remove an explicit list of hoisted roots.
    if (removals.some(r => ancestors(r).some(p => ts.isForOfStatement(p) &&
      ts.isArrayLiteralExpression(p.expression) && p.expression.elements.some(e => e.getText(tree) === target)))) return false
    // Assigned aliases, e.g. dir = fixture.userData before afterEach removes dir.
    if (nodes.some(p => ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      p.right.getText(tree) === target && cleaned(p.left.getText(tree), scope))) return false
    // Hoisted return objects expose their local variables as properties (env.home).
    if (scope === tree && removals.some(r => r.arguments[0]?.getText(tree).endsWith(`.${target}`))) return false
    // Explicit ownership collections, drained by a lifecycle hook.
    for (const push of collections) {
      if (!push.arguments.some(a => a.getText(tree) === target) || scope !== tree && !ancestors(push).includes(scope)) continue
      const collection = (push.expression as ts.PropertyAccessExpression).expression.getText(tree)
      if (removals.some(r => ancestors(r).some(p =>
        ts.isCallExpression(p) && ['map', 'forEach'].includes(name(p.expression)) && p.expression.getText(tree).startsWith(collection + '.') ||
        ts.isForOfStatement(p) && p.expression.getText(tree).startsWith(collection + '.')))) return false
    }
    return true
  }).map(n => tree.getLineAndCharacterOfPosition(n.getStart(tree)).line + 1)
}
