// Tests of gnome-extension/.../modes.js, needsSpace() and pieces() of takeback.js:   gjs -m tests/test_modes.js   or   node tests/test_modes.js
import {canTranslate, choices, hotkeys, modeFile, parseMode, parseSwitches, setting} from '../gnome-extension/aux-mic-enhance@local/modes.js';
import {needsSpace, pieces} from '../gnome-extension/aux-mic-enhance@local/takeback.js';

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
    ['gemini ../x', 'whisper'], ['whisper translate\n', 'whisper translate'], ['whisper  translate', 'whisper translate'],
    ['whisper x', 'whisper']]) same(parseMode(line), mode, `mode ${line}`);
same(parseMode('gemini hi-IN\nlive\n'), 'gemini hi-IN', 'mode with switches');
same(parseSwitches('gemini hi-IN\nlive\nkeep-on\n'), {live: true, keepOn: true}, 'switches');
same(parseSwitches('live\n'), {live: false, keepOn: false}, 'the first line is the mode');
same(modeFile('whisper', {live: false, keepOn: true}), 'whisper\nkeep-on\n', 'file');
const modes = (conf, now) => choices(conf, now).map(r => r.mode);
same(modes('', ''), ['whisper', 'gemini bn-IN', 'gemini hi-IN', 'gemini auto'], 'default rows');
same(modes('VOICE_GEMINI_LANGS=ta-IN, fr', 'gemini hi-IN'), ['whisper', 'gemini ta-IN', 'gemini fr', 'gemini hi-IN', 'gemini auto'], 'own rows');
same(choices('', '').map(r => r.title), ['English', 'বাংলা  (Bengali)', 'हिन्दी  (Hindi)', 'Any language'], 'names');
// speak any language, get English: only offered if there is a model that can do it
same(choices('', '', {translate: true}).map(r => r.mode), ['whisper', 'whisper translate', 'gemini bn-IN', 'gemini hi-IN', 'gemini auto'], 'translate row');
same(modes('', 'whisper translate'), ['whisper', 'whisper translate', 'gemini bn-IN', 'gemini hi-IN', 'gemini auto'], 'what is in use is always shown');
same(choices('', '', {whisper: false})[0].detail, 'Whisper, not installed', 'no Whisper');
for (const [names, can] of [[['ggml-large-v3-q5_0.bin'], true], [['ggml-large-v3-turbo-q5_0.bin', 'ggml-base.en.bin', 'ggml-distil-large-v3.bin'], false],
    [['ggml-silero-v6.2.0.bin', 'notes.txt'], false], [['ggml-large-v3-turbo.bin', 'ggml-small.bin'], true], [[], false]])
    same(canTranslate(names), can, `can translate: ${names}`);
// a space before the next word?
for (const [before, space] of [['', false], ['Hello.', true], ['Hello. ', false], ['Hello.\n', false], ['one two', true], ['(', false], ['He said "', false],
    ['He said "yes"', true], ['tomorrow."', true], ["it's '", false], ["the dogs'", true], ['"', false], ['a — b —', false], ['I was going to-', true],
    ['\n-', true], ['and/', false], ['#', false], ['me@', false], ['costs $', false], ['costs 50 €', true], ['50%', true], ['\u0986\u09ae\u09bf', true],
    ['\u0964', true], ['\u6211\u4eec', false], ['\u3002', false], ['\u30b3\u30fc', false], ['\uc548\ub155', true], ['\u0e44\u0e17\u0e22', true],
    ['\ud83d\ude00', true], ['\u200b', false], ['Hello.\n\u200b', false], ['Hello.\u200b', true]])
    same(needsSpace(before), space, `space after ${JSON.stringify(before)}`);
// a long text is handed over in pieces
same(pieces('', 5), [], 'nothing');
same(pieces('short', 5), ['short'], 'fits');
same(pieces('one two three', 5), ['one t', 'wo th', 'ree'], 'in pieces');
same(pieces('\u0986\u09ae\u09bf\ud83d\ude00x', 7), ['\u0986\u09ae', '\u09bf\ud83d\ude00', 'x'], 'bytes, not characters; an emoji is never cut');
if (failed) throw new Error(`${failed} failed`);
print('all modes tests passed');
