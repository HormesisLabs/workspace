#!/usr/bin/env bash
# Launch the built app on Linux with an isolated HOME and userData.
#
#   scripts/linux-smoke.sh            open a real window on your display; close it to finish
#   scripts/linux-smoke.sh headless   drive it under Xvfb: open a project, spawn a shell pane,
#                                     type a command, save screenshots, print a JSON result
#
# Nothing touches your real ~/.claude, ~/.codex or app data. Set KEEP=1 to keep the temp dir.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-gui}"

[ -x node_modules/electron/dist/electron ] || { echo "Electron missing: run npm ci && node node_modules/electron/install.js" >&2; exit 1; }
[ -f dist/main/index.js ] || { echo "building..."; npm run build:mcp && npx electron-vite build; }

root="$(mktemp -d -t hw-linux-smoke.XXXXXX)"
mkdir -p "$root/home" "$root/userData" "$root/run" "$root/out"; chmod 700 "$root/run"
# A neutral prompt, so screenshots carry no user or host name.
printf "unset PROMPT_COMMAND\nPS1='tester@linux-host \\\\W \\\\$ '\n" | tee "$root/home/.bashrc" > "$root/home/.bash_profile"
cleanup() { if [ -n "${KEEP:-}" ] || [ "$mode" = headless ]; then echo "kept: $root"; else rm -rf "$root"; fi; }
trap cleanup EXIT

case "$mode" in
  gui)
    [ -n "${DISPLAY:-}" ] || { echo "no DISPLAY; use: $0 headless" >&2; exit 1; }
    echo "userData: $root/userData   log: $root/userData/logs/main.log"
    env -i PATH="$PATH" DISPLAY="$DISPLAY" XAUTHORITY="${XAUTHORITY:-$HOME/.Xauthority}" \
      HOME="$root/home" XDG_RUNTIME_DIR="$root/run" SHELL="${SHELL:-/bin/bash}" LANG="${LANG:-C.UTF-8}" \
      TERM=xterm-256color USER="$USER" LOGNAME="$USER" \
      HORMESIS_USERDATA_OVERRIDE="$root/userData" HORMESIS_OPEN_DEVTOOLS=0 \
      node_modules/electron/dist/electron dist/main/index.js --use-mock-keychain
    ;;
  headless)
    command -v xvfb-run >/dev/null || { echo "xvfb-run not found" >&2; exit 1; }
    xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/linux-smoke.mjs "$PWD" "$root" "$root/out"
    echo "screenshots and app stdio: $root/out"
    ;;
  *) echo "usage: $0 [gui|headless]" >&2; exit 2 ;;
esac
