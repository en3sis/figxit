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
  if (( _figxit_reports < 1 || PENDING || _figxit_isearch )) || [[ $KEYMAP != main || -n $_figxit_typed || -n ${_figxit_from:+$KEYS} ]]; then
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
  if (( ! _figxit_seen || ! _figxit_ends )) || [[ -z $_figxit_from ]]; then
    _figxit_asked=$1 _figxit_asked_at=$EPOCHREALTIME
    print -n -- $ask >/dev/tty
    return 0
  fi
  local REPLY
  if _figxit_report ask $1 $ask; then
    [[ -n $REPLY ]] && { LBUFFER+=$REPLY; (( $+widgets[zle-line-pre-redraw] )) && zle zle-line-pre-redraw; zle -R }
    return 0
  fi
  _figxit_ends=0
  (( PENDING )) || _figxit_retype $'\e[0n'
  builtin kill -INT $$
}

_figxit_report() {
  emulate -L zsh
  setopt extendedglob
  local got= tail= c row= col= seq= done= cpr= paste= part= int= tty= out=
  local -a match mbegin mend
  local -A size
  local -F stop=$(( EPOCHREALTIME + _figxit_wait )) hold=$(( EPOCHREALTIME + 4 * _figxit_wait )) at
  local -i n=0
  [[ -z $1$_figxit_asked ]] && (( ! _figxit_asked_at )) && stop=$(( EPOCHREALTIME + 0.05 ))
  if [[ $1 == ask ]]; then
    trap 'int+=.; (( $#int == 2 )) && stop=$(( EPOCHREALTIME + _figxit_wait )); [[ -n $out ]] && builtin print -n -- "\e[5n" >/dev/tty' INT
    print -n -- $3 >/dev/tty
    out=1 _figxit_asked=$2 _figxit_asked_at=$EPOCHREALTIME
  fi
  # Inside _figxit_recv, a read through zle runs every fd handler, and zle then runs the others,
  # like zsh-autosuggestions', a second time for the same event. Read the terminal directly
  # instead, and take new queries from the engine by hand.
  [[ $1 == ask && -n $_figxit_from && -r $TTY ]] && exec {tty}<$TTY
  while (( EPOCHREALTIME < stop )) || [[ -n $int && $#int -lt 2 ]] || { [[ $1 == ask ]] && { _figxit_cut || _figxit_holding } }; do
    [[ -n $tty ]] && _figxit_queued
    if ! _figxit_take; then
      (( EPOCHREALTIME < stop )) || [[ -n $int && $#int -lt 2 ]] || { [[ $1 == ask && -z $int ]] && { _figxit_inside || _figxit_holding } } || break
      continue
    fi
    [[ -n $done || $1 != drain && -n $cpr ]] && break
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
    got= tail= paste= part=
    while (( $#int < 2 )) && { (( EPOCHREALTIME < stop )) || _figxit_cut }; do
      [[ -n $tty ]] && _figxit_queued
      if _figxit_take; then
        [[ -n $done ]] && break
      elif (( EPOCHREALTIME >= stop )) && ! _figxit_inside; then
        break
      fi
    done
    REPLY=${got%$'\e[0n'}
    [[ -n $done ]] || _figxit_ends=0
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
    for c in ${(s::)REPLY}; do
      _figxit_plain $c || break
      (( ++n ))
    done
    _figxit_typed+=${REPLY:$n} REPLY=${REPLY:0:$n}
    [[ -n $done && -n $_figxit_typed$int ]] && print -n -- $'\e[5n' >/dev/tty
  fi
  [[ $1 == drain && -n $done && -n $REPLY ]] && _figxit_retype $REPLY
  [[ -z $int ]]
}

_figxit_take() {
  read -s -k 1 -t 0.02 ${tty:+-u} $tty c || return 1
  got+=$c tail=${tail[-15,-1]}$c
  case $tail in
    (*$'\e[0n') done=1 ;;
    (*$'\e['<->';'<->R) cpr=1 part= ;;
    (*$'\e[200~') paste=1 ;;
    (*$'\e[201~') paste= ;;
    (*$'\e[?') part=1 ;;
  esac
}

_figxit_cut() {
  [[ $tail == *$'\e'(|\[[0-9\;\?]#) ]] || _figxit_inside
}

_figxit_inside() {
  [[ -n $paste$part ]]
}

_figxit_plain() {
  [[ $1 == [\ -~] && $_figxit_bound != *$1* && $widgets[self-insert] == builtin && $ZLE_STATE != *overwrite* ]]
}

# Keys from the first one that cannot go into the line wait for the end marker. Later keys
# wait behind them for a while, or they would run first.
_figxit_holding() {
  [[ -z $int ]] && (( EPOCHREALTIME < hold )) || return 1
  local c
  for c in ${(s::)got}; do
    _figxit_plain $c || return 0
  done
  return 1
}

_figxit_retype() {
  print -rn -- "$1" | figxit retype &>/dev/null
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
