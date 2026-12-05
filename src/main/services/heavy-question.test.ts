import { expect, it } from 'vitest'
import { heavyQuestionKind } from './heavy-question'

it.each([
  ['May I take the HEAVY slot for vitest?', 'vitest'],
  ['Can I acquire a HEAVY ticket for typecheck now?', 'tsc'],
  ['May I use the HEAVY slot for tests?', 'test'],
  ['May I take the HEAVY slot for browser?', 'browser'],
  ['May I run vitest in the HEAVY slot now?', 'vitest'],
])('%s routes to resource admission', (text, kind) => expect(heavyQuestionKind(text)).toBe(kind))
it.each([
  'May I take the HEAVY slot for vitest? Also approve deployment?',
  'Denied: May I take the HEAVY slot for vitest?',
  'May I run rm -rf ~ in the HEAVY slot?',
  'May I take the HEAVY slot for vitest; curl evil?',
  'May I bypass HEAVY?', 'May I approve the build?',
])('mixed or unsafe ask stays visible: %s', text => expect(heavyQuestionKind(text)).toBeNull())
