_figxit_bind() {
  local map=$1 tag=${1:0:1} line key value id=0 name wrap insert=
  local -A function macro command colon raw
  local -n nav=_figxit_nav
  local edit=' \C-? \C-h \C-w \C-u \C-k \C-y \C-_ \C-b \C-f \C-a \C-e \C-p \C-n \e[C \e[D \eOC \eOD \e[H \e[F \eOH \eOF \e[3~ \e\C-? \e\C-h \ed \eb \ef '
  local search=' \C-? \C-h \C-w \C-y reverse-search-history forward-search-history quoted-insert bracketed-paste-begin ' plain="bind -m $map" wrapped="bind -m $map"
  _figxit_plain["$map-complete"]="bind -m $map" _figxit_wrapped["$map-complete"]="bind -m $map"
  while IFS= read -r line; do
    if [[ $line =~ ^\"(.+)\":\ (.+)$ ]]; then
      function[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]}
    elif [[ $line == \"?\":\ * ]]; then
      function[${line:1:1}]=${line#*\": } raw[${line:1:1}]=1
    fi
  done < <(bind -m "$map" -p)
  while IFS= read -r line; do
    [[ $line =~ ^\"(.+)\":\ \"(.*)\"$ ]] && macro[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]}
  done < <(bind -m "$map" -s)
  while IFS= read -r line; do
    [[ $line =~ ^\"(.+)\"(:?)\ \"(.*)\"$ ]] && command[${BASH_REMATCH[1]}]=${BASH_REMATCH[3]} colon[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]}
  done < <(bind -m "$map" -X)

  bind -m "$map" -x "\"\\C-x\\C-_h\": _figxit_hook '' \"\$_\""
  bind -m "$map" -x "\"\\C-x\\C-_m\": _figxit_modal \"\$_\""
  bind -m "$map" -x "\"\\C-x\\C-_q\": _figxit_modal \"\$_\"; _figxit_watch 0 \"\$_\""
  bind -m "$map" -x "\"\\C-x\\C-_i\": _figxit_modal \"\$_\"; _figxit_watch 0 \"\$_\"; _figxit_unwrap $map \"\$_\""
  bind -m "$map" -x "\"\\C-x\\C-_c\": _figxit_modal \"\$_\"; _figxit_watch 0 \"\$_\"; _figxit_unwrap $map-complete \"\$_\""
  bind -m "$map" -x "\"\\C-x\\C-_d\": _figxit_done \"\$_\""
  bind -m "$map" -x "\"\\C-x\\C-_b\": _figxit_hook $map \"\$_\""
  bind -m "$map" '"\C-x\C-_p": ""'
  bind -m "$map" '"\C-x\C-_n": ""'
  for key in "${!function[@]}"; do
    value=${function[$key]}
    case $value in
      reverse-search-history | forward-search-history) wrap='\C-x\C-_i' ;;
      beginning-of-history | end-of-history | previous-history | next-history | history-search-* | history-substring-search-*) wrap='\C-x\C-_m' ;;
      possible-*completions | quoted-insert | bracketed-paste-begin) wrap='\C-x\C-_q' ;;
      *edit-and-execute-command) wrap='\C-x\C-_d' ;;
      *kill* | *rubout | unix-line-discard | *yank* | copy-*) continue ;;
      *) wrap= ;;
    esac
    [[ -z $wrap && $value == *complete* && $edit == *" $key "* ]] && wrap='\C-x\C-_c'
    if [[ $value == self-insert && ( ${#key} == 1 || $key == '\"' || $key == '\\' || $key =~ ^\\[23][0-7][0-7]$ ) ]]; then
      bind -m "$map" "\"\\C-x\\C-_s$key\": self-insert"
      if [[ $key == \\[23][0-7][0-7] || -n ${raw[$key]+x} ]]; then
        bind -m "$map" "\"$key\": \"\\C-x\\C-_s$key\\C-x\\C-_h\""
        bind -m "$map" "\"\\C-x\\C-_w$key\": \"\\C-x\\C-_y\\C-x\\C-_s$key\\C-x\\C-_h\""
      else
        bind -m "$map" "\"$key\": \"\\C-x\\C-_s$key\\C-x\\C-_b\\C-x\\C-_p\""
        bind -m "$map" "\"\\C-x\\C-_w$key\": \"\\C-x\\C-_y\\C-x\\C-_s$key\\C-x\\C-_b\\C-x\\C-_p\""
        insert+=${key: -1}
      fi
    elif [[ $value == clear-screen || $value == clear-display ]]; then
      printf -v name 'f%02d' $(( id++ ))
      bind -m "$map" "\"\\C-x\\C-_$name\": $value"
      bind -m "$map" "\"$key\": \"\\C-x\\C-_$name\\C-x\\C-_m\""
      bind -m "$map" "\"\\C-x\\C-_w$key\": \"\\C-x\\C-_y\\C-x\\C-_$name\\C-x\\C-_m\""
    elif [[ -n $wrap || $edit == *" $key "* ]]; then
      printf -v name 'f%02d' $(( id++ ))
      bind -m "$map" "\"\\C-x\\C-_$name\": $value"
      if [[ -n $wrap ]]; then
        wrap+="\\C-x\\C-_$name"
      else
        wrap="\\C-x\\C-_$name\\C-x\\C-_h"
      fi
      bind -m "$map" "\"$key\": \"$wrap\""
      bind -m "$map" "\"\\C-x\\C-_w$key\": \"${wrap%"\\C-x\\C-_$name"*}\\C-x\\C-_y\\C-x\\C-_$name${wrap#*"\\C-x\\C-_$name"}\""
      if [[ $search == *" $key "* || $search == *" $value "* ]]; then
        plain+=" '\"$key\": $value'"
        wrapped+=" '\"$key\": \"$wrap\"'"
      fi
      if [[ $wrap == '\C-x\C-_c'* ]]; then
        _figxit_plain["$map-complete"]+=" '\"$key\": $value'"
        _figxit_wrapped["$map-complete"]+=" '\"$key\": \"$wrap\"'"
      fi
    elif [[ $value == digit-argument && $key == *[0-9-] ]]; then
      bind -m "$map" -x "\"\\C-x\\C-_t${key: -1}\": _figxit_digit $map ${key: -1} \"\$_\""
      bind -m "$map" "\"$key\": \"\\C-x\\C-_t${key: -1}\\C-x\\C-_w\""
    fi
  done
  for key in 0 1 2 3 4 5 6 7 8 9; do
    bind -m "$map" -x "\"\\C-x\\C-_g$key\": _figxit_digit $map \"\$_figxit_count\"$key \"\$_\""
    bind -m "$map" "\"\\C-x\\C-_w$key\": \"\\C-x\\C-_g$key\\C-x\\C-_w\""
    bind -m "$map" "\"\\C-x\\C-_w\\e$key\": \"\\C-x\\C-_g$key\\C-x\\C-_w\""
  done
  bind -m "$map" '"\C-x\C-_w": "\C-x\C-_y"'
  bind -m "$map" '"\C-x\C-_u": universal-argument'
  _figxit_plain["$map"]=$plain
  _figxit_wrapped["$map"]=$wrapped
  [[ -n ${macro[*]+x} ]] && insert=
  [[ $map == emacs && $BASH_VERSION == 5.0.* ]] && insert=
  for key in "${!function[@]}" "${!command[@]}"; do
    [[ $key == [!\\]?* || $key == \\[\\\"]?* ]] && insert=
  done
  _figxit_insert["$map"]=$insert

  id=0
  for key in "${!nav[@]}"; do
    [[ ${nav[$key]} == offer && $key == '\C-o' && ( -n ${command[$key]+x}${macro[$key]+x} || ${function[$key]:-operate-and-get-next} != operate-and-get-next ) ]] && continue
    name=$tag$(( id++ ))
    if [[ -n ${command[$key]+x} ]]; then
      value=${command[$key]}
      if [[ -n ${colon[$key]} ]]; then
        line=${value//\\\\/$'\1'}
        line=${line//\\\"/\"}
        line=${line//$'\1'/\\}
        [[ $line == [\"\']* ]] && line=\"$value\"
        line="\"\\C-x\\C-_2$name\": $line"
      else
        line="\"\\C-x\\C-_2$name\" \"$value\""
      fi
      _figxit_pass[$name]="bind -m $map -x '${line//\'/\'\\\'\'}'"
    elif [[ -n ${macro[$key]+x} ]]; then
      [[ ${macro[$key]} =~ ^'\C-x\C-_1'[a-z][0-9]+'\C-x\C-_2'[a-z][0-9]+('\C-x\C-_h')?$ ]] && continue
      _figxit_pass[$name]="bind -m $map '\"\\C-x\\C-_2$name\": \"${macro[$key]//\'/\'\\\'\'}\"'"
    elif [[ -n ${function[$key]+x} ]]; then
      _figxit_pass[$name]="bind -m $map '\"\\C-x\\C-_2$name\": ${function[$key]}'"
      if [[ ${nav[$key]} == tab ]]; then
        _figxit_plain["$map-complete"]+=" '\"$key\": ${function[$key]}'"
        _figxit_wrapped["$map-complete"]+=" '\"$key\": \"\\C-x\\C-_1$name\\C-x\\C-_2$name\"'"
      fi
    else
      _figxit_pass[$name]="bind -m $map '\"\\C-x\\C-_2$name\": \"\"'"
    fi
    _figxit_keymap[$name]=$map
    _figxit_route[$name]=
    _figxit_to "$name" pass
    set -- ${nav[$key]}
    bind -m "$map" -x "\"\\C-x\\C-_1$name\": _figxit_$1 $name $2 \"\$_\""
    if [[ $1 == move ]]; then
      bind -m "$map" "\"$key\": \"\\C-x\\C-_1$name\\C-x\\C-_2$name\\C-x\\C-_h\""
      value="\\C-x\\C-_1$name\\C-x\\C-_y\\C-x\\C-_2$name\\C-x\\C-_h"
    else
      bind -m "$map" "\"$key\": \"\\C-x\\C-_1$name\\C-x\\C-_2$name\""
      value="\\C-x\\C-_1$name\\C-x\\C-_y\\C-x\\C-_2$name"
    fi
    [[ -n ${command[$key]+x} && $BASH_VERSION == 5.[01].* ]] || bind -m "$map" "\"\\C-x\\C-_w$key\": \"$value\""
  done

  if [[ $map == emacs ]]; then
    bind -m emacs -x '"\C-x\C-_e": _figxit_esc meta "$_"'
    bind -m emacs -x '"\C-x\C-_k": _figxit_esc "" "$_"'
    bind -m emacs '"\e": "\C-x\C-_e\C-x\C-_p"'
    if [[ -z ${command['\e\e']+x} || $BASH_VERSION != 5.0.* ]]; then
      bind -m emacs '"\e\e[": "\C-x\C-_k\e["'
      bind -m emacs '"\e\eO": "\C-x\C-_k\eO"'
    fi
  else
    bind -m "$map" -x "\"\\C-x\\C-_e\": _figxit_esc '' \"\$_\""
    bind -m "$map" "\"\\C-x\\C-_v\": ${function['\e']:-vi-movement-mode}"
    bind -m "$map" '"\e": "\C-x\C-_e\C-x\C-_v"'
  fi

  bind -m "$map" -x "\"\\C-x\\C-_r\": _figxit_report $map \"\$_\""
  bind -m "$map" '"\e[?": "\C-x\C-_r\C-x\C-_p"'
  bind -m "$map" -x '"\e[O": _figxit_blur "$_"'
  bind -m "$map" -x '"\e[I": _figxit_focus "$_"'
  bind -m "$map" -x "\"\\C-x\\C-_z\": _figxit_report_end $map \"\$_\""
  bind -m "$map" -x "\"\\C-x\\C-_l\": _figxit_released $map \"\$_\""
  bind -m "$map" -x '"\e]1": _figxit_color "$_"'
  bind -m "$map" '"\e[0n": "\C-x\C-_z\C-x\C-_p"'
}

_figxit_bind_command() {
  local line key id=0
  local -A function
  while IFS= read -r line; do
    [[ $line =~ ^\"(.+)\":\ (.+)$ ]] && function[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]}
  done < <(bind -m vi-command -p)
  [[ -z $(bind -m vi-command -s) ]] || _figxit_insert["vi-insert"]=
  bind -m vi-command -x "\"\\C-x\\C-_d\": _figxit_done \"\$_\""
  for key in "${!function[@]}"; do
    [[ $key == '\C-m' || $key == '\C-j' || ${function[$key]} == *edit-and-execute-command ]] || continue
    bind -m vi-command "\"\\C-x\\C-_a$id\": ${function[$key]}"
    bind -m vi-command "\"$key\": \"\\C-x\\C-_d\\C-x\\C-_a$(( id++ ))\""
  done
  bind -m vi-command -x "\"\\C-x\\C-_r\": _figxit_report vi-command \"\$_\""
  bind -m vi-command '"\C-x\C-_p": ""'
  bind -m vi-command '"\C-x\C-_n": ""'
  bind -m vi-command '"\e[?": "\C-x\C-_r\C-x\C-_p"'
  bind -m vi-command -x '"\e[O": _figxit_blur "$_"'
  bind -m vi-command -x '"\e[I": _figxit_focus "$_"'
  bind -m vi-command -x '"\C-x\C-_z": _figxit_report_end "" "$_"'
  bind -m vi-command -x '"\C-x\C-_l": _figxit_released "" "$_"'
  bind -m vi-command -x '"\e]1": _figxit_color "$_"'
  bind -m vi-command '"\e[0n": "\C-x\C-_z"'
}

_figxit_unwrap() {
  _figxit_rewrap
  eval "${_figxit_plain[$1]}"
  _figxit_unwrapped=$1
}

_figxit_rewrap() {
  [[ -n $_figxit_unwrapped ]] || return 0
  eval "${_figxit_wrapped[$_figxit_unwrapped]}"
  _figxit_unwrapped=
}

_figxit_keytimeout() {
  local map line re='^"([^\"]|\\[\"])([^\"]|\\.)+":? '
  [[ $(bind -v) == *'keyseq-timeout 500'* ]] || return 0
  for map in emacs vi-insert; do
    while IFS= read -r line; do
      [[ $line =~ $re ]] && return 0
    done < <(bind -m "$map" -p; bind -m "$map" -s; bind -m "$map" -X)
  done
  bind 'set keyseq-timeout 50'
}
