// The popup that opens when the voice typing key is held down: choose the engine and language,
// and paste or change the Gemini API key.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as ShellEntry from 'resource:///org/gnome/shell/ui/shellEntry.js';
import {canTranslate, choices, modeFile, parseMode, parseSwitches, setting} from './modes.js';

const config = name => GLib.build_filenamev([GLib.get_user_config_dir(), name]);
const MODE_FILE = config('voice-type-mode');
export const CONF_FILE = config('voice-type.conf');

export function readText(path) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
    } catch {
        return '';
    }
}

/** A path in voice-type.conf, which may start with ~ or $HOME. */
const path = text => text.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, GLib.get_home_dir());

/** Is there a Gemini API key? */
export function savedKey(conf = readText(CONF_FILE)) {
    return readText(path(setting(conf, 'VOICE_GEMINI_KEY_FILE')) || config('voice-type-gemini.key')).trim() !== '';
}

/** What Whisper can do on this computer, for choices(): {whisper: is it installed?, translate: has it a model for that?} */
function whisperHere(conf) {
    const folder = path(setting(conf, 'WHISPER_DIR')) || GLib.build_filenamev([GLib.get_home_dir(), 'whisper']);
    const files = [GLib.path_get_basename(path(setting(conf, 'WHISPER_MODEL')))];
    try {
        const list = Gio.File.new_for_path(`${folder}/models`)
            .enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        for (let info; (info = list.next_file(null));) files.push(info.get_name());
        list.close(null);
    } catch { /* no such folder */ }
    const whisper = ['whisper-server', 'whisper-cli'].some(p => GLib.file_test(`${folder}/bin/${p}`, GLib.FileTest.IS_EXECUTABLE));
    return {whisper, translate: whisper && canTranslate(files)};
}

// St.BoxLayout: "vertical" until GNOME 47, "orientation" from 48
const column = props => new St.BoxLayout('orientation' in St.BoxLayout.prototype
    ? {orientation: Clutter.Orientation.VERTICAL, ...props} : {vertical: true, ...props});

export const Chooser = GObject.registerClass(
class VoiceTypeChooser extends ModalDialog.ModalDialog {
    _init(engine) {
        super._init({styleClass: 'voice-type-chooser', destroyOnClose: true});
        this._engine = engine;                       // path of the voice-type program
        this._conf = readText(CONF_FILE);
        const saved = readText(MODE_FILE);
        this._mode = parseMode(saved);
        this._switches = parseSwitches(saved);
        this._wanted = null;                         // a Gemini language that waits for a key
        this._cancel = new Gio.Cancellable();

        this._hasKey = savedKey(this._conf);

        const box = column({style_class: 'voice-type-box'});
        this.contentLayout.add_child(box);
        box.add_child(new St.Label({text: 'Voice typing', style_class: 'voice-type-title'}));

        for (const row of choices(this._conf, this._mode, whisperHere(this._conf))) {
            const button = this._row(row);
            box.add_child(button);
            if (row.mode === this._mode) this.setInitialKeyFocus(button);
        }

        box.add_child(new St.Widget({style_class: 'voice-type-line', x_expand: true}));
        box.add_child(this._switchRow('live', 'Google Transcribe Live', 'Google languages: words appear while you speak'));
        box.add_child(this._switchRow('keepOn', 'Keep listening', 'never stop by itself after 1 minute'));

        // ---- Gemini API key
        const head = new St.BoxLayout({style_class: 'voice-type-key-head'});
        this._status = new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER, style_class: 'voice-type-detail'});
        this._change = new St.Button({label: 'Change key', can_focus: true, style_class: 'button voice-type-small'});
        this._change.connect('clicked', () => this._openField());
        head.add_child(this._status);
        head.add_child(this._change);
        box.add_child(head);

        this._field = new St.BoxLayout({style_class: 'voice-type-key-field', visible: false});
        this._entry = new St.PasswordEntry({hint_text: 'Paste your Gemini API key', can_focus: true, x_expand: true,
            style_class: 'voice-type-entry'});
        ShellEntry.addContextMenu(this._entry);      // right click -> Paste
        this._entry.clutter_text.connect('activate', () => this._saveKey());
        this._save = new St.Button({label: 'Save', can_focus: true, style_class: 'button voice-type-small'});
        this._save.connect('clicked', () => this._saveKey());
        this._field.add_child(this._entry);
        this._field.add_child(this._save);
        box.add_child(this._field);

        this.setButtons([{label: 'Close', action: () => this.close(), key: Clutter.KEY_Escape}]);
        this.connect('destroy', () => {
            this._gone = true;
            this._cancel.cancel();
        });

        this._showKeyState();
        if (!this._hasKey) this._field.show();       // no key yet: the field is open from the start
    }

    _row({mode, title, detail}) {
        const line = new St.BoxLayout({x_expand: true});
        line.add_child(new St.Icon({icon_name: 'object-select-symbolic', icon_size: 16, style_class: 'voice-type-check',
            opacity: mode === this._mode ? 255 : 0}));
        line.add_child(new St.Label({text: title, x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        line.add_child(new St.Label({text: detail, y_align: Clutter.ActorAlign.CENTER, style_class: 'voice-type-detail'}));
        const button = new St.Button({child: line, can_focus: true, x_expand: true, style_class: 'voice-type-row',
            accessible_name: `${title}, ${detail}`});
        button.connect('clicked', () => this._choose(mode));
        return button;
    }

    _switchRow(name, title, detail) {
        const line = new St.BoxLayout({x_expand: true});
        const toggle = new PopupMenu.Switch(this._switches[name]);
        toggle.y_align = Clutter.ActorAlign.CENTER;
        const text = column({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_child(new St.Label({text: title}));
        text.add_child(new St.Label({text: detail, style_class: 'voice-type-detail'}));
        line.add_child(text);
        line.add_child(toggle);
        const button = new St.Button({child: line, can_focus: true, x_expand: true, style_class: 'voice-type-row',
            accessible_name: `${title}, ${detail}`});
        button.connect('clicked', () => {
            this._switches[name] = !this._switches[name];
            if (this._write(this._mode)) toggle.state = this._switches[name];
            else this._switches[name] = !this._switches[name];
        });
        return button;
    }

    _write(mode) {
        try {
            GLib.file_set_contents(MODE_FILE, modeFile(mode, this._switches));
            return true;
        } catch (e) {
            this._status.text = `Could not save the choice: ${e.message}`;
            return false;
        }
    }

    _choose(mode) {
        if (mode.startsWith('gemini') && !this._hasKey) {
            this._wanted = mode;
            this._openField('This language needs a Gemini API key. Paste it here:');
            return;
        }
        if (this._write(mode)) this.close();
    }

    _showKeyState() {
        this._status.text = this._hasKey ? 'Gemini API key: saved' : 'Gemini API key: none yet. Paste yours here:';
        this._change.visible = this._hasKey;
    }

    _openField(message = 'Paste the new key. The old one stays until the new one works.') {
        this._status.text = message;
        this._change.hide();
        this._field.show();
        this._entry.grab_key_focus();
    }

    _saveKey() {
        const key = this._entry.text.trim();
        if (!key || this._saving) return;
        this._saving = true;
        this._save.reactive = false;
        this._status.text = 'Checking the key with Google...';
        const done = (ok, message) => {
            this._saving = false;
            if (this._gone) return;
            this._save.reactive = true;
            if (!ok) {
                this._status.text = message;
                this._entry.grab_key_focus();
                return;
            }
            this._hasKey = true;
            this._entry.text = '';
            this._field.hide();
            this._showKeyState();
            if (this._wanted) this._choose(this._wanted);
            else this._change.grab_key_focus();
        };
        try {
            // through stdin, so that the key never shows up in the list of running programs
            const proc = Gio.Subprocess.new([this._engine, '--save-key'],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(`${key}\n`, this._cancel, (p, res) => {
                try {
                    const line = (p.communicate_utf8_finish(res)[1] ?? '').trim();
                    done(line.startsWith('OK'), line.replace(/^ERROR /, '') || 'The key could not be checked');
                } catch (e) {
                    done(false, e.message);
                }
            });
        } catch (e) {
            done(false, e.message);
        }
    }
});
