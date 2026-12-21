import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const API = 1;
const LARGEST = 4096;
const FADE_MS = 80;
const INTERFACE = `<node>
  <interface name="org.figxit.Shell">
    <method name="Version"><arg type="u" direction="out"/></method>
    <method name="ActiveWindow"><arg type="s" direction="out"/></method>
    <method name="Show">
      <arg type="ay" direction="in" name="pixels"/>
      <arg type="i" direction="in" name="pixelWidth"/>
      <arg type="i" direction="in" name="pixelHeight"/>
      <arg type="i" direction="in" name="stride"/>
      <arg type="i" direction="in" name="x"/>
      <arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="width"/>
      <arg type="i" direction="in" name="height"/>
    </method>
    <method name="Hide"/>
    <signal name="WindowChanged"><arg type="s"/></signal>
  </interface>
</node>`;

export default class FigxitExtension extends Extension {
    enable() {
        this._window = null;
        this._windowSignals = [];
        this._list = null;
        this._caller = null;
        this._callerWatch = 0;
        this._service = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._service.export(Gio.DBus.session, '/org/figxit/Shell');
        this._focusSignal = global.display.connect('notify::focus-window', () => this._watch());
        this._watch();
    }

    disable() {
        global.display.disconnect(this._focusSignal);
        this._unwatch();
        this._forgetCaller();
        this._service.unexport();
        this._service = null;
        this._list?.destroy();
        this._list = null;
    }

    Version() {
        return API;
    }

    ActiveWindow() {
        return this._describe();
    }

    ShowAsync(params, invocation) {
        const [, pixelWidth, pixelHeight, stride, x, y, width, height] = params;
        const pixels = invocation.get_parameters().get_child_value(0).get_data_as_bytes();
        const sane = pixelWidth > 0 && pixelHeight > 0 && pixelWidth <= LARGEST && pixelHeight <= LARGEST &&
            stride >= pixelWidth * 4 && pixels.get_size() >= stride * pixelHeight &&
            width > 0 && height > 0 && width <= pixelWidth && height <= pixelHeight;
        if (!sane) {
            invocation.return_dbus_error('org.figxit.Shell.Error.Invalid', 'The image does not match its size');
            return;
        }
        const opening = !this._list?.visible;
        if (!this._list) {
            this._list = new St.Widget({reactive: false});
            Main.layoutManager.uiGroup.add_child(this._list);
        }
        const content = St.ImageContent.new_with_preferred_size(width, height);
        const context = global.stage.context.get_backend().get_cogl_context();
        content.set_bytes(context, pixels, Cogl.PixelFormat.BGRA_8888_PRE, pixelWidth, pixelHeight, stride);
        this._list.set_content(content);
        this._list.set_position(x, y);
        this._list.set_size(width, height);
        if (opening) {
            this._list.opacity = 0;
            this._list.show();
            this._list.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
        this._followCaller(invocation.get_sender());
        invocation.return_value(null);
    }

    Hide() {
        this._list?.hide();
    }

    _followCaller(sender) {
        if (sender === this._caller) return;
        this._forgetCaller();
        this._caller = sender;
        this._callerWatch = Gio.bus_watch_name_on_connection(Gio.DBus.session, sender, Gio.BusNameWatcherFlags.NONE, null, () => this.Hide());
    }

    _forgetCaller() {
        if (this._callerWatch) Gio.bus_unwatch_name(this._callerWatch);
        this._callerWatch = 0;
        this._caller = null;
    }

    _watch() {
        this._unwatch();
        this._list?.hide();
        this._window = global.display.focus_window;
        if (this._window) {
            const send = () => this._send();
            this._windowSignals = ['position-changed', 'size-changed'].map(name => this._window.connect(name, send));
            this._windowSignals.push(this._window.connect('unmanaged', () => this._watch()));
        }
        this._send();
    }

    _unwatch() {
        for (const id of this._windowSignals) this._window?.disconnect(id);
        this._windowSignals = [];
        this._window = null;
    }

    _describe() {
        const window = this._window;
        if (!window) return '';
        const frame = window.get_frame_rect();
        const monitor = window.get_monitor();
        return JSON.stringify({
            id: String(window.get_id()),
            pid: window.get_pid(),
            appId: window.get_wm_class() ?? '',
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
            output: '',
            scale: monitor >= 0 ? global.display.get_monitor_scale(monitor) : 0,
        });
    }

    _send() {
        this._service?.emit_signal('WindowChanged', new GLib.Variant('(s)', [this._describe()]));
    }
}
