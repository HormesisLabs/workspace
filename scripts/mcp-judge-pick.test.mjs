// judge-pick: the MCP schema accepts every documented `choices` form (the packaged
// server rejected [{ pick: { options } }] as not-an-object before the HTTP layer).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const src = readFileSync(new URL('../mcp-server/server.ts', import.meta.url), 'utf8')

test('workspace.judge.request choices schema accepts object, array and shorthand pick forms', () => {
  const at = src.indexOf("name: 'workspace.judge.request'")
  const block = src.slice(at, src.indexOf("required: ['title', 'artifacts']", at))
  assert.ok(block.includes('choices: {'), 'choices property exists')
  const choices = block.slice(block.indexOf('choices: {'), block.indexOf('commentRequired:'))
  assert.ok(!/choices: \{\s*type: 'object'/.test(choices), 'choices is not restricted to an object')
  assert.match(choices, /anyOf: \[/)
  assert.match(choices, /type: 'array', items: \{ anyOf: \[\{ type: 'string' \}, PICK_OPTION_SCHEMA, \{ type: 'object', properties: \{ pick: \{\} \}, required: \['pick'\] \}\] \}/)
  assert.match(choices, /options: \{ type: 'array', items: \{ anyOf: \[\{ type: 'string' \}, PICK_OPTION_SCHEMA\] \} \}/)
})

// 359 r3: the r2 description held unescaped double quotes, so server.ts stopped parsing
// (root typecheck does not cover mcp-server), and Claude Code cuts tool descriptions at 2,048.
test('server.ts parses and the workspace.judge.request description fits 2,048 chars', () => {
  const sf = ts.createSourceFile('server.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  assert.deepEqual(sf.parseDiagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')), [])
  let desc = null
  const visit = (n) => {
    if (ts.isObjectLiteralExpression(n)) {
      const prop = (k) => n.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === k)?.initializer
      if (prop('name')?.text === 'workspace.judge.request') desc = prop('description')?.text ?? null
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  assert.ok(desc, 'judge.request has a string description')
  assert.ok(desc.length <= 2048, `description is ${desc.length} chars`)
  assert.match(desc, /OPTIONS WITH PICTURES/)
})
