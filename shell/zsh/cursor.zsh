_figxit_ask() {
  if (( $funcstack[(I)_figxit_report] )); then
    _figxit_next=$1
    return
  fi
  if [[ -n $_figxit_asked ]]; then
    if (( EPOCHREALTIME - _figxit_asked_at < _figxit_wait )); then
      _figxit_next=$1
      return
    fi
    _figxit_asked= _figxit_reports=0
  fi
  _figxit_next=
  if (( _figxit_reports < 1 || PENDING )) || [[ $KEYMAP != main || -n $_figxit_typed ]]; then
    _figxit_send "C${_figxit_sep}$1"
    return
  fi
  local ask=$'\e[c\e[6n\e[5n'
  if [[ "$COLUMNS $LINES" != $_figxit_size ]]; then
    _figxit_size="$COLUMNS $LINES"
    _figxit_cell=
    ask=$'\e[c\e[14t\e[16t\e[6n\e[5n'
    [[ $TERM_PROGRAM == iTerm.app ]] && ask=$'\e[c\e[14t\e[16t\e]1337;ReportCellSize\a\e[6n\e[5n'
  fi
  _figxit_asked=$1
  _figxit_asked_at=$EPOCHREALTIME
  print -n -- $ask >/dev/tty
  (( _figxit_seen && _figxit_ends )) && [[ -n $_figxit_from ]] || return 0
  local REPLY
  if _figxit_report ask; then
    [[ -n $REPLY ]] && { LBUFFER+=$REPLY; (( $+widgets[zle-line-pre-redraw] )) && zle zle-line-pre-redraw; zle -R }
    return 0
  fi
  _figxit_ends=0
  builtin kill -INT $$
}

_figxit_report() {
  emulate -L zsh
  setopt extendedglob
  local got= c row= col= seq= done= int= tty=
  local -a match mbegin mend
  local -A size
  local -F stop=$(( EPOCHREALTIME + _figxit_wait )) at
  local -i n=0
  [[ -z $1$_figxit_asked ]] && (( ! _figxit_asked_at )) && stop=$(( EPOCHREALTIME + 0.05 ))
  [[ $1 == ask ]] && trap 'int+=.; (( $#int == 2 )) && stop=$(( EPOCHREALTIME + _figxit_wait )); builtin print -n -- "\e[5n" >/dev/tty' INT
  # Inside _figxit_recv, a read through zle runs every fd handler, and zle then runs the others,
  # like zsh-autosuggestions', a second time for the same event. Read the terminal directly
  # instead, and take new queries from the engine by hand.
  [[ $1 == ask && -n $_figxit_from && -r $TTY ]] && exec {tty}<$TTY
  while (( EPOCHREALTIME < stop )) || [[ -n $int && $#int -lt 2 ]] || { [[ $1 == ask ]] && _figxit_cut $got }; do
    [[ -n $tty ]] && _figxit_queued
    if ! read -s -k 1 -t 0.02 ${tty:+-u} $tty c; then
      (( EPOCHREALTIME < stop )) || [[ -n $int && $#int -lt 2 ]] || { [[ $1 == ask && -z $int ]] && _figxit_inside $got } || break
      continue
    fi
    got+=$c
    if [[ $got == *$'\e[0n' ]]; then
      done=1
      break
    fi
    [[ $1 != drain && $got == *$'\e['<->';'<->R ]] && break
  done
  at=$EPOCHREALTIME
  got=${got%$'\e[0n'}
  [[ -z $1 ]] && got=${got#[0-9:;<=>?]##[ -/]#[@-~]}
  got=${got//$'\e[?'[0-9\;]#c}
  [[ -n $done ]] || got=${got%%$'\e['[0-9\;\?]#}
  if [[ $got == (#b)(*)$'\e['(<->)';'(<->)R(*) ]]; then
    row=$match[2] col=$match[3] got=$match[1]$match[4]
  fi
  while [[ $got == (#b)(*)$'\e['([46])';'(<->)';'(<->)t(*) ]]; do
    size[$match[2]]="$match[3]${_figxit_sep}$match[4]"
    got=$match[1]$match[5]
  done
  if [[ $got == (#b)(*)$'\e]1337;ReportCellSize='([0-9.]##)';'([0-9.]##)(';'[0-9.]##|)($'\e\\'|$'\a')(*) ]]; then
    size[6]="$match[2]${_figxit_sep}$match[3]"
    got=$match[1]$match[6]
  fi
  (( $#size )) && _figxit_cell="${size[6]:-$_figxit_sep}${_figxit_sep}${size[4]}"
  REPLY=$got
  if [[ $1 == ask && -n $row && -z $REPLY$int ]]; then
    while (( $#int < 2 )) && { (( EPOCHREALTIME < stop )) || _figxit_cut $REPLY }; do
      [[ -n $tty ]] && _figxit_queued
      if read -s -k 1 -t 0.02 ${tty:+-u} $tty c; then
        REPLY+=$c
        [[ $REPLY == *$'\e[0n' ]] && break
      elif (( EPOCHREALTIME >= stop )) && ! _figxit_inside $REPLY; then
        break
      fi
    done
    if [[ $REPLY == *$'\e[0n' ]]; then
      done=1 REPLY=${REPLY%$'\e[0n'}
    else
      _figxit_ends=0
    fi
  fi
  [[ -n $tty ]] && exec {tty}<&-
  seq=$_figxit_asked
  [[ $1 == ask && -n $_figxit_next ]] && seq=$_figxit_next
  [[ -n $1 ]] && _figxit_next=
  _figxit_asked=
  if [[ -n $row ]]; then
    if (( at - _figxit_asked_at < _figxit_wait )); then
      [[ -n $seq ]] && _figxit_reports=1 _figxit_seen=1
    elif [[ -n $seq && -z $int ]]; then
      _figxit_seen=0
    fi
    [[ -n $seq ]] && _figxit_send "C${_figxit_sep}${seq}${_figxit_sep}${row}${_figxit_sep}${col}${_figxit_sep}${COLUMNS}${_figxit_sep}${LINES}${_figxit_sep}${_figxit_cell}"
  elif [[ -n $seq ]]; then
    if [[ -n $done && -z $REPLY$int ]]; then
      _figxit_reports=-1
    elif [[ -z $int ]]; then
      _figxit_reports=0
      [[ -n $done ]] || _figxit_seen=0
    fi
    _figxit_send "C${_figxit_sep}${seq}"
  fi
  [[ -n $row$done ]] && _figxit_asked_at=0
  if [[ $1 == ask ]]; then
    if [[ -n $row$done ]]; then
      [[ -n $done && -n $REPLY$int ]] && print -n -- $'\e[5n' >/dev/tty
      _figxit_typed+=$REPLY REPLY=
    else
      for c in ${(s::)REPLY}; do
        [[ $c == [\ -~] && $_figxit_bound != *$c* && $widgets[self-insert] == builtin ]] || break
        (( ++n ))
      done
      _figxit_typed+=${REPLY:$n} REPLY=${REPLY:0:$n}
    fi
  fi
  [[ -z $int ]]
}

_figxit_cut() {
  [[ $1 == *$'\e'(|\[[0-9\;\?]#) ]] || _figxit_inside $1
}

_figxit_inside() {
  [[ ${1##*$'\e[201~'} == *$'\e[200~'* || $1 == *$'\e[?'* && $1 != *$'\e['<->';'<->R* ]]
}

_figxit_queued() {
  local line
  while IFS= read -r -t 0 -u $_figxit_from line; do
    if [[ $line == Q$_figxit_sep* ]]; then
      _figxit_next=${line#*$_figxit_sep}
    else
      _figxit_apply $line
    fi
  done
}

_figxit_release() {
  [[ -n $_figxit_typed ]] && (( ! $funcstack[(I)_figxit_recv] )) || return 1
  zle -U -- "$_figxit_typed"
  _figxit_typed=
}

figxit-report() {
  local REPLY
  _figxit_report
  _figxit_typed+=$REPLY
  _figxit_release
  return 0
}

figxit-report-end() {
  _figxit_ends=1
  _figxit_release
  [[ -n $_figxit_next && -z $_figxit_asked ]] && _figxit_ask $_figxit_next
  return 0
}
