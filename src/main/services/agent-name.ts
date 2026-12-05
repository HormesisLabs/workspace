/** Durable person labels are allocated once per new pane, never from cwd or a session id. */
export interface AgentIdentity {
  name: string
  role: string
  source: 'automatic' | 'user'
}

const FIRST_NAMES = [
  'Nora', 'Martin', 'Ada', 'Alex', 'Amira', 'Ben', 'Norah', 'Daniel',
  'Elena', 'Felix', 'Grace', 'Hana', 'Isaac', 'Jules', 'Kip', 'Lena',
  'Maya', 'Nils', 'Omar', 'Priya', 'Quill', 'Ravi', 'Sara', 'Timo',
  'Uma', 'Lena', 'Will', 'Yara', 'Zoe', 'Leo', 'Mila', 'Oscar',
]

const personKey = (label: string): string => label.split(' — ')[0].trim().toLocaleLowerCase('en-US')

/** Case-insensitive collisions include the person portion, even across different roles.
 * Explicit assignment names are reserved first, with a suffix on collision.
 * The fallback pool uses a suffix after its 832 person pairs are occupied. */
export function allocateAgentIdentity(occupied: Iterable<string>, configuredRole?: string, preferredPerson?: string): AgentIdentity {
  const used = new Set(Array.from(occupied, personKey))
  const role = configuredRole?.trim() || 'Agent'
  if (preferredPerson) {
    for (let n = 1; ; n++) {
      const person = `${preferredPerson}${n > 1 ? ` (${n})` : ''}`
      if (!used.has(personKey(person))) return { name: `${person} — ${role}`, role, source: 'automatic' }
    }
  }
  for (let index = 0; ; index++) {
    const first = FIRST_NAMES[index % FIRST_NAMES.length]
    const initial = String.fromCharCode(65 + Math.floor(index / FIRST_NAMES.length) % 26)
    const round = Math.floor(index / (FIRST_NAMES.length * 26))
    const person = `${first} ${initial}.${round ? ` (${round + 1})` : ''}`
    if (!used.has(personKey(person))) return { name: `${person} — ${role}`, role, source: 'automatic' }
  }
}
