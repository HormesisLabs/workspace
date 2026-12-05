# ─────────────────────────────────────────────────────────────────────────
# Hormesis Workspace ↔ Powerlevel10k theme sync
#
# Makes your p10k prompt follow the app's light/dark theme — instantly for
# open shells, and correctly for new ones. No signals are sent to your shell
# (nothing here can kill it); it's driven entirely by a flag file the app
# rewrites when you switch theme.
#
# SETUP: just source this file from ~/.zshrc AFTER your p10k init line:
#     source /path/to/HormesisWorkspace/resources/shell/hormesis-theme-sync.zsh
# That's it — no config copying, no `p10k configure`.
#   • DARK mode  → your existing ~/.p10k.zsh, untouched.
#   • LIGHT mode → the clean light config shipped next to this file.
# Override either by exporting HORMESIS_DARK_CONFIG / HORMESIS_LIGHT_CONFIG
# before the source line.
# ─────────────────────────────────────────────────────────────────────────

HORMESIS_THEME_FILE="${HOME}/.cache/hormesis-workspace/term-theme"
# `${0:A:h}` is the directory of THIS sourced file, so the light config is
# found regardless of where the repo lives.
HORMESIS_DARK_CONFIG="${HORMESIS_DARK_CONFIG:-$HOME/.p10k.zsh}"
HORMESIS_LIGHT_CONFIG="${HORMESIS_LIGHT_CONFIG:-${0:A:h}/p10k.light.zsh}"

# Re-theme p10k from the current flag (or the HORMESIS_TERM_THEME env the app
# sets at spawn, as a fallback). No-ops when nothing changed.
_hormesis_apply_theme() {
  local theme
  theme="$(cat "$HORMESIS_THEME_FILE" 2>/dev/null)"
  [[ -z "$theme" ]] && theme="$HORMESIS_TERM_THEME"
  [[ -z "$theme" ]] && return
  [[ "$theme" == "$_HORMESIS_LAST_THEME" ]] && return
  _HORMESIS_LAST_THEME="$theme"

  local cfg
  if [[ "$theme" == light ]]; then cfg="$HORMESIS_LIGHT_CONFIG"; else cfg="$HORMESIS_DARK_CONFIG"; fi
  [[ -r "$cfg" ]] && source "$cfg"
  (( $+functions[p10k] )) && p10k reload
}

# Baseline (always safe): re-theme on the next prompt. Covers shells started
# before this loaded and is the fallback if the live watcher can't attach.
autoload -Uz add-zsh-hook
add-zsh-hook precmd _hormesis_apply_theme

# Instant + idle-safe: watch the flag file via zle. A backgrounded `tail -F`
# emits a line whenever the app rewrites the file; zle -F fires the callback
# even while you're sitting idle at the prompt, so the theme flips live.
if [[ -o interactive ]] && (( $+commands[tail] )); then
  mkdir -p "${HORMESIS_THEME_FILE:h}"
  [[ -e "$HORMESIS_THEME_FILE" ]] || : > "$HORMESIS_THEME_FILE"

  _hormesis_watch_cb() {
    local fd="$1"
    # Drain the readable line(s) so the callback doesn't spin.
    local junk
    IFS= read -r -u "$fd" junk 2>/dev/null
    _hormesis_apply_theme
    # Redraw the prompt in place if we're at one.
    zle && zle reset-prompt
  }

  # Tear down a previous watcher on re-source (e.g. `source ~/.zshrc`).
  if [[ -n "$_HORMESIS_FD" ]]; then
    zle -F "$_HORMESIS_FD" 2>/dev/null
    exec {_HORMESIS_FD}<&- 2>/dev/null
  fi
  exec {_HORMESIS_FD}< <(tail -n0 -F "$HORMESIS_THEME_FILE" 2>/dev/null)
  zle -F "$_HORMESIS_FD" _hormesis_watch_cb
fi

# Apply once now so the current shell matches immediately.
_hormesis_apply_theme
