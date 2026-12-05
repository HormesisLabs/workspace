import * as React from 'react'
import { afterAll, beforeAll } from 'vitest'

/**
 * React 19.2's DEV jsx runtime builds an Error("react-stack-top-frame") and a console.createTask for every element it
 * creates (owner stacks; node_modules/react/cjs/react-jsx-dev-runtime.development.js:324), up to 10,000 per second of
 * rendering (react-dom-client.development.js:17307 resets the count). The packaged app runs production React and never
 * pays it. On the Home map's heavy tests it was 74 % of drag500's drop and 3–7× their run time (release325, 27 Oct:
 * drop 3045 / 3485 / 2734 ms with it, 383 / 1353 / 599 ms without; wheel-fold 11.5 s → 2.0 s).
 *
 * Holding the count above the cap makes React use its shared "unknown owner" stack instead. Only owner stacks go: React
 * still warns (without the owner stack), and every other Error keeps its stack, so assertion failures stay readable.
 * Throws when the counter is gone, so a React upgrade that moves it fails loudly instead of slowing the tests again.
 */
export function withoutReactOwnerStacks(): () => void {
  const internals = (React as unknown as Record<string, Record<string, unknown> | undefined>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  const own = internals && Object.getOwnPropertyDescriptor(internals, 'recentlyCreatedOwnerStacks')
  if (!internals || !own || typeof internals.recentlyCreatedOwnerStacks !== 'number') {
    throw new Error('React owner-stack counter not found (React changed?): revisit src/renderer/lib/react-owner-stacks.testutil.ts')
  }
  Object.defineProperty(internals, 'recentlyCreatedOwnerStacks', { configurable: true, get: () => Infinity, set: () => {} })
  return () => { Object.defineProperty(internals, 'recentlyCreatedOwnerStacks', { ...own, value: 0 }) }
}

/** For a whole test file whose time is the map's render, not what it asserts. */
export function withoutReactOwnerStacksInThisFile(): void {
  let restore: (() => void) | undefined
  beforeAll(() => { restore = withoutReactOwnerStacks() })
  afterAll(() => restore?.())
}
