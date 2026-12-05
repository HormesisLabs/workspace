# Role watchdog (fleet continuity s1)

Moved verbatim from `src/main/services/CLAUDE.md` lines 196–222 at fd43565d (476). Index: [../CLAUDE.md](../CLAUDE.md).

## role-watchdog.ts / -host.ts / -live.ts (fleet continuity s1): does the pane holding this role still exist?
Three subsystems watched the release integrator's pane the night it vanished and none asked that question:
`context-caps` watches an agent's CONTEXT size, the lanes stall ticker watches a LANE'S CLOCK (45 min, and the remedy
is a human escalation), `perma-agents` watches a DEFINITION's liveness artifact — which a lane's reviewer does not have.
- `role-watchdog.ts` — pure. `pickVacancies(roster, state, now, policy)`: a role unheld **continuously** past
  `graceMs` (3 min) and outside `cooldownMs` (15 min), longest-vacant first, ≤ 2 per sweep. **Dormant (archived) is
  HELD** — delivery wakes it. `vacantSince` clears only on seeing the role HELD, so a role that stays gone accumulates
  instead of resetting each sweep; a role that leaves the roster entirely is forgotten, not watched as a ghost.
  `successorBrief` / `announcement` are pointers-only text, and say so plainly when there is **no** handoff file.
- `role-watchdog-host.ts` — `RoleWatchdog.tick()` over injected ports. **Binds before it briefs** (a successor must not
  read that it holds something the workspace has not bound). A failure to spawn still records the respawn, so an
  unfillable role cannot become a spawn loop; a failed BRIEF keeps the binding (an unbriefed holder beats an unheld
  role); an unreadable roster replaces nobody (never fail open into a spawn).
- `role-watchdog-live.ts` — the live ports and the 60 s sweep (started in `index.ts` next to context-caps). The
  succession is `context-caps/live.ts`'s rotation **minus step 2**: there is no pane left to archive, which is the whole
  problem. Reuses `lanes().rebindParty` (whose only other caller is the planned rotation) and `RoleRegistry.claim`.
  Predecessor facts come from the records that OUTLIVED the pane — the lane's project and party name, or the claim —
  never from the pane, because "ask the pane" is exactly what failed.
- **The unit of succession is the PANE, not the role** (review FAIL, 21:0x). `listRoster` emits one row per lane x
  party, so one pane holding a role on N open lanes — the release integrator IS the integrator of every passed lane at
  once — yielded N vacancies with the same `lastPaneId`. `rebindParty` moves EVERY lane off that pane on the first
  succession, so successor #2 was a stray: spawned, briefed and announced as holding a lane already bound to #1.
  `pickVacancies` now groups by `lastPaneId` and returns one `Vacancy` carrying `roles[]`; the host spawns once,
  rebinds once, claims every workspace role in the group to that one successor, briefs once naming them all, announces
  once, and puts EVERY role of the group on cooldown (a role left off would be re-picked next sweep and spawn a stray).
  `maxPerSweep` counts panes.
- State is in memory on purpose: a vacancy seen before a restart is re-observed after it, not acted on from a stale note.
