# Interface guidelines

How the Hormesis Workspace interface behaves, for anyone (person or agent) changing what appears on screen. Reviews check a visible change against this file; the section numbers are stable and cited in briefs, reviews and tool descriptions (`§30`–`§33`).

The agent handbook (`resources/agent-handbook/`) points here for UI work. This file is part of the source repository; it is not bundled with the app.

## Core rules (check these first)

1. **What looks usable is usable.** A cursor, highlight or handle is a promise. The move cursor means the object moves; the grab hand means the camera pans; resize cursors mean the handle resizes. A promise made on screen is never broken.
2. **Scope is always explicit.** Every command names its target ("Arrange selection (3)", "Arrange all projects"). Large or destructive commands preview first, show a count, and can be undone.
3. **Never a silent no-op.** If something can't move, resize or run, it says why in plain words, with the way out: *"Can't move: this project is locked. Unlock with ⇧⌘L."*
4. **One meaning per gesture, everywhere.** Click selects. Double-click goes one level deeper. Drag moves. Right-click opens the same menu as "⋯". Esc backs out one step.
5. **Plain words.** Say what is true and what the person can do. If a fact is missing, leave it out; never print "unknown", "not recorded" or "unconfirmed" as a value.
6. **Everything is undoable, with feedback in ≤ 100 ms.** Layout changes go on one undo stack; bulk and destructive ones also show a toast with Undo.
7. **Nothing moves under the pointer.** Geometry changes only from the person's own gesture or command. Selection, hover, polling, new arrivals, zoom detail and search never change a rectangle.
8. **Icons, not sentences.** States, roles, counts and dependencies are icons with a number beside them, a tooltip and an accessible label. Text is for names. No emoji as functional glyphs.

## Refusals and reasons

- A refusal uses one of a fixed set of reasons, each a plain sentence with its way out. A new kind of refusal adds a reason first; any other refusal is a bug.
- Shown in this order: on hover (`not-allowed` cursor, the constraint glyph, a tooltip after 400 ms); on the attempt (the object stays put, a small acknowledgement, a toast near the pointer with the reason and an action); in menus (the disabled item keeps its label, the reason on a second line); in the inspector and command palette (the same sentence, from the same source).

## Feedback timing

| After input | Must happen |
|---|---|
| ≤ 16 ms | pressed / hover state; a dragged ghost follows the pointer |
| ≤ 100 ms | the visible result, or a progress indicator |
| ≥ 400 ms of work | inline progress, and a cancel where possible |
| ≥ 2 s | a progress sentence: "Arranging 6 projects…" |

## Language

1. Say what someone can see or do, in the present tense: "Waiting for review", not "responder not recorded".
2. One word per concept. A synonym for an existing term is a bug.
3. Numbers before nouns ("2 working · 32 idle"); `·` is the only separator.
4. Sentence case. Buttons are verbs. No decorative arrows, no emoji.
5. Internals (ids, receipts, protocol words) belong in Details, never in a headline.
6. Errors read *Couldn't ‹verb› ‹object›. ‹plain why›.* plus a recovery action, shown where the content belongs: "Couldn't load follow-ups. Retrying in 5 s · Retry now".
7. Status lines: `‹State› · ‹what, ≤ 40 chars› · ‹when›`, at most three parts, missing parts omitted.

## §30 CAD baseline

Every direct-manipulation interaction behaves like a good design or CAD tool. A change that touches the map is checked against this list; a gap is a bug, not a nice-to-have.

1. **What you see is what you click and what you get.** Hit area = painted area; drop position = previewed position; nothing hidden under visible members.
2. **No reflow during manipulation.** Drag, resize, marquee and zoom never re-run layout mid-gesture; layout settles once, on commit, animated ≤ 200 ms.
3. **The manipulated thing never moves on its own.** Overlap and re-packing move the *other* entities, minimally.
4. **Selection:** click, ⇧/⌘-click toggle, marquee, ⌘A, Esc clears; one ring per selected entity; hover highlight before click; selection survives zoom, pan and collapse.
5. **Move:** rigid selection, pointer-exact at any zoom, alignment guides and distance readouts, ⌘ disables snapping, arrow / ⇧arrow nudge, Esc cancels, one undo step.
6. **Resize:** handles on the selection, the edge follows the pointer 1:1, ⇧ keeps aspect, ⌥ resizes from the centre, a live size readout, the minimum size shown rather than fought, children reflow only on release.
7. **Align, distribute, tidy** on any multi-selection.
8. **Grouping:** move to group / ungroup; dropping into a container only onto a highlighted target.
9. **Navigation:** pinch / ⌘-scroll zoom around the pointer, Space-drag or middle-drag pan, zoom to selection, zoom to fit, 100 %; zoom never changes what is selected or where things are.
10. **History:** every commit is one named undo step ("Move 5 items"); ⌘Z / ⇧⌘Z; undo restores displaced neighbours too.
11. **Precision:** an inspector shows x / y / w / h of the selection and accepts typed values.
12. **60 fps:** manipulation stays smooth with 100+ agents on the map; a frame over 32 ms during a gesture is a performance bug.
13. **Consistency:** the same gesture does the same thing on a project, a group, a run and a card.
14. **Stability:** nothing moves unless the person moves it. Status churn (working, idle, waiting) never changes a box or the camera. A new entity takes free room without displacing others; a removed one leaves its gap. Manual positions persist. Test: 30 s of live churn on a real layout gives zero container rectangle changes and an unchanged camera.

## §31 A judge card before staging any visible change

Any change to what appears on screen (a new design, polish or a bug fix) is approved by the human before it is staged. The author posts before/after renders on the human's real layout as a judge card (`workspace.judge.request`, approve / reject with comment), and stages only after approval. The delivery note carries the approved card id; the integrator refuses to stage a visible change without it. Exempt: API, harness, test-only and pure performance changes with no visible difference.

## §32 Every part of the interface communicates

Nothing on screen is decorative, and nothing that is happening is silent.

1. Every element states something true right now: a state, a count, a relation, a direction of flow, or an affordance. If it has no message, it isn't drawn.
2. Every real event has a visible trace: a message travels along its link; work shows as activity tied to output; a stall, a delivery, a parked message and a pending decision each have their own mark. Animation is never idle decoration.
3. Every element answers "what, who, since when" on hover and "what can I do" on click, with the same gesture everywhere (§30.13).
4. Hierarchy reads from the picture: importance → size, urgency → colour (colour means abnormal), relation → traces and containment, flow → direction of animation.
5. Feedback is immediate: a gesture shows its effect while it happens, a commit confirms itself, an error explains itself in place.
6. Silence is a bug: a queue nobody can see, a wait with no indicator, a count that doesn't open, a change with no transition are all §32 violations, reviewed like §30.

## §33 A judge card is a decision, nothing else

A judge card exists only when the human must choose and the choice changes what happens next: approve or reject a visible change, pick between options, allow an exception. Everything else is a notice (an in-pane line, a toast, a digest) and never enters the decision deck or the Needs-you count.

- An event the system can handle by policy is a notice. A card only when no policy has a default and the human's answer is required to proceed.
- `workspace.judge.request` refuses a request with no `choices`. A card with `pick` offers only its options (add `approve: true` / `reject: true` to offer those too); without `pick` it offers Approve / Reject.

## §34 One inset, one spacing scale, one top row

- **Spacing scale** (index.css): `--space-1` 4, `--space-2` 8, `--space-3` 12, `--space-4` 16, `--space-6` 24 px. Use these, not new numbers.
- **Panel inset:** `--space-inset` (12 px) runs from a panel's edge to its first content. This covers the sidebar (header, nav, tree), the Home toolbar's start and end, pane headers and tab strips, the dock and the Needs-you rows. Nothing sits closer than `--space-2` to a panel edge. Full-bleed rows and bands are fine; their content still keeps the inset.
- **Top row:** one height (`--hw-top-row-h`) and one centre line. The macOS traffic lights sit on that line too: main derives `trafficLightPosition` from `shared/title-bar.ts`. A row draws its bottom rule (`.hw-top-rule`) instead of laying out a border, so its content stays centred. In full screen (`<html data-fullscreen>`) the inset for the traffic lights is dropped.
