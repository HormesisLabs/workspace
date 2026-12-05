/**
 * Workspace link (529): the wire types both processes and the MCP server share.
 * Design: docs/PLAN-WORKSPACE-LINK.md v3 (branch hw/529-workspace-link-design-5d0693c1) §3–§5.
 * Pure: no Node or Electron imports.
 */

/** Bumped on any incompatible frame change; a peer on another version is `unreachable: update needed`. */
export const LINK_PROTOCOL_VERSION = 1

/** What one Workspace lets a linked one do on it. Each side grants its own; every scope starts off. */
export type LinkScope = 'presence' | 'message' | 'last-message'
export const LINK_SCOPES: readonly LinkScope[] = ['presence', 'message', 'last-message']

export type LinkState = 'pairing' | 'paired' | 'connected' | 'unreachable' | 'revoked'

/** Why a link is unreachable, in the words the group header and `link.list` show. */
export type LinkUnreachableReason =
  | 'not-connected'
  | 'identity-changed'
  | 'clone'
  | 'update-needed'
  | 'peer-revoked'
  | 'unknown-peer'
  | 'transport'

/**
 * A message's receipt on the SENDER's side. `sent` = the peer has it durably in its inbox (transport acceptance);
 * the rest are the execution outcome on the peer, decided by the peer's own queueInput and draft-safety.
 * `unknown` = an effect that may or may not have happened (the peer restarted while typing it): never retyped.
 */
export type LinkReceiptState = 'queued' | 'sent' | 'typed' | 'parked' | 'stale-target' | 'expired' | 'refused' | 'unknown'
export const FINAL_RECEIPTS: readonly LinkReceiptState[] = ['typed', 'stale-target', 'expired', 'refused', 'unknown']
export function isFinalReceipt(s: LinkReceiptState): boolean {
  return (FINAL_RECEIPTS as readonly string[]).includes(s)
}

/** A pane on another machine. `generation` changes when its PTY restarts, so a message to a dead incarnation is `stale-target`. */
export interface PeerPaneRef {
  /** The link: its id or the peer's display name. */
  host: string
  paneId: string
  generation?: string
}

/** One agent of the peer's selected projects, as its directory answer lists it. */
export interface LinkDirectoryAgent {
  pane: string
  gen: string
  name: string
  role: string | null
  state: string
  title: string | null
  project: string
}

export interface LinkDirectory {
  projects: Array<{ id: string; name: string }>
  agents: LinkDirectoryAgent[]
}

/** A link as `workspace.link.list` shows it (no key material). */
export interface LinkSummary {
  id: string
  name: string
  workspaceId: string
  fingerprint: string
  state: LinkState
  reason?: LinkUnreachableReason
  lastSeenAt: number | null
  /** What this machine lets the peer do here. */
  grants: { presence: boolean; message: boolean; 'last-message': boolean; projects: string[] }
  reach: string | null
  pairedAt: number
}

/** The 256 words of the six-word check: short, common, distinct in sound and spelling. 8 bits each, 48 bits in all. */
export const SIX_WORD_LIST: readonly string[] = [
  'acid', 'acre', 'alarm', 'album', 'alley', 'amber', 'angle', 'ankle', 'apple', 'apron', 'arena', 'arrow', 'atlas', 'attic', 'autumn', 'avenue',
  'bacon', 'badge', 'bagel', 'ballet', 'bamboo', 'banjo', 'barrel', 'basin', 'beach', 'beard', 'beetle', 'bell', 'bench', 'berry', 'bicycle', 'bishop',
  'blanket', 'blossom', 'boat', 'bonnet', 'border', 'bottle', 'bracket', 'bread', 'brick', 'bridge', 'broom', 'bubble', 'bucket', 'buffalo', 'bundle', 'butter',
  'cabin', 'cactus', 'camel', 'canal', 'candle', 'canoe', 'canyon', 'carpet', 'carrot', 'castle', 'cedar', 'cellar', 'chalk', 'cherry', 'chimney', 'circus',
  'clover', 'cobalt', 'coconut', 'comet', 'copper', 'coral', 'cotton', 'cradle', 'crayon', 'cricket', 'crown', 'cuckoo', 'cushion', 'daisy', 'dancer', 'delta',
  'denim', 'desert', 'diamond', 'dinner', 'dolphin', 'donkey', 'dragon', 'drum', 'eagle', 'easel', 'echo', 'elbow', 'ember', 'engine', 'falcon', 'feather',
  'fence', 'ferry', 'fiddle', 'flannel', 'flute', 'forest', 'fossil', 'fountain', 'fox', 'galaxy', 'garden', 'garlic', 'geyser', 'ginger', 'giraffe', 'glacier',
  'goblet', 'gopher', 'granite', 'grape', 'gravel', 'guitar', 'hammer', 'harbor', 'harvest', 'hazel', 'helmet', 'hermit', 'honey', 'hornet', 'iceberg', 'igloo',
  'indigo', 'island', 'ivory', 'jacket', 'jaguar', 'jasmine', 'jelly', 'jigsaw', 'jungle', 'kayak', 'kettle', 'kitten', 'koala', 'ladder', 'lagoon', 'lantern',
  'lemon', 'lentil', 'lilac', 'linen', 'lizard', 'lobster', 'locket', 'magnet', 'mango', 'maple', 'marble', 'meadow', 'melon', 'mitten', 'monsoon', 'mosaic',
  'muffin', 'mustard', 'napkin', 'nectar', 'needle', 'nickel', 'noodle', 'nutmeg', 'oasis', 'ocean', 'olive', 'onion', 'orbit', 'orchid', 'otter', 'oyster',
  'paddle', 'palace', 'panda', 'parrot', 'peanut', 'pebble', 'pelican', 'pepper', 'piano', 'pickle', 'pigeon', 'pillow', 'pirate', 'planet', 'plum', 'pocket',
  'pony', 'potato', 'puffin', 'pumpkin', 'puzzle', 'quartz', 'quilt', 'rabbit', 'raccoon', 'radish', 'raisin', 'raven', 'ribbon', 'river', 'robin', 'rocket',
  'saddle', 'saffron', 'salmon', 'satin', 'scarf', 'shovel', 'silver', 'sparrow', 'spider', 'spinach', 'sponge', 'squirrel', 'stable', 'statue', 'sunset', 'swan',
  'table', 'tadpole', 'teapot', 'temple', 'thimble', 'thunder', 'tiger', 'toast', 'tomato', 'topaz', 'trumpet', 'tulip', 'tunnel', 'turtle', 'umbrella', 'valley',
  'velvet', 'violin', 'volcano', 'waffle', 'walnut', 'walrus', 'whistle', 'willow', 'window', 'wizard', 'wombat', 'yacht', 'yarn', 'yogurt', 'zebra', 'zipper',
]

/** The six words for 6 bytes of a check value (one word per byte). */
export function sixWordsOf(bytes: ArrayLike<number>): string[] {
  if (bytes.length < 6) throw new Error('six words need 6 bytes')
  const out: string[] = []
  for (let i = 0; i < 6; i++) out.push(SIX_WORD_LIST[bytes[i] & 0xff])
  return out
}

/** Pairing code alphabet: Crockford base32 (no I, L, O, U), 9 characters ≈ 45 bits, shown as XXX-XXX-XXX. */
export const PAIRING_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const PAIRING_CODE_LENGTH = 9

/** The code as a human typed it → its canonical 9 characters, or null when it cannot be one. */
export function normalizePairingCode(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > 40) return null
  const s = raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (s.length !== PAIRING_CODE_LENGTH) return null
  for (const ch of s) if (!PAIRING_CODE_ALPHABET.includes(ch)) return null
  return s
}

export function formatPairingCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3, 6)}-${code.slice(6, 9)}`
}
