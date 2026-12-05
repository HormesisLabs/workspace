/** One Accounts surface: everything that means "accounts" opens Settings → Accounts. */
export const OPEN_ACCOUNTS_SETTINGS_EVENT = 'hw:accounts:open'
export type AccountsFocus = 'plan-usage'
export const openAccountsSettings = (focus?: AccountsFocus) =>
  window.dispatchEvent(new CustomEvent(OPEN_ACCOUNTS_SETTINGS_EVENT, { detail: { focus } }))
