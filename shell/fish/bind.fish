function _figxit_bind
    set -g _figxit_mode default
    set -l mode
    test "$fish_key_bindings" = fish_vi_key_bindings; and set _figxit_mode insert; and set mode -M insert
    set -l edit "''" space shift-space '\;' '\|' '\&' '\>' '\<' '\)' alt-enter shift-enter backspace shift-backspace ctrl-h delete ctrl-w alt-backspace ctrl-alt-h alt-d ctrl-u ctrl-k ctrl-y ctrl-z ctrl-_ left right ctrl-b ctrl-f alt-b alt-f alt-left alt-right home end ctrl-a ctrl-e ctrl-p ctrl-n
    set -l found
    for line in (bind --preset) (bind --user)
        string match -q -- '*_figxit_*' $line; and continue
        set -l part (string replace -r -- '^bind (?:--preset |--user )?(?:-M (\S+) )?(?:-m (\S+) )?(\S+) (.+)$' '$1'\x1f'$2'\x1f'$3'\x1f'$4' $line | string split \x1f)
        test (count $part) -eq 4; or continue
        test "$part[1]" = $_figxit_mode; or test -z "$part[1]" -a $_figxit_mode = default; or continue
        set -l key $part[3]
        set -l rest $part[4]
        set -l sets
        test -n "$part[2]"; and set sets -m $part[2]
        set -l at (contains -i -- $key $_figxit_keys)
        if test -n "$at"
            set -l handler (string split ' ' -- $_figxit_handlers[$at])
            set -g _figxit_orig_(string escape --style=var -- $key) $rest
            set -a found $key
            bind $mode $sets $key "_figxit_$handler[1] $key $handler[2]"
        else if test "$key" = ctrl-l; and string match -q -r -- '(^| )clear-screen( |$)' $rest
            string match -q -- 'bind --preset *' $line; and bind --user $mode ctrl-l >/dev/null 2>&1; and continue
            eval "bind $mode $sets $key $rest _figxit_clear"
        else if contains -- $key $edit; and not string match -q -r -- '(^| )execute( |$)' $rest
            eval "bind $mode $sets $key $rest _figxit_hook"
        end
    end
    set -l at 0
    for key in $_figxit_keys
        set at (math $at + 1)
        contains -- $key $found; and continue
        set -l handler (string split ' ' -- $_figxit_handlers[$at])
        set -g _figxit_orig_(string escape --style=var -- $key)
        bind $mode $key "_figxit_$handler[1] $key $handler[2]"
    end
end
