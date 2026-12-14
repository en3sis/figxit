_figxit_close() {
  [[ -n $_figxit_fd ]] || return
  zle -F $_figxit_fd 2>/dev/null
  exec {_figxit_fd}>&-
  _figxit_fd=
  _figxit_visible=0
  _figxit_lone 0
}

_figxit_send() {
  [[ -n $_figxit_fd ]] || return 1
  [[ -e /dev/fd/$_figxit_fd ]] || { _figxit_close; return 1 }
  local -a ready
  zselect -t 0 -a ready -w $_figxit_fd || { _figxit_stalled=1 _figxit_visible=0; _figxit_lone 0; return 1 }
  print -r -u $_figxit_fd -- $1 2>/dev/null || { _figxit_close; return 1 }
}

_figxit_launch() {
  if [[ $OSTYPE == darwin* ]]; then
    open -g $1 &>/dev/null &!
  else
    $1/Contents/MacOS/figxit-engine start &>/dev/null &!
  fi
}

_figxit_start() {
  (( EPOCHSECONDS < _figxit_relaunch )) && return 0
  local found=${_figxit_sock:h}/stopped
  while [[ ! -e $found ]]; do found=${found:h}; done
  [[ $found == "${_figxit_sock:h}/stopped" || ! -x $found ]] && return 0
  _figxit_relaunch=$(( EPOCHSECONDS + _figxit_delay ))
  (( _figxit_delay = _figxit_delay < 150 ? _figxit_delay * 2 : 300 ))
  if [[ -n $FIGXIT_APP ]]; then
    _figxit_launch $FIGXIT_APP
    return 0
  fi
  [[ -n $FIGXIT_AUTOSTART ]] || return 0
  if [[ -n $FIGXIT_ENGINE ]]; then
    ${=FIGXIT_ENGINE} &>/dev/null &!
  elif [[ -d $FIGXIT_HOME/dist/Figxit.app ]]; then
    _figxit_launch $FIGXIT_HOME/dist/Figxit.app
  fi
}

_figxit_aliases() {
  [[ -n $_figxit_fd ]] || return 0
  local -a items
  local k v file=${_figxit_sock:h}/aliases/$$
  for k v in "${(@kv)aliases}"; do
    [[ $k$v == *$'\n'* ]] || items+=("$k=$v")
  done
  local list=${(pj:\n:)items}
  [[ $list == "$_figxit_alias_state" || ! -d ${file:h} ]] && return 0
  { print -r -- "$list" >| $file } 2>/dev/null || return 0
  _figxit_send U && _figxit_alias_state=$list
}

_figxit_commands() {
  [[ -n $_figxit_fd ]] || return 0
  local file=${_figxit_sock:h}/aliases/$$.commands
  local -a names=(${(o)${(k)functions:#(_*|*$'\n'*)}} ${(ok)builtins})
  local list=$PATH$'\n'${(pj:\n:)names}
  [[ $list == "$_figxit_command_state" || ! -d ${file:h} ]] && return 0
  { print -r -- "$list" >| $file } 2>/dev/null || return 0
  _figxit_send U && _figxit_command_state=$list
}

_figxit_connect() {
  [[ -n $_figxit_fd ]] && return 0
  (( EPOCHSECONDS < _figxit_retry )) && return 1
  if ! zsocket $_figxit_sock 2>/dev/null; then
    _figxit_retry=$(( EPOCHSECONDS + 3 ))
    _figxit_start
    return 1
  fi
  _figxit_fd=$REPLY _figxit_relaunch=0 _figxit_delay=3
  zle -F $_figxit_fd _figxit_recv
  local term=${TERM_PROGRAM:-${KITTY_WINDOW_ID:+kitty}}
  term=${term:-${ALACRITTY_WINDOW_ID:+alacritty}}
  _figxit_send "H${_figxit_sep}$$${_figxit_sep}${TMUX%%,*}${_figxit_sep}${TMUX_PANE}${_figxit_sep}${PATH}${_figxit_sep}${term}${_figxit_sep}${HERDR_PANE_ID}${_figxit_sep}${HERDR_SOCKET_PATH}${_figxit_sep}${HERDR_BIN_PATH}"
}

_figxit_apply() {
  local -a f
  f=("${(@ps:$_figxit_sep:)1}")
  [[ $f[1] == S ]] && _figxit_visible=$f[2] && _figxit_lone $_figxit_visible
  [[ $1 == S${_figxit_sep}1 ]] && _figxit_shown=1
}

_figxit_drop() {
  local fd=$1
  if [[ $fd == $_figxit_fd ]]; then
    _figxit_close
    return
  fi
  zle -F $fd 2>/dev/null
  exec {fd}>&-
}

_figxit_recv() {
  local line _figxit_from=$1
  local -a last=(-f nolast)
  [[ $ZSH_VERSION == 5.[0-8] || $ZSH_VERSION == 5.[0-8].* ]] && last=()
  if [[ -n $2 ]] || ! IFS= read -r -u $1 line; then
    _figxit_drop $1
    return
  fi
  (( _figxit_stalled )) && zle _figxit_redraw "${last[@]}"
  if [[ $line == Q$_figxit_sep* ]]; then
    zle _figxit_ask "${last[@]}" -- ${line#*$_figxit_sep}
  else
    _figxit_apply $line
  fi
}
