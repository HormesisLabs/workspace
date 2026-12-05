/**
 * 222 item 5: a component opened FOR THE HUMAN (an approval, anything opened to
 * be looked at) must reach him. Before, workspace.layout.openComponent landed
 * inside the agent's own tab, and the renderer drops agent navigation while
 * Home is open ("agents never pull the user out of a Home"), so the founder saw
 * nothing ("again, I see no search card").
 *
 * `forHuman` (openComponent: default true; renderComponent: opt-in) raises a
 * sticky Needs-you item that opens the component pane when clicked. It does NOT
 * move him off Home (he wants to stay in the map). One item per component name
 * (its incident id), so a re-render updates it instead of stacking.
 */

/** `agentNotice.sourceEvent` of the item. Unlike other escalations, having the component's tab on screen IS seeing it. */
export const COMPONENT_FOR_HUMAN_EVENT = 'component-for-human'

export interface ComponentForHuman {
  name: string
  domainId: string | null
  tabId: string
  paneId: string
  /** The agent that opened it, when a pane made the call. */
  agent?: { name?: string; paneId?: string; sessionId?: string }
  rerender?: boolean
}

export function componentIncidentId(c: Pick<ComponentForHuman, 'domainId' | 'name'>): string {
  return `component:${c.domainId ?? 'global'}:${c.name.trim().toLowerCase()}`.slice(0, 200)
}

/** The toast payload (main's pushToast shape) for a component the founder should look at. */
export function componentForHumanNotice(c: ComponentForHuman) {
  const who = c.agent?.name?.trim() || (c.agent?.sessionId ? `Session ${c.agent.sessionId.slice(0, 8)}` : 'Unnamed agent')
  const reason = `${who} ${c.rerender ? 'updated' : 'opened'} “${c.name}” for you to look at`
  return {
    severity: 'warn' as const,
    title: `Look at: ${c.name}`,
    detail: reason,
    ttlMs: 0,
    // paneId rides on the source so a click opens the component pane itself, not the agent's terminal.
    source: { tabId: c.tabId, paneId: c.paneId, ...(c.domainId ? { domainId: c.domainId } : {}) },
    agentNotice: {
      kind: 'question' as const,
      incidentId: componentIncidentId(c),
      sourceEvent: COMPONENT_FOR_HUMAN_EVENT,
      ...(c.agent?.paneId ? { paneId: c.agent.paneId } : {}),
      ...(c.agent?.sessionId ? { sessionId: c.agent.sessionId } : {}),
      humanRequest: { basis: 'explicit-escalation' as const, reason },
    },
  }
}
