import { getAvailability } from './agent-adapters'
import { ANTIGRAVITY_INSTALL_HINT } from './antigravity'

export async function antigravityProviderStatus() {
  const installed = (await getAvailability()).find(a => a.name === 'antigravity')
  return {
    provider: 'antigravity', displayName: 'Antigravity', binary: 'agy',
    installed: installed?.available === true,
    // Routing support and quota-based scheduling are outside slice 1.
    available: false,
    reason: installed?.available ? 'Installed; open an Antigravity pane explicitly' : `Not installed. ${ANTIGRAVITY_INSTALL_HINT}`,
  }
}
