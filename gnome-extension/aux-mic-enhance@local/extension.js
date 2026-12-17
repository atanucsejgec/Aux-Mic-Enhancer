// Aux Mic Enhance: GNOME top-bar button + Page Up voice typing + Page Down screen text (Screen Lens).
//
//  * Click the mic icon  -> switch the enhanced aux mic on/off (runs ~/.local/bin/aux-mic-toggle).
//  * Press Page Up        -> start voice typing: runs ~/.local/bin/voice-type and types every phrase
//                            it hears into the focused window. Press Page Up again to stop.
//                            "new line" / "new paragraph" start a new line, "scratch that" deletes the last
//                            phrase, "clear" the last word ("clear two", "clear all"), "enter", "send" or "done" on its own presses the real Enter key.
//  * Hold Page Up         -> a popup to choose the engine and language (Whisper on this computer, or Google
//                            Gemini for Bengali, Hindi and others) and to enter the Gemini API key.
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
import IBus from 'gi://IBus';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {putBack, takeBack} from './takeback.js';
import {hotkeys} from './modes.js';
import {Chooser, CONF_FILE as VOICE_CONF, readText} from './chooser.js';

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
const UNDO_DEPTH = 500;       // how many typed phrases "scratch that" and "clear all" can take back
const ERASE_KEYS = 25;        // Backspaces sent at once when deleting a long text...
const ERASE_PAUSE_MS = 20;    // ...and the pause between two such bursts, so that apps can keep up
const SELECT_ALL_TERMINALS = /ptyxis|console|kgx/i;   // terminals where Ctrl+Shift+A selects all
const ERASE_CHECK_MS = 150;  // after this time an app has removed the text it was asked to remove
const PASTE_MAX = 20000;      // "paste" types at most this many characters of the copied text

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
        this._dictation = null;      // {proc, stdout, cancel, alive, stopWanted, stopTimer}
        this._dictState = null;      // 'busy' (wait) | 'listening' (speak now)
        this._needSpace = false;     // put a space before the next phrase
        this._steps = [];            // what was deleted, newest last, for "undo"
        this._typed = [];            // what voice typing typed, newest last: {win, text, needSpace}
        this._eraseId = 0;           // timer while a long text is being deleted
        this._clipBusy = false;      // the clipboard is being read or set for "copy" / "paste"
        this._waiting = [];          // engine lines that came in meanwhile
        this._spokenWin = null;      // window that had the focus when the current phrase was finished
        this._destroyed = false;
        this._lens = null;           // running screen-lens process
        this._lensBusy = false;      // screenshot being taken
        this._chooser = null;        // the open popup
        this._settleId = 0;          // timer after the popup was closed
        this._holdWasDictating = false;
        this._holdId = 0;            // timer while the voice typing key is down
        this._startOnRelease = false;
        this._resume = false;        // go on dictating after the popup is closed
        this._partWin = null;        // window that shows the words of an unfinished phrase (Gemini Live)
        this._bubble = null;         // the same at the bottom of the screen, for apps that can't show them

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
        // "scratch that" may only delete our own text: forget it as soon as another window gets the focus
        this._focusId = global.display.connect('notify::focus-window', () => {
            this._typed = [];
            this._steps = [];
            this._selectedIn = null;
            this._showPart('');
            this._endErase();        // never press Backspace in another window
        });
        this._refresh();
        this._grabHotkey();
    }

    // ---------- Page Up / Page Down ----------
    _grabHotkey() {
        this._actions = new Map();   // action id -> handler
        // Voice typing not set up (no Whisper): its key stays a normal key
        const keys = [];
        const [voiceKey, lensKey] = hotkeys(readText(VOICE_CONF));
        this._voiceAction = 0;
        // the shell tells us when the key is released (recent GNOME versions); without that there is no
        // "hold", and the popup opens with a right click on the icon
        this._knowsRelease = Meta.KeyBindingFlags.TRIGGER_RELEASE !== undefined;
        if (GLib.file_test(VOICE_CONF, GLib.FileTest.EXISTS))
            keys.push([voiceKey, () => this._onVoiceKeyDown()]);
        // Without Screen Lens, Page Down stays a normal key (install it, then log out and in once)
        if (GLib.file_test(SCREEN_LENS, GLib.FileTest.IS_EXECUTABLE))
            keys.push([lensKey, () => this._toggleLens()]);
        for (const [key, handler] of keys) {
            // IGNORE_AUTOREPEAT: holding the key down is one press, not start-stop-start-stop
            const voice = key === voiceKey;
            const action = global.display.grab_accelerator(key, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT |
                (voice && this._knowsRelease ? Meta.KeyBindingFlags.TRIGGER_RELEASE : 0));
            if (action === Meta.KeyBindingAction.NONE) {
                Main.notify('Aux Mic Enhance', `Could not take over the ${key} key (another app is using it).`);
                continue;
            }
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action),
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
            this._actions.set(action, handler);
            if (voice) this._voiceAction = action;
        }
        this._accelId = global.display.connect('accelerator-activated', (_d, action) => {
            this._actions.get(action)?.();
        });
        this._releaseId = this._knowsRelease
            ? global.display.connect('accelerator-deactivated', (_d, action) => {
                if (action === this._voiceAction) this._onVoiceKeyUp();
            }) : 0;
    }

    _onVoiceKeyDown() {
        if (this._chooser) return;
        if (!this._knowsRelease) { this._toggleDictation(); return; }
        // Stopping happens at once. Starting waits for the release, because it may become a "hold".
        this._startOnRelease = !this._dictation;
        this._holdWasDictating = !!this._dictation;
        this._resume = false;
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
        if (this._startOnRelease && !this._dictation) this._startDictation();
    }

    _chooserClosed() {
        this._chooser = null;
        if (this._destroyed) return;
        // give the window a moment to get the keyboard back, then type what was finished meanwhile
        this._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settleId = 0;
            this._flushWaiting();
            this._resumeDictation();
            return GLib.SOURCE_REMOVE;
        });
    }

    _resumeDictation() {
        // the last phrase of the old engine may still be on its way: then its end calls this again
        if (!this._resume || this._destroyed || this._chooser || this._settleId || this._dictation) return;
        this._resume = false;
        const needSpace = this._needSpace;
        this._startDictation();
        this._needSpace = needSpace;     // it goes on in the same text
    }

    _endHold() {
        if (this._holdId) GLib.source_remove(this._holdId);
        this._holdId = 0;
    }

    _openChooser() {
        if (this._chooser) return;
        // Opened while dictating: stop, and go on with the new choice when the popup is closed
        this._resume = !!this._dictation || this._holdWasDictating;
        this._holdWasDictating = false;
        this._stopDictation();
        const chooser = new Chooser(VOICE_TYPE);
        this._chooser = chooser;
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
        const d = {proc, stdout, cancel: new Gio.Cancellable(), alive: false, stopWanted: false, stopTimer: 0};
        this._dictation = d;
        this._needSpace = false;
        this._typed = [];
        this._steps = [];                // what was deleted, for "undo"
        this._selectedIn = null;
        this._spokenWin = null;
        this._stopping = false;
        this._dictState = 'busy';       // until the engine says the mic is ready
        this._show();
        this._readLine(d);
        proc.wait_async(null, () => {
            this._clearStopTimer(d);
            if (this._dictation === d) {
                this._dictation = null;
                this._dictState = null;
                this._endFlash();
                this._showPart('');
                this._show();
                this._resumeDictation();
            }
        });
    }

    _stopDictation() {
        // SIGTERM: the engine finishes the phrase you were saying, types it, then exits
        const d = this._dictation;
        if (!d) return;
        this._stopping = true;
        this._dictState = 'busy';
        this._endFlash();
        this._show();
        if (d.alive) {
            d.proc.send_signal(15);
        } else if (!d.stopWanted) {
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
            if (line === null) return;   // end of output
            if (!d.alive) {
                d.alive = true;          // the engine is running and understands the stop signal
                if (d.stopWanted) {
                    this._clearStopTimer(d);
                    d.proc.send_signal(15);
                }
            }
            this._onEngineLine(line);
            this._readLine(d);
        });
    }

    _onEngineLine(line) {
        if (this._chooser || this._settleId) {       // never type into the popup (its key field)
            if (!line.startsWith('PART')) this._waiting.push(line);
            return;
        }
        if (this._eraseId || this._clipBusy) { this._waiting.push(line); return; }   // keep the order of what is typed
        const sp = line.indexOf(' ');
        const kind = sp < 0 ? line : line.slice(0, sp);
        const msg = sp < 0 ? '' : line.slice(sp + 1);
        if (kind === 'PART') {
            this._showPart(msg);
        } else if (kind === 'TEXT' && msg) {
            this._showPart('');
            const replaced = this._replaceSelection();
            const text = (this._needSpace ? ' ' : '') + msg;
            this._remember(text);
            this._typeText(text);
            this._addReplaced(replaced, text);
            this._needSpace = true;
        } else if (kind === 'KEY') {
            // "new line" / "new paragraph": KEY enter|shift-enter [count]
            const [key, count] = msg.split(' ');
            const n = Math.min(Math.max(parseInt(count) || 1, 1), 4);
            if (key === 'enter' || key === 'shift-enter') {
                this._remember('\n'.repeat(n));
                this._press(Clutter.KEY_Return, n, ...(key === 'shift-enter' ? [Clutter.KEY_Shift_L] : []));
                this._needSpace = false;
            }
        } else if (kind === 'UNDO') {
            this._undo();
        } else if (kind === 'CLEAR') {
            this._clearWords(msg === 'all' ? 'all' : Math.max(parseInt(msg) || 1, 1));
        } else if (kind === 'RESTORE') {
            this._restore();
        } else if (kind === 'SELECT') {
            this._selectAll();
        } else if (kind === 'SUBMIT') {
            // "enter", "send" or "done" on its own: one real Enter key press (sends the chat message, runs the command).
            // Only into the window that had the focus when the word was spoken; otherwise nothing.
            const win = this._focusWindow();
            if (win && win === this._spokenWin) {
                this._press(Clutter.KEY_Return, 1);
                this._typed = [];        // it is sent: "scratch that" has nothing to take back
                this._steps = [];
                this._selectedIn = null;
                this._needSpace = false;
            }
        } else if (kind === 'COPY') {
            this._copy();
        } else if (kind === 'PASTE') {
            this._paste();
        } else if (kind === 'STATUS' && msg === 'transcribing') {
            // a phrase was just finished (the engine keeps listening meanwhile): remember where it was said
            this._spokenWin = this._focusWindow();
        } else if (kind === 'STATUS' && msg === 'listening') {
            // Ready: red until it is stopped. "transcribing" does not change the icon, because it keeps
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

    _focusWindow() {
        return global.display.focus_window;
    }

    _remember(text) {
        const at = (this._selection()?.left ?? this._textBefore())?.length;
        this._selectedIn = null;
        for (const step of this._steps) if (step.win === this._focusWindow()) step.closed = true;
        this._typed.push({win: this._focusWindow(), text, needSpace: this._needSpace, at});
        if (this._typed.length > UNDO_DEPTH) this._typed.shift();
    }

    /** The text before the cursor, or null if the app doesn't tell (terminals, X11 apps) or text is selected. */
    _textBefore() {
        const im = Main.inputMethod;
        if (!im?.currentFocus || typeof im._surroundingText !== 'string') return null;
        if (im._surroundingTextCursor !== im._surroundingTextAnchor) return null;
        return [...im._surroundingText].slice(0, im._surroundingTextCursor).join('');
    }

    _undo() {
        // "scratch that": delete the last phrase (or new line) voice typing put there. Only our own
        // text, and only while the same window still has the focus; otherwise do nothing.
        this._takeBack('last');
    }

    _clearWords(count) {
        // "clear", "clear two": the last words before the cursor, dictated or typed by hand, in the window
        // that had the focus when it was said. "clear all": only what voice typing typed into this window.
        if (count !== 'all' && this._focusWindow() !== this._spokenWin) return;
        this._takeBack(count);
    }

    /** The selected text: {left: the text before it, text, whole: is that all of it?}, or null if nothing is selected or the app doesn't tell. */
    _selection() {
        const im = Main.inputMethod;
        if (!im?.currentFocus || typeof im._surroundingText !== 'string') return null;
        const start = Math.min(im._surroundingTextCursor, im._surroundingTextAnchor);
        if (im._surroundingTextCursor === im._surroundingTextAnchor) return null;
        const all = [...im._surroundingText];
        const end = Math.max(im._surroundingTextCursor, im._surroundingTextAnchor);
        // apps tell at most about 4000 bytes around the cursor
        return {left: all.slice(0, start).join(''), text: all.slice(start, end).join(''), whole: all.length < 1000};
    }

    /** Is the focused window a terminal? */
    _inTerminal() {
        const im = Main.inputMethod;
        return !!im?.currentFocus && im._purpose === IBus.InputPurpose.TERMINAL;
    }

    _selectAll() {
        // "select all": Ctrl+A, in a terminal Ctrl+Shift+A (there Ctrl+A moves the cursor to the start of the line)
        const win = this._focusWindow();
        if (!win || win !== this._spokenWin) return;
        const terminal = this._inTerminal();
        if (terminal && !SELECT_ALL_TERMINALS.test(win.get_wm_class() ?? '')) {
            Main.notify('Voice typing', '"Select all" does not work in this terminal.');
            return;
        }
        this._press(Clutter.KEY_a, 1, Clutter.KEY_Control_L, ...(terminal ? [Clutter.KEY_Shift_L] : []));
        this._selectedIn = null;
        this._pause(() => {              // until the app has told that its text is selected
            if (!terminal) this._selectedIn = {win, place: this._place()};
        });
    }

    /** Where the cursor is, as far as the app tells. */
    _place() {
        const im = Main.inputMethod;
        return `${im?._surroundingTextCursor} ${im?._surroundingTextAnchor} ${im?._surroundingText}`;
    }

    /** Is the text still selected after our own "select all"? Some apps never tell that text is selected. */
    _stillSelected() {
        const s = this._selectedIn;
        return !!s && s.win === this._focusWindow() && s.place === this._place();
    }

    /** Let the next lines of the engine wait until the app has done what it was asked. */
    _pause(then = null) {
        this._eraseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ERASE_CHECK_MS, () => {
            this._eraseId = 0;
            then?.();
            if (!this._eraseId) this._flushWaiting();
            return GLib.SOURCE_REMOVE;
        });
    }

    _takeBack(what) {
        const win = this._focusWindow();
        const selection = this._selection();
        const selected = selection || this._stillSelected();
        this._selectedIn = null;
        if (selected && typeof what === 'number') {
            this._clearSelection(win, selection);
            return;
        }
        if (selected) {                  // "clear all" must not delete selected text that was typed by hand
            this._press(Clutter.KEY_Right, 1);
            this._pause(() => this._takeBack(what));
            return;
        }
        let before = this._textBefore();
        // some web editors always report an empty text
        if (before === '' && this._typed.some(e => e.win === win)) before = null;
        const typed = this._typed, space = this._needSpace;
        const {chars, retype, words, removed, rest, needSpace} = takeBack(typed, win, what, before);
        this._typed = rest;
        if (needSpace !== null) this._needSpace = needSpace;
        const step = {win, typed, space, left: rest.length, removed, before, after: null};
        if (words) {
            // A terminal deletes a word with Ctrl+W, everything else with Ctrl+Backspace. What it was is not
            // known, so "undo" asks for it back: Ctrl+Y (the shell keeps it), everywhere else Ctrl+Z.
            const terminal = this._inTerminal();
            const last = this._steps.at(-1);
            this._press(terminal ? Clutter.KEY_w : Clutter.KEY_BackSpace, words, Clutter.KEY_Control_L);
            if (terminal && last?.key === Clutter.KEY_y && last.win === win && last.left === typed.length && !last.closed) {
                last.left = rest.length;     // the shell joins words deleted one after the other
                return;
            }
            // it only gives back the newest
            this._steps = this._steps.filter(s => s.win !== win || s.key !== Clutter.KEY_y);
            this._addStep({...step, key: terminal ? Clutter.KEY_y : Clutter.KEY_z});
        } else if (chars) {
            if (before !== null) {
                step.after = before.slice(0, before.length - [...before].slice(-chars).join('').length) + retype;
                this._addStep(step);
                this._eraseExactly(chars, before, retype);
            } else {
                this._addStep(step);
                this._erase(chars);
            }
        }
    }

    /** A phrase is about to replace the selected text. Returns the step for "undo", or null if nothing is selected. */
    _replaceSelection() {
        const selection = this._selection();
        if (!selection && !this._stillSelected()) return null;
        const step = this._forgetSelected(this._focusWindow(), selection);
        // GTK apps don't tell that text is selected, and undo typing over it in two steps: the new words, the old text
        return {...step, times: selection ? 1 : 2};
    }

    _clearSelection(win, selection) {
        // "clear" while text is selected deletes that text
        this._addStep(this._forgetSelected(win, selection));
        this._press(Clutter.KEY_BackSpace, 1);
        this._pause();
    }

    _forgetSelected(win, selection) {
        // Returns the step for "undo". If the app didn't tell all of the selected text, "undo" lets the app
        // bring it back (Ctrl+Z).
        const left = selection?.left ?? '';
        const typed = this._typed, space = this._needSpace;
        this._typed = typed.filter(e => e.win !== win || e.at !== undefined && e.at + e.text.length <= left.length);
        this._needSpace = left !== '' && !/\s$/.test(left);
        const step = {win, typed, space, left: this._typed.length};
        if (selection?.whole) return {...step, removed: selection.text, before: left + selection.text, after: left};
        return {...step, removed: '', before: null, after: null, key: Clutter.KEY_z};
    }

    _addReplaced(step, text) {
        if (!step) return;
        this._addStep({...step, left: this._typed.length, after: step.after === null ? null : step.after + text});
    }

    _addStep(step) {
        this._endAppUndo(step.win);
        this._steps.push(step);
        if (this._steps.length > UNDO_DEPTH) this._steps.shift();
    }

    /** The text is changed again: from now on Ctrl+Z in this window would take back that change instead. */
    _endAppUndo(win) {
        for (const s of this._steps) if (s.win === win && s.key === Clutter.KEY_z) s.closed = true;
    }

    _restore() {
        // "undo", "restore": put back what "clear", "clear all" or "scratch that" deleted last in this window
        const win = this._focusWindow();
        if (!win || win !== this._spokenWin) return;
        const step = this._steps.findLast(s => s.win === win);
        if (!step) {
            Main.notify('Voice typing', 'Nothing to restore: nothing was cleared here.');
            return;
        }
        const same = this._typed.length === step.left && !step.closed;
        if (step.key === Clutter.KEY_z && !same) {
            // Ctrl+Z would now take back something newer
            this._steps = this._steps.filter(s => s !== step);
            Main.notify('Voice typing', 'Cannot restore it any more: the text was changed since. Try Ctrl+Z.');
            return;
        }
        this._steps = this._steps.filter(s => s !== step);
        if (!step.key) this._endAppUndo(win);
        this._selectedIn = null;
        if (step.key) {
            this._press(step.key, step.times ?? 1, Clutter.KEY_Control_L);
            if (same) {
                this._typed = step.typed;
                this._needSpace = step.space;
            } else {
                this._needSpace = true;
            }
            this._pause();
            return;
        }
        const now = step.before === null ? null : this._textBefore();
        const {chars, text, exact} = putBack(step, same, now, this._needSpace);
        if (exact) {
            this._typed = step.typed;
            this._needSpace = step.space;
        } else {
            this._remember(text);
            this._needSpace = !/\s$/.test(text);
        }
        if (chars) {
            this._eraseExactly(chars, now, text);
        } else {
            this._typeText(text);
            this._pause();
        }
    }

    _eraseExactly(chars, before, retype) {
        // Ask the app to remove the text. One Backspace can be more than one character (Bengali, Hindi).
        // Apps that don't do it get the Backspaces after all.
        try {
            Main.inputMethod.delete_surrounding(-chars, chars);
        } catch {
            this._erase(chars, retype);
            return;
        }
        this._eraseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ERASE_CHECK_MS, () => {
            this._eraseId = 0;
            if (this._textBefore() === before) {
                this._erase(chars, retype);
                if (this._eraseId) return GLib.SOURCE_REMOVE;
            } else if (retype) {
                this._typeText(retype);
            }
            this._flushWaiting();
            return GLib.SOURCE_REMOVE;
        });
    }

    _copy() {
        // "copy": put the selected text on the clipboard. Read from the selection itself (the one that
        // middle-click would paste), not by pressing Ctrl+C, so it works the same in every app and a
        // terminal never gets a Ctrl+C. Only in the window that had the focus when the word was spoken.
        const win = this._focusWindow();
        if (!win || win !== this._spokenWin) return;
        this._clipBusy = true;   // a "paste" right after it waits for this
        const clip = St.Clipboard.get_default();
        clip.get_text(St.ClipboardType.PRIMARY, (_c, selected) => {
            this._clipBusy = false;
            if (this._destroyed) return;
            if (selected) clip.set_text(St.ClipboardType.CLIPBOARD, selected);
            else Main.notify('Voice typing', 'Nothing to copy: select the text first.');
            this._flushWaiting();
        });
    }

    _paste() {
        // "paste": type the text that was copied last, like a spoken phrase ("scratch that" and "clear"
        // take it back). Typed, not Ctrl+V, so it also works in terminals. Only into the window that had
        // the focus when the word was spoken. Copied pictures or files: nothing.
        const win = this._focusWindow();
        if (!win || win !== this._spokenWin) return;
        this._clipBusy = true;
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_c, copied) => {
            this._clipBusy = false;
            if (this._destroyed) return;
            if (copied && win === this._focusWindow()) {
                let text = copied.replace(/\r\n?/g, '\n');
                if (text.length > PASTE_MAX) {
                    text = text.slice(0, PASTE_MAX);
                    Main.notify('Voice typing', `Only the first ${PASTE_MAX} characters of the copied text were pasted.`);
                }
                const replaced = this._replaceSelection();
                if (this._needSpace && !/^\s/.test(text)) text = ' ' + text;
                this._remember(text);
                this._typeText(text);
                this._needSpace = !/\s$/.test(text);
                this._addReplaced(replaced, text);
            }
            this._flushWaiting();
        });
    }

    _erase(chars, retype = '') {
        const burst = () => {
            const n = Math.min(chars, ERASE_KEYS);
            this._press(Clutter.KEY_BackSpace, n);
            chars -= n;
        };
        burst();
        if (!chars && !retype) return;
        this._eraseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ERASE_PAUSE_MS, () => {
            if (chars) {
                burst();
                return GLib.SOURCE_CONTINUE;
            }
            this._eraseId = 0;
            if (retype) this._typeText(retype);
            this._flushWaiting();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushWaiting() {
        const lines = this._waiting;
        this._waiting = [];
        for (const line of lines) this._onEngineLine(line);   // another long delete makes the rest wait again
    }

    _endErase() {
        if (!this._eraseId) return;
        GLib.source_remove(this._eraseId);
        this._eraseId = 0;
        this._flushWaiting();
    }

    // ---------- the words of a phrase that is still being spoken ----------
    _showPart(words) {
        // Shown as "preedit": underlined text at the cursor that belongs to the input method, not to the
        // document, so nothing has to be deleted when the words change. Apps without it get a bubble.
        const im = Main.inputMethod, win = this._focusWindow();
        const inApp = im?.currentFocus && win;
        if (!words || !inApp || this._partWin !== win) this._clearPreedit();
        if (!words || inApp) { this._bubble?.destroy(); this._bubble = null; }
        if (!words) return;
        if (inApp) {
            const text = (this._needSpace ? ' ' : '') + words;
            try {
                im.set_preedit_text(text, [...text].length, [...text].length, Clutter.PreeditResetMode.CLEAR);
                this._partWin = win;
                return;
            } catch { /* the bubble instead */ }
        }
        if (!this._bubble) {
            this._bubble = new St.Label({style_class: 'voice-type-words'});
            Main.uiGroup.add_child(this._bubble);
        }
        const area = Main.layoutManager.primaryMonitor;
        if (!area) return;
        this._bubble.text = words.length > 90 ? `...${words.slice(-90)}` : words;
        const [, width] = this._bubble.get_preferred_width(-1);
        const [, height] = this._bubble.get_preferred_height(-1);
        this._bubble.set_position(Math.round(area.x + Math.max(0, area.width - width) / 2),
            Math.round(area.y + area.height - height - 90));
    }

    _clearPreedit() {
        if (!this._partWin) return;
        this._partWin = null;
        try { Main.inputMethod.set_preedit_text(null, 0, 0, Clutter.PreeditResetMode.CLEAR); } catch { /* gone */ }
    }

    _keyboard() {
        if (!this._vkbd) {
            const seat = Clutter.get_default_backend().get_default_seat();
            this._vkbd = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        return this._vkbd;
    }

    _press(keyval, times, ...modifiers) {
        const kbd = this._keyboard();
        let t = GLib.get_monotonic_time();
        for (const m of modifiers) kbd.notify_keyval(t++, m, Clutter.KeyState.PRESSED);
        for (let i = 0; i < times; i++) {
            kbd.notify_keyval(t++, keyval, Clutter.KeyState.PRESSED);
            kbd.notify_keyval(t++, keyval, Clutter.KeyState.RELEASED);
        }
        for (const m of modifiers.reverse()) kbd.notify_keyval(t++, m, Clutter.KeyState.RELEASED);
    }

    _typeText(text) {
        // Prefer the input-method path (exact text, any language) when the focused app supports it,
        // otherwise press the keys through a virtual keyboard.
        const im = Main.inputMethod;
        if (im && im.currentFocus) {
            try { im.commit(text); return; } catch { /* fall back to key presses */ }
        }
        const kbd = this._keyboard();
        let t = GLib.get_monotonic_time();
        for (const ch of text) {
            const keyval = ch === '\n' ? Clutter.KEY_Return : ch === '\t' ? Clutter.KEY_Tab
                : Clutter.unicode_to_keysym(ch.codePointAt(0));
            kbd.notify_keyval(t++, keyval, Clutter.KeyState.PRESSED);
            kbd.notify_keyval(t++, keyval, Clutter.KeyState.RELEASED);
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
        this._destroyed = true;
        this._resume = false;
        this._showPart('');
        this._waiting = [];
        this._clipBusy = false;
        this._endErase();
        this._endFlash();
        this._endHold();
        if (this._settleId) GLib.source_remove(this._settleId);
        this._settleId = 0;
        this._chooser?.destroy();
        this._chooser = null;
        this._releaseHotkey();
        if (this._focusId) global.display.disconnect(this._focusId);
        this._focusId = 0;
        this._typed = [];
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
