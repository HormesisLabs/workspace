import { expect, it } from 'vitest'
import { answersByPane, type InboxAnswer } from './wait-closes'
import type { HomeAgent } from '../home-map-model'

it('normalizes each of 1201 agents once for 200 inbox answers', () => {
  let nameReads = 0
  const agents = Array.from({ length: 1201 }, (_, i) => ({
    paneId: `p${i}`, title: `Agent ${i}.`,
    get displayName() { nameReads++; return `Agent ${i}.` },
  } as HomeAgent))
  const answers: InboxAnswer[] = Array.from({ length: 200 }, (_, i) => ({
    author: `Agent ${i % 10}.`, at: i + 1, kinds: ['ack'], text: '',
  }))
  const start = performance.now()
  const result = answersByPane(answers, agents)
  console.log(JSON.stringify({ agents: agents.length, answers: answers.length, nameReads, ms: performance.now() - start }))
  expect([...result]).toEqual(Array.from({ length: 10 }, (_, i) => [`p${i}`, 191 + i]))
  expect(nameReads).toBeLessThanOrEqual(agents.length)
})
