import { describe, it, expect } from 'vitest'
import {
  awaitingToast,
  finalMessageAsksQuestion,
  questionSummary,
  trailingProseLine,
} from './agent-question'

/**
 * #93: an agent that ends its turn ASKING YOU SOMETHING used to be
 * indistinguishable from one that finished its work — both produced a plain
 * Stop hook, a 5s "Claude done" toast, and an idle dot.
 *
 * The two halves of the contract, and the order they matter in:
 *   1. A false "awaiting" on every completed agent would destroy the amber
 *      signal, so the DEFAULT IS SILENCE. Most of these cases assert `false`.
 *   2. A real question must be caught within seconds.
 *
 * The strings below are shaped like Claude's actual final messages (bolded
 * closing question, trailing code fences, bullet lists of open questions),
 * because that is what `last_assistant_message` delivers verbatim.
 */

describe('finalMessageAsksQuestion — the question case', () => {
  it('flags a plain prose question at the end of a turn', () => {
    expect(
      finalMessageAsksQuestion(
        'I can wire the theme either way.\n\nShould this be light or system-default?',
      ),
    ).toBe(true)
  })

  it('flags the bolded closing question Claude usually writes', () => {
    expect(
      finalMessageAsksQuestion(
        'Here is the tradeoff between the two approaches.\n\n' +
          '**What feels right for your project — should we respect the system preference by default?**',
      ),
    ).toBe(true)
  })

  it('flags a question asked as the last bullet of an open-questions list', () => {
    expect(
      finalMessageAsksQuestion(
        'Before I start, two things are unclear:\n\n' +
          '- Should the migration run in one batch or per-tenant?\n' +
          '- Do we keep the old column for a release?',
      ),
    ).toBe(true)
  })

  it('flags a question wrapped in parentheses or quotes', () => {
    expect(finalMessageAsksQuestion('Pick one (Postgres or SQLite?)')).toBe(true)
    expect(finalMessageAsksQuestion('The prompt is "which environment?"')).toBe(true)
  })

  it('flags a question that ends with an inline-code option', () => {
    expect(finalMessageAsksQuestion('Should I pass `--force` or leave it off?')).toBe(true)
  })

  it('ignores trailing blank lines', () => {
    expect(finalMessageAsksQuestion('Which database?\n\n\n')).toBe(true)
  })
})

describe('finalMessageAsksQuestion — fail toward silence', () => {
  it('does NOT flag a clean completion', () => {
    expect(
      finalMessageAsksQuestion(
        'Fixed the race in the boot scheduler. Typecheck and tests pass; pushed to main.',
      ),
    ).toBe(false)
  })

  it('does NOT flag an offer of more work that is not a question', () => {
    expect(
      finalMessageAsksQuestion('Done. Let me know if you want the same treatment on the sidebar.'),
    ).toBe(false)
  })

  it('does NOT flag a question the agent then answers itself', () => {
    // It asked, then said what it will do regardless. Nothing is parked on you.
    expect(
      finalMessageAsksQuestion(
        'Should this be light or system-default? I went with system-default; say the word to change it.',
      ),
    ).toBe(false)
  })

  it('does NOT flag the "anything else?" courtesy closer', () => {
    // Grammatically a question, semantically "I am done". Flagging it would put
    // an amber dot on a large share of finished agents.
    expect(finalMessageAsksQuestion('All tests green. Anything else?')).toBe(false)
    expect(
      finalMessageAsksQuestion('Shipped.\n\nWant me to tackle anything else?'),
    ).toBe(false)
  })

  it('still flags a real question that merely contains that phrase', () => {
    expect(
      finalMessageAsksQuestion(
        'Should I also update anything else in the config, or only the one flag you named?',
      ),
    ).toBe(true)
  })

  it('does NOT flag a turn that ends with a code block', () => {
    expect(
      finalMessageAsksQuestion(
        'Here is the patch:\n\n```ts\nconst ok = a ? b : c\n```',
      ),
    ).toBe(false)
  })

  it('does NOT flag a question-mark line INSIDE an unclosed code block', () => {
    expect(
      finalMessageAsksQuestion('Output:\n\n```\nusage: tool [--help]\nwhat now?',
      ),
    ).toBe(false)
  })

  it('DOES flag a question that follows a closed code block', () => {
    expect(
      finalMessageAsksQuestion(
        'Here is the patch:\n\n```ts\nconst x = 1\n```\n\nShould I apply it to the other two call sites as well?',
      ),
    ).toBe(true)
  })

  it('does not flag empty, missing, or whitespace-only messages', () => {
    expect(finalMessageAsksQuestion(undefined)).toBe(false)
    expect(finalMessageAsksQuestion(null)).toBe(false)
    expect(finalMessageAsksQuestion('')).toBe(false)
    expect(finalMessageAsksQuestion('   \n\n  ')).toBe(false)
  })

  it('does not flag a bare question mark', () => {
    expect(finalMessageAsksQuestion('?')).toBe(false)
  })

  it('does not flag a statement that merely mentions a question', () => {
    expect(
      finalMessageAsksQuestion('I answered the "which theme?" question myself and moved on.'),
    ).toBe(false)
  })
})

describe('trailingProseLine', () => {
  it('strips list bullets and blockquote markers', () => {
    expect(trailingProseLine('- Should we ship it?')).toBe('Should we ship it?')
    expect(trailingProseLine('> Should we ship it?')).toBe('Should we ship it?')
    expect(trailingProseLine('2. Should we ship it?')).toBe('Should we ship it?')
  })

  it('returns null when the message ends inside or on a fence', () => {
    expect(trailingProseLine('text\n```')).toBeNull()
    expect(trailingProseLine('```\ncode?')).toBeNull()
  })
})

describe('questionSummary — what the toast card shows', () => {
  it('returns the closing question without markdown noise', () => {
    expect(
      questionSummary('Context here.\n\n**Light or system-default?**'),
    ).toBe('Light or system-default?')
  })

  it('trims a very long question from the FRONT, keeping the actual choice', () => {
    const q = `${'preamble '.repeat(60)}light or system-default?`
    const out = questionSummary(q)
    expect(out.startsWith('…')).toBe(true)
    expect(out.endsWith('light or system-default?')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(241)
  })

  it('is empty when there is nothing to show', () => {
    expect(questionSummary(undefined)).toBe('')
    expect(questionSummary('text\n```')).toBe('')
  })
})

describe('awaitingToast — the card that replaces "Claude done"', () => {
  // The regression this exists for: a 5s info toast is how a parked question
  // scrolled past while the human was looking at another pane.
  it('is STICKY and amber, like a permission prompt', () => {
    const t = awaitingToast('Should this be light or system-default?')
    expect(t.ttlMs).toBe(0)
    expect(t.severity).toBe('warn')
  })

  it('says what happened, and carries the question itself', () => {
    const t = awaitingToast('Context.\n\n**Light or system-default?**')
    expect(t.title).toBe('Claude asked you something')
    expect(t.title).not.toContain('done')
    expect(t.detail).toBe('Light or system-default?')
  })

  it('leaves detail undefined rather than empty when there is no question text', () => {
    expect(awaitingToast(undefined).detail).toBeUndefined()
  })
})
