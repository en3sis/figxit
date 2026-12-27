_figxit_accept() {
  local line
  local -a f
  [[ "$CURSOR$_figxit_sep$BUFFER" == "$_figxit_last" ]] || return 1
  while IFS= read -r -t 0 -u $_figxit_fd line; do
    _figxit_apply $line
  done
  _figxit_id=$(( _figxit_id + 1 ))
  _figxit_send "${1:-A}$_figxit_sep$_figxit_id" || return 1
  while IFS= read -r -t 0.3 -u $_figxit_fd line; do
    f=("${(@ps:$_figxit_sep:)line}")
    if [[ $f[1] == A && $f[2] == $_figxit_id ]]; then
      (( f[3] < 0 )) && return 1
      (( f[3] > 0 )) && LBUFFER=${LBUFFER[1,-f[3]-1]}
      LBUFFER+=$f[4]
      _figxit_go=${f[5]:-0}
      return 0
    fi
    _figxit_apply $line
  done
  return 1
}

_figxit_fallback() {
  if (( _figxit_depth )); then
    zle $1 -- "${@:2}"
    return
  fi
  _figxit_depth=1
  { zle $1 -- "${@:2}" } always { _figxit_depth=0 }
}

_figxit_widget() {
  local role=$_figxit_keys[$KEYS]
  if [[ -n $role ]] && (( ! _figxit_depth )) && _figxit_editing; then
    $role "$@"
  else
    zle $1 -- "${@:2}"
  fi
}

figxit-tab() {
  (( _figxit_visible && ! _figxit_depth )) && _figxit_accept && return
  _figxit_hold
  _figxit_fallback ${1:-expand-or-complete} "${@:2}"
}

figxit-enter() {
  if (( _figxit_visible && ! _figxit_depth )) && _figxit_accept "R${_figxit_sep}1"; then
    (( _figxit_go )) || return 0
  fi
  _figxit_fallback ${1:-accept-line} "${@:2}"
}

figxit-update() {
  local typed=$BUFFER chosen
  if (( _figxit_visible && ! _figxit_depth )) && _figxit_accept F; then
    chosen=${LBUFFER[$#LBUFFER-$#BUFFER+$#typed+1,-1]}
    BUFFER=$typed
    zle .push-line
    BUFFER=$chosen CURSOR=$#chosen
    _figxit_fallback accept-line
    return
  fi
  _figxit_fallback ${1:-undefined-key} "${@:2}"
}

_figxit_recalled() {
  _figxit_last="$CURSOR$_figxit_sep$BUFFER" _figxit_shown=0
  _figxit_send N
  return $1
}

figxit-up() {
  (( _figxit_visible && ! _figxit_depth )) && _figxit_send "K${_figxit_sep}up" && return
  _figxit_fallback ${1:-up-line-or-history} "${@:2}"
  _figxit_recalled $?
}

figxit-down() {
  (( _figxit_visible && ! _figxit_depth )) && _figxit_send "K${_figxit_sep}down" && return
  _figxit_fallback ${1:-down-line-or-history} "${@:2}"
  _figxit_recalled $?
}

figxit-close() {
  if (( _figxit_visible && ! _figxit_depth )); then
    _figxit_shown=0
    _figxit_send "K${_figxit_sep}esc" && return
  fi
  _figxit_fallback ${1:-undefined-key} "${@:2}"
}

figxit-unbound() {
  _figxit_widget undefined-key "$@"
}

figxit-esc() {
  _figxit_shown=0
  if (( _figxit_visible && ! _figxit_depth )); then
    _figxit_send "K${_figxit_sep}esc"
  fi
  (( $# )) || return 0
  _figxit_fallback "$@"
}

figxit-focus() {
  if [[ $KEYS == $'\e[O' ]]; then
    (( _figxit_shown )) && _figxit_restore=1
    _figxit_send "N${_figxit_sep}blur"
  elif (( _figxit_restore && _figxit_shown )); then
    _figxit_restore=0 _figxit_last=
  fi
  return 0
}

figxit-focus-pending() {
  local REPLY
  zle .read-command && zle $REPLY
}

figxit-esc-esc() {
  local c next= esc limit=0
  [[ -n $_figxit_asked ]] && limit=0.05
  read -s -k 1 -t $limit c && next=$c
  [[ $next == '[' || $next == O ]] && read -s -k 1 -t $limit c && next+=$c
  [[ $next == '[0' ]] && read -s -k 1 -t $limit c && next+=$c
  if [[ $next == '[?' ]]; then
    _figxit_typed+=$'\e'
    zle figxit-report
  elif [[ $next == '[0n' ]]; then
    _figxit_typed+=$'\e'
    zle figxit-report-end
  elif [[ $next == '['?* || $next == O?* ]]; then
    zle -U -- $'\e'$next
    esc=${"$(bindkey -M main '\e')"##* }
    [[ $esc == undefined-key ]] && esc=figxit-esc
    figxit-esc ${esc:#figxit-esc}
  else
    [[ -n $next ]] && zle -U -- "$next"
    _figxit_held=0
    (( $# )) || figxit-esc
    _figxit_fallback ${1:-undefined-key} "${@:2}"
  fi
}
