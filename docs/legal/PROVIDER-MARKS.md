# Provider marks

Hormesis Workspace shows which CLI runs each agent with its own neutral glyphs: ✦ Claude, ◆ Codex, ◇ unknown provider. The glyphs are ours, drawn in `src/renderer/components/shared/ProviderMark.tsx`.

No third-party logo ships in this source or in any build made from it: there is no `src/renderer/assets/provider-marks/` folder here, and the code draws the glyphs without it. `FEATURES.officialProviderMarks` (`src/shared/feature-flags.ts`) is off; even switched on, a tree without logo files draws the same glyphs.

Claude is a trademark of Anthropic, PBC. OpenAI and Codex are trademarks of OpenAI. Antigravity is a trademark of Google. The names are used only to say which provider's CLI runs an agent, and do not imply sponsorship, endorsement, partnership or affiliation. They are not covered by this project's licence.

## Permission record
The switch may be turned on in a public build only when all lines below name a written permission (date, sender, reference). `src/shared/provider-marks.guard.test.ts` fails while the switch is on and any line still reads `none`.

- Anthropic written permission: none
- OpenAI written permission: none
- Google written permission: none
