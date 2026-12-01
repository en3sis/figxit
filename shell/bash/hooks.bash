_figxit_hook() {
  _figxit_unpush
  read -t 0 || _figxit_held=0
  if (( _figxit_recall )); then
    _figxit_recall=0
    _figxit_last="$READLINE_POINT$_figxit_sep$READLINE_LINE"
    _figxit_send N
    return 0
  fi
  if [[ -n ${1-} && -n ${_figxit_insert[$1]} && -z ${READLINE_LINE:READLINE_POINT} ]] && (( ! _figxit_held )) && read -t 0; then
    _figxit_burst "$1"
    READLINE_POINT=${#READLINE_LINE}
    [[ -z $_figxit_pushed ]] || return 0
  fi
  [[ -n $_figxit_out ]] || return 0
  read -t 0 && return 0
  local state="$READLINE_POINT$_figxit_sep$READLINE_LINE"
  [[ $state == "$_figxit_last" ]] && return 0
  _figxit_last=$state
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
      read -t 0 || keys+='\C-x\C-_n'
    fi
    bind -m "$1" "\"\\C-x\\C-_p\": \"$keys\""
    _figxit_pushed=$1
    break
  done
  READLINE_LINE+=$text
}

_figxit_prompt() {
  _figxit_last=
  _figxit_visible=0
  [[ -n $_figxit_bound ]] || _figxit_keytimeout
  local mode=emacs
  shopt -q -o vi && mode=vi
  if [[ " $_figxit_bound " != *" $mode "* ]]; then
    _figxit_bound+=" $mode"
    [[ -n $(trap -p PIPE) ]] && _figxit_trap=0
    if [[ $mode == vi ]]; then
      _figxit_bind vi-insert
      _figxit_bind_command
    else
      _figxit_bind emacs
    fi
  fi
  _figxit_open || return 0
  _figxit_drain
  _figxit_aliases
  _figxit_send L
  return 0
}
