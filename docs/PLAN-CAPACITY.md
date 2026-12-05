# Plan: subscription capacity awareness (founder, 2026-09-18)

Founder: "How aware are we of max capacity for a subscription, throughput on Max, so we know how to increase speed if needed?"

## What we know today
- Per account: `usedPercent` of the 5-hour and 7-day windows plus `resetsAt`, sampled from Claude Code's statusline (`claude-plan-usage-v1.json`, 64 readings so far). That's a **gauge**, not a capacity: we see the fraction used, never the absolute budget (Anthropic doesn't publish it), and never the token spend behind it.
- Per agent: input/output/cache tokens in the status bar (from transcripts) and a per-project resource ledger (R1a) with tokens per lane.
- Nothing links the two: we can't say "this account gives ~N tokens per 7 days" or "at the current fleet we'll hit the wall at 16:30".
- Yesterday: one account went 74 % → 100 % of its week in ~26 h with ~10–12 active agents.

## What "capacity aware" means (R5, resource-allocation plan)
1. **Estimate the budget per account** from data we already have: regress `Δ usedPercent` against the tokens the agents on that account consumed in the same interval (from transcripts, by account fingerprint). After a day of samples that yields an effective budget `B ≈ tokens per 1 % of the 7-day window`, with a confidence band. Store per account, refine continuously.
2. **Burn rate and time-to-wall:** tokens/min per account over the last 15/60 min → "at this rate the 5 h window resets before it fills / the 7-day wall is at Fri 14:20". Shown on the account chip and the cockpit gauge as a needle + ETA, not just a percentage.
3. **Throughput model:** tokens per lane (from the ledger) → lanes per day the fleet can afford per account at the current mix (build / review / re-cut ratios). That's the number that answers "how to increase speed": e.g. "adding a 3rd Max account raises sustainable lanes/day from ~22 to ~33"; "reviews cost 28 % of tokens — the harness gate on delivery would save ~1/3 of that".
4. **Routing uses it:** new agents go to the account with the most *remaining budget*, not the lowest percentage; auto-switch moves idle agents when an account's time-to-wall < 2 h; the WIP limit tightens automatically when the fleet's burn rate would exhaust every account before reset.
5. **Founder controls:** a Capacity panel (Settings → Accounts) with per-account budget estimate, burn rate, ETA, lanes/day; a "what if" row (add an account / drop reviews to Codex / halve WIP) computed from the same model; the hourly brief carries "capacity: 61 % of the week left across 2 accounts, ~3.4 days at current burn".
6. **Cheaper tokens where they don't change outcomes:** role packs (PLAN-LANES §8) and pointer briefs already cut re-derivation; measure and report the saving per lane so the model stays honest.

## Lanes
- **R5a (Norah Z., accounts):** budget estimation + burn rate + ETA per account, chips/gauge, hourly-brief line. Evidence: the estimate for both accounts with its confidence band after 24 h of sampling, checked against a known reset.
- **R5b (Nils Y., harness ledger):** tokens per lane per account into the ledger; lanes/day model; what-if rows.
- **R5c (Norah Z.):** routing by remaining budget + auto-switch on time-to-wall; WIP coupling with the governor.
Judge card for the Capacity panel; the rest is non-visual.
