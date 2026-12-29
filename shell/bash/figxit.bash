[[ $- == *i* ]] || return 0

shopt -q expand_aliases && _figxit_aliased=1
shopt -u expand_aliases
figxit() {
  if [[ -n $FIGXIT_ROOT ]]; then
    "$FIGXIT_ROOT/bin/figxit-engine" "$@"
  elif [[ -f $FIGXIT_HOME/engine/src/main.ts ]] && type -P bun >/dev/null; then
    bun run "$FIGXIT_HOME/engine/src/main.ts" "$@"
  else
    "$FIGXIT_HOME/dist/figxit/bin/figxit-engine" "$@"
  fi
}
[[ -n ${_figxit_aliased-} ]] && shopt -s expand_aliases
unset _figxit_aliased

[[ -z ${_figxit_sep-} ]] || return 0
FIGXIT_HOME=${FIGXIT_HOME:-$(cd "${BASH_SOURCE[0]%/*}/../.." 2>/dev/null && pwd -P)}
if (( BASH_VERSINFO[0] < 5 )); then
  echo "figxit: bash $BASH_VERSION is too old, 5 or later is needed. Run figxit status" >&2
  return 0
fi

_figxit_sep=$'\x1f'
_figxit_sock=${FIGXIT_SOCK:-$HOME/.local/state/figxit/engine.sock}
(
  LC_ALL=C
  (( ${#_figxit_sock} > 103 )) || exit 0
  echo "figxit: socket path is ${#_figxit_sock} bytes, limit 103. Set a shorter FIGXIT_SOCK" >&2
  exit 1
) || return 0
_figxit_out= _figxit_in= _figxit_pid= _figxit_last= _figxit_cell= _figxit_pushed=
_figxit_bound= _figxit_alias_state= _figxit_command_state= _figxit_visible=0 _figxit_left=0 _figxit_retry=0 _figxit_trap=1 _figxit_recall=0 _figxit_restore=0 _figxit_shown=0 _figxit_watching=0 _figxit_unwrapped= _figxit_ended= _figxit_id=0 _figxit_int=0 _figxit_late=0 _figxit_held=0 _figxit_count= _figxit_meta=
_figxit_notice= _figxit_bg= _figxit_fg= _figxit_shaded= _figxit_shaded_at=0 _figxit_patience= _figxit_colored=0 _figxit_early= _figxit_pushing=0 _figxit_replies=0 _figxit_owed=0
_figxit_run=()
[[ ${_figxit_nav@a} == A ]] || declare -gA _figxit_nav=(['\C-i']=tab ['\C-m']=enter ['\C-j']=enter ['\e[A']='move up' ['\eOA']='move up' ['\e[B']='move down' ['\eOB']='move down' ['\C-o']=offer)
declare -A _figxit_pass _figxit_route _figxit_keymap _figxit_plain _figxit_wrapped _figxit_insert

shopt -q expand_aliases && _figxit_aliased=1
shopt -u expand_aliases
[[ $OSTYPE == darwin* && $- == *i* && -t 0 && -n ${_figxit_nav['\C-o']+x} ]] && command stty discard undef 2>/dev/null
_figxit_scripts=${BASH_SOURCE[0]%/*}
_figxit_stamp=
for _figxit_module in connect cursor keys bind hooks; do
  source "$_figxit_scripts/$_figxit_module.bash"
done
[[ -n ${_figxit_aliased-} ]] && shopt -s expand_aliases
unset _figxit_module _figxit_aliased
_figxit_stamp=${_figxit_sock%/*}/aliases/$$.loaded
{ echo >"$_figxit_stamp"; } 2>/dev/null || _figxit_stamp=

if [[ ${PROMPT_COMMAND@a} == *a* ]]; then
  PROMPT_COMMAND=(_figxit_unwatch "${PROMPT_COMMAND[@]}" _figxit_prompt)
else
  PROMPT_COMMAND=_figxit_unwatch$'\n'${PROMPT_COMMAND:+$PROMPT_COMMAND$'\n'}_figxit_prompt
fi
[[ -n $(trap -p EXIT) ]] || trap '_figxit_watch 0' EXIT
