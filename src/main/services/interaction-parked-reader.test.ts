import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
it('shares the actual API parked mapping with the health reader, and clears it when delivery settles', () => {
  const source = readFileSync(__dirname + '/api-server.ts', 'utf8')
  const block = source.slice(source.indexOf('  const inboxItems ='), source.indexOf("  app.get('/api/agents/interactions'"))
  let read: (items: any[]) => any[] = items => items
  const code = ts.transpileModule(block + '\nreturn { parkedInteractions, withParked }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const { parkedInteractions } = new Function('ptyManager', 'registerParkedInteractionReader', code)({ getInboxItems: () => [{ id: 'inbox-1', queuePosition: 1, draft: true, reason: 'human draft' }] }, (fn: typeof read) => { read = fn })
  const input = [{ id: 'assignment', status: 'pending' }, { id: 'unrelated', status: 'pending' }]
  parkedInteractions.set('assignment', { sessionId: 'worker', inboxItemId: 'inbox-1' })
  expect(read(input)[0].parked).toMatchObject({ inboxItemId: 'inbox-1', draft: true })
  expect(read(input)[1].parked).toBeUndefined()
  expect(input[0]).not.toHaveProperty('parked')
  parkedInteractions.delete('assignment')
  expect(read(input)[0].parked).toBeUndefined()
})
