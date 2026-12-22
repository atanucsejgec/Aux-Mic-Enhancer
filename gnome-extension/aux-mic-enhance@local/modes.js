// Which engine and language voice typing uses, and the settings the extension reads itself.
// No GNOME imports, so it can be tested on its own (tests/test_modes.js).

export const DEFAULT_LANGS = ['bn-IN', 'hi-IN'];
export const TRANSLATE = 'whisper translate';       // speak any language, get English

/** The value of KEY=value in the text of voice-type.conf, or ''. */
export function setting(conf, key) {
    let value = '';
    for (const line of conf.split('\n')) {
        const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
        if (m && m[1] === key) value = m[2].replace(/^(["'])(.*)\1$/, '$2');
    }
    return value;
}

/** [voice typing key, screen text key]: Page Up and Page Down, or the other way round with VOICE_KEY=Page_Down. */
export function hotkeys(conf) {
    const down = /^page[_ ]?down$/i.test(setting(conf, 'VOICE_KEY'));
    return down ? ['Page_Down', 'Page_Up'] : ['Page_Up', 'Page_Down'];
}

/** The saved line as one of the modes: 'whisper', 'whisper translate', 'gemini auto', 'gemini bn-IN'. */
export function parseMode(line) {
    const mode = line.split('\n')[0].trim();
    if (/^whisper\s+translate$/.test(mode)) return TRANSLATE;
    const m = mode.match(/^gemini(?:\s+(auto|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*))?$/);
    return m ? `gemini ${m[1] ?? 'auto'}` : 'whisper';
}

/** Is one of these model files able to translate? The turbo, distil and English-only ones can't (as in voice-type). */
export function canTranslate(files) {
    return files.some(f => /^ggml-.*\.bin$/.test(f) && !/silero|turbo|distil|\.en\b/i.test(f));
}

/** The switches below the first line: {live, keepOn}. */
export function parseSwitches(text) {
    const lines = text.split('\n').slice(1).map(l => l.trim());
    return {live: lines.includes('live'), keepOn: lines.includes('keep-on')};
}

/** The text of ~/.config/voice-type-mode. */
export function modeFile(mode, {live, keepOn}) {
    return [mode, ...live ? ['live'] : [], ...keepOn ? ['keep-on'] : []].join('\n') + '\n';
}

function languageName(code, inLocale) {
    if (inLocale === 'en' && /^bn\b/.test(code)) return 'Bengali';      // the system says "Bangla"
    try {
        return new Intl.DisplayNames([inLocale], {type: 'language', languageDisplay: 'standard'}).of(code.split('-')[0]);
    } catch {
        return code;
    }
}

/**
 * The rows of the popup: [{mode, title, detail}]. VOICE_GEMINI_LANGS=bn-IN,hi-IN,ta-IN adds languages.
 * whisper = is it installed?  translate = has it a model that can translate?
 */
export function choices(conf, current, {whisper = true, translate = false} = {}) {
    const whisperLang = setting(conf, 'VOICE_LANG') || 'en';
    const langs = setting(conf, 'VOICE_GEMINI_LANGS').split(/[\s,]+/)
        .filter(c => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(c));
    const codes = langs.length ? langs : [...DEFAULT_LANGS];
    const now = parseMode(current);
    if (now.startsWith('gemini ') && now !== 'gemini auto') codes.push(now.slice(7));   // always show what is in use
    const rows = [{
        mode: 'whisper',
        title: whisperLang === 'auto' ? 'Any language' : languageName(whisperLang, 'en'),
        detail: whisper ? 'Whisper, on this computer' : 'Whisper, not installed',
    }];
    if (translate || now === TRANSLATE)                                                  // (what is in use is always shown)
        rows.push({mode: TRANSLATE, title: 'Any language → English', detail: 'Whisper translates, on this computer'});
    for (const code of new Set(codes)) {
        const own = languageName(code, code), english = languageName(code, 'en');
        rows.push({mode: `gemini ${code}`, title: own === english ? own : `${own}  (${english})`, detail: 'Google Gemini'});
    }
    rows.push({mode: 'gemini auto', title: 'Any language', detail: 'Google Gemini, finds it by itself'});
    return rows;
}
