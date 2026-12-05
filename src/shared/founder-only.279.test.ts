import { describe, it, expect } from 'vitest'
import { founderOnlyAsk } from './question-routing'

/**
 * 279 r2 · asks only the founder can act on (the agent, 1 Oct). The real cases
 * are the 1 Oct escalation titles from HW's log; the negatives are worker asks
 * a lead answers, written in the fleet's own jargon, which the first draft of
 * these patterns matched (tmp/next191/279-codex-quiet/r2/fp-scan.txt).
 */
describe('founderOnlyAsk', () => {
  it.each([
    // 1 Oct, real
    ['Provide the demo API key for the sample calendar', 'secret'],
    ['Check paid access for a demo calendar: payment overdue', 'money'],
    ['BirdBite 2026-10-01: 903 went past_due at 12:58 — let Stripe retry, or send a note?', 'money'],
    ['VideoLift: do App Store Connect setup (F0) and a', 'legal'],
    // one or two per class
    ['Need the OpenAI API key for the eval run', 'secret'],
    ['Please paste the Railway access token into the env', 'secret'],
    ['Approve the $40/month Pro plan for the scraper', 'money'],
    ['Issue a refund for order 1182?', 'money'],
    ['Accept the new Apple Developer Program license agreement', 'legal'],
    ['Create an account on the Mapbox dashboard for the tiles', 'legal'],
    ['Call the customer back about the broken export', 'real-world'],
    ['Record a demo video of the onboarding flow', 'real-world'],
    ['OK to deploy v41 to production?', 'publish'],
    ['Sign off on publishing the launch post on LinkedIn', 'publish'],
    ['Submit build 212 for App Review', 'publish'],
    ['push the fix to origin main?', 'publish'],
  ])('%s → %s', (ask, kind) => {
    expect(founderOnlyAsk(ask)).toBe(kind)
  })

  it.each([
    // Synthetic requests a lead can answer
    'Demo calendar: two rooms are free, which should I book?',
    'sample calendar entries: choose a room',
    'Roboshop: press Enter in "Roboshop builder (Claude)"',
    // fleet jargon
    'Waiting to start · agent budget full: which lane do I drop?',
    'The judge card for the map layout is ready, pick A or B?',
    'Codex account switch failed for Isaac, retry or move him?',
    'Token budget is at 80%: compact now or after the gate?',
    'The release tree hw-259 is read-only; which copy should I use?',
    'ship p1 with a known-red test, or the carve-out?',
    'Should the deploy script keep the dryRun flag?',
    'the page contract says .html only: keep the markdown export?',
    'run it as bash script.sh $1 or inline?',
    'notarize the DMG in this lane or leave it to the build?',
    'the x-api-key header returns 401 from the local server: which port?',
    'the payments test fixture is stale: regenerate or pin?',
  ])('a lead can answer: %s', (ask) => {
    expect(founderOnlyAsk(ask)).toBeNull()
  })

  /**
   * 279 r3 · verdict F3: every case in tmp/next191/279-codex-quiet/verify-r2/classifier-probe.txt,
   * with the verifier's label. r2 missed 26 of them (env-var names, key prefixes, bare "key/login/PAT"
   * asks, small amounts, credits, plan upgrades, sign-ups, the founder's own device, publish sign-offs).
   */
  it.each([
    ['Need the Stripe TEST key', 'secret'],
    ['Need a Stripe secret key to run checkout e2e', 'secret'],
    ['Please add STRIPE_SECRET_KEY to .env', 'secret'],
    ['Need the OPENAI_API_KEY', 'secret'],
    ['Need the Anthropic key in Railway variables', 'secret'],
    ['Missing RESEND_API_KEY for email tests', 'secret'],
    ['Need a GitHub PAT to push', 'secret'],
    ['Need the sk_test_ value', 'secret'],
    ['Need the webhook signing secret (whsec_)', 'secret'],
    ['Need login for the Railway dashboard', 'secret'],
    ['Need the admin login for prod', 'secret'],
    ['Need Supabase service role key', 'secret'],
    ['Need the database URL for prod', 'secret'],
    ['Need the App Store Connect API key', 'secret'],
    ['Need you to log in to gh (gh auth login)', 'secret'],
    ['Need you to run `railway login`', 'secret'],
    ['Need Google OAuth client secret', 'secret'],
    ['Need the AWS access key id', 'secret'],
    ['Need SMTP password', 'secret'],
    ['need ElevenLabs key', 'secret'],
    ['Need the TikTok developer app credentials', 'secret'],
    ['Approve a $5 spend on RunPod', 'money'],
    ['Top up Anthropic credits', 'money'],
    ['Buy the domain roboshop.app', 'money'],
    ['Upgrade the Railway plan to Pro', 'money'],
    ['Refund customer 903', 'money'],
    ['Approve spending 20 EUR on ads', 'money'],
    ['Accept the Apple developer agreement', 'legal'],
    // Stripe makes this money first; either founder class sends it straight to him.
    ['Create a Stripe account for the EU entity', 'money'],
    ['Sign up for Resend', 'legal'],
    ['Record the demo video', 'real-world'],
    ['Test on your iPhone', 'real-world'],
    ['Scan the QR code with your phone', 'real-world'],
    ['OK to deploy to production?', 'publish'],
    ['Sign-off to push to main', 'publish'],
    ['Can I publish the TikTok reel?', 'publish'],
    ['Merge and release v2.3 to users', 'publish'],
    ['Ready to submit to the App Store', 'publish'],
    ['Approve going live with the landing page', 'publish'],
    // the verdict's other named shapes
    ['Need the pk_live_ publishable key for the checkout page', 'secret'],
    ['Paste the sk_live_ key into Railway', 'secret'],
  ])('verifier probe: %s → %s', (ask, kind) => {
    expect(founderOnlyAsk(ask)).toBe(kind)
  })

  it.each([
    // the verifier's lead-answerable probes
    'Agent budget exceeded, need direction',
    'Judge card unanswered',
    'Which test framework do you prefer?',
    'Need the token budget raised',
    'Release tree hw-259 missing',
    'Should I use the deploy script?',
    'Blocked on lane 281 review',
    // code words the r3 patterns first matched in the 2 Oct lane-note scan (r3/fp-scan-diff.txt)
    'Both tests read localStorage[HOME_CAMERA_KEY] on every 16 ms fake frame',
    'it closes on paste-mode-off or an answer key followed by a clean render',
    'add a secondary key on the last agent turn',
    'space typed as its own key 250 ms later',
    "Don't wake moved agents unless needed (token waste)",
    "your case and the variants give `{ key: 'y' }`",
    'They share tokens and card grammar',
    'keep Approve/Reject until the next re-post under the key',
    'security or safety like a blind approve, a launch blocker',
    'the first draft matched "costs $0" from bug evidence',
    'users sign up for the app with a magic link',
    'Missing key prop on the agent row list',
  ])('a lead can answer (r3): %s', (ask) => {
    expect(founderOnlyAsk(ask)).toBeNull()
  })

  it('classifies the whole ask: a neutral title with a founder-only description (verdict F3, split ask)', () => {
    expect(founderOnlyAsk('Blocked on checkout e2e')).toBeNull()
    expect(founderOnlyAsk('Blocked on checkout e2e', 'need the Stripe secret key')).toBe('secret')
    expect(founderOnlyAsk('Blocked on checkout e2e', undefined)).toBeNull()
    // the parts never run together into a false match across them
    expect(founderOnlyAsk('Can I', 'publish nothing yet, just review lane 281')).toBeNull()
  })
})

