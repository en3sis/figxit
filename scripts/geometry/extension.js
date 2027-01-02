import Shell from 'gi://Shell';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class Capture extends Extension {
    enable() {
        const file = name => Gio.File.new_for_path(GLib.get_home_dir() + '/' + name);
        this.timer = GLib.timeout_add(0, 200, () => {
            Main.overview.hide();
            if (file('split').query_exists(null)) {
                file('split').delete(null);
                this.keys ??= Clutter.get_default_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
                for (const state of [1, 0])
                    this.keys.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_F9, state);
            }
            if (file('capture').query_exists(null)) {
                file('capture').delete(null);
                const stream = file('screen.tmp').replace(null, false, 0, null);
                const shot = new Shell.Screenshot();
                shot.screenshot(false, stream, () => {
                    stream.close(null);
                    file('screen.tmp').move(file('screen.png'), Gio.FileCopyFlags.NONE, null, null);
                });
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        GLib.source_remove(this.timer);
        this.keys = null;
    }
}
