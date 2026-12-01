_figxit_line_init() {
  _figxit_last= _figxit_typed=
  _figxit_visible=0 _figxit_held=0
  _figxit_connect || return 0
  _figxit_bind
  _figxit_send L && _figxit_stalled=0
}

_figxit_redraw() {
  (( $funcstack[(I)_figxit_recv] )) || _figxit_isearch=$(( _figxit_isearch > 1 ))
  _figxit_release && return 0
  if [[ -z $_figxit_fd ]]; then
    _figxit_connect || return 0
    _figxit_bind
  fi
  if (( _figxit_stalled )); then
    _figxit_send L || return 0
    _figxit_stalled=0
  fi
  if (( $funcstack[(I)figxit-tab] )) || [[ $LASTWIDGET == (*complete*|menu-select|list-choices) ]] ||
    { (( _figxit_held )) && [[ $BUFFER == "$_figxit_last" || $LASTWIDGET == (figxit-*|_figxit_*) ]] }; then
    _figxit_hold
    return 0
  fi
  _figxit_held=0
  (( PENDING )) && return 0
  if [[ $LASTWIDGET == clear-screen ]]; then
    _figxit_send N
    _figxit_last=
    return 0
  fi
  if [[ $KEYMAP == vicmd ]]; then
    (( _figxit_visible )) && _figxit_send "K${_figxit_sep}esc"
    return 0
  fi
  local state="$CURSOR$_figxit_sep$BUFFER"
  [[ $state == "$_figxit_last" ]] && return 0
  _figxit_last=$state
  local line="E${_figxit_sep}${CURSOR}${_figxit_sep}${PWD}${_figxit_sep}${BUFFER//$'\n'/$'\x1e'}${_figxit_sep}${COLUMNS} ${LINES}"
  (( $#line * 4 < 2048 )) || () { setopt localoptions nomultibyte; (( $#1 < 2048 )) } "$line" || line=N
  _figxit_send "$line" || _figxit_last=
}

_figxit_hold() {
  (( _figxit_held )) || _figxit_send N
  _figxit_held=1 _figxit_last=$BUFFER
}

_figxit_isearch_update() {
  _figxit_isearch=2
}

_figxit_preexec() {
  local REPLY tty
  _figxit_visible=0
  _figxit_send X || { (( _figxit_stalled )) && _figxit_close }
  if (( _figxit_asked_at )); then
    tty=$(stty -g 2>/dev/null) && stty -echo -icanon 2>/dev/null
    _figxit_report drain
    [[ -n $tty ]] && stty $tty 2>/dev/null
    _figxit_asked_at=0
  fi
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
