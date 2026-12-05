import { describe, it, expect } from 'vitest'
import {
  summarizeNotificationBody,
  osNotificationTitle,
  OS_NOTIFICATION_BODY_CHARS,
  distinctBody,
  shapeOsNotification,
} from './notification-text'

/**
 * The OS clips a banner body to ~2 lines whatever we pass, so the only thing we
 * control is WHICH text lands there. These pin "front-loaded, boundary-trimmed"
 * rather than a hard cut mid-word.
 */
describe('summarizeNotificationBody', () => {
  it('leaves anything already short alone', () => {
    expect(summarizeNotificationBody('Build passed.')).toBe('Build passed.')
    expect(summarizeNotificationBody('')).toBe('')
    expect(summarizeNotificationBody(undefined)).toBe('')
  })

  it('prefers a complete first sentence — it reads finished, not truncated', () => {
    const detail =
      'Restore failed for three panes because their conversation ids are gone. They were started with --continue instead, so the history is only in the journal.'
    const out = summarizeNotificationBody(detail)
    expect(out).toBe(
      'Restore failed for three panes because their conversation ids are gone.',
    )
    expect(out).not.toMatch(/…$/) // a whole sentence needs no ellipsis
  })

  it('trims at a word boundary with an ellipsis when no sentence fits', () => {
    const detail = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar'
    const out = summarizeNotificationBody(detail, 40)
    expect(out.endsWith('…')).toBe(true)
    const kept = out.slice(0, -1)
    // The meaningful property: the kept text is a PREFIX of the original that
    // ends exactly where a word ends — never part-way through one.
    expect(detail.startsWith(kept)).toBe(true)
    expect(detail[kept.length]).toBe(' ')
  })

  it('collapses whitespace so newlines do not eat the budget', () => {
    expect(summarizeNotificationBody('one\n\n  two   three')).toBe('one two three')
  })

  it('hard-cuts only when a single token exceeds the whole budget', () => {
    const out = summarizeNotificationBody('z'.repeat(300))
    expect(out.length).toBeLessThanOrEqual(OS_NOTIFICATION_BODY_CHARS + 1)
    expect(out.endsWith('…')).toBe(true)
  })

  it('ignores a trivially short leading sentence rather than summarising to "OK."', () => {
    const detail = 'OK. ' + 'the part that actually matters goes on for a while '.repeat(4)
    const out = summarizeNotificationBody(detail)
    expect(out).not.toBe('OK.')
    expect(out.length).toBeGreaterThan(20)
  })
})

describe('osNotificationTitle', () => {
  it('puts the project first — the title is never clipped away', () => {
    expect(osNotificationTitle('Claude needs you', 'BirdBite')).toBe(
      'BirdBite · Claude needs you',
    )
  })

  it('works with no project', () => {
    expect(osNotificationTitle('Claude needs you')).toBe('Claude needs you')
    expect(osNotificationTitle('Claude needs you', '  ')).toBe('Claude needs you')
  })

  it('keeps the project and trims the rest when the title is long', () => {
    const out = osNotificationTitle('a'.repeat(200), 'BirdBite')
    expect(out.startsWith('BirdBite · ')).toBe(true)
    expect(out.endsWith('…')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(60)
  })
})

/**
 * TASK AE — the OS banner was spending one of its two body lines repeating the
 * title. The two fields must carry DIFFERENT information: title = who + what,
 * body = the thing you cannot infer from it.
 */
describe('distinctBody', () => {
  it('drops a body that merely repeats the title', () => {
    expect(distinctBody('Claude needs you', 'Claude needs you')).toBeUndefined()
    expect(distinctBody('Claude needs you', 'Claude needs you.')).toBeUndefined()
    expect(distinctBody('Claude needs you', 'claude needs you!')).toBeUndefined()
    expect(distinctBody('Claude needs you', '  Claude   needs you  ')).toBeUndefined()
  })

  it('drops an empty or missing detail rather than sending a blank line', () => {
    expect(distinctBody('Build finished', undefined)).toBeUndefined()
    expect(distinctBody('Build finished', null)).toBeUndefined()
    expect(distinctBody('Build finished', '   ')).toBeUndefined()
  })

  it('keeps a detail that says something new', () => {
    expect(distinctBody('Build finished', 'Ran 726 tests in 4.2s.')).toBe('Ran 726 tests in 4.2s.')
    // A body that opens with the title and CONTINUES past it is a summary
    // followed by its detail — kept. Only a body that adds nothing is dropped.
    expect(distinctBody('Claude needs you', 'Claude needs you to approve `rm -rf dist`')).toBe(
      'Claude needs you to approve `rm -rf dist`',
    )
    // ...and a truncated echo of the title still adds nothing.
    expect(distinctBody('Claude needs you', 'Claude needs')).toBeUndefined()
  })

  it('never returns a body equal to the title, for any input', () => {
    const cases = ['Claude done', 'Restore failed', 'Update ready']
    for (const t of cases) {
      for (const d of [t, `${t}.`, t.toUpperCase(), ` ${t} `, '', undefined]) {
        const body = distinctBody(t, d)
        expect(body === undefined || body.toLowerCase() !== t.toLowerCase()).toBe(true)
      }
    }
  })
})

/**
 * We don't control macOS's layout, but we control the text. "Aligned" for an
 * OS notification means every one has the same structure, so a stack of them in
 * Notification Center reads as a set.
 */
describe('shapeOsNotification', () => {
  const APP = 'Hormesis Workspace'

  it('always leads with a source, whether or not there is a project', () => {
    const withProject = shapeOsNotification({
      title: 'Claude needs you', projectName: 'BirdBite', tabName: 'landing CRO', appName: APP,
    })
    const withTabOnly = shapeOsNotification({ title: 'Claude done', tabName: 'scratch', appName: APP })
    const bare = shapeOsNotification({ title: 'Update ready', appName: APP })

    expect(withProject.title).toBe('BirdBite · Claude needs you')
    expect(withTabOnly.title).toBe('scratch · Claude done')
    expect(bare.title).toBe('Hormesis Workspace · Update ready')
    // The invariant: never sometimes-prefixed.
    for (const s of [withProject, withTabOnly, bare]) expect(s.title).toContain(' · ')
  })

  it('does not repeat the source line in the subtitle', () => {
    // Tab === project would have read "BirdBite / BirdBite" down the banner.
    expect(
      shapeOsNotification({ title: 'x', projectName: 'BirdBite', tabName: 'BirdBite', appName: APP }).subtitle,
    ).toBeUndefined()
    // A tab that IS the source (no project) is already in the title.
    expect(shapeOsNotification({ title: 'x', tabName: 'scratch', appName: APP }).subtitle).toBeUndefined()
    expect(
      shapeOsNotification({ title: 'x', projectName: 'BirdBite', tabName: 'landing', appName: APP }).subtitle,
    ).toBe('landing')
  })

  it('never puts the title in the body, and sends no body when there is nothing to add', () => {
    expect(
      shapeOsNotification({ title: 'Claude needs you', detail: 'Claude needs you', appName: APP }).body,
    ).toBe('')
    expect(shapeOsNotification({ title: 'Build finished', appName: APP }).body).toBe('')
    const real = shapeOsNotification({
      title: 'Build finished', detail: 'Ran 751 tests in 9.7s.', projectName: 'BirdBite', appName: APP,
    })
    expect(real.body).toBe('Ran 751 tests in 9.7s.')
    expect(real.body).not.toBe(real.title)
  })
})
