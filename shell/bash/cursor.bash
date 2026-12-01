_figxit_unpush() {
  [[ -n $_figxit_pushed ]] || return 0
  bind -m "$_figxit_pushed" '"\C-x\C-_p": ""'
  _figxit_pushed=
}

_figxit_read() {
  local LC_ALL=C got=$1 part= row= col= size4= size6=
  local cpr=$'^(.*)\e\\[([0-9]+);([0-9]+)R(.*)$' size=$'^(.*)\e\\[([46]);([0-9]+);([0-9]+)t(.*)$' end=
  local points=$'^(.*)\e\\]1337;ReportCellSize=([0-9.]+);([0-9.]+)(;[0-9.]+)?(\e\\\\|\a)(.*)$' da1=$'^\e\\[\\?[0-9;]*(c|$)' int=
  local stop=$(( ${EPOCHREALTIME//[!0-9]} + 500000 ))
  (( _figxit_int )) && trap 'int=1' INT
  while (( ${EPOCHREALTIME//[!0-9]} < stop )); do
    if IFS= read -rs -d n -t 0.1 part; then
      got+=${part}n
      [[ $got == *$'\e[0n' ]] && end=1 && break
    else
      (( $? > 128 )) || stop=0
      got+=$part
      [[ $got =~ $cpr || ( $got == $'\e[?'* && ! $got =~ $da1 ) ]] && break
    fi
  done
  (( _figxit_int )) && trap - INT
  got=${got%$'\e[0n'}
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
  [[ -z $1 && -z $row$end ]] && _figxit_late=1
  [[ -n $int ]] && kill -INT $$
  [[ -n $row ]]
}

_figxit_report() {
  local REPLY LC_ALL=C keys= i byte
  _figxit_unpush
  if _figxit_read $'\e[?' && [[ -n $REPLY ]]; then
    for (( i = 0; i < ${#REPLY}; i++ )); do
      printf -v byte '%d' "'${REPLY:i:1}"
      printf -v byte '%03o' $(( byte & 255 ))
      keys+="\\$byte"
    done
    bind -m "$1" "\"\\C-x\\C-_p\": \"$keys\""
    _figxit_pushed=$1 _figxit_held=1
  fi
  [[ $1 == vi-command ]] || _figxit_update
}
