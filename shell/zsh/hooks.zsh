_figxit_editing() {
  [[ $CONTEXT == start ]] && (( ! ZLE_RECURSIVE ))
}

_figxit_line_init() {
  _figxit_last= _figxit_typed= _figxit_cleared=
  _figxit_visible=0 _figxit_held=0 _figxit_shown=0 _figxit_watching=0 _figxit_inline=0
  _figxit_stale=1
  _figxit_measure
  _figxit_lone 0
  _figxit_editing || return 0
  _figxit_connect || return 0
  _figxit_bind
  _figxit_watch 1
  _figxit_send L && _figxit_stalled=0
  _figxit_typed=$_figxit_early _figxit_early=
  _figxit_release || _figxit_shade
}

_figxit_redraw() {
  _figxit_relight
  (( $funcstack[(I)_figxit_recv] )) || _figxit_isearch=$(( _figxit_isearch > 1 ))
  _figxit_release && return 0
  _figxit_shading
  (( _figxit_drawn )) && _figxit_moved && _figxit_erase
  if ! _figxit_editing; then
    { [[ -n $_figxit_last ]] || (( _figxit_visible )) } && _figxit_send N
    _figxit_last= _figxit_visible=0
    (( _figxit_watching )) && _figxit_watch 0
    return 0
  fi
  if [[ -z $_figxit_fd ]]; then
    _figxit_connect || return 0
    _figxit_bind
    _figxit_watch 1
  fi
  if (( _figxit_stalled )); then
    _figxit_send L || return 0
    _figxit_stalled=0
  fi
  if (( $funcstack[(I)figxit-tab] )) || [[ $LASTWIDGET == (*complete*|menu-select|list-choices) && -z $_figxit_wrapped[$LASTWIDGET] ]] ||
    { (( _figxit_held )) && [[ $BUFFER == "$_figxit_last" || $LASTWIDGET == (figxit-*|_figxit_*) || -n $_figxit_wrapped[$LASTWIDGET] ]] }; then
    _figxit_hold
    return 0
  fi
  _figxit_held=0
  [[ $widgets[$LASTWIDGET] == user:edit-command-line ]] && _figxit_watching=0
  (( _figxit_watching )) || _figxit_watch 1
  _figxit_follow
  (( PENDING )) && return 0
  (( $#_figxit_deferred )) && _figxit_paint "${_figxit_deferred[@]}"
  [[ $LASTWIDGET == (figxit-focus|figxit-shade|figxit-report-end) && $_figxit_cleared == "$CURSOR$_figxit_sep$BUFFER" ]] && return 0
  if [[ $LASTWIDGET == clear-screen ]]; then
    _figxit_send N
    _figxit_last= _figxit_shown=0 _figxit_cleared="$CURSOR$_figxit_sep$BUFFER" _figxit_drawn=0
    return 0
  fi
  if [[ $KEYMAP == vicmd ]]; then
    (( _figxit_visible )) && _figxit_send "K${_figxit_sep}esc" && _figxit_shown=0
    return 0
  fi
  local state="$CURSOR$_figxit_sep$BUFFER"
  [[ $state == "$_figxit_last" ]] && return 0
  _figxit_last=$state _figxit_restore=0 _figxit_cleared=
  local line="E${_figxit_sep}${CURSOR}${_figxit_sep}${PWD}${_figxit_sep}${BUFFER//$'\n'/$'\x1e'}${_figxit_sep}${COLUMNS} ${LINES}"
  (( $#line * 4 < 2048 )) || () { setopt localoptions nomultibyte; (( $#1 < 2048 )) } "$line" || line=N
  _figxit_send "$line" && _figxit_stale=0 || _figxit_last=
}

_figxit_hold() {
  _figxit_stale=1
  _figxit_erase
  (( _figxit_held )) || _figxit_send N
  _figxit_held=1 _figxit_last=$BUFFER
  _figxit_watch 0
}

_figxit_watch() {
  emulate -L zsh
  [[ $TERM == dumb || -n $STY ]] && return 0
  (( $1 == _figxit_watching )) && return 0
  _figxit_watching=$1
  if (( $1 )); then
    [[ ${zle_bracketed_paste[2]-} == *$'\e[?1004l' ]] ||
      zle_bracketed_paste=("${zle_bracketed_paste[1]-}" "${zle_bracketed_paste[2]-}"$'\e[?1004l')
    print -n -- $'\e[?1004h' >/dev/tty
  else
    print -n -- $'\e[?1004l' >/dev/tty
  fi
}

_figxit_line_finish() {
  _figxit_stale=1
  _figxit_erase
  if [[ -n $_figxit_last ]] || (( _figxit_visible )) || { (( _figxit_stalled )) && _figxit_editing }; then
    _figxit_send X || { (( _figxit_stalled )) && _figxit_close }
  fi
  _figxit_last= _figxit_visible=0
  _figxit_lone 0
  _figxit_watch 0
}

_figxit_isearch_update() {
  _figxit_isearch=2
  case $KEYS in
    ($'\e[?') figxit-report ;;
    ($'\e[0n') figxit-report-end ;;
  esac
  return 0
}

_figxit_preexec() {
  local REPLY tty
  _figxit_visible=0
  (( $#1 < 1000 )) && _figxit_send "G${_figxit_sep}zsh${_figxit_sep}${PWD}${_figxit_sep}${1//$'\n'/$'\x1e'}" && _figxit_ran=1
  if (( _figxit_asked_at )) || _figxit_shading; then
    tty=$(stty -g 2>/dev/null) && stty -echo -icanon 2>/dev/null
    _figxit_report drain || _figxit_early+=$REPLY
    [[ -n $tty ]] && stty $tty 2>/dev/null
    _figxit_asked_at=0
    _figxit_answered
  fi
  return 0
}

_figxit_newest() {
  emulate -L zsh
  local -a newest=($_figxit_scripts/*.zsh(N.om[1])) mtime
  (( $#newest )) && zstat -A mtime +mtime -- $newest[1] && REPLY=$mtime[1]
}

_figxit_precmd() {
  local code=$?
  (( _figxit_ran )) && _figxit_ran=0 && _figxit_send "D${_figxit_sep}${code}"
  if (( _figxit_loaded )) && _figxit_newest && (( REPLY > _figxit_loaded )); then
    source $_figxit_scripts/figxit.zsh
    _figxit_precmd
    return 0
  fi
  (( _figxit_drawn )) && _figxit_drawn=0 && print -rn -- $'\e[J' >/dev/tty
  [[ -n $_figxit_notice ]] && print -r -- $_figxit_notice >/dev/tty && _figxit_notice=
  (( _figxit_reports == 0 )) && _figxit_reports=1
  (( _figxit_timed )) || _figxit_keytimeout
  _figxit_connect && _figxit_bind
  _figxit_aliases
  _figxit_commands
  _figxit_env
  return 0
}

_figxit_hook() {
  local hook=zle-$1
  local -a extant
  zstyle -g extant $hook widgets
  if [[ -n $widgets[$hook] && $widgets[$hook] != user:azhw:$hook ]] && (( $#extant )); then
    [[ -n ${(M)extant:#(<->:|)$2} ]] && return 0
    zle -N -- $2
    zstyle -- $hook widgets $extant 90:$2
  else
    add-zle-hook-widget $1 $2
  fi
}
