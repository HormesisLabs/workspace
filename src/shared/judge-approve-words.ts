/**
 * 563 (founder via Roboshop, 3 Nov): a text answer on a judge card that clearly approves ("perfect", "looks good",
 * "ok ship", "da") offers "Count as approve?" under the comment box. One click records Approve with the text as its note;
 * nothing is ever approved by the text alone (a gate still reads a text answer as `answered`, never `approved`).
 *
 * "Clearly" is deliberately narrow: every word is an approval word or a filler, at least one approval word, no question,
 * no other emoji, at most MAX_WORDS words. Anything else ("perfect but…", "not good", "looks good?", "love the first one")
 * stays a plain answer. English and Romanian (the founder writes both); diacritics are ignored.
 */

const APPROVE = new Set([
  // English
  'perfect', 'perfectly', 'good', 'great', 'ok', 'okay', 'k', 'kk', 'ship', 'shipit', 'approve', 'approved', 'yes', 'yep', 'yeah',
  'yup', 'ya', 'lgtm', 'sgtm', 'nice', 'love', 'loved', 'excellent', 'awesome', 'amazing', 'beautiful', 'brilliant', 'fine',
  'sure', 'go', 'superb', 'wonderful', 'fantastic', 'cool', 'solid', 'gorgeous', 'flawless', 'spot', 'nailed',
  // Romanian
  'da', 'bine', 'bun', 'buna', 'super', 'excelent', 'minunat', 'frumos', 'merge', 'aprob', 'aprobat', 'corect', 'perfecta',
  // approval emoji, mapped to this token below
  '+1',
])

const FILLER = new Set([
  'looks', 'look', 'looking', 'it', 'its', "it's", 'this', 'that', 'these', 'those', 'is', 'are', 'all', 'very', 'really', 'so',
  'the', 'one', 'ones', 'to', 'me', 'just', 'thanks', 'thank', 'you', 'ty', 'sounds', 'seems', 'well', 'done', 'now', "let's",
  'lets', 'i', 'think', 'totally', 'absolutely', 'pretty', 'quite', 'a', 'an', 'and', 'job', 'work', 'on', 'ahead', 'both',
  'them', 'they', 'ready', 'as', 'too', 'much', 'way', 'wow', 'oh', 'hey', 'man', 'mate', 'lol', 'haha', 'mersi',
  'multumesc', 'e', 'este', 'foarte', 'asta', 'astea', 'arata', 'si', 'tot', 'toate', 'de', 'la', 'acum', 'chiar', 'deci',
])

/** A longer text is a message with an approval in it, not an approval. */
const MAX_WORDS = 8

/** Approval emoji (any skin tone / variation selector) read as one approval word; any other emoji makes it unclear. */
const APPROVE_EMOJI = /(?:\u{1F44D}|\u{1F44C}|\u{2705}|\u{2714}|\u{1F525}|\u{1F4AF}|\u{1F680}|\u{2764}|\u{1F60D}|\u{1F64C}|\u{1F44F}|\u{1F929}|\u{1F973})[\u{1F3FB}-\u{1F3FF}\u{FE0F}]*/gu
const OTHER_EMOJI = /\p{Extended_Pictographic}/u

export function readsAsApproval(text: string): boolean {
  if (!text || text.length > 200) return false
  if (/[?¿]/.test(text)) return false
  const plain = text
    .normalize('NFD').replace(/\p{Mn}/gu, '')
    .replace(/[’‘`]/g, "'")
    .replace(APPROVE_EMOJI, ' +1 ')
    .toLowerCase()
  if (OTHER_EMOJI.test(plain)) return false
  const words = plain.split(/[^\p{L}\p{N}'+]+/u).map(w => w.replace(/^'+|'+$/g, '')).filter(Boolean)
  if (!words.length || words.length > MAX_WORDS) return false
  let approving = false
  for (const w of words) {
    if (APPROVE.has(w)) approving = true
    else if (!FILLER.has(w)) return false
  }
  return approving
}
