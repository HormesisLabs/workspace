/** Only an explicit persona declaration supplies a person/role; never infer it
 * from a task, project, node id, sidebar group, or provider. */
const declaration = /\bYou are ([A-Z][\p{L}'-]+ [A-Z]\.)(?: \((\d+)\))? [—–] ([^.!?\n;:]{2,80})(?=[.!?\n;:]|$)/u

export function declaredAgentPersona(brief: string): { person: string; role: string } | undefined {
  const match = brief.match(declaration)
  return match ? { person: `${match[1]}${match[2] ? ` (${match[2]})` : ''}`, role: match[3].trim() } : undefined
}

/** Bind only the worker's own assignment, before quoted reviewer evidence is appended. */
export function bindAgentPersona(brief: string, identity?: { name: string }): string {
  if (!identity) return brief
  return declaration.test(brief)
    ? brief.replace(declaration, () => `You are ${identity.name}`)
    : `You are ${identity.name}.\n\n${brief}`
}
