_figxit_accept() {
  local line count text
  _figxit_unpush
  _figxit_drain
  (( _figxit_visible )) || return 1
  [[ "$READLINE_POINT$_figxit_sep$READLINE_LINE" == "$_figxit_last" ]] || return 1
  _figxit_id=$(( _figxit_id + 1 ))
  _figxit_send "$1$_figxit_sep$_figxit_id" || return 1
  while IFS= read -r -t 0.3 -u "$_figxit_in" line; do
    if [[ $line == A"$_figxit_sep$_figxit_id$_figxit_sep"* ]]; then
      line=${line#A"$_figxit_sep$_figxit_id$_figxit_sep"}
      count=${line%%"$_figxit_sep"*}
      text=${line#*"$_figxit_sep"}
      (( count < 0 )) && return 1
      _figxit_go=0
      if [[ $text == *"$_figxit_sep"* ]]; then
        _figxit_go=${text##*"$_figxit_sep"}
        text=${text%"$_figxit_sep"*}
      fi
      READLINE_LINE="${READLINE_LINE:0:READLINE_POINT-count}${text}${READLINE_LINE:READLINE_POINT}"
      READLINE_POINT=$(( READLINE_POINT - count + ${#text} ))
      return 0
    fi
    _figxit_apply "$line"
  done
  return 1
}

_figxit_to() {
  [[ ${_figxit_route[$1]} == "$2" ]] && return 0
  _figxit_route[$1]=$2
  if [[ $2 == pass ]]; then
    eval "${_figxit_pass[$1]}"
  elif [[ $2 == replay ]]; then
    bind -m "${_figxit_keymap[$1]}" "\"\\C-x\\C-_2$1\": \"\\C-x\\C-_p\""
  elif [[ $2 == run ]]; then
    bind -m "${_figxit_keymap[$1]}" "\"\\C-x\\C-_2$1\": accept-line"
  else
    bind -m "${_figxit_keymap[$1]}" "\"\\C-x\\C-_2$1\": \"\""
  fi
}

_figxit_tab() {
  if _figxit_accept A; then
    _figxit_to "$1" eat
    _figxit_hook
  else
    _figxit_to "$1" pass
    _figxit_visible=0
    _figxit_send N
    _figxit_watch 0
    _figxit_unwrap "${_figxit_keymap[$1]}-complete"
  fi
}

_figxit_enter() {
  if _figxit_release "${_figxit_keymap[$1]}" $'\r'; then
    _figxit_to "$1" replay
    return
  fi
  if _figxit_accept "R${_figxit_sep}1" && (( ! _figxit_go )); then
    _figxit_to "$1" eat
    _figxit_hook
    return
  fi
  _figxit_to "$1" pass
  _figxit_done
}

_figxit_offer() {
  local typed=$READLINE_LINE size
  if ! _figxit_accept F; then
    _figxit_to "$1" pass
    return
  fi
  size=$(( ${#READLINE_LINE} - ${#typed} ))
  READLINE_LINE=${READLINE_LINE:READLINE_POINT-size:size}
  READLINE_POINT=$size
  [[ -z $typed ]] || history -s -- "$typed"
  _figxit_to "$1" run
  _figxit_done
}

_figxit_done() {
  local REPLY line=
  _figxit_watch 0
  _figxit_visible=0
  _figxit_last=
  [[ -n $READLINE_LINE && ${#READLINE_LINE} -lt 1000 ]] && _figxit_send "G${_figxit_sep}bash${_figxit_sep}${PWD}${_figxit_sep}${READLINE_LINE//$'\n'/$'\x1e'}" && _figxit_ran=1
  _figxit_send X || return 0
  _figxit_ended=1
  while IFS= read -r -t 0.05 -u "$_figxit_in" line; do
    [[ $line == Z"$_figxit_sep"* ]] && break
    _figxit_apply "$line"
  done
  if [[ $line == "Z$_figxit_sep"[1-3] ]]; then
    _figxit_read '' "${line#*"$_figxit_sep"}"
    (( ${line#*"$_figxit_sep"} & 2 )) && _figxit_answered && _figxit_send k
    [[ -z $REPLY ]] || _figxit_retype "$REPLY" || _figxit_early+=$REPLY
  fi
  _figxit_visible=0
}

_figxit_retype() {
  local LC_ALL=C i byte line keys=
  for (( i = 0; i < ${#1}; i++ )); do
    printf -v byte '%d' "'${1:i:1}"
    printf -v byte '%02x' $(( byte & 255 ))
    keys+=$byte
  done
  _figxit_send "t${_figxit_sep}$(( ${EPOCHREALTIME//[!0-9]} / 1000 + 50 ))${_figxit_sep}${keys}" || return 0
  while IFS= read -r -t 0.1 -u "$_figxit_in" line; do
    [[ $line == t* ]] && break
    _figxit_apply "$line"
  done
  [[ $line == t"$_figxit_sep"1 ]]
}

_figxit_move() {
  _figxit_unpush
  _figxit_drain
  if (( _figxit_visible )) && [[ "$READLINE_POINT$_figxit_sep$READLINE_LINE" == "$_figxit_last" ]] && _figxit_send "K${_figxit_sep}$2"; then
    [[ $2 == esc ]] && _figxit_shown=0
    _figxit_to "$1" eat
  else
    _figxit_to "$1" pass
    _figxit_visible=0 _figxit_recall=1
  fi
}

_figxit_esc() {
  local state="$READLINE_POINT$_figxit_sep$READLINE_LINE"
  _figxit_held=1
  _figxit_unpush
  _figxit_drain
  _figxit_shown=0
  if (( _figxit_visible )); then
    _figxit_send "K${_figxit_sep}esc"
  elif [[ -n ${1-} && $state != "$_figxit_meta" ]]; then
    bind -m emacs '"\C-x\C-_p": "\e"'
    _figxit_pushed=emacs _figxit_meta=$state
    _figxit_shading && _figxit_send w
    return 0
  fi
  _figxit_meta=
}

_figxit_modal() {
  _figxit_unpush
  _figxit_drain
  _figxit_visible=0 _figxit_shown=0 _figxit_last= _figxit_owed=0
  _figxit_send N
}

_figxit_digit() {
  _figxit_count=$2
  bind -m "$1" "\"\\C-x\\C-_y\": \"\\C-x\\C-_u$2\""
}

_figxit_blur() {
  _figxit_unpush
  _figxit_drain
  (( _figxit_shown )) && _figxit_restore=1
  _figxit_send "N${_figxit_sep}blur"
}

_figxit_focus() {
  (( _figxit_restore && _figxit_shown )) || return 0
  _figxit_restore=0 _figxit_last=
  _figxit_hook
}
