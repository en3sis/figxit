_figxit_bind_esc() {
  local widget=$(bindkey -M main '\e')
  widget=${widget##* }
  [[ $widget == figxit-esc ]] && return 0
  [[ -n $_figxit_base[figxit-esc] ]] || _figxit_base[figxit-esc]=$widget
  _figxit_orig[figxit-esc]=$widget
  bindkey -M main '\e' figxit-esc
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
  local line key widget ours map
  local -a lines=(${(f)"$(bindkey -M main)"})
  _figxit_scan "${lines[@]}"
  for line in "${lines[@]}"; do
    key=${line%% *}
    ours=$_figxit_keys[$key]
    [[ -n $ours ]] || continue
    [[ ${line#* } == \"* ]] && continue
    widget=${line##* }
    [[ $widget == "$ours" ]] && continue
    [[ -n $_figxit_base[$ours] ]] || _figxit_base[$ours]=$widget
    _figxit_orig[$ours]=$widget
    bindkey -M main ${(Q)key} $ours
  done
  _figxit_bind_esc
  for map in main vicmd visual viopp; do
    bindkey -M $map '^[[?' figxit-report
    bindkey -M $map '^[[0n' figxit-report-end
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
