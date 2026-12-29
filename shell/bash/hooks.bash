_figxit_hook() {
  _figxit_unpush
  _figxit_release "${1-}" && return
  read -t 0 || _figxit_held=0
  _figxit_update "${1-}"
}

_figxit_update() {
  _figxit_meta= _figxit_owed=0
  _figxit_rewrap
  if (( _figxit_recall )); then
    _figxit_recall=0 _figxit_shown=0
    _figxit_last="$READLINE_POINT$_figxit_sep$READLINE_LINE"
    _figxit_send N
    return 0
  fi
  if [[ -n ${1-} && -n ${_figxit_insert[$1]} && -z ${READLINE_LINE:READLINE_POINT} ]] && (( ! _figxit_held && ! _figxit_pushing )) && read -t 0; then
    [[ "$READLINE_POINT$_figxit_sep$READLINE_LINE" == "$_figxit_last" ]] || _figxit_last=
    _figxit_burst "$1"
    READLINE_POINT=${#READLINE_LINE}
    [[ -z $_figxit_pushed ]] || { _figxit_owed=1; return 0; }
  fi
  [[ -n $_figxit_out ]] || return 0
  local state="$READLINE_POINT$_figxit_sep$READLINE_LINE"
  if read -t 0; then
    [[ $state == "$_figxit_last" ]] || _figxit_last= _figxit_owed=1
    return 0
  fi
  [[ $state == "$_figxit_last" ]] && return 0
  _figxit_last=$state _figxit_restore=0 _figxit_ended=
  _figxit_watch 1
  _figxit_send "E${_figxit_sep}${READLINE_POINT}${_figxit_sep}${PWD}${_figxit_sep}${READLINE_LINE//$'\n'/$'\x1e'}${_figxit_sep}${COLUMNS} ${LINES}"
}

_figxit_burst() {
  local LC_ALL=C byte keys text=
  while read -t 0 && IFS= read -rsn1 -d '' byte; do
    if [[ $byte == [\ -~] && ${_figxit_insert[$1]} == *"$byte"* ]]; then
      text+=$byte
      continue
    fi
    printf -v byte '%d' "'$byte"
    printf -v keys '\\%03o' $(( byte & 255 ))
    if [[ $keys == '\033' ]]; then
      _figxit_held=1
      if ! read -t 0; then
        _figxit_drain
        _figxit_shading && _figxit_send w
        (( ! _figxit_visible )) && { [[ $1 == emacs ]] || _figxit_shading; } || keys+='\C-x\C-_n'
      fi
    fi
    bind -m "$1" "\"\\C-x\\C-_p\": \"$keys\""
    _figxit_pushed=$1
    break
  done
  READLINE_LINE+=$text
}

_figxit_watch() {
  [[ ${TERM-} == dumb || -n ${STY-} ]] && return 0
  (( $1 == _figxit_watching )) && return 0
  if (( $1 )); then
    [[ ${PS0-} == *$'\e[?1004l' && -S $_figxit_sock ]] || return 0
    _figxit_watching=1
    { printf '\e[?1004h' >/dev/tty; } 2>/dev/null
  else
    _figxit_watching=0
    { printf '\e[?1004l' >/dev/tty; } 2>/dev/null
  fi
}

_figxit_unwatch() {
  local status=$?
  _figxit_code=$status
  _figxit_watch 0
  return "$status"
}

_figxit_reload() {
  local script aliased=
  for script in "$_figxit_scripts"/*.bash; do
    [[ $script -nt $_figxit_stamp ]] && break
  done
  [[ $script -nt $_figxit_stamp ]] || return 1
  echo >"$_figxit_stamp"
  shopt -q expand_aliases && aliased=1
  shopt -u expand_aliases
  for script in connect cursor keys bind hooks; do
    source "$_figxit_scripts/$script.bash"
  done
  [[ -n $aliased ]] && shopt -s expand_aliases
  return 0
}

_figxit_prompt() {
  [[ -z ${1-} && -n $_figxit_stamp ]] && _figxit_reload && { _figxit_prompt reloaded; return; }
  _figxit_watch 0
  _figxit_last=
  _figxit_visible=0 _figxit_left=0 _figxit_shown=0 _figxit_meta= _figxit_owed=0
  [[ -n $_figxit_bound ]] || _figxit_keytimeout
  local mode=emacs
  shopt -q -o vi && mode=vi
  if [[ " $_figxit_bound " != *" $mode "* ]]; then
    _figxit_bound+=" $mode"
    [[ -n $(trap -p PIPE) ]] && _figxit_trap=0
    [[ -z $(trap -p INT) && $BASH_VERSION != 5.0.* ]] && _figxit_int=1
    if [[ $mode == vi ]]; then
      _figxit_bind vi-insert
      _figxit_bind_command
    else
      _figxit_bind emacs
    fi
  fi
  _figxit_rewrap
  local ps0="\$([[ -n \$_figxit_ended ]] || _figxit_send X >/dev/null)"
  if shopt -q promptvars; then
    [[ ${PS0-} == *"$ps0"* ]] || PS0+=$ps0
  elif [[ ${PS0-} == *"$ps0"* ]]; then
    PS0=${PS0//"$ps0"}
  fi
  (( ${_figxit_code:-0} == 130 )) && _figxit_pushing=0
  _figxit_open || return 0
  [[ ${TERM-} == dumb || -n ${STY-} || ${PS0-} == *$'\e[?1004l' ]] || PS0+=$'\e[?1004l'
  _figxit_drain
  [[ -n $_figxit_notice ]] && printf '%s\n' "$_figxit_notice" >/dev/tty && _figxit_notice=
  _figxit_aliases
  _figxit_commands
  _figxit_env
  [[ -n ${_figxit_ran-} ]] && _figxit_send "D${_figxit_sep}${_figxit_code-}"
  _figxit_ran=
  _figxit_send L
  _figxit_shading || _figxit_shade
  [[ -z $_figxit_early ]] || (( ! _figxit_replies )) || _figxit_send "q${_figxit_sep}1"
  return 0
}
