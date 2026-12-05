/**
 * The sentence on a Pulse stream card (694 lane 2, BRIEF-2-r2): written by Workspace from a fixed vocabulary and the
 * state it derived. It never carries an agent's line, a brief's text or a pane title; the inputs it was made from
 * travel with it, so lane 3 and the board can phrase or localise it without reading anything an agent wrote.
 * Pure: no clock, no I/O.
 */
import { ageWords } from './pulse'

export const STATUS_KEYS = [
  'owner-gone', 'owner-closed', 'owner-stopped', 'owner-asleep', 'hung-turn',
  'waiting-you',
  'failed-review', 'not-delivered',
  'waiting-lead-delivery', 'waiting-lead-question',
  'review-not-started', 'late', 'queue-blocked',
  'pending', 'shipped', 'released', 'merged', 'closed-by-lead',
  'tests-running', 'tests-queued', 'ready-for-release', 'in-review', 'fixing', 'building',
  'doing', 'delivered', 'answered', 'folded', 'unknown',
] as const
export type StatusKey = (typeof STATUS_KEYS)[number]

/** Why a queued run waits: the heavy slot's own reason, as a word the board can show. */
export const QUEUE_BLOCKERS = ['memory', 'slots', 'admission', 'other'] as const
export type QueueBlocker = (typeof QUEUE_BLOCKERS)[number]

/** Numbers only, and the blocker word: nothing an agent wrote. */
export interface StatusInputs { age?: number; count?: number; round?: number; position?: number; blocker?: QueueBlocker }
export interface StatusSentence { key: StatusKey; text: string; inputs: StatusInputs }

const BLOCKER_WORDS: Record<QueueBlocker, string> = {
  memory: 'the machine is short of memory', slots: 'every slot is taken', admission: 'admission is closed', other: 'another run holds it',
}

/** "1st", "2nd", "3rd", "4th", … "11th", "12th", "13th", "21st". */
export function ordinal(n: number): string {
  const k = Math.max(1, Math.floor(n))
  const tens = k % 100, ones = k % 10
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ones === 1 ? 'st' : ones === 2 ? 'nd' : ones === 3 ? 'rd' : 'th'
  return `${k}${suffix}`
}

const age = (i: StatusInputs) => ageWords(i.age ?? 0)
/** "3 h ago"; under a minute, "just now" (never "now ago"). */
const ago = (i: StatusInputs) => ((i.age ?? 0) < 60_000 ? 'just now' : `${ageWords(i.age ?? 0)} ago`)

/** One template per key. Every word a card can show is in this table (the test pins it). */
const TEMPLATES: Record<StatusKey, (i: StatusInputs) => string> = {
  'owner-gone': () => "The owner's pane is gone with work open.",
  'owner-closed': () => "The owner's pane closed before the work was delivered.",
  'owner-stopped': () => 'The owner is stopped at a usage limit with work open.',
  'owner-asleep': () => 'The owner is asleep with work open.',
  'hung-turn': (i) => `No progress for ${age(i)} in a running turn.`,
  'waiting-you': (i) => ((i.count ?? 1) > 1 ? `Waiting on you: ${i.count} asks, the oldest for ${age(i)}.` : `Waiting on you for ${age(i)}.`),
  'failed-review': (i) => `The review failed ${ago(i)}. Nobody has picked it up.`,
  'not-delivered': (i) => `Not delivered ${ago(i)}. Nobody has picked it up.`,
  'waiting-lead-delivery': (i) => `Delivered ${ago(i)}. Waiting for the lead.`,
  'waiting-lead-question': (i) => `A question for the lead has waited ${age(i)}.`,
  'review-not-started': (i) => `Review asked ${ago(i)}. It has not started.`,
  late: (i) => `Due ${ago(i)}.`,
  'queue-blocked': (i) => `Waiting ${age(i)} for a test slot: ${BLOCKER_WORDS[i.blocker ?? 'other']}.`,
  pending: () => 'The brief has not reached the agent yet.',
  shipped: () => 'Deployed.',
  released: () => 'In a release build, not yet deployed.',
  merged: () => 'Merged into the base.',
  'closed-by-lead': () => 'Closed by the lead.',
  'tests-running': () => 'Tests running.',
  'tests-queued': (i) => `${ordinal(i.position ?? 1)} in line for a test slot.`,
  'ready-for-release': () => 'Review passed. Ready for the release.',
  'in-review': (i) => `In review, round ${i.round ?? 1}.`,
  fixing: (i) => `Fixing after review, round ${i.round ?? 2}.`,
  building: () => 'Building.',
  doing: () => 'In progress.',
  delivered: (i) => `Delivered ${ago(i)}.`,
  answered: (i) => `Answered ${ago(i)}.`,
  folded: (i) => `Nothing open for ${age(i)}.`,
  unknown: () => 'No reading yet.',
}

/** The card sentence for a derived state. At most 140 characters by construction (the test pins every key). */
export function statusSentence(key: StatusKey, inputs: StatusInputs = {}): StatusSentence {
  const clean: StatusInputs = {}
  if (inputs.age !== undefined && Number.isFinite(inputs.age)) clean.age = Math.max(0, inputs.age)
  if (inputs.count !== undefined && Number.isFinite(inputs.count)) clean.count = Math.max(0, Math.floor(inputs.count))
  if (inputs.round !== undefined && Number.isFinite(inputs.round)) clean.round = Math.max(1, Math.floor(inputs.round))
  if (inputs.position !== undefined && Number.isFinite(inputs.position)) clean.position = Math.max(1, Math.floor(inputs.position))
  if (inputs.blocker !== undefined && (QUEUE_BLOCKERS as readonly string[]).includes(inputs.blocker)) clean.blocker = inputs.blocker
  return { key, text: TEMPLATES[key](clean), inputs: clean }
}

