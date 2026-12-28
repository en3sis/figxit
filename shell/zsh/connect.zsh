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
  $1/bin/figxit-engine start &>/dev/null &!
}

_figxit_start() {
  (( EPOCHSECONDS < _figxit_relaunch )) && return 0
  local found=${_figxit_sock:h}/stopped
  while [[ ! -e $found ]]; do found=${found:h}; done
  [[ $found == "${_figxit_sock:h}/stopped" || ! -x $found ]] && return 0
  _figxit_relaunch=$(( EPOCHSECONDS + _figxit_delay ))
  (( _figxit_delay = _figxit_delay < 150 ? _figxit_delay * 2 : 300 ))
  if [[ -n $FIGXIT_ROOT ]]; then
    _figxit_launch $FIGXIT_ROOT
    return 0
  fi
  [[ -n $FIGXIT_AUTOSTART ]] || return 0
  if [[ -n $FIGXIT_ENGINE ]]; then
    ${=FIGXIT_ENGINE} &>/dev/null &!
  elif [[ -d $FIGXIT_HOME/dist/figxit ]]; then
    _figxit_launch $FIGXIT_HOME/dist/figxit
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
  [[ $list == "$_figxit_alias_state" && -e $file || ! -d ${file:h} ]] && return 0
  { print -r -- "$list" >| $file } 2>/dev/null || return 0
  _figxit_send U && _figxit_alias_state=$list
}

_figxit_commands() {
  [[ -n $_figxit_fd ]] || return 0
  local file=${_figxit_sock:h}/aliases/$$.commands
  local -a names=(${(o)${(k)functions:#(_*|*$'\n'*)}} ${(ok)builtins})
  local list=$PATH$'\n'${(pj:\n:)names}
  [[ $list == "$_figxit_command_state" && -e $file || ! -d ${file:h} ]] && return 0
  { print -r -- "$list" >| $file } 2>/dev/null || return 0
  _figxit_send U && _figxit_command_state=$list
}

_figxit_env() {
  [[ -n $_figxit_fd ]] || return 0
  local name list=
  for name in ${(ko)parameters[(R)*export*]}; do
    [[ $name == (PWD|OLDPWD|_|SHLVL) || ${(P)name} == *($'\n'|$_figxit_sep)* ]] && continue
    list+=$_figxit_sep$name=${(P)name}
  done
  [[ $list == "$_figxit_env_state" ]] && return 0
  _figxit_send "V$list" && _figxit_env_state=$list
}

_figxit_connect() {
  [[ -n $_figxit_fd ]] && return 0
  (( EPOCHSECONDS < _figxit_retry )) && return 1
  if ! zsocket $_figxit_sock 2>/dev/null; then
    _figxit_retry=$(( EPOCHSECONDS + 3 ))
    _figxit_start
    return 1
  fi
  _figxit_fd=$REPLY _figxit_relaunch=0 _figxit_delay=3 _figxit_env_state=
  zle -F $_figxit_fd _figxit_recv
  _figxit_hello
}

_figxit_hello() {
  local term=${TERM_PROGRAM:-${KITTY_WINDOW_ID:+kitty}}
  term=${term:-${ALACRITTY_WINDOW_ID:+alacritty}}
  _figxit_send "H${_figxit_sep}$$${_figxit_sep}${TMUX%%,*}${_figxit_sep}${TMUX_PANE}${_figxit_sep}${PATH}${_figxit_sep}${term}${_figxit_sep}${HERDR_PANE_ID}${_figxit_sep}${HERDR_SOCKET_PATH}${_figxit_sep}${HERDR_BIN_PATH}${_figxit_sep}${_figxit_sep}1${_figxit_sep}${FIGXIT_UI}${_figxit_sep}${SSH_CONNECTION:-$SSH_TTY}${_figxit_sep}${WAYLAND_DISPLAY:-$DISPLAY}${_figxit_sep}${TERM}${_figxit_sep}${COLORTERM}${_figxit_sep}${COLORFGBG}${_figxit_sep}${_figxit_bg}${_figxit_bg:+${_figxit_fg:+ $_figxit_fg}}${_figxit_sep}${LS_COLORS-}"
}

_figxit_apply() {
  local -a f
  f=("${(@ps:$_figxit_sep:)1}")
  if [[ $f[1] == M ]]; then
    _figxit_notice=$f[2]
    return
  fi
  if [[ $f[1] == P ]]; then
    _figxit_inline=1
    _figxit_paint "$f[2]$_figxit_sep$f[3]" "$f[4]" "$f[5]" "$f[6]" "$f[7]" "$f[8]"
    return
  fi
  if [[ $f[1] == W ]]; then
    _figxit_paint "$f[2]$_figxit_sep$f[3]" "" "$f[4]" "$f[5]" "$f[6]" "$f[7]"
    return
  fi
  [[ $1 == S${_figxit_sep}0 ]] && _figxit_erase restore
  [[ $1 == S${_figxit_sep}0${_figxit_sep}1 ]] && _figxit_unpreview restore
  [[ $1 == S${_figxit_sep}1 ]] && (( _figxit_inline )) && return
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
  elif [[ $line == [PW]$_figxit_sep* || $line == S${_figxit_sep}0* ]]; then
    zle _figxit_draw "${last[@]}" -- $line
  else
    _figxit_apply $line
  fi
}

_figxit_paint() {
  _figxit_deferred=()
  [[ $1 == "$CURSOR$_figxit_sep$BUFFER" && $BUFFER != *$'\n'* ]] && _figxit_editing && (( CURSOR == $#BUFFER && ! _figxit_held && ! _figxit_stale )) || return 0
  if (( PENDING )); then
    _figxit_deferred=("$@")
    return 0
  fi
  if [[ -z $2 ]]; then
    _figxit_preview "$3" "$4" "$5" "$6"
    return 0
  fi
  print -rn -- $'\e[?2026h' >/dev/tty
  _figxit_preview "$3" "$4" "$5" "$6"
  print -rn -- $2 >/dev/tty
  _figxit_drawn=1 _figxit_drawn_width=${(m)#BUFFER} _figxit_shown=1
  (( _figxit_visible )) || { _figxit_visible=1; _figxit_lone 1 }
}

_figxit_draw() {
  local before=$_figxit_post$_figxit_word
  _figxit_apply $1
  [[ $1 == S* && $before != "$_figxit_post$_figxit_word" ]] && zle -R
  _figxit_shade
  return 0
}

_figxit_preview() {
  [[ -n $WIDGET ]] || return 0
  local before="$POSTDISPLAY$_figxit_sep$region_highlight" text=$1 room=$(( COLUMNS - (_figxit_prompt_width + ${(m)#BUFFER}) % COLUMNS - 1 ))
  while (( $#text && ${(m)#text} > room )); do text=${text[1,-2]}; done
  if [[ -z $text ]]; then
    _figxit_unpreview
  elif [[ $text != "$_figxit_post" || $POSTDISPLAY != "$_figxit_post" ]]; then
    [[ -n $_figxit_post && $POSTDISPLAY == "$_figxit_post" ]] || _figxit_saved=$POSTDISPLAY
    _figxit_unlight
    POSTDISPLAY=$text _figxit_post=$text
    _figxit_hl=${2:-fg=8}
    is-at-least 5.9 && _figxit_hl+=" memo=figxit"
    region_highlight+=("$#BUFFER $(( $#BUFFER + $#text )) $_figxit_hl")
  fi
  _figxit_unword
  _figxit_post_line=$BUFFER _figxit_word=$3
  if (( _figxit_word )); then
    _figxit_word_hl=$4
    is-at-least 5.9 && _figxit_word_hl+=" memo=figxit"
    _figxit_reword
  fi
  [[ $before == "$POSTDISPLAY$_figxit_sep$region_highlight" ]] || zle -R
}

_figxit_unword() {
  (( _figxit_word )) || return 0
  region_highlight=("${(@)region_highlight:#* $_figxit_word_hl}")
}

_figxit_reword() {
  _figxit_unword
  (( _figxit_word )) && [[ $BUFFER == "$_figxit_post_line" ]] || return 0
  region_highlight+=("$(( $#BUFFER - _figxit_word )) $#BUFFER $_figxit_word_hl")
}

_figxit_unlight() {
  [[ -n $_figxit_hl ]] || return 0
  local -a kept
  local h
  for h in $region_highlight; do
    [[ ${h#* * } == "$_figxit_hl" ]] && (( ${${(s: :)h}[2]} - ${${(s: :)h}[1]} == $#_figxit_post )) || kept+=("$h")
  done
  region_highlight=("${kept[@]}")
  _figxit_hl=
}

_figxit_relight() {
  _figxit_reword
  [[ -n $_figxit_hl && -n $_figxit_post && $POSTDISPLAY == "$_figxit_post" ]] || return 0
  local h
  for h in $region_highlight; do
    [[ ${h#* * } == "$_figxit_hl" ]] && return 0
  done
  region_highlight+=("$#BUFFER $(( $#BUFFER + $#POSTDISPLAY )) $_figxit_hl")
}

_figxit_follow() {
  [[ -n $WIDGET && -n $_figxit_post$_figxit_post_line && "$CURSOR$_figxit_sep$BUFFER" != "$#_figxit_post_line$_figxit_sep$_figxit_post_line" ]] || return 0
  local typed=${BUFFER#"$_figxit_post_line"}
  if (( CURSOR == $#BUFFER )) && [[ $BUFFER == "$_figxit_post_line"?* && -n $_figxit_post && $_figxit_post == "$typed"?* && $POSTDISPLAY == "$_figxit_post" ]]; then
    local hl=$_figxit_hl
    _figxit_unlight
    _figxit_post=${_figxit_post:$#typed} _figxit_post_line=$BUFFER _figxit_hl=$hl
    POSTDISPLAY=$_figxit_post
    region_highlight+=("$#BUFFER $(( $#BUFFER + $#_figxit_post )) $_figxit_hl")
    (( _figxit_word )) && (( _figxit_word += $#typed ))
    _figxit_reword
  else
    _figxit_unpreview
  fi
}

_figxit_unpreview() {
  [[ -n $WIDGET && -n $_figxit_post$_figxit_post_line ]] || return 0
  [[ -n $_figxit_post && $POSTDISPLAY == "$_figxit_post" ]] && POSTDISPLAY=${${1:+$_figxit_saved}:-}
  _figxit_unlight
  _figxit_unword
  _figxit_post= _figxit_saved= _figxit_post_line= _figxit_word=0
}

_figxit_erase() {
  _figxit_unpreview $1
  (( _figxit_drawn )) || return 0
  _figxit_drawn=0
  print -rn -- $'\e[?2026h\e7\e[1B\r\e[J\e8\e[?2026l' >/dev/tty
}

_figxit_moved() {
  _figxit_editing || return 0
  (( CURSOR != $#BUFFER )) && return 0
  [[ $BUFFER == *$'\n'* ]] && return 0
  (( (_figxit_prompt_width + ${(m)#BUFFER}) / COLUMNS != (_figxit_prompt_width + _figxit_drawn_width) / COLUMNS ))
}

_figxit_measure() {
  emulate -L zsh
  setopt extendedglob
  local p=${(%%)PS1}
  p=${p##*$'\n'}
  p=${p//$'\e'\[[0-9;?]#[@-~]/}
  _figxit_prompt_width=${(m)#p}
}
