// Tests of gnome-extension/.../modes.js:   gjs -m tests/test_modes.js   or   node tests/test_modes.js
import {choices, hotkeys, modeFile, parseMode, parseSwitches, setting} from '../gnome-extension/aux-mic-enhance@local/modes.js';

globalThis.print ??= console.log;      // (node)
let failed = 0;
const same = (got, want, what) => {
    if (JSON.stringify(got) === JSON.stringify(want)) return;
    failed++;
    print(`FAIL ${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
same(setting('#A=1\nA = "x y"\nB=2', 'A'), 'x y', 'quoted');
same(setting('A=1\nA=2', 'A'), '2', 'last one counts');
same(setting('', 'A'), '', 'missing');
same(hotkeys(''), ['Page_Up', 'Page_Down'], 'default keys');
same(hotkeys('VOICE_KEY=Page_Down'), ['Page_Down', 'Page_Up'], 'swapped keys');
same(hotkeys('VOICE_KEY=F5'), ['Page_Up', 'Page_Down'], 'other keys are not supported');
for (const [line, mode] of [['', 'whisper'], ['whisper\n', 'whisper'], ['gemini', 'gemini auto'], ['gemini bn-IN\n', 'gemini bn-IN'],
    ['gemini ../x', 'whisper']]) same(parseMode(line), mode, `mode ${line}`);
same(parseMode('gemini hi-IN\nlive\n'), 'gemini hi-IN', 'mode with switches');
same(parseSwitches('gemini hi-IN\nlive\nkeep-on\n'), {live: true, keepOn: true}, 'switches');
same(parseSwitches('live\n'), {live: false, keepOn: false}, 'the first line is the mode');
same(modeFile('whisper', {live: false, keepOn: true}), 'whisper\nkeep-on\n', 'file');
const modes = (conf, now) => choices(conf, now).map(r => r.mode);
same(modes('', ''), ['whisper', 'gemini bn-IN', 'gemini hi-IN', 'gemini auto'], 'default rows');
same(modes('VOICE_GEMINI_LANGS=ta-IN, fr', 'gemini hi-IN'), ['whisper', 'gemini ta-IN', 'gemini fr', 'gemini hi-IN', 'gemini auto'], 'own rows');
same(choices('', '').map(r => r.title), ['English', 'বাংলা  (Bengali)', 'हिन्दी  (Hindi)', 'Any language'], 'names');
if (failed) throw new Error(`${failed} failed`);
print('all modes tests passed');
