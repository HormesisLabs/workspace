/** The onboarding action uses the same browsers as the sidebar and keyboard shortcuts. */
export type AgentBrowser = 'sessions' | 'agents'
export const AGENT_BROWSER_EVENT = 'workspace-open-agent-browser'
export function requestAgentBrowser(browser: AgentBrowser): void {
  window.dispatchEvent(new CustomEvent(AGENT_BROWSER_EVENT, { detail: browser }))
}
