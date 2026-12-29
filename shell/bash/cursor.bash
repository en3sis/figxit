_figxit_unpush() {
  [[ -n $_figxit_pushed ]] || return 0
  bind -m "$_figxit_pushed" '"\C-x\C-_p": ""'
  _figxit_pushed=
}

_figxit_read() {
  local LC_ALL=C got=$1 part= row= col= size4= size6=
  local cpr=$'^(.*)\e\\[([0-9]+);([0-9]+)R(.*)$' size=$'^(.*)\e\\[([46]);([0-9]+);([0-9]+)t(.*)$' end=
  local points=$'^(.*)\e\\]1337;ReportCellSize=([0-9.]+);([0-9.]+)(;[0-9.]+)?(\e\\\\|\a)(.*)$' da1=$'^\e\\[\\?[0-9;]*(c|$)' int=
  local stop=$(( ${EPOCHREALTIME//[!0-9]} + 500000 )) asked=${2:-1} ends=1 color=$'^(.*)\e\\]1([01];[^\a\e]*)(\a|\e\\\\)(.*)$'
  (( asked == 3 )) && ends=2
  (( _figxit_int )) && trap 'int=1' INT
  while (( ${EPOCHREALTIME//[!0-9]} < stop )); do
    if IFS= read -rs -d n -t 0.1 part; then
      got+=${part}n
      [[ $got == *$'\e[0n' ]] || continue
      (( --ends )) || { end=1 _figxit_replies=1; break; }
      got=${got%$'\e[0n'}
    else
      (( $? > 128 )) || stop=0
      got+=$part
      [[ $got =~ $cpr || ( $got == $'\e[?'* && ! $got =~ $da1 ) ]] && break
    fi
  done
  (( _figxit_int )) && trap - INT
  got=${got%$'\e[0n'}
  while [[ $got =~ $color ]]; do
    _figxit_tint "${BASH_REMATCH[2]}"
    got=${BASH_REMATCH[1]}${BASH_REMATCH[4]}
  done
  if [[ $got =~ $cpr ]]; then
    got=${BASH_REMATCH[1]}${BASH_REMATCH[4]} row=${BASH_REMATCH[2]} col=${BASH_REMATCH[3]}
  fi
  [[ $got =~ ^(.*)$'\e'\[\?[0-9\;]*c(.*)$ ]] && got=${BASH_REMATCH[1]}${BASH_REMATCH[2]}
  while [[ $got =~ $size ]]; do
    if [[ ${BASH_REMATCH[2]} == 4 ]]; then
      size4="${BASH_REMATCH[3]}${_figxit_sep}${BASH_REMATCH[4]}"
    else
      size6="${BASH_REMATCH[3]}${_figxit_sep}${BASH_REMATCH[4]}"
    fi
    got=${BASH_REMATCH[1]}${BASH_REMATCH[5]}
  done
  if [[ $got =~ $points ]]; then
    size6="${BASH_REMATCH[2]}${_figxit_sep}${BASH_REMATCH[3]}"
    got=${BASH_REMATCH[1]}${BASH_REMATCH[6]}
  fi
  [[ -n $size4$size6 ]] && _figxit_cell="${size6:-$_figxit_sep}${_figxit_sep}${size4}"
  REPLY=$got
  if (( _figxit_late )) && [[ -n $row$end ]]; then
    _figxit_late=0
  elif [[ -n $int || -z $row$end ]]; then
    _figxit_send c
  elif [[ -z $row ]]; then
    _figxit_send "c${_figxit_sep}end"
  elif (( col == 1 && ${READLINE_POINT:-0} > 0 )); then
    _figxit_send "c${_figxit_sep}again"
  else
    _figxit_send "c${_figxit_sep}${row}${_figxit_sep}${col}${_figxit_sep}${COLUMNS}${_figxit_sep}${LINES}${_figxit_sep}${_figxit_cell}"
  fi
  [[ -z $1 && -z $row$end ]] && (( asked & 1 )) && _figxit_late=1
  [[ -n $int ]] && kill -INT $$
  [[ -n $row ]]
}

_figxit_report() {
  local REPLY LC_ALL=C
  _figxit_unpush
  if _figxit_read $'\e[?' && [[ -n $REPLY ]]; then
    _figxit_push "$1" "$REPLY"
  fi
  [[ $1 == vi-command ]] || _figxit_update
}

_figxit_push() {
  local LC_ALL=C keys= i byte
  for (( i = 0; i < ${#2}; i++ )); do
    printf -v byte '%d' "'${2:i:1}"
    printf -v byte '%03o' $(( byte & 255 ))
    keys+="\\$byte"
  done
  bind -m "$1" "\"\\C-x\\C-_p\": \"$keys${3-}\""
  _figxit_pushed=$1 _figxit_held=1
}

_figxit_replay() {
  _figxit_push "$1" "$_figxit_early" '\C-x\C-_l\C-x\C-_p'
  _figxit_early= _figxit_pushing=1
}

_figxit_release() {
  [[ -n $1 && -n $_figxit_early ]] && (( ! _figxit_pushing )) || return 1
  _figxit_early+=$READLINE_LINE${2-} READLINE_LINE= READLINE_POINT=0
  _figxit_replay "$1"
}

_figxit_shade() {
  [[ -z $_figxit_shaded ]] || return 0
  _figxit_shaded=1
  [[ -t 0 && ${TERM-} != @(dumb|linux|vt[0-9]*|ansi|cons[0-9]*|) ]] || return 0
  _figxit_shaded_at=${EPOCHREALTIME//[!0-9]}
  if [[ $(bind -v) =~ 'keyseq-timeout '([0-9]+) ]] && (( BASH_REMATCH[1] > 0 && BASH_REMATCH[1] < 500 )); then
    _figxit_patience=${BASH_REMATCH[1]}
    bind 'set keyseq-timeout 500'
  fi
  _figxit_send q
}

_figxit_shading() {
  (( _figxit_shaded_at )) || return 1
  (( ${EPOCHREALTIME//[!0-9]} - _figxit_shaded_at < 2000000 )) && return 0
  _figxit_answered
  return 1
}

_figxit_answered() {
  _figxit_shaded_at=0
  [[ -z $_figxit_patience ]] || bind "set keyseq-timeout $_figxit_patience"
  _figxit_patience=
  (( _figxit_colored )) && _figxit_hello
  _figxit_colored=0
  return 0
}

_figxit_tint() {
  case $1 in
    '1;'*) _figxit_bg=${1#1;} ;;
    '0;'*) _figxit_fg=${1#0;} ;;
    *) return 0 ;;
  esac
  _figxit_colored=1
}

_figxit_color() {
  local LC_ALL=C got= c end=$'\e\\' stop=$(( ${EPOCHREALTIME//[!0-9]} + 2000000 ))
  while [[ $got != *@($'\a'|"$end") ]] && (( ${EPOCHREALTIME//[!0-9]} < stop )); do
    IFS= read -rsn1 -d '' -t 0.1 c && got+=$c
  done
  got=${got%$'\a'}
  _figxit_tint "${got%"$end"}"
}

_figxit_released() {
  _figxit_unpush
  _figxit_pushing=0
  if [[ -n $1 && -n $_figxit_early ]]; then
    _figxit_replay "$1"
  else
    _figxit_hook
  fi
}

_figxit_report_end() {
  _figxit_unpush
  _figxit_replies=1
  _figxit_answered
  _figxit_send k
  _figxit_release "$1" || (( ! _figxit_owed )) || _figxit_update
  return 0
}
