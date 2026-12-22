// Aux Mic Enhance: GNOME top-bar button + Page Up voice typing + Page Down screen text (Screen Lens).
//
//  * Click the mic icon  -> switch the enhanced aux mic on/off (runs ~/.local/bin/aux-mic-toggle).
//  * Press Page Up        -> start voice typing: runs ~/.local/bin/voice-type and types every phrase
//                            it hears into the focused window (typist.js). Press Page Up again, or say
//                            "stop listening", to stop.
//  * Hold Page Up         -> a popup to choose the engine and language (Whisper on this computer, or Google
//                            Gemini for Bengali, Hindi and others), or to get English whatever you speak, and
//                            to enter the Gemini API key.
//                            Right click on the icon opens it too. VOICE_KEY=Page_Down in
//                            ~/.config/voice-type.conf swaps the two keys.
//  * Press Page Down      -> take a screenshot of the whole screen and open ~/.local/bin/screen-lens on it:
//                            all the text on screen becomes selectable, like Google Lens. Page Down again
//                            (or Esc) closes it. Page Down is only taken over when screen-lens is installed.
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
import {hotkeys} from './modes.js';
import {Chooser, CONF_FILE as VOICE_CONF, readText, savedKey} from './chooser.js';
import {Typist} from './typist.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

const UNIT_NAME = 'aux-mic-enhanced.service';
const HOME_BIN = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin']);
// installed by install.sh (~/.local/bin) or by the .deb package (/usr/bin)
const program = name => {
    const own = GLib.build_filenamev([HOME_BIN, name]);
    return GLib.file_test(own, GLib.FileTest.IS_EXECUTABLE) ? own : `/usr/bin/${name}`;
};
const TOGGLE = program('aux-mic-toggle');
const VOICE_TYPE = program('voice-type');
const SCREEN_LENS = GLib.build_filenamev([HOME_BIN, 'screen-lens']);
const SETTLE_MS = 250;
const HOLD_MS = 500;          // the voice typing key held this long opens the popup
const READY_FLASH_MS = 2000;
const PILL = 'border-radius: 12px; padding: 2px 7px;';
const EARLY_STOP_MS = 3000;   // longest wait for the engine's first line before a stop is sent anyway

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
        this._dictation = null;      // {proc, stdout, cancel, alive, stopWanted, stopTimer, over, told}
        this._dictState = null;      // 'busy' (wait) | 'listening' (speak now)
        this._stopping = false;      // it is finishing the last phrase
        this._typist = new Typist();
        this._destroyed = false;
        this._lens = null;           // running screen-lens process
        this._lensBusy = false;      // screenshot being taken
        this._chooser = null;        // the open popup
        this._settleId = 0;          // timer after the popup was closed
        this._holdWasDictating = false;
        this._holdId = 0;            // timer while the voice typing key is down
        this._startOnRelease = false;
        this._resume = false;        // start dictating again when the last phrase is typed and the popup is closed

        this.connect('destroy', () => this._end());      // switched off, or the shell ends
        this.connect('button-press-event', (_a, ev) => {
            if (ev.get_button() === Clutter.BUTTON_SECONDARY) this._openChooser();
            else this._onClick();
            return Clutter.EVENT_STOP;
        });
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
        this._grabHotkeys();
    }

    // ---------- Page Up / Page Down ----------
    _grabHotkeys() {
        this._actions = new Map();   // action id -> handler
        this._voiceAction = 0;
        // the shell tells us when the key is released (recent GNOME versions); without that there is no
        // "hold", and the popup opens with a right click on the icon
        this._knowsRelease = Meta.KeyBindingFlags.TRIGGER_RELEASE !== undefined;
        this._grabVoiceKey();
        // Without Screen Lens, Page Down stays a normal key (install it, then log out and in once)
        if (GLib.file_test(SCREEN_LENS, GLib.FileTest.IS_EXECUTABLE))
            this._grab(hotkeys(readText(VOICE_CONF))[1], 0, () => this._toggleLens());
        this._accelId = global.display.connect('accelerator-activated', (_d, action) => {
            this._actions.get(action)?.();
        });
        this._releaseId = this._knowsRelease
            ? global.display.connect('accelerator-deactivated', (_d, action) => {
                if (action === this._voiceAction) this._onVoiceKeyUp();
            }) : 0;
    }

    _grabVoiceKey() {
        // Voice typing not set up (no Whisper, no Gemini key): its key stays a normal key
        if (this._voiceAction || !GLib.file_test(VOICE_CONF, GLib.FileTest.EXISTS) && !savedKey()) return;
        this._voiceAction = this._grab(hotkeys(readText(VOICE_CONF))[0],
            this._knowsRelease ? Meta.KeyBindingFlags.TRIGGER_RELEASE : 0, () => this._onVoiceKeyDown());
    }

    /** Take over a key everywhere. Returns its action id, 0 if it can't be had. */
    _grab(key, flags, handler) {
        // IGNORE_AUTOREPEAT: holding the key down is one press, not start-stop-start-stop
        const action = global.display.grab_accelerator(key, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT | flags);
        if (action === Meta.KeyBindingAction.NONE) {
            Main.notify('Aux Mic Enhance', `Could not take over the ${key} key (another app is using it).`);
            return 0;
        }
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action),
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
        this._actions.set(action, handler);
        return action;
    }

    /** Is voice typing listening? (Not while it only finishes the last phrase.) */
    get _listening() {
        return !!this._dictation && !this._stopping;
    }

    _onVoiceKeyDown() {
        if (this._chooser) return;
        if (!this._knowsRelease) { this._toggleDictation(); return; }
        // Stopping happens at once. Starting waits for the release, because it may become a "hold".
        this._startOnRelease = !this._listening;
        this._holdWasDictating = this._listening;
        this._stopDictation();
        this._endHold();
        this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => {
            this._holdId = 0;
            this._openChooser();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onVoiceKeyUp() {
        if (!this._holdId) return;       // it was a hold: the popup is open
        this._holdWasDictating = false;
        this._endHold();
        if (this._startOnRelease) this._toggleDictation();
    }

    _chooserClosed() {
        this._chooser = null;
        if (this._destroyed) return;
        // give the window a moment to get the keyboard back, then type what was finished meanwhile
        this._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settleId = 0;
            this._grabVoiceKey();        // the first Gemini key may just have been entered
            this._typist.hold(false);
            this._resumeDictation();
            return GLib.SOURCE_REMOVE;
        });
    }

    _resumeDictation() {
        // the last phrase of the old engine may still be on its way: then its end calls this again
        if (!this._resume || this._destroyed || this._chooser || this._settleId || this._dictation) return;
        this._startDictation(true);
    }

    _endHold() {
        if (this._holdId) GLib.source_remove(this._holdId);
        this._holdId = 0;
    }

    _openChooser() {
        if (this._chooser) return;
        // Opened while dictating: stop, and go on with the new choice when the popup is closed
        this._resume ||= this._listening || this._holdWasDictating;
        this._holdWasDictating = false;
        this._stopDictation();
        const chooser = new Chooser(VOICE_TYPE);
        this._chooser = chooser;
        this._typist.hold(true);
        chooser.connect('destroy', () => { if (this._chooser === chooser) this._chooserClosed(); });
        if (!chooser.open()) chooser.destroy();      // something else has the keyboard (e.g. the lock screen)
    }

    _releaseHotkey() {
        if (this._accelId) global.display.disconnect(this._accelId);
        this._accelId = 0;
        if (this._releaseId) global.display.disconnect(this._releaseId);
        this._releaseId = 0;
        for (const action of this._actions?.keys() ?? []) {
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NONE);
            global.display.ungrab_accelerator(action);
        }
        this._actions = null;
        this._voiceAction = 0;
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
        if (this._listening) this._stopDictation();
        // the last phrase is still being typed: start again right after it (or not, if pressed once more)
        else if (this._dictation) this._resume = !this._resume;
        else this._startDictation();
    }

    /** goOn = in the same text as before */
    _startDictation(goOn = false) {
        this._resume = false;
        let proc;
        try {
            proc = Gio.Subprocess.new([VOICE_TYPE],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            Main.notify('Voice typing', `Could not start ${VOICE_TYPE}: ${e.message}`);
            return;
        }
        const stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe(), close_base_stream: true});
        const d = {proc, stdout, cancel: new Gio.Cancellable(), alive: false, stopWanted: false, stopTimer: 0};
        this._dictation = d;
        this._typist.start(goOn);
        this._stopping = false;
        this._dictState = 'busy';       // until the engine says the mic is ready
        this._show();
        this._readLine(d);
        proc.wait_async(null, () => {
            this._clearStopTimer(d);
            this._tellFailure(d);
            if (this._dictation === d) {
                this._dictation = null;
                this._dictState = null;
                this._endFlash();
                this._typist.endWords();
                this._show();
                this._resumeDictation();
            }
        });
    }

    /** The engine ends with an error, but could not say which one (a broken installation). */
    _tellFailure(d) {
        d.over = (d.over ?? 0) + 1;      // called twice: when it has ended, and when all it said is read
        if (d.over < 2 || d.told || d.cancel.is_cancelled()) return;
        if (d.proc.get_if_exited() && d.proc.get_exit_status() !== 0)
            Main.notify('Voice typing', `It ended with an error. To see which one, run ${VOICE_TYPE} in a terminal.`);
    }

    _stopDictation() {
        // SIGTERM: the engine finishes the phrase you were saying, types it, then exits
        const d = this._dictation;
        if (!this._listening) return;
        this._stopping = true;
        this._dictState = 'busy';
        this._endFlash();
        this._show();
        if (d.alive) {
            d.proc.send_signal(15);
        } else {
            // Stopped right after starting: a signal now could kill the engine before it is able to
            // clean up (mic left on). Send it when its first line arrives; after 3 s in any case.
            d.stopWanted = true;
            d.stopTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EARLY_STOP_MS, () => {
                d.stopTimer = 0;
                d.proc.send_signal(15);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _clearStopTimer(d) {
        if (d.stopTimer) GLib.source_remove(d.stopTimer);
        d.stopTimer = 0;
    }

    _readLine(d) {
        d.stdout.read_line_async(GLib.PRIORITY_DEFAULT, d.cancel, (s, res) => {
            let line;
            try { [line] = s.read_line_finish_utf8(res); } catch { line = null; }
            if (line === null) {         // end of output
                this._tellFailure(d);
                return;
            }
            if (!d.alive) {
                d.alive = true;          // the engine is running and understands the stop signal
                if (d.stopWanted) {
                    this._clearStopTimer(d);
                    d.proc.send_signal(15);
                }
            }
            this._onEngineLine(d, line);
            this._readLine(d);
        });
    }

    _onEngineLine(d, line) {
        if (line === 'STATUS listening') {
            // Ready. The engine repeats it after every phrase; only the first one flashes red. After a stop the
            // icon stays orange until the last phrase is typed.
            if (this._listening && this._dictState !== 'listening') {
                this._dictState = 'listening';
                this._flashReady();
            }
        } else if (line.startsWith('ERROR ')) {
            d.told = true;
            Main.notify('Voice typing', line.slice(6));
        } else {
            this._typist.obey(line);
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
        if (this._destroyed) return;   // a late answer from systemd after the extension was switched off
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
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE});
            launcher.setenv('AUX_MIC_QUIET', '1', true);
            const proc = launcher.spawnv([TOGGLE, want]);
            proc.wait_async(null, () => { this._busy = false; this._refresh(); });
            proc.communicate_utf8_async(null, null, (_p, res) => {
                if (proc.get_successful() || this._destroyed) return;
                let said = '';
                try { said = proc.communicate_utf8_finish(res)[1].trim().split('\n').at(-1); } catch { /* not text */ }
                Main.notify('Aux Mic Enhance', said || `Could not switch it ${want}.`);
            });
        } catch (e) {
            this._busy = false;
            Main.notify('Aux Mic Enhance', `Could not run ${TOGGLE}: ${e.message}`);
            this._refresh();
        }
    }

    _end() {
        this._destroyed = true;
        this._resume = false;
        this._typist.destroy();
        this._endFlash();
        this._endHold();
        if (this._settleId) GLib.source_remove(this._settleId);
        this._settleId = 0;
        this._chooser?.destroy();
        this._chooser = null;
        this._releaseHotkey();
        if (this._dictation) {
            this._clearStopTimer(this._dictation);
            this._dictation.cancel.cancel();
            this._dictation.proc.send_signal(15);
            this._dictation = null;
        }
        this._lens?.send_signal(15);
        this._lens = null;
        if (this._sub) Gio.DBus.session.signal_unsubscribe(this._sub);
        this._sub = null;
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
