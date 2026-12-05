import { visibleText } from './agent-dialogs'

/**
 * release348 (T-E1K2AY; reviews the agent REVIEW.md, the agent REVIEW-R2.md, tmp/next191/348-codex-start-retire): is any part
 * of a Codex start screen (trust, restricted, hooks, update, sign-in) still on the display? A latched start screen may be
 * retired on display evidence only when the answer is no. detectAgentDialog needs WHOLE signatures, so a partial redraw of
 * a live modal reads as no dialog to it; this test is the opposite and errs toward HOLDING: over-holding only keeps a
 * latch Codex's own report, a hook or the human ends, under-holding pastes a brief onto a live modal.
 *
 * CODEX_START_SCREEN_TABLE is DERIVED, not picked: every non-blank line of every recorded start screen (each `CODEX_*`
 * export of agent-dialogs.fixtures and pane C's own bytes), drawn wide, keyed by startScreenLineKey, at least
 * START_LINE_MIN long, minus keys that also occur on Codex's idle composer screen (CODEX_IDLE_SCREEN_KEYS).
 * codex-start-screens.348.test.ts re-derives it from the fixtures and fails, printing the new literal, when they differ:
 * a new recording cannot be forgotten.
 */

/** Shorter line keys say too little to hold on ("›", "0", "1."). */
export const START_LINE_MIN = 4

/** A display line as the table keys it: path-like words (anything with a "/") dropped, as they name the pane's own folder,
 *  then `visibleText` (no case, no spacing). */
export function startScreenLineKey(raw: string): string {
  return visibleText(raw.split(/\s+/).filter((word) => !word.includes('/')).join(' '))
}

// GENERATED TABLE BEGIN (codex-start-screens.348.test.ts prints this block when the fixtures change)
export const CODEX_START_SCREEN_TABLE: ReadonlyArray<{ name: string; keys: readonly string[] }> = [
  { name: "CODEX_HOOKS_DETAIL", keys: [
    "sessionstarthooks",
    "1hookneedsreviewbeforeitcanrun.",
    "›[!]1unnamedhook·new",
    "sessionstart",
    "sourceprojectconfig-",
    "cmmand",
    "modesync",
    "timeout600s",
    "trustnewhook-reviewrequired",
    "·escback",
  ] },
  { name: "CODEX_HOOKS_DIALOG", keys: [
    "hookseedreview",
    "1hookisneworchanged.",
    "hookscanrunoutsidethesandboxafteryoutrustthem.",
    "›1.reviewhooks",
    "2.trustallandcontinue",
    "3.continuewithouttrusting(hookswon'trun)",
    "enterconfirm·escskip",
  ] },
  { name: "CODEX_HOOKS_LIST", keys: [
    "hooks",
    "lifecyclehooksfromconfigandenabledplugins.",
    "⚠1hookneedsreviewbeforeitcanrun.",
    "eventinstalledactivereviewdescription",
    "pretooluse000beforeatoolexecutes",
    "permissionrequest000whenpermissionisrequested",
    "posttooluse000afteratoolexecutes",
    "precompact000beforecontextcompaction",
    "postcompact000aftercontextcompaction",
    "›sessionstart101whenanewsessionstarts",
    "sessionend000rightbeforeasessionends",
    "userpromptsubmit000whentheusersubmitsaprompt",
    "ttrustall·enterreview·escclose",
  ] },
  { name: "CODEX_HOOKS_REVIEW_0172", keys: [
    "reviewhooks",
    "userpromptsubmit",
    "enterreview·escback",
  ] },
  { name: "CODEX_RESTRICTED_DIALOG", keys: [
    "folderaccess",
    "config,hooks,andexecpoliciesfromuntrustedfoldersstaydisabled.trustedprojectfolderscanstillcontributesettings.",
    "skillsstillload,andtoolsfollowyourpermissionsettings.openingwillnotchangesavedtrust.",
    "›1.openrestricted",
    "2.quit",
    "entercontinue·escquit",
  ] },
  { name: "CODEX_RESTRICTED_DIALOG_0172", keys: [
    "folderaccess",
    "config,hooks,andexecpoliciesfromuntrustedfoldersstaydisabled.trustedprojectfolderscanstillcontributesettings.skillsstillload,",
    "andtoolsfollowyourpermissionsettings.openingwillnotchangesavedtrust.",
    "›1.openrestricted",
    "2.backtoagentcommandcenter",
    "entercontinue·escback",
  ] },
  { name: "CODEX_SIGN_IN", keys: [
    "welcometocodex,openai'scommand-linecodingagent",
    "signinwithchatgpttousecodexaspartofyourpaidplan",
    "orconnectanapikeyforusage-basedbilling",
    ">1.signinwithchatgpt",
    "usageincludedwithplus,pro,business,andenterpriseplans",
    "2.signinwithdevicecode",
    "signinfromanotherdevicewithaone-timecode",
    "3.provideyourownapikey",
    "payforwhatyouuse",
    "pressentertocontinue",
  ] },
  { name: "CODEX_TRUST_DIALOG", keys: [
    "folderaccess",
    "trustthisfolder?codexcanread,edit,andrunfileshere,subjecttoyourpermissionsettings.foldersettingscanruncode",
    "automatically,evenwithoutamodelrequest.continueonlyifyoutrustthesefiles.yourtrustdecisionwillbesaved.",
    "›1.trustandcontinue",
    "2.quit",
    "entercontinue·escquit",
  ] },
  { name: "CODEX_UPDATE_MENU_0159", keys: [
    "updateavailable!0.159.2->0.160.0",
    ">1.updatenow(runs`brewupgrade--caskcodex`)",
    "2.skip",
    "3.skipuntilnextversion",
    "pressentertocontinue",
  ] },
  { name: "CODEX_UPDATE_MENU_0166", keys: [
    "updateavailable·0.166.0→0.171.0",
    "›1.updatenow(runs`brewupgrade--caskcodex`)",
    "entercontinue·escskip",
  ] },
  { name: "C_RESTRICTED_0172", keys: [
    "folderaccess",
    "config,hooks,andexecpoliciesfromuntrustedfoldersstaydisabled.",
    "trustedprojectfolderscanstillcontributesettings.skillsstillload,",
    "andtoolsfollowyourpermissionsettings.openingwillnotchangesaved",
    "trust.",
    "›1.openrestricted",
    "2.backtoagentcommandcenter",
    "entercontinue·escback",
  ] },
]
export const CODEX_IDLE_SCREEN_KEYS: readonly string[] = [
  ">_openaicodex(v0.172.0)",
  "⣀⣤⣤⣤⣀⣀",
  "⣠⣶⣿⣿⣿⣿⣿⣿⣿⣿⣦⣤⣤⣤⣤⣤⣤⡀",
  "⢀⣾⣿⣿⠿⠋⠉⠉⢉⣭⣿⣿⣿⣿⣿⠿⣿⣿⣿⣿⣷⣄",
  "⣀⣾⣿⣿⠃⣀⣴⣾⣿⣿⡿⠟⠋⣀⡀⠈⠙⢿⣿⣿⣧",
  "⣀⣶⣿⣿⣿⣿⡇⢸⣿⣿⡿⠛⠉⢀⣠⣴⣿⣿⣿⣷⣦⣀⠈⢻⣿⣿⡇",
  "⣰⣿⣿⡿⢿⣿⣿⡇⢸⣿⣿⢀⣤⣶⣿⣿⣿⠟⠛⠻⣿⣿⣿⣿⣮⣿⣿⡷",
  "⢰⣿⣿⡟⠁⢸⣿⣿⡇⢸⣿⣿⣿⣿⠿⠿⣿⣿⣿⣦⣄⡀⠈⠛⠿⣿⣿⣿⣧⡀",
  "⣾⣿⣿⠃⢸⣿⣿⡇⢸⣿⣿⠋⠁⠈⠙⢻⣿⣿⣿⣶⣤⡀⠹⢿⣿⣷⡄",
  "⢸⣿⣿⣇⠸⣿⣿⣷⣦⣼⣿⣿⢸⣿⣿⠻⢿⣿⣿⡇⠘⣿⣿⣿",
  "⠈⢿⣿⣿⣦⡀⠈⠛⠿⣿⣿⣿⣿⣄⡀⢀⣠⣼⣿⣿⣿⣿⡇⣿⣿⣿⠇",
  "⢻⣿⣿⣿⣷⣦⣀⠈⠙⠻⣿⣿⣿⣶⣶⣿⣿⣿⣿⣿⣿⣿⡇⣠⣿⣿⣿",
  "⢸⣿⣿⡿⢿⣿⣿⣿⣦⣠⣴⣿⣿⣿⡿⠟⠋⢸⣿⣿⣿⣿⣷⣴⣿⣿⣿⠃",
  "⠘⣿⣿⣷⠈⠛⢿⣿⣿⣿⠿⠋⠉⣠⣴⣿⣿⣿⣿⣿⣿⣿⣿⠟⠁",
  "⠻⣿⣿⣿⣤⣀⠈⠉⢀⣤⣶⣿⣿⣿⠿⠟⠁⣰⣿⣿⡟⠋⠁",
  "⠈⠿⣿⣿⣿⣿⣶⣾⣿⣿⣿⣿⠟⠋⠁⣠⣼⣿⣿⡟",
  "⠙⠛⠛⠛⠻⠛⢿⣿⣿⣿⣿⣷⣾⣿⣿⣿⡿⠏",
  "⠈⠙⠛⠿⠿⠿⠿⠛⠉",
  "›askcodextodoanything",
  "gpt-6-astradefault·",
  "←foragents·?forshortcuts⚠1warning·f2toview",
]
// GENERATED TABLE END

const TABLE = CODEX_START_SCREEN_TABLE.map((r) => ({ name: r.name, keys: r.keys, joined: r.keys.join('') }))
const IDLE = new Set(CODEX_IDLE_SCREEN_KEYS)

/** Hand-picked pieces kept beside the derived table (r1): they also catch a line drawn with a version or wording the
 *  recordings do not have ("Update available! 0.173.0 …"). Matched as `visibleText` reads them. */
export const CODEX_START_SCREEN_FRAGMENTS: readonly string[] = [
  // folder access: restricted and trust
  'Folder access', 'Config, hooks, and exec policies', 'from untrusted folders stay disabled',
  'Trusted project folders can still contribute settings', 'Skills still load', 'tools follow your permission settings',
  'Opening will not change saved trust', 'Open restricted', 'Back to Agent Command Center',
  'Trust this folder', 'Codex can read, edit, and run files here', 'subject to your permission settings',
  'Folder settings can run code', 'even without a model request', 'Continue only if you trust these files',
  'Your trust decision will be saved', 'Trust and continue',
  // hooks
  'eed review', 'needs review', 'hook is new or changed', 'Hooks can run outside the sandbox', 'after you trust them',
  'Review hooks', 'Trust all and continue', 'Continue without trusting', "hooks won't run", 'Lifecycle hooks from config',
  'enabled plugins', 'before it can run', 'trust all', 'review required', 'Unnamed hook', 'hooks.json',
  // update
  'Update available', 'Update now', 'brew upgrade', 'Skip until next version',
  // sign-in (never retired; listed so it never reads as gone either)
  'Welcome to Codex', 'Sign in with', 'connect an API key', 'Provide your own API key', 'usage-based billing',
  // footers
  'enter continue', 'Press enter to continue', 'enter confirm', 'enter to confirm', 'enter review', 'esc quit', 'esc back',
  'esc skip', 'esc close',
]
const FRAGMENTS_VISIBLE = CODEX_START_SCREEN_FRAGMENTS.map((f) => visibleText(f))
/** A numbered option row of a menu: "› 1. Open restricted", "  2. Quit", "> 1. Sign in with ChatGPT". */
const OPTION_ROW = /^\s*[›>❯]?\s*\d{1,2}\.\s+\S/

/** What on these display lines may belong to a Codex start screen (first found), or null when nothing does. A line holds
 *  when its key is part of a recorded screen's text (a whole line, a piece of one, or a reflow across two), or contains a
 *  recorded line; Codex's own idle-screen lines never do. Then the hand-picked pieces, then any numbered option row. */
export function codexStartScreenTrace(lines: readonly string[]): string | null {
  for (const line of lines) {
    const key = startScreenLineKey(line)
    if (key.length < START_LINE_MIN || IDLE.has(key)) continue
    for (const r of TABLE) if (r.joined.includes(key) || r.keys.some((k) => key.includes(k))) return `${r.name}: ${line.trim()}`
  }
  const visible = visibleText(lines.join('\n'))
  const at = FRAGMENTS_VISIBLE.findIndex((f) => visible.includes(f))
  if (at >= 0) return CODEX_START_SCREEN_FRAGMENTS[at]
  const row = lines.find((l) => OPTION_ROW.test(l))
  return row === undefined ? null : row.trim()
}
