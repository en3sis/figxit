_figxit_wrap() {
  [[ -n $widgets[$1] && $1 != .* && $1 != figxit-* && $1 != undefined-key ]] || return 0
  local n=$_figxit_wrapped[$1]
  local -a defs=(${(v)widgets})
  (( $defs[(Ie)user:_figxit_${n}_$1] )) && return 0
  if [[ $widgets[$1] == builtin || $widgets[$1] != "$widgets[.figxit-$n-$1]" ]]; then
    (( n++ ))
    while (( $+widgets[.figxit-$n-$1] )); do (( n++ )); done
    zle -A $1 .figxit-$n-$1
    functions[_figxit_${n}_$1]="_figxit_widget .figxit-$n-${(q)1} \"\$@\""
  fi
  zle -N $1 _figxit_${n}_$1
  _figxit_wrapped[$1]=$n
}

_figxit_scan() {
  emulate -L zsh
  setopt extendedglob
  local line first rest widget last c
  local -a match mbegin mend
  _figxit_bound=
  for line; do
    [[ $line == (#b)\"(\\[\\\"^]|[^\\^])(*)\"\ (*) ]] || continue
    first=${match[1]#\\} rest=$match[2] widget=$match[3]
    [[ $widget == self-insert && $rest == (|\"-\"*) ]] && continue
    if [[ $rest == (#b)\"-\"(\\[\\\"^]|[^\\^]) ]]; then
      last=${match[1]#\\}
      for (( c = #first; c <= #last; c++ )); do
        _figxit_bound+=${(#)c}
      done
    else
      _figxit_bound+=$first
    fi
  done
}

_figxit_bind() {
  local line key esc=figxit-esc map
  local -a lines=(${(f)"$(bindkey -M main)"})
  _figxit_scan "${lines[@]}"
  for line in "${lines[@]}"; do
    key=${(g:c:)${(Q)${line%% *}}}
    [[ -n $_figxit_keys[$key] ]] || continue
    [[ $key == $'\e' ]] && esc=${line##* }
    [[ ${line#* } == \"* ]] && continue
    _figxit_wrap ${line##* }
  done
  [[ $esc == figxit-esc ]] && bindkey -M main '\e' figxit-esc
  [[ $esc != figxit-esc && -n $widgets[$esc] ]] || esc=undefined-key
  if [[ $esc != "$_figxit_mirror" ]]; then
    for map in command isearch; do
      line=$(bindkey -M $map '\e')
      [[ ${line##* } == undefined-key || ${line##* } == "$_figxit_mirror" ]] && bindkey -M $map '\e' $esc
    done
    _figxit_mirror=$esc
  fi
  for map in main vicmd visual viopp; do
    bindkey -M $map '^[[?' figxit-report
    bindkey -M $map '^[[0n' figxit-report-end
  done
  for map in $keymaps; do
    [[ $map == .safe ]] || bindkey -M $map '^[[I' redisplay '^[[O' redisplay
  done
  bindkey -M viopp '^[[I' figxit-focus-pending '^[[O' figxit-focus-pending
  for map in main emacs viins vicmd; do
    bindkey -M $map '^[[I' figxit-focus '^[[O' figxit-focus
  done
}

_figxit_keytimeout() {
  _figxit_timed=1
  (( KEYTIMEOUT == 40 )) || return 0
  local map line re='^"([^"^\\]|\\[\\^"])([^"\\]|\\.)+" '
  for map in viins emacs; do
    for line in ${(f)"$(bindkey -M $map)"}; do
      [[ $line =~ $re ]] && return 0
    done
  done
  KEYTIMEOUT=5
}
