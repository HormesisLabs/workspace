import { ATTENTION_DEFAULTS } from '../../../shared/attention-policy'
import type * as Policy from '../attention-policy-host'

type Route = { input: Parameters<Policy.AttentionPolicyHost['apply']>[0]; result: Policy.AttentionApplied }
type TestHost = Policy.AttentionPolicyHost & { testRoutes: Route[] }
export async function recordedPolicyRoutes(): Promise<Route[]> {
  const { attentionPolicyHost } = await import('../attention-policy-host')
  return (attentionPolicyHost() as TestHost).testRoutes
}

/** Real admission/routing with isolated storage. Caller tests must not depend on the old fail-open catch. */
export function inMemoryAttentionPolicy(actual: typeof Policy): typeof Policy {
  const policy = { ...structuredClone(ATTENTION_DEFAULTS), offHours: { enabled: false, start: '22:00', end: '08:00' } }
  const host = new actual.AttentionPolicyHost({ policy: () => policy, save: async () => {}, audit: () => {}, now: () => Date.now(), emitDigest: () => {} })
  const policyRoutes: Route[] = []
  ;(host as TestHost).testRoutes = policyRoutes
  const apply = host.apply.bind(host)
  host.apply = (input, override) => { const result = apply(input, override); policyRoutes.push({ input, result }); return result }
  return { ...actual, attentionPolicyHost: () => host }
}
