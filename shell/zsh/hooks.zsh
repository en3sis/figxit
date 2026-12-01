_figxit_editing() {
  [[ $CONTEXT == start ]] && (( ! ZLE_RECURSIVE ))
}

_figxit_line_init() {
  _figxit_last= _figxit_typed=
  _figxit_visible=0 _figxit_held=0 _figxit_shown=0 _figxit_watching=0
  _figxit_lone 0
  _figxit_editing || return 0
  _figxit_connect || return 0
  _figxit_bind
  _figxit_watch 1
  _figxit_send L && _figxit_stalled=0
}

_figxit_redraw() {
  _figxit_release && return 0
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
  if (( $funcstack[(I)figxit-tab] )) || [[ $LASTWIDGET == (*complete*|menu-select|list-choices) && -z $_figxit_wrapped[$LASTWIDGET] ]] ||
    { (( _figxit_held )) && [[ $BUFFER == "$_figxit_last" || $LASTWIDGET == (figxit-*|_figxit_*) || -n $_figxit_wrapped[$LASTWIDGET] ]] }; then
    _figxit_hold
    return 0
  fi
  _figxit_held=0
  [[ $widgets[$LASTWIDGET] == user:edit-command-line ]] && _figxit_watching=0
  (( _figxit_watching )) || _figxit_watch 1
  (( PENDING )) && return 0
  if (( _figxit_stalled )); then
    _figxit_send L || return 0
    _figxit_stalled=0
  fi
  if [[ $KEYMAP == vicmd ]]; then
    (( _figxit_visible )) && _figxit_send "K${_figxit_sep}esc" && _figxit_shown=0
    return 0
  fi
  local state="$CURSOR$_figxit_sep$BUFFER"
  [[ $state == "$_figxit_last" ]] && return 0
  _figxit_last=$state _figxit_restore=0
  local line="E${_figxit_sep}${CURSOR}${_figxit_sep}${PWD}${_figxit_sep}${BUFFER//$'\n'/$'\x1e'}${_figxit_sep}${COLUMNS} ${LINES}"
  (( $#line * 4 < 2048 )) || () { setopt localoptions nomultibyte; (( $#1 < 2048 )) } "$line" || line=N
  _figxit_send "$line" || _figxit_last=
}

_figxit_hold() {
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
    # zle prints the second string when it stops reading a line, also on Ctrl-C, which skips
    # zle-line-finish, and edit-command-line prints it before it starts the editor.
    [[ ${zle_bracketed_paste[2]-} == *$'\e[?1004l' ]] ||
      zle_bracketed_paste=("${zle_bracketed_paste[1]-}" "${zle_bracketed_paste[2]-}"$'\e[?1004l')
    print -n -- $'\e[?1004h' >/dev/tty
  else
    print -n -- $'\e[?1004l' >/dev/tty
  fi
}

_figxit_line_finish() {
  { [[ -n $_figxit_last ]] || (( _figxit_visible )) } && _figxit_send X
  _figxit_last= _figxit_visible=0
  _figxit_lone 0
  _figxit_watch 0
}

_figxit_preexec() {
  local REPLY
  [[ -n $_figxit_asked ]] && _figxit_report drain
  return 0
}

_figxit_precmd() {
  (( _figxit_reports == 0 )) && _figxit_reports=1
  (( _figxit_timed )) || _figxit_keytimeout
  _figxit_connect && _figxit_bind
  _figxit_aliases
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
