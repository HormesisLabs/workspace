import { createHash } from 'crypto'
import { JUDGE_LIMITS, judgeGateStatus, type JudgeCard } from '../../../shared/judge'
import { interpreterKind } from '../../../shared/monitor-interpreter'
import type { BundleFile } from './bundle'
import type { ApprovalRequest, ApprovalSeen } from './service'

/**
 * The monitor approval card (lane 338 r3, Codex final review #2). The founder approves a BUNDLE by its hash, so the
 * card shows every byte of it: every line of every file, numbered, across as many inline pages as the judge holds
 * (12 × 16,000 characters). Nothing is cut. A bundle that can't be shown whole — too big for the card, not UTF-8,
 * an invisible or reordering character (Trojan Source), a line too long to read — is refused before any card exists,
 * with the reason. Pure: the host passes the judge in.
 *
 * Lines are numbered (`  12 │ …`) inside one plain fence: no content line can start with the fence, so nothing a
 * script contains can close the code block and render as markdown (renderMarkdown closes on any line starting ```).
 */

export const APPROVAL_PAGE_CHARS = JUDGE_LIMITS.inlineChars
export const APPROVAL_PAGES = JUDGE_LIMITS.artifacts
/** Longer lines are minified or generated; the card can't show them readably. */
export const APPROVAL_LINE_CHARS = 4_000

/** C0/C1 controls (tab and CRLF line ends allowed), zero-width and bidi controls, BOM, interlinear annotations. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿￹-￻]/

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const codepoint = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`

/** The file's lines exactly as they run, or why the card can't show them. */
export function disclosedLines(f: BundleFile): { ok: true; lines: string[]; crlf: boolean } | { ok: false; error: string } {
  const text = f.bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(f.bytes)) return { ok: false, error: `${f.rel}: not UTF-8 text — the approval card can't show its bytes` }
  const body = text.endsWith('\n') ? text.slice(0, -1) : text
  const raw = body === '' ? [] : body.split('\n')
  const crlf = raw.length > 0 && raw.every((l) => l.endsWith('\r'))
  const lines = crlf ? raw.map((l) => l.slice(0, -1)) : raw
  for (let i = 0; i < lines.length; i++) {
    const hidden = lines[i].match(HIDDEN) // a lone CR (mixed line ends) is a control character too
    if (hidden) return { ok: false, error: `${f.rel}:${i + 1}: an invisible or control character (${codepoint(hidden[0])}) — the approval card shows only what can be read; remove it` }
    if (lines[i].length > APPROVAL_LINE_CHARS) return { ok: false, error: `${f.rel}:${i + 1}: a ${lines[i].length}-character line (at most ${APPROVAL_LINE_CHARS}) — the approval card can't show it readably` }
  }
  return { ok: true, lines, crlf }
}

/** 509: what runs the script, in the card's words. */
function interpreterLine(interpreter: string): string {
  const kind = interpreterKind(interpreter)
  return kind === 'system' ? `system interpreter \`${interpreter}\`` : kind === 'project' ? `\`${interpreter}\` (in the project; it runs live, not pinned)` : `\`${interpreter}\` (found on PATH)`
}

/** The authority, rules and preview: the card's first page. */
export function approvalHeader(r: ApprovalRequest, files: Array<{ rel: string; bytes: number; lines: number; sha256: string; crlf: boolean }>): string {
  const m = r.manifest
  const sched = m.schedule.kind === 'every' ? `every ${m.schedule.minutes} min` : `cron \`${m.schedule.expr}\` (${m.tz}), missed fires: ${m.schedule.catchUp === 'once' ? 'one catch-up run' : 'skipped'}`
  return [
    `# ${r.changed ? 'Changed since approval: run' : 'Run'} monitor \`${m.name}\` for ${r.projectName}?`,
    '',
    `Workspace runs this on a schedule — no model, no agent: **${sched}**. It reads its cursor on stdin and prints one card.`,
    '',
    '**It runs as you, not in a sandbox:** your files, your network, your CLI logins (e.g. railway, docker). Approve only what you have read.',
    `- Interpreter: ${interpreterLine(m.interpreter)}`,
    `- Env it may read (names only; values are never stored or shown): ${m.env.length ? m.env.map((e) => `\`${e}\``).join(', ') : 'none'}`,
    `- Vault secrets put in its environment (names only; the script can read their values and send them anywhere; Workspace hides them in its output): ${m.secrets?.length ? m.secrets.map((e) => `\`${e}\``).join(', ') : 'none'}`,
    `- **Not pinned** (approval does not cover their bytes: outside the project, or run live from it): ${r.notPinned.length ? r.notPinned.map((e) => `\`${e}\``).join(', ') : 'nothing found'}`,
    `- Limits: killed after ${m.timeoutSec} s, stdout ≤ ${m.maxOutputKB} KB; at most 2 monitors run at once${m.resourceLock ? `; never together with other \`${m.resourceLock}\` monitors` : ''}`,
    `- Events that arrive: ${m.events.length ? m.events.map((e) => `\`${e.id}\` ("${e.title}")`).join(', ') : 'none'}; conditions re-checked: ${m.conditions.length ? m.conditions.map((c) => `\`${c.id}\` (${c.entity})`).join(', ') : 'none'}`,
    `- On FAIL: ${m.fail.to === 'lead' ? `the project's lead first; Needs you after ${m.fail.needsYouAfterMin} min unless acked (an ack holds ${m.fail.ackLeaseMin} min) or recovered` : 'Needs you at once'}. Your card turns red without an arrival.`,
    ...(m.onFailure ? [`- On failure, launch one fresh agent per incident: model ${m.onFailure.model}; reports to pane ${m.onFailure.ownerPaneId}. Live-agent budget and capacity holds apply. Runbook: ${m.onFailure.runbook}`] : []),
    `- Next runs: ${r.nextRuns.join(' · ') || '—'}`,
    m.shadow ? '- **Shadow:** it runs and keeps history, but arrivals, lead messages and Needs you are only logged for comparison. Turning shadow off is a new approval (the cut-over).' : '- **Live:** arrivals, lead messages and Needs you are on.',
    `- Bundle sha256 \`${r.bundleHash}\` — any change to the manifest, the script or a bundle file stops it and asks again.`,
    '',
    r.preview ? `**Preview from supplied sample · runtime unverified:**\n\n${r.preview.summary.map((l) => `- ${l}`).join('\n')}` : '_No validated preview for this exact bundle._',
    '',
    `**The bundle, every line** (${files.length} file${files.length === 1 ? '' : 's'}; numbered, nothing omitted):`,
    '',
    ...files.map((f) => `- \`${f.rel}\` · ${f.lines} line${f.lines === 1 ? '' : 's'} · ${f.bytes} bytes${f.crlf ? ' · CRLF line ends' : ''} · sha256 \`${f.sha256.slice(0, 16)}\``),
  ].join('\n')
}

export interface ApprovalPage { text: string; label: string }

/** Every byte of the bundle as judge inline pages, or the reason it can't be shown whole. */
export function approvalPages(r: ApprovalRequest): { ok: true; pages: ApprovalPage[] } | { ok: false; error: string } {
  const shown: Array<{ f: BundleFile; lines: string[]; crlf: boolean }> = []
  for (const f of r.files) {
    const d = disclosedLines(f)
    if (!d.ok) return d
    shown.push({ f, lines: d.lines, crlf: d.crlf })
  }
  const header = approvalHeader(r, shown.map(({ f, lines, crlf }) => ({ rel: f.rel, bytes: f.bytes.length, lines: lines.length, sha256: sha(f.bytes), crlf })))
  if (header.length > APPROVAL_PAGE_CHARS) return { ok: false, error: `the approval summary is ${header.length} characters (a page holds ${APPROVAL_PAGE_CHARS}); shorten the preview or the event titles` }

  // Each file → parts of whole numbered lines; a part (heading + fence) fits one page.
  const blocks: string[] = []
  for (const { f, lines } of shown) {
    const width = String(Math.max(1, lines.length)).length
    const numbered = lines.map((l, i) => `${String(i + 1).padStart(width)} │ ${l}`)
    const heading = (a: number, b: number, part: number, parts: number) =>
      `### \`${f.rel}\` · ${lines.length === 0 ? 'empty' : `lines ${a}–${b} of ${lines.length}`}${parts > 1 ? ` · part ${part} of ${parts}` : ''}`
    const room = APPROVAL_PAGE_CHARS - heading(lines.length, lines.length, 999, 999).length - '\n\n```\n\n```'.length
    const ranges: Array<[number, number]> = []
    let start = 0, size = 0
    for (let i = 0; i < numbered.length; i++) {
      const add = numbered[i].length + 1
      if (i > start && size + add > room) { ranges.push([start, i]); start = i; size = 0 }
      size += add
    }
    ranges.push([start, numbered.length])
    ranges.forEach(([a, b], k) => blocks.push([heading(a + 1, b, k + 1, ranges.length), '', '```', ...numbered.slice(a, b), '```'].join('\n')))
  }

  const texts = [header]
  for (const b of blocks) {
    const joined = `${texts[texts.length - 1]}\n\n${b}`
    if (joined.length <= APPROVAL_PAGE_CHARS) texts[texts.length - 1] = joined
    else texts.push(b)
  }
  if (texts.length > APPROVAL_PAGES) {
    const total = r.files.reduce((n, f) => n + f.bytes.length, 0)
    return { ok: false, error: `the bundle (${Math.round(total / 1024)} KB) needs ${texts.length} approval pages; one card holds ${APPROVAL_PAGES} of ${APPROVAL_PAGE_CHARS} characters, and the founder must see every line — shrink the bundle (about ${Math.floor(APPROVAL_PAGES * APPROVAL_PAGE_CHARS * 0.85 / 1024)} KB of code fits)` }
  }
  return { ok: true, pages: texts.map((text, i) => ({ text, label: `Monitor ${r.manifest.name} · ${i === 0 ? 'authority, rules, bundle' : 'bundle'} · page ${i + 1} of ${texts.length}` })) }
}

export const approvalKey = (projectId: string, name: string) => `monitor:${projectId}:${name}`

/** The question names the exact bundle: reconciliation reads it back, so a card answers only for the bytes it showed. */
export const approvalQuestion = (r: Pick<ApprovalRequest, 'manifest' | 'bundleHash'>) =>
  `Approve Workspace running .hormesis/monitors/${r.manifest.script} on its schedule (no agent)? Bundle sha256 ${r.bundleHash}.`

/** What a judge card says about a monitor approval. `bundleHash` is the bundle the card was posted for. */
export function approvalFromCard(card: Pick<JudgeCard, 'state' | 'supersededBy' | 'question'> | null): ApprovalSeen {
  if (!card) return { state: 'missing', bundleHash: null }
  const bundleHash = /Bundle sha256 ([0-9a-f]{64})\.$/.exec(card.question)?.[1] ?? null
  const g = judgeGateStatus(card)
  // 'answered' (a comment alone) is a decision, never an approval; superseded/expired close the card.
  return { state: g === 'approved' ? 'approved' : g === 'rejected' ? 'rejected' : g === 'pending' ? 'pending' : 'closed', bundleHash }
}

export interface ApprovalJudge {
  post(raw: unknown): Promise<{ ok: true; cardId: string } | { ok: false; error: string }>
  /** Resolves when the card leaves pending (or at `timeoutMs`, as it stands). */
  wait(cardId: string, timeoutMs: number): Promise<ApprovalSeen>
}

/** Build the card from every byte (or refuse), post it, and hand back its decision. */
export async function postMonitorApproval(r: ApprovalRequest, judge: ApprovalJudge, ttlMs: number, now: number):
  Promise<{ ok: true; cardId: string; decided: Promise<'approved' | 'rejected' | null> } | { ok: false; error: string }> {
  const pages = approvalPages(r)
  if (!pages.ok) return { ok: false, error: `not posted: ${pages.error}` }
  const posted = await judge.post({
    title: `${r.changed ? 'Changed: ' : ''}run monitor ${r.manifest.name} for ${r.projectName}?`,
    question: approvalQuestion(r),
    artifacts: pages.pages.map((p) => ({ kind: 'markdown', text: p.text, label: p.label })),
    choices: { approve: true, reject: true },
    key: approvalKey(r.projectId, r.manifest.name),
    expiresAt: new Date(now + ttlMs).toISOString(),
  })
  if (!posted.ok) return posted
  const decided = judge.wait(posted.cardId, ttlMs + 60_000)
    .then((s) => (s.bundleHash !== r.bundleHash ? null : s.state === 'approved' ? 'approved' as const : s.state === 'rejected' ? 'rejected' as const : null))
  return { ok: true, cardId: posted.cardId, decided }
}
