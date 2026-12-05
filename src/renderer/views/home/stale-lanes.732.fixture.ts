/** 732 · the founder's BirdBite map on 1 Dec 2026 ~19:37Z (release354), anonymised: the 25 BirdBite cards his saved map
 *  drew (`hw.home.layout.v1` geometry) and the in-flight lanes naming any of them (GET /api/lanes). Pane ids are the first
 *  8 characters, roles are the role word only. `asleepDays`: an archived pane, asleep since; `suspended`: not archived, no
 *  process (availability suspended); `live`: its state with a process; `movedDaysAgo`: now − max(stateSince, updatedAt). */
export interface Founder732Pane { paneId: string; kind: "claude" | "codex"; group: string; role: string | null; lead: boolean; pinned: boolean; asleepDays?: number; suspended?: true; live?: "working" | "idle"; outputMinutesAgo?: number; mainLead?: true; spawnedBy?: string; identitySource?: "user" | "automatic" }
export interface Founder732Lane { state: string; movedDaysAgo: number; owner: string | null; reviewer: string | null; additionalReviewer: string | null }
export const FOUNDER_732_NOW = Date.parse("2026-12-01T19:37:18Z")
export const BIRDBITE_MAP_1DEC: Founder732Pane[] = [
  {"paneId": "9320776d", "kind": "claude", "group": "Lead", "lead": true, "pinned": true, "live": "working", "outputMinutesAgo": 2, "mainLead": true, "role": null},
  {"paneId": "242ec97f", "kind": "codex", "group": "Testing", "role": "Codex reviewer", "lead": false, "pinned": false, "asleepDays": 13.42, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "16d23fda", "kind": "claude", "group": "Lead", "role": "PROD Lead", "lead": true, "pinned": false, "live": "working", "outputMinutesAgo": 0, "spawnedBy": "9320776d", "identitySource": "user"},
  {"paneId": "c6f1c2c2", "kind": "claude", "group": "Backend", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 13.79, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "b1db1547", "kind": "claude", "group": "Backend", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 11.01, "spawnedBy": "16d23fda", "identitySource": "automatic"},
  {"paneId": "fe8f7899", "kind": "claude", "group": "Backend", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 8.27, "spawnedBy": "16d23fda", "identitySource": "automatic"},
  {"paneId": "f582f671", "kind": "codex", "group": "Backend", "role": "Builder", "lead": false, "pinned": false, "live": "idle", "outputMinutesAgo": 22, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "8919c2a1", "kind": "codex", "group": "Backend", "role": "Builder", "lead": false, "pinned": false, "live": "idle", "outputMinutesAgo": 22, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "64eca35c", "kind": "codex", "group": "Backend", "role": "Builder", "lead": false, "pinned": false, "live": "idle", "outputMinutesAgo": 22, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "b507cb5c", "kind": "codex", "group": "Consultants", "lead": false, "pinned": true, "asleepDays": 68.44, "role": null},
  {"paneId": "0006d774", "kind": "claude", "group": "Consultants", "role": "Consultant", "lead": false, "pinned": false, "asleepDays": 6.75, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "cb548d41", "kind": "claude", "group": "Frontend", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 8.11, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "017e81f8", "kind": "claude", "group": "Frontend", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 9.27, "spawnedBy": "4f295e95", "identitySource": "automatic"},
  {"paneId": "0fb18bf5", "kind": "claude", "group": "Frontend", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 8.05, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "610c5bb3", "kind": "claude", "group": "Frontend", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 7.99, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "2080f942", "kind": "codex", "group": "Frontend", "role": "Builder", "lead": false, "pinned": false, "live": "idle", "outputMinutesAgo": 22, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "dd598e75", "kind": "claude", "group": "Frontend", "role": "Builder", "lead": false, "pinned": false, "live": "working", "outputMinutesAgo": 5, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "beb3344a", "kind": "claude", "group": "Infra", "role": "Builder", "lead": false, "pinned": false, "asleepDays": 14.47, "spawnedBy": "16d23fda", "identitySource": "automatic"},
  {"paneId": "79c62130", "kind": "codex", "group": "Research", "role": "Codex prompt pair", "lead": false, "pinned": false, "suspended": true, "spawnedBy": "35aa2961", "identitySource": "automatic"},
  {"paneId": "e3f8be45", "kind": "codex", "group": "Testing", "role": "Reviewer", "lead": false, "pinned": false, "asleepDays": 13.41, "identitySource": "automatic"},
  {"paneId": "a4f84c67", "kind": "codex", "group": "Testing", "role": "Reviewer", "lead": false, "pinned": false, "asleepDays": 7.32, "identitySource": "automatic"},
  {"paneId": "6a0536a4", "kind": "codex", "group": "Testing", "role": "Reviewer", "lead": false, "pinned": false, "asleepDays": 8.48, "identitySource": "automatic"},
  {"paneId": "e4d5f337", "kind": "claude", "group": "Testing", "role": "E2E coverage owner", "lead": false, "pinned": false, "suspended": true, "spawnedBy": "9320776d", "identitySource": "automatic"},
  {"paneId": "a60f09e3", "kind": "codex", "group": "Testing", "role": "Reviewer", "lead": false, "pinned": false, "asleepDays": 8.05, "identitySource": "automatic"},
  {"paneId": "cbea144f", "kind": "claude", "group": "Testing", "role": "Release checks", "lead": false, "pinned": false, "live": "working", "outputMinutesAgo": 1, "spawnedBy": "16d23fda", "identitySource": "automatic"},
]
export const BIRDBITE_LANES_1DEC: Founder732Lane[] = [
  {"state": "reviewing", "movedDaysAgo": 2.62, "owner": "4fed4f6d", "reviewer": "9320776d", "additionalReviewer": null},
  {"state": "escalated", "movedDaysAgo": 7.93, "owner": "41985845", "reviewer": "a60f09e3", "additionalReviewer": null},
  {"state": "escalated", "movedDaysAgo": 8.23, "owner": "610c5bb3", "reviewer": "a60f09e3", "additionalReviewer": null},
  {"state": "working", "movedDaysAgo": 8.25, "owner": "cb548d41", "reviewer": "pending:reviewer", "additionalReviewer": null},
  {"state": "escalated", "movedDaysAgo": 8.32, "owner": "0fb18bf5", "reviewer": "a60f09e3", "additionalReviewer": null},
  {"state": "escalated", "movedDaysAgo": 8.43, "owner": "fe8f7899", "reviewer": "6a0536a4", "additionalReviewer": null},
  {"state": "assigned", "movedDaysAgo": 9.25, "owner": "0006d774", "reviewer": "pending:reviewer", "additionalReviewer": null},
  {"state": "assigned", "movedDaysAgo": 9.29, "owner": "017e81f8", "reviewer": "pending:reviewer", "additionalReviewer": null},
  {"state": "failed", "movedDaysAgo": 11.01, "owner": "b1db1547", "reviewer": "a4f84c67", "additionalReviewer": null},
  {"state": "failed", "movedDaysAgo": 13.82, "owner": "c6f1c2c2", "reviewer": "242ec97f", "additionalReviewer": null},
  {"state": "working", "movedDaysAgo": 14.99, "owner": "6e4f6705", "reviewer": "e3f8be45", "additionalReviewer": null},
  {"state": "assigned", "movedDaysAgo": 15.47, "owner": "beb3344a", "reviewer": "pending:reviewer", "additionalReviewer": null},
  {"state": "assigned", "movedDaysAgo": 19.96, "owner": "e4d5f337", "reviewer": "pending:reviewer", "additionalReviewer": null},
  {"state": "assigned", "movedDaysAgo": 41.54, "owner": "79c62130", "reviewer": "e3f8be45", "additionalReviewer": null},
]
