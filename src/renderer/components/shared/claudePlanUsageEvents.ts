import { openAccountsSettings } from './accountsEvents'
/** Status-bar ↔ Accounts coordination for "Show Claude plan usage", without a store. */
export const OPEN_CLAUDE_PLAN_USAGE = 'hw:claude-plan-usage:open'
export const CLAUDE_PLAN_USAGE_CHANGED = 'hw:claude-plan-usage:changed'
/** "Enable usage" takes the human to the toggle, which lives in Settings → Accounts. */
export const openClaudePlanUsageSetting = () => openAccountsSettings('plan-usage')
export const announceClaudePlanUsageChanged = (enabled: boolean) => window.dispatchEvent(new CustomEvent(CLAUDE_PLAN_USAGE_CHANGED, { detail: { enabled } }))
