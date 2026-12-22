function _figxit_command
    if test -n "$FIGXIT_BRIDGE"
        string split ' ' -- $FIGXIT_BRIDGE
    else if test -n "$FIGXIT_ROOT"
        echo $FIGXIT_ROOT/bin/figxit-engine
        echo bridge
    else if test -f $_figxit_home/engine/src/main.ts; and command -q bun
        printf '%s\n' bun run $_figxit_home/engine/src/main.ts bridge
    else if test -x $_figxit_home/dist/figxit/bin/figxit-engine
        echo $_figxit_home/dist/figxit/bin/figxit-engine
        echo bridge
    end
end

function _figxit_send
    test -n "$_figxit_pid" -a -d "$_figxit_dir"; and echo $argv[1] >>$_figxit_dir/in
end

function _figxit_open
    test -n "$_figxit_pid"; and return 0
    set -l now (date +%s)
    test $now -lt $_figxit_retry; and return 1
    set _figxit_retry (math $now + 3)
    set -l run (_figxit_command)
    test (count $run) -gt 0; or return 1
    command mkdir -p $_figxit_dir; or return 1
    echo -n >$_figxit_dir/in
    echo 0 >$_figxit_dir/state
    echo -n >$_figxit_dir/reply
    echo $_figxit_turn >$_figxit_dir/seen
    FIGXIT_HOME=$_figxit_home command $run --dir $_figxit_dir $fish_pid </dev/null >/dev/null 2>&1 &
    set _figxit_pid $last_pid
    disown $_figxit_pid 2>/dev/null
    set _figxit_lost 0
    set -l term $TERM_PROGRAM
    test -z "$term" -a -n "$KITTY_WINDOW_ID"; and set term kitty
    test -z "$term" -a -n "$ALACRITTY_WINDOW_ID"; and set term alacritty
    _figxit_send "H$_figxit_sep$fish_pid$_figxit_sep"(string split -m1 , -- "$TMUX")[1]"$_figxit_sep$TMUX_PANE$_figxit_sep"(string join : -- $PATH)"$_figxit_sep$term$_figxit_sep$HERDR_PANE_ID$_figxit_sep$HERDR_SOCKET_PATH$_figxit_sep$HERDR_BIN_PATH"
end

function _figxit_aliases
    test -n "$_figxit_pid" -a $_figxit_lost -eq 0; or return 0
    set -l list (abbr --show 2>/dev/null | string collect)
    set -l dir (path dirname -- $_figxit_sock)/aliases
    test "$list" = "$_figxit_alias_state" -a -e "$dir/$fish_pid"; and return 0
    test -d $dir; or return 0
    printf '%s\n' $list >$dir/$fish_pid 2>/dev/null; or return 0
    _figxit_send U; and set -g _figxit_alias_state $list
end

function _figxit_commands
    test -n "$_figxit_pid" -a $_figxit_lost -eq 0; or return 0
    set -l list (begin; string join : -- $PATH; functions -n; builtin -n; end | string collect)
    set -l dir (path dirname -- $_figxit_sock)/aliases
    test "$list" = "$_figxit_command_state" -a -e "$dir/$fish_pid.commands"; and return 0
    test -d $dir; or return 0
    printf '%s\n' $list >$dir/$fish_pid.commands 2>/dev/null; or return 0
    _figxit_send U; and set -g _figxit_command_state $list
end

function _figxit_wait
    set -l stop
    set -l limit
    set -l turn 0
    set -l line
    set -l held
    while true
        if test -r $_figxit_dir/reply; and read line <$_figxit_dir/reply; and string match -q -- "$_figxit_id$_figxit_sep*" $line
            set _figxit_reply (string split -- $_figxit_sep $line)
            return 0
        end
        set turn (math $turn + 1)
        test (math $turn % 500) -gt 0; and continue
        set -l now (date +%s)000
        if test "$line" != "$held"; and string match -q -- "+$_figxit_id$_figxit_sep*" $line
            set held $line
            set stop
        end
        test -n "$limit"; or set limit (math $now + $argv[1] + 10000)
        test -n "$stop"; or set stop (math $now + $argv[1])
        test $now -lt $stop -a $now -lt $limit; and command kill -0 $_figxit_pid 2>/dev/null; or break
    end
    _figxit_send "d$_figxit_sep$_figxit_id"
    set _figxit_lost 1
    test -d $_figxit_dir; and echo 0 >$_figxit_dir/state
    return 1
end

function _figxit_visible
    test -n "$_figxit_pid" -a $_figxit_lost -eq 0; or return 1
    set -l visible
    test -r $_figxit_dir/state; and read visible <$_figxit_dir/state; or return 1
    test "$visible" = 1
end

function _figxit_shown
    test -n "$_figxit_pid" -a $_figxit_lost -eq 0; or return 1
    set -l shown
    test -r $_figxit_dir/shown; and read shown <$_figxit_dir/shown; or return 1
    test "$shown" = 1
end
