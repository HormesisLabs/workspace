import type { AgentInteraction } from '../../shared/agent-interactions'

// The API already owns the exact interaction → inbox-item linkage. Share its
// read-only projection, not another queue or a guessed pane/text association.
let reader: (items: AgentInteraction[]) => AgentInteraction[] = items => items
export function registerParkedInteractionReader(read: typeof reader): void { reader = read }
export function withParkedInteractionState(items: AgentInteraction[]): AgentInteraction[] { return reader(items) }
