function _figxit_state
    set -l lines (commandline)
    set -g _figxit_buffer $lines[1]
    for line in $lines[2..-1]
        set _figxit_buffer "$_figxit_buffer"\n"$line"
    end
    set -g _figxit_cursor (commandline -C)
end

function _figxit_edit
    _figxit_state
    test "$_figxit_cursor$_figxit_sep$_figxit_buffer" = "$_figxit_last"; and return 0
    set _figxit_last "$_figxit_cursor$_figxit_sep$_figxit_buffer"
    set _figxit_painted $_figxit_cursor
    set _figxit_restore 0
    _figxit_send "E$_figxit_sep$_figxit_cursor$_figxit_sep$PWD$_figxit_sep"(string replace -a \n \x1e -- $_figxit_buffer)"$_figxit_sep$COLUMNS $LINES"
end

function _figxit_hook
    test -n "$_figxit_pid" -a $_figxit_lost -eq 0; or return 0
    _figxit_state
    test "$_figxit_cursor$_figxit_sep$_figxit_buffer" = "$_figxit_last"; and return 0
    if test $_figxit_plain -eq 1
        set _figxit_id (math $_figxit_id + 1)
        set _figxit_interrupted 0
        function _figxit_interrupt --on-signal SIGINT
            set _figxit_interrupted 1
        end
        _figxit_send "p$_figxit_sep$_figxit_id$_figxit_sep$COLUMNS$_figxit_sep$LINES$_figxit_sep"(math $_figxit_cursor - $_figxit_painted)"$_figxit_sep$_figxit_cursor"; and _figxit_wait 1500
        set -l waited $status
        functions -e _figxit_interrupt
        test $waited -eq 0 -a $_figxit_interrupted -eq 0; or return 0
        set -l typed $_figxit_reply[2..]
        set -l accepted 0
        while set -q typed[2]
            for part in (string match -ra -- '[^ ;|&<>)]+|.' $typed[1])
                commandline -i -- $part
                contains -- $part ' ' ';' '|' '&' '<' '>' ')'; and commandline -f expand-abbr
            end
            switch "$typed[2]"
                case paste
                    __fish_paste $typed[3]
                    set typed $typed[3..]
                case backspace
                    commandline -f backward-delete-char
                case ctrl-w
                    commandline -f backward-kill-path-component
                case ctrl-u
                    commandline -f backward-kill-line
                case left
                    commandline -f backward-char
                case right
                    commandline -f forward-char
                case up down
                    _figxit_edit
                    _figxit_move $typed[2] $typed[2]
                case tab
                    _figxit_edit
                    if _figxit_accept A
                        set accepted 1
                    else
                        _figxit_pass tab
                    end
                case enter
                    _figxit_edit
                    _figxit_enter enter
                    return 0
                case focus-in
                    _figxit_edit
                    emit fish_focus_in
                case focus-out
                    _figxit_edit
                    emit fish_focus_out
            end
            set typed $typed[3..]
        end
        if test $accepted -eq 1
            _figxit_hook
            return 0
        end
    end
    _figxit_edit
end

function _figxit_prompt --on-event fish_prompt
    if test $_figxit_bound -eq 0
        set _figxit_bound 1
        if not contains -- "$fish_key_bindings" fish_default_key_bindings fish_vi_key_bindings
            set _figxit_bound 2
            echo "figxit: these fish key bindings are not supported, the list is off in this shell" >&2
        else
            _figxit_bind
        end
    end
    test $_figxit_bound -eq 1; or return 0
    set -l seen
    if test -n "$_figxit_pid"
        test -r $_figxit_dir/seen; and read seen <$_figxit_dir/seen
        if test $_figxit_lost -eq 1 -o "$seen" != "$_figxit_turn"
            if string match -q -- "T* --dir $_figxit_dir $fish_pid" (command ps -o stat=,args= -p $_figxit_pid)
                command kill -KILL $_figxit_pid
                set _figxit_pid
            else if not command kill -0 $_figxit_pid 2>/dev/null
                set _figxit_pid
            end
        end
    end
    set _figxit_lost 0
    set _figxit_last
    set _figxit_painted 0
    _figxit_open; or return 0
    test -n "$_figxit_pid" -a -d "$_figxit_dir"; and echo 0 >$_figxit_dir/shown
    _figxit_aliases
    _figxit_commands
    set _figxit_turn (math $_figxit_turn + 1)
    _figxit_send "L$_figxit_sep$_figxit_turn"
    _figxit_watch 1
end

function _figxit_preexec --on-event fish_preexec
    set _figxit_last
    test (string length -- $argv[1]) -lt 1000; and _figxit_send "G$_figxit_sep"fish"$_figxit_sep$PWD$_figxit_sep"(string replace -a \n \x1e -- $argv[1]); and set -g _figxit_ran 1
    _figxit_send X
    _figxit_watch 0
end

function _figxit_postexec --on-event fish_postexec
    set -l code $status
    test "$_figxit_ran" = 1; or return 0
    set -g _figxit_ran 0
    _figxit_send "D$_figxit_sep$code"
end

function _figxit_watch
    test "$TERM" != dumb -a -z "$STY"; or return 0
    test $argv[1] -eq $_figxit_watching; and return 0
    test $argv[1] -eq 0 -o -S "$_figxit_sock"; or return 0
    set _figxit_watching $argv[1]
    if test $argv[1] -eq 1
        printf '\e[?1004h' >/dev/tty
    else
        printf '\e[?1004l' >/dev/tty
    end
end

function _figxit_blur --on-event fish_focus_out
    _figxit_shown; and set _figxit_restore 1
    _figxit_send "N$_figxit_sep"blur
end

function _figxit_focus --on-event fish_focus_in
    test $_figxit_restore -eq 1; and _figxit_shown; or return 0
    set _figxit_restore 0
    set _figxit_last
    _figxit_hook
end

function _figxit_cancel --on-event fish_cancel
    set _figxit_last
    set _figxit_painted 0
    test -n "$_figxit_pid" -a -d "$_figxit_dir"; and echo 0 >$_figxit_dir/shown
    _figxit_send L
end

function _figxit_exit --on-event fish_exit
    _figxit_send q
    _figxit_watch 0
end

function _figxit_bind_mode --on-variable fish_bind_mode
    test $_figxit_bound -eq 1 -a "$fish_bind_mode" != insert -a "$_figxit_mode" = insert; and _figxit_clear
end
