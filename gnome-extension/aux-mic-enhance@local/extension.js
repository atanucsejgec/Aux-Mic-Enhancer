// Aux Mic Enhance: GNOME top-bar button + Page Up voice typing + Page Down screen text (Screen Lens).
//
//  * Click the mic icon  -> switch the enhanced aux mic on/off (runs ~/.local/bin/aux-mic-toggle).
//  * Press Page Up        -> start voice typing: runs ~/.local/bin/voice-type and types every phrase
//                            it hears into the focused window. Press Page Up again to stop.
//  * Press Page Down      -> take a screenshot of the whole screen and open ~/.local/bin/screen-lens on it:
//                            all the text on screen becomes selectable, like Google Lens. Page Down again
//                            (or Esc) closes it.
//
// Background behind the icon: orange = voice typing is getting ready or finishing (wait), one short red
// flash = ready, speak now. Otherwise none; a mic with sound waves means it is on.
import GObject from 'gi://GObject';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

const UNIT_NAME = 'aux-mic-enhanced.service';
const HOME_BIN = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin']);
const TOGGLE = GLib.build_filenamev([HOME_BIN, 'aux-mic-toggle']);
const VOICE_TYPE = GLib.build_filenamev([HOME_BIN, 'voice-type']);
const SCREEN_LENS = GLib.build_filenamev([HOME_BIN, 'screen-lens']);
const HOTKEY = 'Page_Up';
const LENS_HOTKEY = 'Page_Down';
const READY_FLASH_MS = 2000;
const PILL = 'border-radius: 12px; padding: 2px 7px;';

const Indicator = GObject.registerClass(
class AuxMicIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'Aux Mic Enhance', true);
        this._icon = new St.Icon({icon_name: 'audio-input-microphone-symbolic', style_class: 'system-status-icon'});
        // Own box behind the icon: panel themes recolour icons, but leave this background alone.
        this._pill = new St.Bin({child: this._icon, y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._pill);
        this._busy = false;
        this._on = false;
        this._dictation = null;      // {proc, stdout, cancel}
        this._dictState = null;      // 'busy' (wait) | 'listening' (speak now)
        this._typedOnce = false;
        this._lens = null;           // running screen-lens process
        this._lensBusy = false;      // screenshot being taken

        this.connect('button-press-event', () => { this._onClick(); return Clutter.EVENT_STOP; });
        this.connect('touch-event', (_a, ev) => {
            if (ev.type() === Clutter.EventType.TOUCH_BEGIN) this._onClick();
            return Clutter.EVENT_STOP;
        });

        const bus = Gio.DBus.session;
        bus.call('org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager',
            'Subscribe', null, null, Gio.DBusCallFlags.NONE, -1, null, () => {});
        this._sub = bus.signal_subscribe('org.freedesktop.systemd1', 'org.freedesktop.DBus.Properties',
            'PropertiesChanged', '/org/freedesktop/systemd1/unit/aux_2dmic_2denhanced_2eservice', null,
            Gio.DBusSignalFlags.NONE, () => this._refresh());
        this._refresh();
        this._grabHotkey();
    }

    // ---------- Page Up / Page Down ----------
    _grabHotkey() {
        this._actions = new Map();   // action id -> handler
        for (const [key, handler] of [[HOTKEY, () => this._toggleDictation()], [LENS_HOTKEY, () => this._toggleLens()]]) {
            const action = global.display.grab_accelerator(key, Meta.KeyBindingFlags.NONE);
            if (action === Meta.KeyBindingAction.NONE) {
                Main.notify('Aux Mic Enhance', `Could not take over the ${key} key (another app is using it).`);
                continue;
            }
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action),
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
            this._actions.set(action, handler);
        }
        this._accelId = global.display.connect('accelerator-activated', (_d, action) => {
            this._actions.get(action)?.();
        });
    }

    _releaseHotkey() {
        if (this._accelId) global.display.disconnect(this._accelId);
        this._accelId = 0;
        for (const action of this._actions?.keys() ?? []) {
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NONE);
            global.display.ungrab_accelerator(action);
        }
        this._actions = null;
    }

    // ---------- screen text (Page Down) ----------
    _toggleLens() {
        if (this._lens) { this._lens.send_signal(15); return; }   // Page Down again closes it
        if (!this._lensBusy) this._startLens().catch(e => Main.notify('Screen Lens', e.message));
    }

    async _startLens() {
        if (!GLib.file_test(SCREEN_LENS, GLib.FileTest.IS_EXECUTABLE))
            throw new Error(`${SCREEN_LENS} is not installed (run install.sh in the Screen Lens folder).`);
        this._lensBusy = true;
        try {
            // whole screen, without the mouse pointer; screen-lens deletes the file once it has read it
            const path = GLib.build_filenamev([GLib.get_user_runtime_dir(), `screen-lens-${Date.now()}.png`]);
            const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
            try {
                await new Shell.Screenshot().screenshot(false, stream);
            } finally {
                stream.close(null);
            }
            const proc = Gio.Subprocess.new([SCREEN_LENS, path, '--delete'],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            this._lens = proc;
            proc.wait_async(null, () => {
                if (this._lens === proc) this._lens = null;
                if (GLib.file_test(path, GLib.FileTest.EXISTS)) GLib.unlink(path);
            });
        } finally {
            this._lensBusy = false;
        }
    }

    // ---------- voice typing ----------
    _toggleDictation() {
        if (this._dictation) this._stopDictation();
        else this._startDictation();
    }

    _startDictation() {
        let proc;
        try {
            proc = Gio.Subprocess.new([VOICE_TYPE],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            Main.notify('Voice typing', `Could not start ${VOICE_TYPE}: ${e.message}`);
            return;
        }
        const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe(), close_base_stream: true});
        const d = {proc, stdout, cancel: new Gio.Cancellable()};
        this._dictation = d;
        this._typedOnce = false;
        this._stopping = false;
        this._dictState = 'busy';       // until the engine says the mic is ready
        this._show();
        this._readLine(d);
        proc.wait_async(null, () => {
            if (this._dictation === d) {
                this._dictation = null;
                this._dictState = null;
                this._endFlash();
                this._show();
            }
        });
    }

    _stopDictation() {
        // SIGTERM: the engine finishes the phrase you were saying, types it, then exits
        if (!this._dictation) return;
        this._stopping = true;
        this._dictation.proc.send_signal(15);
        this._dictState = 'busy';
        this._endFlash();
        this._show();
    }

    _readLine(d) {
        d.stdout.read_line_async(GLib.PRIORITY_DEFAULT, d.cancel, (s, res) => {
            let line;
            try { [line] = s.read_line_finish_utf8(res); } catch { line = null; }
            if (line === null) return;   // end of output
            this._onEngineLine(line);
            this._readLine(d);
        });
    }

    _onEngineLine(line) {
        const sp = line.indexOf(' ');
        const kind = sp < 0 ? line : line.slice(0, sp);
        const msg = sp < 0 ? '' : line.slice(sp + 1);
        if (kind === 'TEXT' && msg) {
            this._typeText((this._typedOnce ? ' ' : '') + msg);
            this._typedOnce = true;
        } else if (kind === 'STATUS' && msg === 'listening') {
            // Ready: red until it is stopped. "transcribing" is ignored on purpose, because it keeps
            // listening meanwhile. After Page Up stops it, stay orange until the last phrase is typed.
            // The engine repeats "listening" after every phrase; only the first one flashes red.
            if (this._dictation && !this._stopping && this._dictState !== 'listening') {
                this._dictState = 'listening';
                this._flashReady();
            }
        } else if (kind === 'ERROR') {
            Main.notify('Voice typing', msg);
        }
    }

    _flashReady() {
        this._endFlash();
        this._flashId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, READY_FLASH_MS, () => {
            this._flashId = 0;
            this._show();
            return GLib.SOURCE_REMOVE;
        });
        this._show();
    }

    _endFlash() {
        if (this._flashId) GLib.source_remove(this._flashId);
        this._flashId = 0;
    }

    _typeText(text) {
        // Prefer the input-method path (exact text, any language) when the focused app supports it,
        // otherwise press the keys through a virtual keyboard.
        const im = Main.inputMethod;
        if (im && im.currentFocus) {
            try { im.commit(text); return; } catch { /* fall back to key presses */ }
        }
        if (!this._vkbd) {
            const seat = Clutter.get_default_backend().get_default_seat();
            this._vkbd = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        let t = GLib.get_monotonic_time();
        for (const ch of text) {
            const keyval = Clutter.unicode_to_keysym(ch.codePointAt(0));
            this._vkbd.notify_keyval(t++, keyval, Clutter.KeyState.PRESSED);
            this._vkbd.notify_keyval(t++, keyval, Clutter.KeyState.RELEASED);
        }
    }

    // ---------- icon / enhance on-off ----------
    _onClick() {
        if (this._dictation) { this._stopDictation(); return; }
        this._toggleEnhance();
    }

    _refresh() {
        Gio.DBus.session.call('org.freedesktop.systemd1', '/org/freedesktop/systemd1',
            'org.freedesktop.systemd1.Manager', 'GetUnit', new GLib.Variant('(s)', [UNIT_NAME]),
            null, Gio.DBusCallFlags.NONE, -1, null, (bus, res) => {
                let path;
                try { [path] = bus.call_finish(res).deepUnpack(); } catch { this._on = false; this._show(); return; }
                bus.call('org.freedesktop.systemd1', path, 'org.freedesktop.DBus.Properties', 'Get',
                    new GLib.Variant('(ss)', ['org.freedesktop.systemd1.Unit', 'ActiveState']),
                    null, Gio.DBusCallFlags.NONE, -1, null, (b, r) => {
                        try {
                            const s = b.call_finish(r).deepUnpack()[0].deepUnpack();
                            this._on = s === 'active' || s === 'activating';
                        } catch { this._on = false; }
                        this._show();
                    });
            });
    }

    _show() {
        let color, name;
        if (this._dictState === 'listening') [color, name] = [this._flashId ? '#e01b24' : null, 'Voice typing: speak now'];
        else if (this._dictState === 'busy') [color, name] = ['#e66100', 'Voice typing: please wait'];
        else [color, name] = [null, this._on ? 'Aux Mic Enhance: on' : 'Aux Mic Enhance: off'];
        this._icon.icon_name = this._dictState || this._on ? 'audio-input-microphone-high-symbolic' : 'audio-input-microphone-symbolic';
        this._icon.set_style(color ? 'color: #ffffff;' : null);
        this._pill.set_style(PILL + (color ? ` background-color: ${color};` : ''));
        this.accessible_name = name;
    }

    _toggleEnhance() {
        if (this._busy) return;
        this._busy = true;
        const want = this._on ? 'off' : 'on';
        this._on = !this._on;
        this._show();
        try {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.setenv('AUX_MIC_QUIET', '1', true);
            const proc = launcher.spawnv([TOGGLE, want]);
            proc.wait_async(null, () => { this._busy = false; this._refresh(); });
        } catch (e) {
            this._busy = false;
            Main.notify('Aux Mic Enhance', `Could not run ${TOGGLE}: ${e.message}`);
            this._refresh();
        }
    }

    destroy() {
        this._endFlash();
        this._releaseHotkey();
        if (this._dictation) {
            this._dictation.cancel.cancel();
            this._dictation.proc.send_signal(15);
            this._dictation = null;
        }
        this._lens?.send_signal(15);
        this._lens = null;
        if (this._sub) Gio.DBus.session.signal_unsubscribe(this._sub);
        this._sub = null;
        this._vkbd = null;
        super.destroy();
    }
});

export default class AuxMicEnhanceExtension extends Extension {
    enable() {
        this._indicator = new Indicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }
    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
