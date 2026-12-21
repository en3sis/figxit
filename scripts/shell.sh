#!/bin/bash
source "$(dirname "$0")/lib.sh"

root=$PWD
want=${1:-}
[ -n "$want" ] || { command -v zsh >/dev/null && want=zsh || want=bash; }
dir=$(mktemp -d /tmp/figxit-shell.XXXXXX)
trap 'rm -rf "$dir"' EXIT

unset FIGXIT_ROOT FIGXIT_ENGINE FIGXIT_AUTOSTART
export FIGXIT_HOME=$root
export FIGXIT_BRIDGE="bun run $root/engine/src/main.ts bridge"

trees=
case $root in */.claude/worktrees/*) trees=${root%/*}/ ;; esac

case $want in
  zsh)
    {
      if [ -n "$trees" ]; then
        printf '_fx_trees=%q\n' "$trees"
        printf '%s\n' 'setopt prompt_subst' 'PS1='\''${${PWD/#${(b)_fx_trees}/󰙅 }/#${(b)HOME}/~} > '\'
      else
        printf '%s\n' 'PS1="%~ > "'
      fi
      printf 'source %s/shell/zsh/figxit.zsh\n' "$root"
    } >"$dir/.zshrc"
    echo "zsh with $root/shell/zsh. Type exit to leave."
    ZDOTDIR=$dir zsh -i
    ;;
  bash)
    bash=bash
    [ -x /opt/homebrew/bin/bash ] && bash=/opt/homebrew/bin/bash
    {
      if [ -n "$trees" ]; then
        printf '_fx_trees=%q\n' "$trees"
        printf '%s\n' 'PROMPT_COMMAND='\''_fx_dir=${PWD/#"$_fx_trees"/"󰙅 "}; _fx_dir=${_fx_dir/#"$HOME"/"~"}'\' 'PS1='\''$_fx_dir > '\'
      else
        printf '%s\n' 'PS1="\w > "'
      fi
      printf 'source %s/shell/bash/figxit.bash\n' "$root"
    } >"$dir/.bashrc"
    echo "bash with $root/shell/bash. Type exit to leave."
    "$bash" --noprofile --rcfile "$dir/.bashrc" -i
    ;;
  *)
    echo "make shell: give zsh or bash, for example: make shell SH=bash" >&2
    exit 1
    ;;
esac
