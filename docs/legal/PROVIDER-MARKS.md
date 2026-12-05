# Provider marks

Hormesis Workspace shows which CLI runs each agent. By default it draws its own neutral glyphs (✦ Claude, ◆ Codex, ◇ unknown provider).

The files in `src/renderer/assets/provider-marks/` in this public source are **generic placeholder shapes**, not the providers' logos: the official Anthropic, OpenAI and Google marks are not redistributed here, because none of these companies has given permission for that. They are drawn only when `FEATURES.officialProviderMarks` (`src/shared/feature-flags.ts`) is on, which it is not in public builds. `src/shared/provider-marks.guard.test.ts` pins the placeholders byte for byte.

Claude and the Claude logo are trademarks of Anthropic, PBC. OpenAI, Codex and the OpenAI logo are trademarks of OpenAI. They are used only to say which provider's CLI an agent runs, and do not imply sponsorship, endorsement, partnership or affiliation. They are not covered by this project's licence.

## Permission record
The switch may be turned on in a public build only when all lines below name a written permission (date, sender, reference). `src/shared/provider-marks.guard.test.ts` fails while the switch is on and any line still reads `none`.

- Anthropic written permission: none
- OpenAI written permission: none

- Google written permission: none
