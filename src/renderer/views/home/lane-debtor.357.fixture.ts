/**
 * E1 (357) fixture: the four lanes the founder saw on 3 Dec as "running · waiting on <owner>" while nobody worked
 * (`tmp/next191/FOLLOWUPS.md`, 3 Dec), as the lane store held them after the PM's holds (ids, states, rounds, clocks,
 * parties and hold reasons copied from `workspace.lanes.list`; brief paths shortened), and their owners' archive stamps
 * as the founder's saved tabs held them (`archived.at`, reason `suspend`). the agent (539) has no archive stamp: a live row
 * suspended until shown. Plus one healthy lane whose owner is working, which must still read running.
 */
import type { LaneRecord } from '../../../shared/lanes'

/** 3 Dec 2026 07:40Z, when the lifecycle consult measured the fleet (about half an hour after the founder looked). */
export const NOW_3DEC = Date.UTC(2026, 11, 3, 7, 40)

const PM = { paneId: '68780288-eb58-4237-8869-099f7df9ce56', sessionId: '1bda0a8f-ffc1-45f2-a091-882c5c9e170d', name: 'Hormesis Workspace PM' }
const PENDING = { paneId: 'pending:reviewer', sessionId: null, name: 'a reviewer (at the first delivery)' }
const base = (over: Partial<LaneRecord> & Pick<LaneRecord, 'id' | 'title' | 'state' | 'owner' | 'reviewer'>): LaneRecord => ({
  project: 'd6b7148f-9074-4e96-b55f-fd1565a93723', release: null, integrator: PM, lead: PM, base: '/w', baseSha: null, brief: '/w/BRIEF.md',
  round: 1, maxRounds: 2, artifacts: { patch: null, sha: null, report: null, review: null }, gate: '', gateResult: null, stalled: null,
  required: [], events: [], tokens: { owner: 0, reviewer: 0 }, createdAt: 0, updatedAt: 0, stateSince: 0, ...over,
})

export const OWNER = {
  lena: 'f2303294-258d-4846-9d9e-af10f210716e', will: '90bb4939-0144-489c-a27f-90c84c134c1a',
  nora: 'd7b2b585-4a24-4292-82bf-54ceb6dd01f4', ravi: '33b184ee-eae0-4ad5-9217-a0b762deb856', healthy: 'e1e1e1e1-0000-4000-8000-000000000357',
} as const
export const PM_PANE = PM.paneId

export const LANES_3DEC: LaneRecord[] = [
  base({ id: 'auto/721-shared-conversations-58e0496b', title: '721 shared conversations', state: 'failed', round: 1,
    owner: { paneId: OWNER.lena, sessionId: '9112c1fb-ef95-439b-bfaa-b41349766722', name: 'Lena Y. (3) — Builder: shared conversation store (moves copy nothing)' },
    reviewer: { paneId: '26d659cd-408c-4319-91eb-c1d0de623ce7', sessionId: '3bf717a0-0554-47a1-adf2-c0a99af1c043', name: 'Timo R. (3) — Reviewer: 721 shared store (Codex)' },
    required: ['r1 item 1', 'r1 item 2', 'r1 item 3', 'r1 item 4', 'r1 item 5'],
    createdAt: 1795880228753, stateSince: 1795883795294, updatedAt: 1796275058838,
    hold: { until: 1796860799999, reason: 'Not being worked: owner archived after r1 FAIL. Waits on the links-vs-one-folder pick (731).', by: PM.paneId, byName: PM.name, at: 1796275058838 } }),
  base({ id: '715/codex-stuck', title: '715 Codex stuck', state: 'working', round: 7, maxRounds: 7,
    owner: { paneId: OWNER.will, sessionId: 'db0a9ac0-77c2-4a22-b55f-ff6c2e992388', name: 'Will B. (3) — Message delivery' },
    reviewer: { paneId: '06b1b3cb-c52d-4e8a-8ad3-408c92a3daaa', sessionId: '9118ba65-37fe-47e9-860d-c5b4884b132f', name: 'Isaac N. (3) — Reviewer: 715 r6 + 672b r9 (Codex)' },
    required: ['r6 item'], createdAt: 1795723301405, stateSince: 1795779980992, updatedAt: 1796275059801,
    hold: { until: 1796774399999, reason: 'Not being worked: owner archived. Folds into the 357 stuck-panes-hold-slots lane.', by: PM.paneId, byName: PM.name, at: 1796275059801 } }),
  base({ id: 'auto/612-arrange-gaps-in-groups-3c716e04', title: '612 arrange gaps in groups', state: 'working',
    owner: { paneId: OWNER.nora, sessionId: '986106fb-1d17-4973-b99e-58c54d3ae309', name: 'Nora N. (2) — Arrange' }, reviewer: PENDING,
    createdAt: 1794398952300, stateSince: 1794398979603, updatedAt: 1796275055347,
    hold: { until: 1797033599999, reason: 'Not being worked: owner archived for 3 weeks. Backlog triage (lane 670) decides ship, keep or drop on 11 Dec.', by: PM.paneId, byName: PM.name, at: 1796275055347 } }),
  base({ id: 'auto/539-capacity-aware-routing-524a2358', title: '539 capacity-aware routing', state: 'assigned',
    owner: { paneId: OWNER.ravi, sessionId: 'd67ff120-1911-434d-860e-3c1527bc8d86', name: 'Ravi F. (2) — Backend (Codex)' }, reviewer: PENDING,
    createdAt: 1793297320077, stateSince: 1793297320077, updatedAt: 1796275060682,
    hold: { until: 1797033599999, reason: 'Never started (no brief in 34 days). Backlog triage (670) decides on 11 Dec.', by: PM.paneId, byName: PM.name, at: 1796275060682 } }),
]

/** The control: a lane whose owner is working right now. */
export const HEALTHY_LANE: LaneRecord = base({ id: 'auto/e1-healthy-control', title: 'E1 healthy control', state: 'working',
  owner: { paneId: OWNER.healthy, sessionId: 'pty-healthy', name: 'Ada K. (3) — Builder' }, reviewer: PENDING,
  createdAt: NOW_3DEC - 3_600_000, stateSince: NOW_3DEC - 1_800_000, updatedAt: NOW_3DEC - 1_800_000 })

/** The owners' archive stamps (`archived.at`, ms) on 3 Dec: the agent 28 Nov 18:25Z, the agent 28 Nov 06:05Z, the agent 12 Nov 12:30Z. */
export const ASLEEP_AT: Record<string, number> = { [OWNER.lena]: 1795890342625, [OWNER.will]: 1795845911164, [OWNER.nora]: 1794486605621 }

/** The same lanes with no hold: what the row reads from the owner alone. */
export const unheld = (lanes: readonly LaneRecord[]): LaneRecord[] => lanes.map(l => ({ ...l, hold: null }))
