/** 674: BirdBite's 31 Lead-group agent panes as the founder's workspace.db held them on 20 Nov 2026 ~10:30Z (read-only
 *  snapshot; pane ids cut to 8 characters). `spawnedBy` is the creator pane (absent: the human made it); `asleepDays` is how
 *  long it has been asleep (absent: live). Shared by the lead-rule, Home fold and regroup tests. */
export interface FounderLeadGroupPane {
  paneId: string
  kind: 'claude' | 'codex'
  name: string
  identity?: { role: string; source: 'automatic' | 'user'; promotedFrom?: { role?: string; group?: string | null } }
  spawnedBy?: string
  asleepDays?: number
  mainLead?: boolean
}

export const BIRDBITE_LEAD_GROUP_20NOV: readonly FounderLeadGroupPane[] = [
  { paneId: "7f652d9e",kind: "codex",name: "Hana Z. — Codex pair",identity: {role: "Codex pair",source: "automatic"},spawnedBy: "9320776d" },
  { paneId: "4f295e95",kind: "claude",name: "Lena T. (3) — Correctness sprint lead",identity: {role: "Correctness sprint lead",source: "automatic"},spawnedBy: "9320776d" },
  { paneId: "16d23fda",kind: "claude",name: "Felix X. — PROD Lead",identity: {role: "PROD Lead",source: "user"},spawnedBy: "9320776d" },
  { paneId: "9320776d",kind: "claude",name: "BirdBite BigLead",mainLead: true },
  { paneId: "e7631315",kind: "claude",name: "Ravi X. (2) — Standing Fable consultant",identity: {role: "Standing Fable consultant",source: "automatic"},spawnedBy: "9320776d",asleepDays: 0 },
  { paneId: "d4d3cd7a",kind: "claude",name: "Daniel X. (2) — Fix track coordinator",identity: {role: "Fix track coordinator",source: "automatic"},spawnedBy: "9320776d",asleepDays: 0 },
  { paneId: "388860c3",kind: "claude",name: "Daniel Z. (2) — UI Lead (mail client)",identity: {role: "UI Lead (mail client)",source: "user",promotedFrom: {role: "Designer (Fable): queue filter + sort options",group: "Design"}},spawnedBy: "9320776d",asleepDays: 1.6 },
  { paneId: "13266c14",kind: "claude",name: "Hana Y. (2) — Plugin launch lead",identity: {role: "Plugin launch lead",source: "automatic"},spawnedBy: "9320776d",asleepDays: 2.7 },
  { paneId: "84701e45",kind: "codex",name: "Ben Z. (2) — Accuracy verdict second opinion",identity: {role: "Accuracy verdict second opinion",source: "automatic"},spawnedBy: "9320776d",asleepDays: 7.3 },
  { paneId: "f57bacd9",kind: "codex",name: "Norah W. (2) — Plan second opinion",identity: {role: "Plan second opinion",source: "automatic"},spawnedBy: "9320776d",asleepDays: 7.8 },
  { paneId: "4ce65461",kind: "claude",name: "Kip X. (2) — Planner",identity: {role: "Planner",source: "automatic"},spawnedBy: "d4d3cd7a",asleepDays: 7.8 },
  { paneId: "05ee5b85",kind: "claude",name: "Omar Y. (2) — Plan builder",identity: {role: "Plan builder",source: "automatic"},spawnedBy: "9320776d",asleepDays: 7.9 },
  { paneId: "9e667fcf",kind: "claude",name: "Quill Y. (2) — Consultant (Fable)",identity: {role: "Consultant (Fable)",source: "automatic"},spawnedBy: "9320776d",asleepDays: 10.2 },
  { paneId: "15904710",kind: "claude",name: "Ravi Y. (2) — Planner (Fable): outstanding items",identity: {role: "Planner (Fable): outstanding items",source: "automatic"},spawnedBy: "9320776d",asleepDays: 10.6 },
  { paneId: "50598ed7",kind: "claude",name: "Grace Z. (2) — Mail client lead (Fable)",identity: {role: "Mail client lead (Fable)",source: "user"},spawnedBy: "9320776d",asleepDays: 13 },
  { paneId: "164e60ec",kind: "claude",name: "Ada Y. (2) — v41.1 Lead",identity: {role: "v41.1 Lead",source: "user"},spawnedBy: "9320776d",asleepDays: 13.1 },
  { paneId: "b3ae922f",kind: "claude",name: "Isaac Y. (2) — Release card poster (chips)",identity: {role: "Release card poster (chips)",source: "automatic"},spawnedBy: "9320776d",asleepDays: 13.9 },
  { paneId: "653e0e2c",kind: "claude",name: "Lena Z. (2) — Strategy consultant (Fable): v41.1 vs mail client",identity: {role: "Strategy consultant (Fable): v41.1 vs mail client",source: "automatic"},spawnedBy: "9320776d",asleepDays: 15 },
  { paneId: "794bcd7a",kind: "claude",name: "Priya S. (2) — Fable consultant (week plan, read-only)",identity: {role: "Fable consultant (week plan, read-only)",source: "automatic"},spawnedBy: "9320776d",asleepDays: 18.2 },
  { paneId: "050e67b7",kind: "claude",name: "Yara Y. (2) — Grouping design lead (Fable)",identity: {role: "Grouping design lead (Fable)",source: "user"},spawnedBy: "9320776d",asleepDays: 22.8 },
  { paneId: "78b9f8d3",kind: "claude",name: "Jules Z. (2) — Consultant (Fable): release, backfill and week-plan review",identity: {role: "Consultant (Fable): release, backfill and week-plan review",source: "automatic"},spawnedBy: "9320776d",asleepDays: 23.2 },
  { paneId: "6fd285e9",kind: "claude",name: "Ada X. (2) — Fable: status review + founder priorities",identity: {role: "Fable: status review + founder priorities",source: "automatic"},spawnedBy: "9320776d",asleepDays: 24 },
  { paneId: "ac45d953",kind: "claude",name: "Daniel Y. — Consultant",identity: {role: "Consultant",source: "user"},spawnedBy: "9320776d",asleepDays: 25.6 },
  { paneId: "460b7734",kind: "codex",name: "Ravi V. — Codex pair to BIG LEAD",identity: {role: "Codex pair to BIG LEAD",source: "automatic"},spawnedBy: "9320776d",asleepDays: 28 },
  { paneId: "a13928cd",kind: "codex",name: "Yara Z. — Codex plan lead (50 payers by December)",identity: {role: "Codex plan lead (50 payers by December)",source: "automatic"},spawnedBy: "9320776d",asleepDays: 28.7 },
  { paneId: "d2d64130",kind: "claude",name: "Nils W. — Use-case & Content Lead",identity: {role: "Use-case & Content Lead",source: "user"},spawnedBy: "9320776d",asleepDays: 33.7 },
  { paneId: "9bd2ab1b",kind: "claude",name: "✳ Redesign BirdBite review queue axis",asleepDays: 43.1 },
  { paneId: "e4119e88",kind: "codex",name: "Ravi Z. — Agent",identity: {role: "Agent",source: "automatic"},spawnedBy: "9320776d",asleepDays: 43.2 },
  { paneId: "002e7283",kind: "claude",name: "Mila Z. — Agent",identity: {role: "Agent",source: "automatic"},asleepDays: 47.4 },
  { paneId: "b507cb5c",kind: "codex",name: "PM BirdBite",asleepDays: 57.1 },
  { paneId: "ef74f621",kind: "claude",name: "untitled",asleepDays: 64.8}
]

/** The 11 the 674 rule keeps as leads: six user-sourced lead identities and five panes the human filed under Lead. */
export const BIRDBITE_REAL_LEADS = ['9320776d', '16d23fda', '388860c3', '50598ed7', '164e60ec', '050e67b7', 'd2d64130', '9bd2ab1b', '002e7283', 'b507cb5c', 'ef74f621']
