/**
 * WHO OWNS AN UNANSWERED QUESTION, and what happens to it while nobody has
 * answered it.
 *
 * The gap (question-routing lane, 21 Sep): a pane's question had exactly one
 * destination — the human at the keyboard. `attention-routing.ts` (s0) already
 * says a worker's question belongs to its lead, and `attention-host` relays one
 * line into that lead's composer. But the relay is fire-and-forget: it can park
 * behind a human draft, no record of the outstanding question exists, so
 * nothing can be listed, answered or waited on, and every question that slipped
 * through landed on the founder. Two real cases the morning this was written:
 * a lane owner escalated three questions to him, two of which were his lane
 * owner's, and the successor who took that lane over asked him a
 * test-acceptance question that was also hers.
 *
 * This module is the pure half: who the owner is, and the wording of the three
 * surfaces that must never go silent — the asking pane, the owner's item, and
 * the founder's card when the owner hands it over.
 *
 * DECIDED BY THE LANE PM (the agent, 21 Sep), and it differs from the brief:
 *   - (REVERSED by 192, the agent, 24 Sep — see OWNER_ANSWER_WINDOW_MS.) An
 *     unanswered question never reached the founder on a clock; the clock only
 *     re-prompted the owner. A BirdBite worker then sat ~40 min on "awaiting
 *     explicit go" and the founder noticed before anyone else did. The owner
 *     still gets it first and is still nudged; after the window it is his.
 *   - Ownership evidence from the ledger is a `delegation` receipt and nothing
 *     else; below that, the existing chain (spawn → fleet chief → project lead)
 *     is unchanged.
 *   - (REVERSED by 279, 1 Oct, founder: "these agents don't need me") A
 *     WORKER's `workspace.tasks.escalate` reaches its owner first, like its
 *     questions: on 1 Oct every worker ask that reached the founder directly
 *     was an escalate. The owner answers it or hands it over (.toHuman), and the
 *     same window applies. A LEAD's escalation, an ask that is his by subject
 *     (money, customers, taste) and an escalation from a pane with no owner
 *     still go straight to him.
 *
 * FAIL TOWARD THE FOUNDER. Every unresolvable case here returns null, and the
 * caller's existing behaviour — the founder — takes over. This lane may lose an
 * owner; it must never lose a question.
 */

/** Author stamp on the owner's pull-inbox records. Main-owned; scopes retention and recovery. */
export const QUESTION_UPDATE_AUTHOR = 'workspace:question-router'

/**
 * How long an unanswered question waits before its owner is nudged again, by
 * nudge count. It lengthens so a busy owner is not pestered and a forgotten
 * question is still never silent; it never ends, because ending it is what
 * "hanging" means.
 *
 * 15 minutes first, against the permission coordinator's 30 seconds: a blocked
 * tool call is cheap to re-ask, a question needs thinking time, and an owner
 * mid-turn cannot read anything inside a minute.
 */
export const QUESTION_NUDGE_STEPS_MS = [15 * 60_000, 30 * 60_000, 60 * 60_000] as const

export function nudgeDelayMs(nudges: number): number {
  const i = Math.max(0, Math.min(Math.floor(nudges), QUESTION_NUDGE_STEPS_MS.length - 1))
  return QUESTION_NUDGE_STEPS_MS[i]
}

export type QuestionOwnerVia = 'ledger-delegation' | 'spawn-chain' | 'fleet-chief' | 'project-lead'

export interface QuestionOwner {
  paneId: string
  sessionId: string
  name: string
  via: QuestionOwnerVia
}

/** A live agent pane, as the owner resolver needs it. */
export interface QuestionPane {
  paneId: string
  sessionId: string
  name: string
  projectId: string | null
  spawnedByPaneId?: string | null
  fleetId?: string | null
  fleetRole?: string | null
  /** Static lead membership (`lead-membership.ts`) or fleet chief: someone whose asks are the human's. */
  lead: boolean
  lastActivityMs: number
}

/** One row of the interactions ledger, narrowed to what ownership reads. */
export interface QuestionReceipt {
  at: number
  status: string
  kind: string
  source: { paneId?: string | null; sessionId?: string | null }
  target: { paneId?: string | null; sessionId?: string | null }
}

/** The newest delivered delegation INTO this exact pane + PTY, from a pane that still runs the recorded PTY. */
function ledgerOwner(asker: QuestionPane, panes: Map<string, QuestionPane>, receipts: QuestionReceipt[]): QuestionOwner | null {
  const newest = receipts
    .filter((r) => r.status === 'delivered' && r.kind === 'delegation'
      && r.target.paneId === asker.paneId && r.target.sessionId === asker.sessionId
      && !!r.source.paneId && !!r.source.sessionId && r.source.paneId !== asker.paneId)
    .sort((a, b) => b.at - a.at)[0]
  if (!newest) return null
  const source = panes.get(newest.source.paneId!)
  // A briefing pane that has since been rotated out no longer runs the recorded
  // PTY. Ownership is stale, and nothing older is substituted for it — the
  // chain below decides instead.
  if (!source || source.sessionId !== newest.source.sessionId) return null
  return { paneId: source.paneId, sessionId: source.sessionId, name: source.name, via: 'ledger-delegation' }
}

/**
 * Who owns this pane's question, or null when nobody does (the founder's, as
 * today).
 *
 * Order, and why the ledger is first: context caps spawn a FRESH pane on
 * rotation, so `spawnedByPaneId` is severed; and a successor assigned by brief
 * rather than by spawn never had one. Both of the incidents this lane exists
 * for fall through the spawn chain into "the project's most recently active
 * Lead pane", which is a guess. A delivered `delegation` receipt is the one
 * piece of recorded evidence that survives a rotation, so it outranks the rest.
 * Below it the existing chain is unchanged.
 *
 * A pane that is itself a lead has no owner here: the founder's standing rule
 * is that his leads' questions are his. Only he can widen that.
 */
export function ownerOfQuestion(askerPaneId: string, panes: QuestionPane[], receipts: QuestionReceipt[] = []): QuestionOwner | null {
  const byId = new Map(panes.map((p) => [p.paneId, p]))
  const asker = byId.get(askerPaneId)
  if (!asker || asker.lead) return null

  const ledger = ledgerOwner(asker, byId, receipts)
  if (ledger) return ledger

  // 1. the spawn chain, bounded (a cycle or a gone creator ends it)
  let cursor = asker.spawnedByPaneId ? byId.get(asker.spawnedByPaneId) : undefined
  for (let i = 0; cursor && i < 8; i++) {
    if (cursor.paneId === askerPaneId) break
    if (cursor.lead) return { paneId: cursor.paneId, sessionId: cursor.sessionId, name: cursor.name, via: 'spawn-chain' }
    cursor = cursor.spawnedByPaneId ? byId.get(cursor.spawnedByPaneId) : undefined
  }
  // 2. the fleet's chief
  if (asker.fleetId) {
    const chief = panes.find((p) => p.fleetId === asker.fleetId && p.fleetRole === 'chief' && p.paneId !== askerPaneId)
    if (chief) return { paneId: chief.paneId, sessionId: chief.sessionId, name: chief.name, via: 'fleet-chief' }
  }
  // 3. the project's lead pane, most recently active
  const leads = panes.filter((p) => p.paneId !== askerPaneId && p.projectId === asker.projectId && p.lead)
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs)
  return leads[0] ? { paneId: leads[0].paneId, sessionId: leads[0].sessionId, name: leads[0].name, via: 'project-lead' } : null
}

export const OWNER_VIA_TEXT: Record<QuestionOwnerVia, string> = {
  'ledger-delegation': 'it briefed this pane',
  'spawn-chain': 'it spawned this pane',
  'fleet-chief': "it is this pane's fleet chief",
  'project-lead': "it is this project's lead",
}

/**
 * How long the OWNER holds an unanswered question before it becomes the
 * founder's (192). One nudge lands inside it (at 15 min), so the owner is told
 * twice. Thirty minutes because the incident that set it was a forty-minute
 * silent wait the founder found first.
 */
export const OWNER_ANSWER_WINDOW_MS = 30 * 60_000

/** Delay until the next clock event: the next nudge, or the end of the owner's window, whichever is sooner. */
export function nextClockDelayMs(nudges: number, askedAt: number, now: number): number {
  return Math.max(0, Math.min(nudgeDelayMs(nudges), askedAt + OWNER_ANSWER_WINDOW_MS - now))
}

/**
 * Asks that are the FOUNDER'S by their subject, whoever owns the pane: money,
 * customers, taste (192 brief). Narrow on purpose — agents asking him what a
 * lead could answer is the standing complaint, so only an ask that plainly
 * spends money, touches a customer, or is a look/brand call qualifies. Run on
 * the turn's final paragraph (`finalProseBlock`), never the whole report.
 */
export type FounderTopic = 'money' | 'customers' | 'taste'
const FOUNDER_TOPICS: Array<{ topic: FounderTopic; re: RegExp }> = [
  // Money the ASK spends — not an amount the report happens to quote ("the £7,500 bug", "£14.5bn across 289 documents").
  { topic: 'money', re: /\b(?:costs?|spend(?:ing)?|budget|pay(?:ing)? for|charge)\b[^.;!?]{0,30}[$€£]\s?[1-9]|[$€£]\s?[1-9][\d.,]*k?\b[^.;!?]{0,25}\b(?:spend|run|budget|stop|per month|\/month|a month)\b|\bgo on the [$€£]|\b(?:budget (?:line|call)|the (?:\w+ )?spend|paid (?:run|test|screen)s?|cost stop|pricing(?: decision| change| config)?|price change|discount code|coupon)\b/i },
  { topic: 'customers', re: /\b(?:email|e-mail|message|contact|write to|reply to|reach out to|notify)\b[^.;!?]{0,40}\b(?:customers?|clients?|subscribers?|cohort|paying (?:users?|accounts?))\b|\b(?:outreach (?:message|email)|win-back|welcome (?:note|email))\b|\b(?:live|backfill|change|write|writes) (?:on|against|to) (?:a |live )?paying (?:users?|customers?|accounts?)\b/i },
  { topic: 'taste', re: /\b(?:brand(?!-new)(?:ing)?|look and feel|visual (?:ok|approval|call)|design direction|tone of voice|which (?:look|style|palette|variant))\b/i },
]
export function founderTopic(ask: string): FounderTopic | null {
  return FOUNDER_TOPICS.find((t) => t.re.test(ask))?.topic ?? null
}
export const FOUNDER_TOPIC_WHY: Record<FounderTopic, string> = {
  money: 'it spends money: that is your call, so it skipped the lead',
  customers: 'it touches a customer: that is your call, so it skipped the lead',
  taste: 'it is a look or brand call: that is yours, so it skipped the lead',
}

/** 279: what `workspace.tasks.escalate` tells a worker whose escalation its owner now holds. */
export function escalationHeldNote(owner: QuestionOwner, windowMs = OWNER_ANSWER_WINDOW_MS): string {
  return `${owner.name} (${OWNER_VIA_TEXT[owner.via]}) has this first: they answer it into your pane, or hand it to the founder. `
    + `If they have not answered within ${Math.round(windowMs / 60_000)} min it reaches the founder anyway.`
}

/**
 * 279 r2 (the agent, 1 Oct): an ESCALATION only the founder can act on skips the
 * owner — no lead hold. Wider than `founderTopic` on purpose (that one gates
 * plain questions): an escalate is already a claim that a human is needed, so
 * a miss here only means the lead holds it first, and a false match is today's
 * founder path. Measured on 1 Oct's real escalations and on 32,049 lines of lane
 * notes (tmp/next191/279-codex-quiet/r2/fp-scan.txt): code words that read like
 * these subjects — an API "contract", shell `$1`, release trees, notarizing a
 * build, `api-key` headers — are excluded. r3 (verdict F3, 2 Oct): the verifier's 46 probes
 * (verify-r2/classifier-probe.txt) all classify as labelled; on the same 33,926 lines r3 keeps every r2
 * match and adds only credential subjects (r3/fp-scan-diff.txt).
 */
export type FounderOnly = 'secret' | 'money' | 'legal' | 'real-world' | 'publish'
// 279 r3 (verdict F3): a span that does not cross a sentence, but does cross a version or file dot ("v2.3", ".env").
const SPAN = String.raw`(?:[^.;!?\n]|[.](?=\w))`
// An ask for something: "need / add / paste / provide / missing … <thing>".
const ASK = String.raw`\b(?:needs?|needed|add|paste|provide|missing|give (?:me|us)|send (?:me|us)|share (?:the|your)|set ?up|requires?|want)\b${SPAN}{0,40}`
// Code words that are keys or tokens without being secrets ("React key", "cache key", "token budget").
const NOT_A_SECRET_BEFORE = String.raw`(?<!\b(?:cache|sort|primary|foreign|map|storage|lookup|row|react|dedupe|dedup|idempotency|composite|unique|object|hash|hot|keyboard|shortcut|registry|attention|incident|notice|request|translation|i18n|config|query|cursor|partition|routing|session|state|more|fewer|output|input|context|max|design|css|lexer|parser|answer|human|single|arrow|enter|esc|escape|own|secondary|same|next|tab|toggle) )`
const NOT_A_SECRET_AFTER = String.raw`(?! ?(?:budget|count|usage|limit|window|cost|spend|waste|prop|press|binding|stroke|frame|event|handler|path|name|order|state|page|screen|flow|button|form|ui|[:=]))`
const FOUNDER_ONLY: Array<{ kind: FounderOnly; re: RegExp }> = [
  { kind: 'secret', re: /\b(?:secrets?|credentials?|api ?keys?|(?:stripe|test|live|secret|private|access|signing|ssh|deploy|license|service[ -]role|anon|admin|master|root|webhook|restricted|publishable) keys?|(?:access|auth|bearer|refresh|api|personal access) tokens?|passwords?|passphrases?|2fa|one-time code|otp|keychain|\.env(?:\.\w+)? (?:file|value|var)|env vars? (?:with|for) (?:the )?(?:key|secret|token))\b/i },
  // Env-var names (STRIPE_SECRET_KEY, OPENAI_API_KEY) and key prefixes (sk_test_, pk_, whsec_, ghp_): `\b` never
  // matched inside them, as `_` is a word character. Case-sensitive, so a "_key" field in code is not one.
  { kind: 'secret', re: /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:(?:API|SECRET|ACCESS|PRIVATE|ROLE|SIGNING|WEBHOOK|LICENSE|MASTER)_KEY|TOKEN|SECRET|PASSWORD|PAT|DSN)\b|(?<![A-Za-z0-9])(?:sk|pk|rk)_(?:test|live)(?:_|\b)|(?<![A-Za-z0-9_])(?:sk|pk|rk)_(?![A-Za-z0-9])|\b(?:whsec|ghp|github_pat)_|\bxox[abp]-|\bsk-(?:ant|proj)-/ },
  { kind: 'secret', re: new RegExp(String.raw`${ASK}${NOT_A_SECRET_BEFORE}\b(?:keys?|tokens?|log-?ins?|pat|(?:database|db|postgres(?:ql)?|redis|mongo(?:db)?)[ _](?:url|uri|password)|connection string|dsn)\b${NOT_A_SECRET_AFTER}`, 'i') },
  { kind: 'secret', re: /\b(?:gh auth|railway|npm|vercel|fly(?:ctl)?|heroku|gcloud auth|aws sso|docker|eas|expo|firebase|supabase|netlify|wrangler|stripe|op) login\b|\b(?:you|founder) (?:to )?log ?in\b/i },
  { kind: 'money', re: /[€£]\s?\d|\$\s?\d{2,}|\$\s?\d+[.,]\d|\$\s?\d+\s?(?:\/|per |a )(?:mo|month|year|yr|day|user|seat)|\b(?:payment (?:overdue|failed|failure|due|method|details|issue|dispute)|(?:take|make|send|approve|authori[sz]e) (?:a |the )?payment|paid (?:access|plan|tier|account|user|customer)s?|pay (?:for|the)|invoices?|refunds?|chargebacks?|billing|subscriptions?|past[_ ]due|overdue|stripe|paypal|pricing (?:decision|change|page copy)|price (?:change|increase|cut)|purchases?|buy (?:a|the|an)|credit card|payment card|bank (?:account|transfer)|wire transfer|payout)\b/i },
  // r3: small $ amounts with a spend verb, currency words, credits, plan upgrades, ad spend.
  { kind: 'money', re: /\b(?:spend(?:ing)?|approve|pay|charge|top ?up)\b[^.;!?\n]{0,30}\$\s?[1-9]|\$\s?[1-9][\d.,]*\s?k?\s?(?:spend|charge|payment|fee|top-?up|credits?)\b|\b\d[\d.,]*\s?k?\s?(?:eur|usd|gbp|chf|ron|euros?|dollars?|pounds)\b|\b(?:eur|usd|gbp)\s?\d|\btop[- ]?up\b[^.;!?\n]{0,30}\b(?:credits?|balance|account|wallet|plan)\b|\b(?:buy|purchase|add) (?:more |some )?(?:\w+ )?credits\b|\b(?:upgrade|downgrade)\b[^.;!?\n]{0,30}\b(?:plan|tier|seats?)\b(?! ?(?:doc|step|file|for the code))|\b(?:upgrade|downgrade) to (?:the )?(?:pro|team|business|paid|premium|enterprise|max|plus)\b|\b(?:ad spend|paid ads|ads? budget|on ads)\b/i },
  { kind: 'legal', re: /\b(?:legal|lawyers?|attorneys?|(?:sign|review|accept|client|customer|vendor|supplier|employment|service|freelance) contracts?|contracts? (?:with|for) (?:a |the )?(?:client|customer|vendor|supplier|freelancer)|terms of (?:service|use)|privacy policy|gdpr|dpa|licen[cs]e agreement|tax(?:es)?|vat|trademark|copyright|app store connect|apple developer (?:account|program)|google play console|(?:create|open|register|sign up for|close|delete) (?:an? |the )?(?:new )?(?:\w+ )?account|account (?:owner|holder|admin|verification|ownership)|domain registrar|registrar)\b/i },
  // r3: accepting an agreement or invite; "(developer|program …) agreement".
  { kind: 'legal', re: /\baccept\b[^.;!?\n]{0,40}\b(?:agreements?|terms|tos|eula|licen[cs]es?|contracts?|polic(?:y|ies)|invit(?:e|ation)s?)\b|\b(?:developer|program|licen[cs]e|service|user|data processing|subscription|partner) agreement\b/i },
  // r3: signing up for a named service ("Sign up for Resend"). Case-sensitive on the name: users "sign up for the app" is a feature.
  { kind: 'legal', re: /\b[Ss]ign(?:ing)?[ -]?up (?:for|with|to|on) (?:an? |the )?[A-Z][\w.]+/ },
  { kind: 'real-world', re: /\b(?:call|phone|meet|visit)\b[^.;!?]{0,30}\b(?:customers?|clients?|users?|lawyers?|accountants?|bank|suppliers?|partners?|investors?)\b|\b(?:record (?:a |the )?(?:demo|video|voice-?over)|in person|post office|sign (?:the |a )?(?:contract|document|form)|physical (?:device|card|mail)|on (?:your|a real) (?:phone|device))\b/i },
  // r3: his own device or hands: "Test on your iPhone", "Scan the QR code with your phone".
  { kind: 'real-world', re: /\bon (?:your|a real|a physical|the founder'?s) (?:phone|iphone|ipad|android|pixel|device|mac|laptop|watch|tv)\b|\bwith your (?:phone|iphone|ipad|camera|card)\b|\bscan\b[^.;!?\n]{0,30}\b(?:qr|barcode)\b|\b(?:test|try|install) (?:it )?on (?:an? )?(?:real |physical )?(?:iphone|ipad|android phone)\b/i },
  { kind: 'publish', re: new RegExp(String.raw`\b(?:deploy|publish|ship|push|roll out|go live)\b${SPAN}{0,40}\b(?:to |on |in )?(?:prod(?:uction)?|live|public(?:ly)?|the app store|app store|play store|origin|main branch|shared remote|customers|all users)\b|\brelease\b${SPAN}{0,20}\bto (?:prod(?:uction)?|the app store|app store|play store|users|customers|the public)\b|\b(?:publish|post|tweet|announce|newsletter|press release)\b${SPAN}{0,30}\b(?:publicly|on (?:x|twitter|linkedin|tiktok|instagram|youtube|the blog|the website|our site)|to (?:the )?(?:public|subscribers|mailing list))\b|\bsubmit\b${SPAN}{0,20}\b(?:for (?:app )?review|to (?:the )?(?:app|play) store)\b`, 'i') },
  // r3: a sign-off ask about publishing ("Sign-off to push to main", "Can I publish …", "Approve going live …"),
  // pushing or merging to main, and publishing a piece of content (a reel, a post, a video).
  { kind: 'publish', re: new RegExp(String.raw`\b(?:sign[- ]?off|ok(?:ay)? to|can i|may i|approve|approval (?:to|for)|permission to|allowed to|go[- ]ahead)\b(?:[^.;!?,\n]|[.](?=\w)){0,40}(?<![-\w])(?:push|publish|post|release|deploy|go(?:es|ing)? live|launch)\b|\b(?:push|merge|land)\b${SPAN}{0,30}\b(?:to|into) (?:main|master)\b|\b(?:publish|post|upload)\b${SPAN}{0,30}\b(?:reels?|tiktoks?|tweets?|threads|articles?|blog posts?|newsletters?|youtube (?:video|short)s?)\b`, 'i') },
]
/** 279 r3: classify everything the asker wrote (title and description), not one field. */
export function founderOnlyAsk(...parts: Array<string | undefined | null>): FounderOnly | null {
  const ask = parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join('. \n')
  return FOUNDER_ONLY.find((t) => t.re.test(ask))?.kind ?? null
}
export const FOUNDER_ONLY_WHY: Record<FounderOnly, string> = {
  secret: 'it needs a secret or credential: only you have it, so it skipped the lead',
  money: 'it moves money or touches a payment: that is your call, so it skipped the lead',
  legal: 'it is a legal or account matter: only you can act, so it skipped the lead',
  'real-world': 'it is a real-world action: only you can do it, so it skipped the lead',
  publish: 'it is a sign-off on publishing: that is yours, so it skipped the lead',
}

/** The founder's card when an owner lets its window lapse. */
export function lapsedReason(owner: QuestionOwner, windowMs = OWNER_ANSWER_WINDOW_MS): string {
  return `${owner.name} has not answered in ${Math.round(windowMs / 60_000)} min`
}

/** "12m", "3h", "just now" — the same shape the agent list uses for ages. */
export function describeAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`
}

/**
 * The asking pane's own card while it waits. This is the half the founder sees
 * on his board, and it is the difference between "an agent needs you" and "an
 * agent needs someone else": it names the owner and how old the ask is, and it
 * never claims the founder has anything to do.
 */
export function waitingLine(owner: QuestionOwner, askedAt: number, now: number): string {
  return `waiting on ${owner.name} · asked ${describeAge(now - askedAt)}`
}

const RELAY_MAX_CHARS = 240

/** The push half: one line into the owner's composer, draft-safe and bounded (≤ 80 tokens). */
export function ownerRelayLine(input: { askerName: string; summary: string; paneId: string | null; nudge?: number; escalation?: boolean }): string {
  const again = input.nudge && input.nudge > 0 ? ' (still unanswered)' : ''
  const head = input.escalation
    ? `[escalation]${again} ${input.askerName} escalated to the founder: ${input.summary || '(see its pane)'}`
    : `[question]${again} ${input.askerName} asks: ${input.summary || '(see its pane)'}`
  const tail = ` — yours to answer${input.paneId ? ` (pane ${input.paneId.slice(0, 8)})` : ''}; workspace.questions.answer, or .toHuman if it is the founder's.`
  return head.length + tail.length <= RELAY_MAX_CHARS ? head + tail : `${head.slice(0, RELAY_MAX_CHARS - tail.length - 1)}…${tail}`
}

/**
 * The pull half: the record the owner finds in its context inbox. Deterministic
 * from the episode so a retried publication is idempotent, and it says what to
 * do rather than only that something happened.
 */
/** Durable refusal provenance; absence of its in-memory hook record is not retirement. */
export interface QuestionRefusal { incident: string; sessionId: string; founderOnly?: true }

export function ownerInboxContent(input: {
  questionId: string
  askerName: string
  askerPaneId: string
  askerSessionId: string
  question: string
  askedAt: number
  /** 397 r3: the ask's place among every ask; a pane is parked on its highest one (the coordinator's `nextOrder`). */
  order?: number
  via: QuestionOwnerVia
  nudges: number
  /** 279: a worker's explicit escalation, held by its owner first. */
  escalation?: boolean
  /** 279 r3: who held it, so a restart that loses that pane can still name it on the founder's card (397 r2: every question). */
  ownerName?: string
  refusal?: QuestionRefusal
}): string {
  return JSON.stringify({
    status: 'waiting-on-you',
    ...(input.refusal ? { refusal: input.refusal } : {}),
    ...(input.escalation ? { kind: 'escalation' } : {}),
    ...(input.ownerName ? { ownerName: input.ownerName } : {}),
    // 397 r2: every close of this question is recorded, so with no closing record it is still open (recovery reads this).
    closes: 'recorded',
    questionId: input.questionId,
    from: input.askerName,
    askerPaneId: input.askerPaneId,
    askerSessionId: input.askerSessionId,
    question: input.question,
    askedAt: input.askedAt,
    ...(input.order !== undefined ? { order: input.order } : {}),
    nudges: input.nudges,
    why: `You own this pane: ${OWNER_VIA_TEXT[input.via]}.${input.escalation ? ' It escalated to the founder; the escalation reaches you first.' : ''}`,
    instruction: 'Answer it with workspace.questions.answer({ id, answer }) — your answer is typed into the asking pane. '
      + 'If it is genuinely the founder\'s call, hand it over with workspace.questions.toHuman({ id, reason }) and say why. '
      + (input.refusal && !input.refusal.founderOnly ? 'This refusal stays with you for re-triage until it retires or you explicitly hand it over.' : `If you have not answered within ${Math.round(OWNER_ANSWER_WINDOW_MS / 60_000)} minutes it goes to the founder, marked as unanswered by you.`),
  })
}

/** The founder's card when an owner hands a question over: his, now, and it says whose it was and why. */
export function handoverDetail(owner: QuestionOwner, reason: string): string {
  const said = reason.trim().slice(0, 500)
  return `${owner.name} handed this to you: ${said || 'no reason given'}`
}
