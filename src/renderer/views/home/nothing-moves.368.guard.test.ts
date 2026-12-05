/** 368 · ONE guard for "nothing moves unless the human moves it" (founder, 8 Oct: "once again I moved one project and another
 *  moved on its own" · "I don't see why we're changing shit in the map during start up" · the groups move "Constantly").
 *  It has come back before (313, 331, 355), so it runs in every scoped check (`*.guard.test.ts`). Each case drives the real map:
 *  - drags (item 5): dragging a project never moves another one, drawn or saved, through a reload (a dropped project that
 *    would overlap lands at the nearest free spot); a seeded property run of random drags;
 *  - startup (item 6): a cold launch draws the saved layout as it is, from the first frame to steady state, while panes
 *    restore in batches, sleepers fold and a newcomer arrives.
 *  Membership (item 7) is `compact-strict.368.test.tsx` and `still-unarranged.368.test.tsx` (strict, no allowances).
 *  The cases live in the `*.368.cases.tsx` files beside this one (vitest runs them through this file only). */
import './drag-never-moves-neighbour.368.cases'
import './startup-still.368.cases'
