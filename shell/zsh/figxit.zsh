[[ -o interactive ]] || return 0

[[ -o aliases ]] && typeset -g _figxit_aliased=1
setopt noaliases
figxit() {
  if [[ -n $FIGXIT_ROOT ]]; then
    "$FIGXIT_ROOT/bin/figxit-engine" "$@"
  elif [[ -f $FIGXIT_HOME/engine/src/main.ts ]] && (( $+commands[bun] )); then
    bun run "$FIGXIT_HOME/engine/src/main.ts" "$@"
  else
    "$FIGXIT_HOME/dist/figxit/bin/figxit-engine" "$@"
  fi
}
(( $+_figxit_aliased )) && setopt aliases
unset _figxit_aliased

zmodload zsh/net/socket zsh/datetime zsh/zselect 2>/dev/null || return 0
autoload -Uz add-zle-hook-widget add-zsh-hook is-at-least

typeset -g FIGXIT_HOME=${FIGXIT_HOME:-${${(%):-%x}:A:h:h:h}}
typeset -g _figxit_sock=${FIGXIT_SOCK:-$HOME/.local/state/figxit/engine.sock}
() {
  setopt localoptions nomultibyte
  (( $#1 > 103 )) || return 0
  print -ru2 -- "figxit: socket path is $#1 bytes, limit 103. Set a shorter FIGXIT_SOCK"
  return 1
} $_figxit_sock || return 0
typeset -g _figxit_sep=$'\x1f'
(( $+functions[_figxit_close] )) && _figxit_close
typeset -g _figxit_fd=
typeset -g _figxit_notice= _figxit_last= _figxit_cleared= _figxit_size= _figxit_cell= _figxit_asked= _figxit_next= _figxit_typed= _figxit_early= _figxit_bound= _figxit_alias_state= _figxit_command_state= _figxit_post= _figxit_post_line= _figxit_saved= _figxit_hl= _figxit_word_hl= _figxit_bg= _figxit_fg= _figxit_shaded=
typeset -gF _figxit_asked_at=0 _figxit_shaded_at=0 _figxit_wait=0.5
typeset -gi _figxit_visible=0 _figxit_retry=0 _figxit_depth=0 _figxit_reports=1 _figxit_timed=0 _figxit_seen=0 _figxit_ends=0 _figxit_held=0 _figxit_stalled=0 _figxit_watching=0 _figxit_restore=0 _figxit_shown=0 _figxit_id=0 _figxit_isearch=0 _figxit_relaunch=0 _figxit_delay=3 _figxit_patience=0 _figxit_colored=0 _figxit_stale=1 _figxit_drawn=0 _figxit_inline=0 _figxit_prompt_width=0 _figxit_drawn_width=0 _figxit_word=0
typeset -g _figxit_mirror _figxit_free _figxit_lone_map
typeset -ga _figxit_deferred
typeset -gA _figxit_wrapped
(( ${+_figxit_keys} )) ||
typeset -gA _figxit_keys=(
  $'\t' figxit-tab
  $'\r' figxit-enter
  $'\e[A' figxit-up
  $'\eOA' figxit-up
  $'\e[B' figxit-down
  $'\eOB' figxit-down
  $'\e' figxit-esc
  $'\e\e' figxit-esc-esc
  $'\x0f' figxit-update
)

typeset -g _figxit_scripts=${${(%):-%x}:A:h}
() {
  setopt localoptions noaliases
  local module
  for module in connect cursor keys bind hooks; do
    source $_figxit_scripts/$module.zsh
  done
}
typeset -gi _figxit_loaded=0
if zmodload -F zsh/stat b:zstat 2>/dev/null && _figxit_newest; then
  _figxit_loaded=$REPLY
fi

zle -N _figxit_ask
zle -N _figxit_draw
zle -N figxit-tab
zle -N figxit-report
zle -N figxit-report-end
zle -N figxit-shade
zle -N figxit-enter
zle -N figxit-update
zle -N figxit-up
zle -N figxit-down
zle -N figxit-esc
zle -N figxit-close
zle -N figxit-unbound
zle -N figxit-esc-esc
zle -N figxit-focus
zle -N figxit-focus-pending
_figxit_hook line-init _figxit_line_init
_figxit_hook isearch-update _figxit_isearch_update
_figxit_hook line-pre-redraw _figxit_redraw
_figxit_hook line-finish _figxit_line_finish
add-zsh-hook preexec _figxit_preexec
add-zsh-hook precmd _figxit_precmd
add-zsh-hook zshexit _figxit_line_finish
