import { declaredAgentPersona } from '../../../shared/agent-persona'
import { tabStore } from '../tab-store'

/** Shared by the actual graph spawn action and its real tab-store boundary test. */
export function createGraphAgentTab(params: Parameters<typeof tabStore.addTab>[0], brief: string): ReturnType<typeof tabStore.addTab> {
  const persona = declaredAgentPersona(brief)
  return tabStore.addTab({ ...params, agentRole: persona?.role, agentName: persona?.person })
}
