// Types what voice typing heard into the focused window, and obeys the spoken commands ("clear", "copy", "undo"...).
//
// How, depends on the app:
//  * With an input method (apps on Wayland) the text is handed over as it is, in any language. Most of these apps also
//    tell what is written around the cursor, so "clear" knows what it deletes, and a space is only put where one belongs.
//  * Terminals don't tell their text: there "clear" presses Ctrl+W, and "scratch that" presses Backspace.
//  * Without one (X11 apps) keys are pressed, and what is not on the keyboard goes over the clipboard.
//
// The lines of the engine are done one after the other: the next one waits until the app has done what this one asked for.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import IBus from 'gi://IBus';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getInputSourceManager} from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {needsSpace, pieces, putBack, takeBack} from './takeback.js';

const UNDO_DEPTH = 500;       // how many typed phrases "scratch that" and "clear all" can take back
const ERASE_KEYS = 25;        // Backspaces sent at once when deleting a long text
const KEY_PAUSE_MS = 20;      // pressed keys take longer to reach the app than text that is handed over
const ANSWER_MS = 150;        // this soon after a change an app has told its text...
const BUSY_MS = 1000;         // ...or this late, if it is known to tell it: then it is just busy
const PASTE_MAX = 20000;      // "paste" types at most this many characters of the copied text
const PIECE_BYTES = 3000;     // a longer text is handed over in pieces (see pieces())
const OWN_MS = 300;           // a web page that offers "selected" text this soon after we wrote something: that was us
const KEYS_MAX = 300;         // a longer text goes over the clipboard instead of being typed with keys
const PASTED_MS = 300;        // in this time an X11 app has fetched a text from the clipboard...
const GIVE_BACK_MS = 1500;    // ...and after this time the clipboard gets its old content back
const SELECT_ALL_TERMINALS = /ptyxis|console|kgx/i;     // terminals where Ctrl+Shift+A selects all
const X11_TERMINALS = /term|konsole|kitty|alacritty|tilix/i;   // terminals where Ctrl+Shift+V pastes
// Where an English keyboard has these letters: a Bengali or Russian one has shortcuts too, but no "a" to press
const PLACES = new Map([[Clutter.KEY_a, 30], [Clutter.KEY_v, 47], [Clutter.KEY_w, 17], [Clutter.KEY_y, 21], [Clutter.KEY_z, 44]]);

/** For comparing: web editors have other kinds of spaces. */
const plain = text => text.replace(/\s+/g, ' ').trim();

export class Typist {
    constructor() {
        this._lines = [];            // lines of the engine that are still to be done
        this._working = false;
        this._held = false;          // the popup is open: type nothing
        this._destroyed = false;
        this._timer = 0;             // _wait() is waiting...
        this._check = null;          // ...and this looks if it is over
        this._reports = 0;           // how often the app has told its text
        this._stale = true;          // what it told last is not true any more, or was told by another app
        this._answers = new Set();   // ids of windows that do tell it
        this._refuse = new Set();    // ids of windows that don't delete text when asked to
        this._primary = null;        // GTK app with selected text, which it doesn't always tell: {win, web}
        this._wrote = 0;             // when we wrote something last, also unfinished words
        this._edit = null;           // our last change: {win, time, shows, seen: has the app told a text with it?}
        this._spaces = new Map();    // window id -> does the next phrase start with a space?
        this._part = null;           // the unfinished phrase (Gemini Live): {win, space, inApp}
        this._partWin = null;        // window that shows its words
        this._ends = 0;              // how often such words were taken away
        this._bubble = null;         // the same at the bottom of the screen, for apps that can't show them
        this._kept = null;           // what was on the clipboard before we used it
        this._keptId = 0;            // timer: give it back
        this._ownClip = false;
        this.start();

        this._signals = [];
        const connect = (from, name, handler) => this._signals.push([from, from.connect(name, handler)]);
        connect(global.display, 'notify::focus-window', () => this._onFocus());
        connect(global.display.get_selection(), 'owner-changed', (selection, type) => this._onSelection(selection, type));
        try {
            connect(Main.inputMethod, 'surrounding-text-set', () => this._onReport());
        } catch { /* a GNOME without this signal: then every _wait() takes its full time */ }
    }

    destroy() {
        this._destroyed = true;
        this._lines = [];
        this.endWords();
        this._check?.();
        this._release?.();
        this._giveBack();
        for (const [from, id] of this._signals) from.disconnect(id);
        this._signals = [];
        this._vkbd = null;
    }

    /** A new dictation starts. goOn = it goes on in the same text. */
    start(goOn = false) {
        this._typed = [];            // what voice typing typed, newest last: {win, text, needSpace, at}
        this._steps = [];            // what was deleted, newest last, for "undo"
        this._selectedIn = null;     // where "select all" was said: {win, place}
        this._spoken = [];           // windows that had the focus when a phrase ended, for the phrases still to come
        this._spokenWin = null;      // the same for the phrase that is being done
        if (goOn) return;
        this._spaces.clear();
        this._edit = null;
    }

    /** Type nothing while the popup is open: it would end up in its key field. */
    hold(yes) {
        this._held = yes;
        this.endWords();
        if (yes) {
            this._check?.();
        } else {
            this._release?.();
            this._work();
        }
    }

    // ---------- the lines of the engine, one after the other ----------
    obey(line) {
        if (line === 'STATUS spoken') {
            this._spoken.push(this._focusWindow());      // at once: this is where the phrase was said
            return;
        }
        if (line.startsWith('PART')) {
            if (this._held) return;
            if (this._lines.at(-1)?.startsWith('PART')) this._lines.pop();       // only the newest words count
        }
        this._lines.push(line);
        this._work();
    }

    async _work() {
        if (this._working) return;
        this._working = true;
        while (this._lines.length && !this._held && !this._destroyed) {
            try {
                await this._do(this._lines.shift());
            } catch (e) {
                logError(e, 'Aux Mic Enhance');          // one line that went wrong must not stop the others
            }
        }
        this._working = false;
    }

    async _do(line) {
        const [, kind, msg] = line.match(/^(\S*) ?(.*)$/s);
        if (kind === 'PART') {
            await this._words(msg);
        } else if (kind === 'STATUS') {
            // "transcribing": the next phrase is being done
            if (msg === 'transcribing') this._spokenWin = this._spoken.length ? this._spoken.shift() : this._focusWindow();
        } else if (kind === 'TEXT') {
            if (msg) await this._text(msg);
        } else {
            this.endWords();
            if (kind === 'KEY') await this._newLine(...msg.split(' '));
            else if (kind === 'UNDO') await this._takeBack('last');
            else if (kind === 'CLEAR') await this._takeBack(msg === 'all' ? 'all' : Math.max(parseInt(msg) || 1, 1));
            else if (kind === 'RESTORE') await this._restore();
            else if (kind === 'SELECT') await this._selectAll();
            else if (kind === 'SUBMIT') await this._submit();
            else if (kind === 'COPY') await this._copy();
            else if (kind === 'PASTE') await this._paste();
        }
    }

    async _text(msg) {
        const part = this._part;
        this.endWords();
        const win = await this._fresh();
        const space = part && part.win === win ? part.space : this._spaceBefore();       // as it was shown
        await this._insert((space ? ' ' : '') + msg);
    }

    /** Type a text, over the selected text if there is some, and remember it for "scratch that" and "undo". */
    async _insert(text) {
        const win = this._focusWindow(), unsure = this._unsure, last = this._typed.findLast(e => e.win === win);
        let replaced = await this._replaceSelection();
        if (this._destroyed) return;
        if (unsure) replaced = {...replaced, removed: '', web: true};
        this._remember(text);
        await this._put(text);
        if (unsure) {
            // only now it can be seen if text was still selected, and what is written before it
            await this._fresh();
            const now = this._textBefore(), own = this._typed.at(-1);
            if (this._here(win) && own && now?.endsWith(text)) {
                const left = now.slice(0, now.length - text.length);
                if (last && left.endsWith(last.text)) {              // our last phrase is still there: nothing was selected
                    this._typed = [...replaced.typed, {...own, needSpace: replaced.space}];
                    replaced = null;
                }
                if (needsSpace(left) && !/^\s/.test(text)) {
                    await this._erase(win, [...text].length);
                    if (!this._here(win)) return;
                    text = ` ${text}`;
                    this._typed.push({...this._typed.pop(), text});
                    await this._put(text);
                }
            }
        }
        if (replaced) this._addStep(await this._replacedStep(replaced, text));
        this._needSpace = needsSpace(text);
    }

    async _newLine(key, count) {
        // "new line" / "new paragraph": KEY enter|shift-enter [count]
        if (key !== 'enter' && key !== 'shift-enter') return;
        const n = Math.min(Math.max(parseInt(count) || 1, 1), 4);
        await this._fresh();
        if (this._destroyed) return;
        this._remember('\n'.repeat(n));
        await this._press(Clutter.KEY_Return, n, ...(key === 'shift-enter' ? [Clutter.KEY_Shift_L] : []));
        this._needSpace = false;
    }

    async _submit() {
        // "enter", "send" or "done" on its own: one real Enter key press (sends the chat message, runs the command).
        // Only into the window that had the focus when the word was spoken; otherwise nothing.
        const win = await this._fresh();
        if (!win || win !== this._spokenWin || this._destroyed) return;
        this._typed = [];                // it is sent: "scratch that" has nothing to take back
        this._steps = [];
        this._selectedIn = null;
        await this._press(Clutter.KEY_Return, 1);
        this._needSpace = false;
    }

    // ---------- what the app tells ----------
    _focusWindow() {
        return global.display.focus_window;
    }

    /** Is this still the window to type into? If not, nothing may be typed or deleted any more. */
    _here(win) {
        return !this._destroyed && !this._held && win === this._focusWindow();
    }

    /** The input method, if the focused app uses it. */
    get _im() {
        return Main.inputMethod?.currentFocus ? Main.inputMethod : null;
    }

    _onFocus() {
        // "scratch that" may only delete our own text: forget it as soon as another window gets the focus
        this._typed = [];
        this._steps = [];
        this._selectedIn = null;
        this._stale = true;
        this.endWords();
        this._check?.();                 // never press Backspace in another window
    }

    _onReport() {
        this._reports++;
        this._stale = false;
        const before = this._textBefore(), e = this._edit;
        if (before !== null) {
            if (this._primary?.web) this._primary = null;
            if (e && !e.seen && e.win === this._focusWindow() && e.shows(before)) {
                e.seen = true;
                this._answers.add(e.win?.get_id());
            }
        }
        this._check?.();
    }

    _onSelection(selection, type) {
        if (type === Meta.SelectionType.SELECTION_PRIMARY) {
            // What a middle click would paste. GTK apps offer it exactly as long as text is selected; web pages in them
            // go on offering it, so there it counts until the app tells that nothing is selected.
            // They also select the words that we write there, for themselves.
            const win = this._focusWindow(), types = this._isGtk(win) ? selection.get_mimetypes(type) : [];
            const web = types.includes('text/html');
            const ours = web && (this._partWin || GLib.get_monotonic_time() - this._wrote < 1000 * OWN_MS);
            this._primary = types.length && !ours ? {win, web} : null;
            this._check?.();
        } else if (type === Meta.SelectionType.SELECTION_CLIPBOARD && !this._ownClip) {
            this._forgetKept();          // something was copied: that stays
        }
    }

    _isGtk(win) {
        return !!win?.get_gtk_application_id() && !this._inTerminal();
    }

    /** Is the focused window a terminal? */
    _inTerminal() {
        return this._im?._purpose === IBus.InputPurpose.TERMINAL;
    }

    /** Does the app tell its text? Terminals and X11 apps don't. */
    _tells() {
        return typeof this._im?._surroundingText === 'string' && !this._stale && !this._inTerminal();
    }

    /** The text before the cursor, or null if the app doesn't tell or text is selected. */
    _textBefore() {
        const im = Main.inputMethod;
        if (!this._tells() || im._surroundingTextCursor !== im._surroundingTextAnchor) return null;
        return [...im._surroundingText].slice(0, im._surroundingTextCursor).join('');
    }

    /** The selected text: {left: the text before it, text, whole: is that all of it?}, or null if nothing is selected or the app doesn't tell. */
    _selection() {
        const im = Main.inputMethod;
        if (!this._tells()) return null;
        const start = Math.min(im._surroundingTextCursor, im._surroundingTextAnchor);
        const end = Math.max(im._surroundingTextCursor, im._surroundingTextAnchor);
        if (start === end) return null;
        const all = [...im._surroundingText];
        // apps tell at most about 4000 bytes around the cursor
        return {left: all.slice(0, start).join(''), text: all.slice(start, end).join(''), whole: all.length < 1000};
    }

    /** Is text selected in this GTK app, told or not? */
    get _picked() {
        return !!this._primary && this._primary.win === this._focusWindow();
    }

    /** Text was selected in a web page of a GTK app. It may not be any more: such a page doesn't tell when that ends. */
    get _unsure() {
        return this._picked && this._primary.web && !this._selection();
    }

    /** Is text selected, as far as we know? */
    _selected() {
        return !!this._selection() || this._picked || this._stillSelected();
    }

    /** Is the text still selected after our own "select all"? Some apps never tell that text is selected. */
    _stillSelected() {
        const s = this._selectedIn;
        return !!s && s.win === this._focusWindow() && s.place === this._place();
    }

    /** Where the cursor is, as far as the app tells. */
    _place() {
        const im = Main.inputMethod;
        return `${im?._surroundingTextCursor} ${im?._surroundingTextAnchor} ${im?._surroundingText}`;
    }

    /** Does the next phrase start with a space? As far as we know from what we typed into this window. */
    get _needSpace() {
        return this._spaces.get(this._focusWindow()?.get_id()) ?? false;
    }

    set _needSpace(yes) {
        this._spaces.set(this._focusWindow()?.get_id(), yes);
    }

    /** The same, but what the app tells counts more: the text may have been changed by hand, or be from before. */
    _spaceBefore() {
        const selection = this._selection();
        if (selection) return needsSpace(selection.left);
        if (this._picked) return false;                  // what is written before it is not known
        const before = this._textBefore(), e = this._edit;
        // Some web editors always tell an empty text. Trust it if it had what we typed last.
        if (before === null || e?.win === this._focusWindow() && !e.seen) return this._needSpace;
        return needsSpace(before);
    }

    // ---------- waiting for the app ----------
    /** Wait until ready(), at most `ms`, and not if `win` loses the focus. Looked at whenever the app tells something. */
    _wait(win, ready, ms) {
        if (ready() || !this._here(win)) return Promise.resolve();
        return new Promise(resolve => {
            const end = () => {
                if (this._timer) GLib.source_remove(this._timer);
                this._timer = 0;
                this._check = null;
                resolve();
            };
            this._check = () => { if (ready() || !this._here(win)) end(); };
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._timer = 0;
                end();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _pause(ms) {
        return this._wait(this._focusWindow(), () => false, ms);
    }

    /** We change the text. shows(text before the cursor) = is the change in it? */
    _changed(win, shows) {
        this._edit = {win, shows, seen: false, time: GLib.get_monotonic_time()};
    }

    _patience(win) {
        return this._answers.has(win?.get_id()) ? BUSY_MS : ANSWER_MS;
    }

    /** How long (ms) to wait until the app has told a text with our last change in it. 0 = it has, or it won't. */
    _due(win) {
        const e = this._edit;
        if (!e || e.seen || e.win !== win || !this._tells()) return 0;
        return Math.max(0, this._patience(win) - Math.round((GLib.get_monotonic_time() - e.time) / 1000));
    }

    /** GTK apps don't tell about some changes (Enter, a click), but they can be asked. Not while text is selected, see _ask(). */
    _canAsk(win) {
        const im = this._im;
        return !!im && this._isGtk(win) && !this._partWin && !(im._preeditVisible && im._preeditStr) && !this._selected();
    }

    /**
     * Make a GTK app tell its text now, and again until done() or for `ms`. An empty unfinished word makes it tell (and
     * would delete selected text), and so does the end of that. Returns whether it has told anything.
     */
    async _ask(win, done, ms) {
        const end = GLib.get_monotonic_time() + 1000 * ms;
        for (;;) {
            let told = false;
            for (const words of ['', null]) {
                const n = this._reports;
                this._preedit(words);
                if (words === null && !told) break;
                await this._wait(win, () => this._reports > n, this._patience(win));
                told = this._reports > n;
            }
            if (told) this._answers.add(win.get_id());
            else this._answers.delete(win.get_id());
            if (!told || done() || GLib.get_monotonic_time() >= end || !this._here(win)) return told;
            await this._pause(KEY_PAUSE_MS);
        }
    }

    /** Wait until what the app tells is up to date. Returns the window with the focus. */
    async _fresh() {
        for (;;) {
            while (this._held && !this._destroyed) await new Promise(resolve => { this._release = resolve; });
            const win = this._focusWindow(), due = this._due(win);
            if (this._canAsk(win)) {
                if (!await this._ask(win, () => !this._due(win), due) && this._here(win)) this._stale = true;
            } else if (due) {
                await this._wait(win, () => !this._due(win), due);
            }
            if (this._here(win) || this._destroyed) return win;
        }
    }

    // ---------- "scratch that", "clear", "undo" ----------
    _remember(text) {
        const win = this._focusWindow();
        const at = (this._selection()?.left ?? this._textBefore())?.length;
        this._selectedIn = null;
        for (const step of this._steps) if (step.win === win) step.closed = true;
        this._typed.push({win, text, needSpace: this._needSpace, at});
        if (this._typed.length > UNDO_DEPTH) this._typed.shift();
    }

    /**
     * what = 'last' ("scratch that"): delete the last phrase or new line that voice typing put there.
     *        'all' ("clear all"): everything it typed into this window.
     *        a number ("clear", "clear two"): that many words before the cursor, dictated or typed by hand, in the
     *        window that had the focus when it was said.
     */
    async _takeBack(what) {
        const win = await this._fresh();
        const count = typeof what === 'number';
        if (!win || this._destroyed || count && win !== this._spokenWin) return;
        if (this._selected()) {
            if (count) {
                await this._clearSelection(win);
                return;
            }
            // what is selected may be typed by hand: only the selection goes away
            this._selectedIn = null;
            await this._press(Clutter.KEY_Right, 1);
            if (this._unsure) {
                this._primary = null;
                await this._fresh();
            }
            await this._wait(win, () => !this._selected(), this._patience(win));
            if (this._selected() || !this._here(win)) return;
        }
        let before = this._textBefore();
        // some web editors always tell an empty text
        if (before === '' && this._typed.some(e => e.win === win)) before = null;
        const typed = this._typed, space = this._needSpace;
        const {chars, retype, words, removed, rest, needSpace} = takeBack(typed, win, what, before);
        this._typed = rest;
        if (needSpace !== null) this._needSpace = needSpace;
        const step = {win, typed, space, left: rest.length, removed, before, after: null};
        if (words) {
            await this._deleteWords(words, step);
        } else if (chars) {
            const told = [...before ?? ''];
            if (chars <= told.length) step.after = told.slice(0, -chars).join('') + retype;
            else step.before = null;             // apps tell only the last 4000 bytes or so
            this._addStep(step);
            await this._erase(win, chars);
            if (retype && this._here(win)) await this._put(retype);
        }
    }

    async _deleteWords(words, step) {
        // A terminal deletes a word with Ctrl+W, everything else with Ctrl+Backspace. What it was is not
        // known, so "undo" asks for it back: Ctrl+Y (the shell keeps it), everywhere else Ctrl+Z.
        const terminal = this._inTerminal();
        const last = this._steps.at(-1);
        if (terminal && last?.key === Clutter.KEY_y && last.win === step.win && last.left === step.typed.length && !last.closed) {
            last.left = step.left;       // the shell joins words deleted one after the other
        } else {
            // it only gives back the newest
            this._steps = this._steps.filter(s => s.win !== step.win || s.key !== Clutter.KEY_y);
            this._addStep({...step, key: terminal ? Clutter.KEY_y : Clutter.KEY_z});
        }
        await this._press(terminal ? Clutter.KEY_w : Clutter.KEY_BackSpace, words, Clutter.KEY_Control_L);
    }

    /** A phrase is about to replace the selected text. Returns the step for "undo", or null if nothing is selected. */
    async _replaceSelection() {
        return this._selected() ? this._forgetSelected(this._focusWindow()) : null;
    }

    /** ...and now it has replaced it. */
    async _replacedStep(step, text) {
        step.left = this._typed.length;
        if (step.after !== null) return {...step, after: step.after + text};
        // what is written before the selected text was not known, but it is now
        await this._fresh();
        const now = this._textBefore();
        if (step.removed && now?.endsWith(text))
            return {...step, before: now.slice(0, now.length - text.length) + step.removed, after: now};
        return {...step, removed: '', key: Clutter.KEY_z, times: this._isGtk(step.win) && !step.web ? 2 : 1};     // GTK: the new words, the old text
    }

    async _clearSelection(win) {
        // "clear" while text is selected deletes that text. Not sure if it still is: Ctrl+Backspace deletes it, or else a word
        const unsure = this._unsure, step = await this._forgetSelected(win);
        if (!this._here(win)) return;
        if (unsure) step.removed = '';
        this._addStep(step.removed ? step : {...step, key: Clutter.KEY_z});
        this._selectedIn = null;
        this._changed(win, () => true);
        await this._press(Clutter.KEY_BackSpace, 1, ...(unsure ? [Clutter.KEY_Control_L] : []));
        this._primary = null;
    }

    /** The selected text goes away. Returns the step for "undo"; removed = '' if the text is not known (then Ctrl+Z brings it back). */
    async _forgetSelected(win) {
        const selection = this._selection(), typed = this._typed, space = this._needSpace;
        let removed = selection?.whole ? selection.text : '';
        if (!removed && this._picked) removed = await this._clipboardText(win, St.ClipboardType.PRIMARY);
        if (removed.length > PASTE_MAX) removed = '';
        const left = selection?.left ?? '';
        this._typed = typed.filter(e => e.win !== win || e.at !== undefined && e.at + e.text.length <= left.length);
        this._needSpace = needsSpace(left);
        return {win, typed, space, left: this._typed.length, removed,
            before: selection?.whole ? left + removed : null, after: selection?.whole ? left : null};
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

    async _restore() {
        // "undo", "restore": put back what "clear", "clear all" or "scratch that" deleted last in this window
        const win = await this._fresh();
        if (!win || win !== this._spokenWin || this._destroyed) return;
        const step = this._steps.findLast(s => s.win === win);
        if (!step) {
            Main.notify('Voice typing', 'Nothing to restore: nothing was cleared here.');
            return;
        }
        this._steps = this._steps.filter(s => s !== step);
        const same = this._typed.length === step.left && !step.closed;
        if (step.key === Clutter.KEY_z && !same) {
            // Ctrl+Z would now take back something newer
            Main.notify('Voice typing', 'Cannot restore it any more: the text was changed since. Try Ctrl+Z.');
            return;
        }
        this._selectedIn = null;
        if (step.key) {
            const was = this._textBefore();
            this._changed(win, before => before !== was);
            await this._press(step.key, step.times ?? 1, Clutter.KEY_Control_L);
            if (same) this._typed = step.typed;
            this._needSpace = same ? step.space : true;
            return;
        }
        this._endAppUndo(win);
        const now = step.before === null ? null : this._textBefore();
        const {chars, text, exact} = putBack(step, same, now, this._spaceBefore());
        if (exact) this._typed = step.typed;
        else this._remember(text);
        if (chars) await this._erase(win, chars);
        if (text && this._here(win)) await this._put(text);
        this._needSpace = exact ? step.space : needsSpace(text);
    }

    /** Delete the last characters before the cursor. */
    async _erase(win, chars) {
        // Ask the app to do it: one Backspace can be more than one character (Bengali, Hindi). An app that doesn't do it
        // gets the Backspaces after all, but one that is only busy must not get both.
        const id = win.get_id();
        while (chars > 0 && !this._refuse.has(id) && this._here(win)) {
            const before = this._textBefore(), n = Math.min(chars, [...before ?? ''].length);     // it tells about 4000 bytes
            if (!n) break;
            const gone = () => this._textBefore() !== before, canAsk = this._canAsk(win);
            try { this._im.delete_surrounding(-n, n); } catch { break; }
            if (!canAsk) await this._wait(win, gone, BUSY_MS);
            else if (!await this._ask(win, gone, ANSWER_MS)) return;
            if (!gone()) {
                if (!canAsk) this._refuse.add(id);
                this._changed(win, now => now !== before);
                break;
            }
            chars -= n;
        }
        for (; chars > 0 && this._here(win); chars -= ERASE_KEYS)
            await this._press(Clutter.KEY_BackSpace, Math.min(chars, ERASE_KEYS));
    }

    // ---------- "select all", "copy", "paste" ----------
    async _selectAll() {
        // "select all": Ctrl+A, in a terminal Ctrl+Shift+A (there Ctrl+A moves the cursor to the start of the line)
        const win = await this._fresh();
        if (!win || win !== this._spokenWin || this._destroyed) return;
        const terminal = this._inTerminal();
        if (terminal && !SELECT_ALL_TERMINALS.test(win.get_wm_class() ?? '')) {
            Main.notify('Voice typing', '"Select all" does not work in this terminal.');
            return;
        }
        this._selectedIn = null;
        this._wrote = 0;                 // what is selected now is no word of ours
        await this._press(Clutter.KEY_a, 1, Clutter.KEY_Control_L, ...(terminal ? [Clutter.KEY_Shift_L] : []));
        if (terminal) return;
        await this._wait(win, () => this._selected(), ANSWER_MS);
        if (this._here(win)) this._selectedIn = {win, place: this._place()};
    }

    async _copy() {
        // "copy": put the selected text on the clipboard. Read from the selection itself (the one that
        // middle-click would paste), not by pressing Ctrl+C, so it works the same in every app and a
        // terminal never gets a Ctrl+C. Only in the window that had the focus when the word was spoken.
        const win = this._focusWindow();
        if (!win || win !== this._spokenWin) return;
        const selected = await this._clipboardText(win, St.ClipboardType.PRIMARY);
        if (this._destroyed) return;
        if (selected) St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, selected);
        else Main.notify('Voice typing', 'Nothing to copy: select the text first.');
    }

    async _paste() {
        // "paste": type the text that was copied last, like a spoken phrase ("scratch that" and "clear"
        // take it back). Typed, not Ctrl+V, so it also works in terminals. Only into the window that had
        // the focus when the word was spoken. Copied pictures or files: nothing.
        const win = await this._fresh();
        if (!win || win !== this._spokenWin || this._destroyed) return;
        const copied = this._kept ? this._kept.text : await this._clipboardText(win, St.ClipboardType.CLIPBOARD);
        if (!copied || !this._here(win)) return;
        let text = copied.replace(/\r\n?/g, '\n');
        if (text.length > PASTE_MAX) {
            text = text.slice(0, PASTE_MAX);
            Main.notify('Voice typing', `Only the first ${PASTE_MAX} characters of the copied text were pasted.`);
        }
        await this._insert((this._spaceBefore() && !/^\s/.test(text) ? ' ' : '') + text);
    }

    /** The text of the clipboard (or of the selection), '' if there is none or the app that has it doesn't answer. */
    async _clipboardText(win, type) {
        let text = null;
        St.Clipboard.get_default().get_text(type, (_c, found) => {
            text = found ?? '';
            this._check?.();
        });
        await this._wait(win, () => text !== null, BUSY_MS);
        return text ?? '';
    }

    // ---------- typing ----------
    /** Put the text at the cursor. */
    async _put(text) {
        const win = this._focusWindow(), parts = pieces(text, PIECE_BYTES);
        this._primary = null;                            // it is replaced
        if (this._im) {
            const end = plain(text).slice(-40);
            this._changed(win, before => plain(before).endsWith(end));
        }
        while (parts.length && this._im) {
            this._wrote = GLib.get_monotonic_time();
            try { this._im.commit(parts[0]); } catch { break; }
            parts.shift();
            await this._pause(KEY_PAUSE_MS);             // two at once: only the second one would arrive
            if (!this._here(win)) return;
        }
        const rest = parts.join('');
        if (rest) await (this._canType(rest) ? this._type(rest) : this._putOverClipboard(win, rest));
    }

    /** Can it be typed with the keys of this keyboard? */
    _canType(text) {
        const keys = Clutter.get_default_backend().get_default_seat().get_keymap();
        return text.length <= KEYS_MAX && /^[\t\n\x20-\x7e]*$/.test(text) && this._latinKeys() && !keys?.get_caps_lock_state();
    }

    async _type(text) {
        const kbd = this._keyboard();
        let t = GLib.get_monotonic_time();
        for (const ch of text) {
            const keyval = ch === '\n' ? Clutter.KEY_Return : ch === '\t' ? Clutter.KEY_Tab
                : Clutter.unicode_to_keysym(ch.codePointAt(0));
            kbd.notify_keyval(t++, keyval, Clutter.KeyState.PRESSED);
            kbd.notify_keyval(t++, keyval, Clutter.KeyState.RELEASED);
        }
        await this._pause(KEY_PAUSE_MS);
    }

    async _putOverClipboard(win, text) {
        const clip = St.Clipboard.get_default(), type = St.ClipboardType.CLIPBOARD;
        if (this._keptId) GLib.source_remove(this._keptId);
        this._keptId = 0;
        if (!this._kept) {
            // a text, a picture or copied files come back afterwards
            const kind = ['text/uri-list', 'image/png'].find(k => clip.get_mimetypes(type).includes(k));
            const kept = {text: await this._clipboardText(win, type), kind, bytes: null};
            if (kind) {
                let done = false;
                clip.get_content(type, kind, (_c, bytes) => {
                    kept.bytes = bytes;
                    done = true;
                    this._check?.();
                });
                await this._wait(win, () => done, BUSY_MS);
            }
            if (this._destroyed) return;
            this._kept = kept;
        }
        this._ownClip = true;
        clip.set_text(type, text);
        this._ownClip = false;
        await this._pause(KEY_PAUSE_MS);
        if (this._here(win)) {
            const terminal = X11_TERMINALS.test(win?.get_wm_class() ?? '');
            await this._press(Clutter.KEY_v, 1, Clutter.KEY_Control_L, ...(terminal ? [Clutter.KEY_Shift_L] : []));
            await this._pause(PASTED_MS);
        }
        if (!this._kept || this._destroyed) return;
        this._keptId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, GIVE_BACK_MS, () => {
            this._keptId = 0;
            this._giveBack();
            return GLib.SOURCE_REMOVE;
        });
    }

    _giveBack() {
        const kept = this._kept, clip = St.Clipboard.get_default();
        this._forgetKept();
        if (kept?.bytes) clip.set_content(St.ClipboardType.CLIPBOARD, kept.kind, kept.bytes);
        else if (kept) clip.set_text(St.ClipboardType.CLIPBOARD, kept.text);
    }

    _forgetKept() {
        if (this._keptId) GLib.source_remove(this._keptId);
        this._keptId = 0;
        this._kept = null;
    }

    /** Has the keyboard layout in use the letters of English? A Bengali or Russian one hasn't. */
    _latinKeys() {
        const layout = getInputSourceManager().currentSource;
        if (!layout || /^be\b/.test(layout.xkbId)) return true;          // Belgium, not Belarus
        try {
            return (new Intl.Locale(layout.shortName).maximize().script ?? 'Latn') === 'Latn';
        } catch {
            return true;
        }
    }

    _keyboard() {
        this._vkbd ??= Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        return this._vkbd;
    }

    /** Press a key, and give it the time to arrive before a text that is handed over next. */
    async _press(keyval, times, ...modifiers) {
        const kbd = this._keyboard(), place = this._latinKeys() ? undefined : PLACES.get(keyval);
        const {PRESSED, RELEASED} = Clutter.KeyState;
        let t = GLib.get_monotonic_time();
        for (const m of modifiers) kbd.notify_keyval(t++, m, PRESSED);
        for (let i = 0; i < times; i++) {
            for (const state of [PRESSED, RELEASED]) {
                if (place) kbd.notify_key(t++, place, state);
                else kbd.notify_keyval(t++, keyval, state);
            }
        }
        for (const m of modifiers.reverse()) kbd.notify_keyval(t++, m, RELEASED);
        await this._pause(KEY_PAUSE_MS);
    }

    // ---------- the words of a phrase that is still being spoken ----------
    async _words(words) {
        if (!words) {
            this.endWords();
            return;
        }
        if (!this._part || this._part.win !== this._focusWindow()) {
            const ends = this._ends, win = await this._fresh();
            if (ends !== this._ends) return;             // meanwhile the phrase is over, or the popup was opened
            // The words in the app would replace selected text, and "copy" or "clear" need it
            this._part = {win, space: this._spaceBefore(), inApp: !!this._im && !!win && (this._inTerminal() || !this._selected())};
        }
        this._showWords(words);
    }

    _showWords(words) {
        // Shown as "preedit": underlined text at the cursor that belongs to the input method, not to the
        // document, so nothing has to be deleted when the words change. Apps without it get a bubble.
        const {win, space, inApp} = this._part;
        const [long, ...more] = pieces(words, PIECE_BYTES);
        if (more.length) words = `${long}...`;
        if (inApp && this._preedit((space ? ' ' : '') + words)) {
            this._partWin = win;
            return;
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

    /** Take the shown words away: the phrase is over, or it can't go on. */
    endWords() {
        this._ends++;
        this._part = null;
        if (this._partWin) this._preedit(null);
        this._partWin = null;
        this._bubble?.destroy();
        this._bubble = null;
    }

    _preedit(text) {
        const length = [...text ?? ''].length;
        this._wrote = GLib.get_monotonic_time();
        try {
            Main.inputMethod.set_preedit_text(text, length, length, Clutter.PreeditResetMode.CLEAR);
            return true;
        } catch {
            return false;
        }
    }
}
