_figxit_aliases() {
  [[ -n $_figxit_out ]] || return 0
  local name value list= file=${_figxit_sock%/*}/aliases/$$
  for name in "${!BASH_ALIASES[@]}"; do
    value=${BASH_ALIASES[$name]}
    [[ $name$value == *$'\n'* ]] || list+=${list:+$'\n'}$name=$value
  done
  [[ $list == "$_figxit_alias_state" && -e $file || ! -d ${file%/*} ]] && return 0
  { printf '%s\n' "$list" >|"$file"; } 2>/dev/null || return 0
  _figxit_send U && _figxit_alias_state=$list
}

_figxit_commands() {
  [[ -n $_figxit_out ]] || return 0
  local file=${_figxit_sock%/*}/aliases/$$.commands list
  list=$PATH$'\n'$(compgen -A function -A builtin -X '_*')
  [[ $list == "$_figxit_command_state" && -e $file || ! -d ${file%/*} ]] && return 0
  { printf '%s\n' "$list" >|"$file"; } 2>/dev/null || return 0
  _figxit_send U && _figxit_command_state=$list
}

_figxit_env_glob=
for _figxit_letter in {A..Z} {a..z} _; do _figxit_env_glob+="\${!$_figxit_letter@} "; done
unset _figxit_letter

_figxit_env() {
  [[ -n $_figxit_out ]] || return 0
  local name names list=
  eval "names=($_figxit_env_glob)"
  for name in "${names[@]}"; do
    [[ ${!name@a} == *x* && $name != @(PWD|OLDPWD|_|SHLVL) && ${!name-} != *[$'\n'$_figxit_sep]* ]] || continue
    list+=$_figxit_sep$name=${!name-}
  done
  [[ $list == "$_figxit_env_state" ]] && return 0
  _figxit_send "V$list" && _figxit_env_state=$list
}

_figxit_close() {
  [[ -n $_figxit_out ]] || return 0
  exec {_figxit_out}>&- {_figxit_in}<&-
  _figxit_out= _figxit_in= _figxit_pid=
  _figxit_visible=0
}

_figxit_send() {
  [[ -n $_figxit_out ]] || return 1
  if ! builtin kill -0 "$_figxit_pid" 2>/dev/null; then
    _figxit_close
    return 1
  fi
  if (( _figxit_left )) && [[ $1 == N* ]]; then
    { printf '\e7\e[1B\r\e[J\e8' >/dev/tty; } 2>/dev/null
    _figxit_left=0
  fi
  (( _figxit_trap )) && trap '' PIPE
  printf '%s\n' "$1" >&"$_figxit_out" 2>/dev/null || _figxit_close
  (( _figxit_trap )) && trap - PIPE
  [[ -n $_figxit_out ]]
}

_figxit_command() {
  if [[ -n $FIGXIT_BRIDGE ]]; then
    read -r -a _figxit_run <<<"$FIGXIT_BRIDGE"
  elif [[ -n $FIGXIT_ROOT ]]; then
    _figxit_run=("$FIGXIT_ROOT/bin/figxit-engine" bridge)
  elif [[ -f $FIGXIT_HOME/engine/src/main.ts ]] && type -P bun >/dev/null; then
    _figxit_run=(bun run "$FIGXIT_HOME/engine/src/main.ts" bridge)
  elif [[ -x $FIGXIT_HOME/dist/figxit/bin/figxit-engine ]]; then
    _figxit_run=("$FIGXIT_HOME/dist/figxit/bin/figxit-engine" bridge)
  fi
}

_figxit_open() {
  if [[ -n $_figxit_out ]]; then
    builtin kill -0 "$_figxit_pid" 2>/dev/null && return 0
    _figxit_close
  fi
  (( EPOCHSECONDS < _figxit_retry )) && return 1
  _figxit_retry=$(( EPOCHSECONDS + 3 ))
  (( ${#_figxit_run[@]} )) || _figxit_command
  (( ${#_figxit_run[@]} )) || return 1
  [[ -z ${_figxit_co_PID-} ]] || return 1
  local typed=
  _figxit_shade
  coproc _figxit_co { FIGXIT_HOME=$FIGXIT_HOME exec "${_figxit_run[@]}"; } 2>/dev/null
  [[ -n ${_figxit_co[1]-} ]] || return 1
  _figxit_pid=$_figxit_co_PID _figxit_env_state=
  exec {_figxit_out}>&"${_figxit_co[1]}" {_figxit_in}<&"${_figxit_co[0]}"
  disown "$_figxit_pid" 2>/dev/null
  local term=${TERM_PROGRAM:-${KITTY_WINDOW_ID:+kitty}}
  term=${term:-${ALACRITTY_WINDOW_ID:+alacritty}}
  _figxit_send "H${_figxit_sep}$$${_figxit_sep}${TMUX%%,*}${_figxit_sep}${TMUX_PANE}${_figxit_sep}${PATH}${_figxit_sep}${term}${_figxit_sep}${HERDR_PANE_ID}${_figxit_sep}${HERDR_SOCKET_PATH}${_figxit_sep}${HERDR_BIN_PATH}${_figxit_sep}1${_figxit_sep}1${_figxit_sep}${FIGXIT_UI-}${_figxit_sep}${SSH_CONNECTION:-${SSH_TTY-}}${_figxit_sep}${WAYLAND_DISPLAY:-${DISPLAY-}}${_figxit_sep}${TERM-}${_figxit_sep}${COLORTERM-}${_figxit_sep}${COLORFGBG-}${_figxit_sep}${_figxit_bg}${_figxit_sep}${LS_COLORS-}" || return
  [[ -n $typed ]] && _figxit_retype "$typed"
  return 0
}

_figxit_shade() {
  [[ -n $_figxit_shaded ]] && return 0
  _figxit_shaded=1
  [[ -t 0 ]] || return 0
  case ${TERM-} in
    dumb | linux | vt[0-9]* | ansi | cons[0-9]* | '') return 0 ;;
  esac
  local LC_ALL=C got= c fg=
  local stop=$(( ${EPOCHREALTIME//[!0-9]} + 500000 ))
  local reply=$'^(.*)\e\\]11;([^\a\e]*)(\a|\e\\\\)(.*)$'
  local front=$'^(.*)\e\\]10;([^\a\e]*)(\a|\e\\\\)(.*)$'
  { printf '\e]11;?\a\e]10;?\a\e[5n' >/dev/tty; } 2>/dev/null || return 0
  while (( ${EPOCHREALTIME//[!0-9]} < stop )); do
    IFS= read -rsN1 -t 0.02 c || continue
    got+=$c
    [[ $got == *$'\e[0n' ]] && break
  done
  if [[ $got =~ $reply ]]; then
    _figxit_bg=${BASH_REMATCH[2]} got=${BASH_REMATCH[1]}${BASH_REMATCH[4]}
  fi
  if [[ $got =~ $front ]]; then
    fg=${BASH_REMATCH[2]} got=${BASH_REMATCH[1]}${BASH_REMATCH[4]}
  fi
  [[ -n $_figxit_bg && -n $fg ]] && _figxit_bg+=" $fg"
  typed=${got%$'\e[0n'}
}

_figxit_apply() {
  [[ $1 == M"$_figxit_sep"* ]] && _figxit_notice=${1#*"$_figxit_sep"} && return
  if [[ $1 == S"$_figxit_sep"* ]]; then
    _figxit_visible=${1#*"$_figxit_sep"}
    _figxit_visible=${_figxit_visible%%"$_figxit_sep"*} _figxit_left=0
    [[ $1 == S"$_figxit_sep"0"$_figxit_sep"1 ]] && _figxit_left=1
  fi
  [[ $1 == S"$_figxit_sep"1 ]] && _figxit_shown=1
}

_figxit_drain() {
  local line
  [[ -n $_figxit_in ]] || return 0
  while read -r -t 0 -u "$_figxit_in"; do
    if ! IFS= read -r -t 0.05 -u "$_figxit_in" line; then
      _figxit_close
      return 0
    fi
    _figxit_apply "$line"
  done
}
