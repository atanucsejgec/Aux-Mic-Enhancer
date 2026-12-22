// "scratch that", "clear", "clear two", "clear all": work out what to delete. No GNOME imports, so it can be tested.
//
//  entries  what voice typing typed, newest last: {win, text, needSpace, at}
//           (at = where it starts in the text before the cursor, if the app told us)
//  what     'last' = the last phrase, 'all' = everything that was dictated, a number = that many words
//  before   the text before the cursor, or null if the app doesn't tell us
//
// 'last' and 'all' only ever take back dictated text; a number takes any words, also ones typed by hand.
// Returns {chars, retype, words, removed, rest, needSpace}:
//  chars      characters to delete before the cursor
//  retype     text typed by hand in between, to put back after that
//  words      > 0: delete this many words with the app's own "delete word" key instead (text unknown)
//  removed    the deleted text, for "undo" ('' = unknown)
//  rest       the entries that stay
//  needSpace  does the next phrase start with a space?
const length = text => [...text].length;

function cutWords(text, count, keepBlank) {
    let keep = text;
    for (let i = 0; keep && i < count; i++) {
        keep = keep.trimEnd().replace(/\S+$/, '');
        if (!keepBlank) keep = keep.replace(/[^\S\n]+$/, '');      // a new line before the word stays
    }
    return keep;
}

/** The entries again, shortened to the first `size` characters of all their text. */
function shorten(own, size) {
    const rest = [];
    for (const e of own) {
        if (size <= 0) break;
        const text = e.text.slice(0, size);
        size -= text.length;
        rest.push({...e, text});
    }
    return rest;
}

/** Where each entry is in `before` (-1 = not found, it was changed by hand). */
function locate(own, before) {
    const joined = own.map(e => e.text).join('');
    // where they were typed, if they are all still there; that also tells two equal words apart
    if (own.length && own.every(e => e.at !== undefined && before.startsWith(e.text, e.at))) return own.map(e => e.at);
    const start = before.endsWith(joined) ? before.length - joined.length : -1;
    const places = [];
    let limit = before.length, next = before.length;
    for (let i = own.length - 1; i >= 0; i--) {
        const {text, at} = own[i];
        let place;
        if (start >= 0) place = next -= text.length;                // nothing was typed in between or after it
        else if (at !== undefined && at + text.length <= limit && before.startsWith(text, at)) place = at;
        else place = limit < text.length ? -1 : before.lastIndexOf(text, limit - text.length);
        places[i] = place;
        if (place >= 0) limit = place;
    }
    return places;
}

export function takeBack(entries, win, what, before = null) {
    let start = entries.length;
    while (start > 0 && win && entries[start - 1].win === win) start--;
    const own = entries.slice(start), others = entries.slice(0, start);
    const nothing = {chars: 0, retype: '', words: 0, removed: '', rest: entries, needSpace: null};
    const count = what === 'all' || what === 'last' ? 0 : what;
    if (!win || !count && !own.length) return nothing;

    const all = own.map(e => e.text).join('');
    // Apps tell only the last 4000 bytes or so. If that is all our own text, the rest of it is before that.
    if (before && !count && all.length > before.length && all.endsWith(before)) before = null;
    if (before === null) {
        if (count) {
            const keep = cutWords(all, count, true);                // that key leaves the space before the word
            return {...nothing, words: count, rest: [...others, ...shorten(own, keep.length)], needSpace: false};
        }
        const gone = what === 'all' ? own : own.slice(-1);
        const removed = gone.map(e => e.text).join('');
        return {...nothing, chars: length(removed), removed, needSpace: gone[0].needSpace,
            rest: [...others, ...own.slice(0, own.length - gone.length)]};
    }

    const places = locate(own, before);
    if (count) {
        const keep = cutWords(before, count, false);
        const rest = own.flatMap((e, i) => places[i] < 0 || places[i] >= keep.length ? []
            : [{...e, text: e.text.slice(0, keep.length - places[i]), at: places[i]}]);
        return {...nothing, chars: length(before.slice(keep.length)), removed: before.slice(keep.length),
            rest: [...others, ...rest],
            needSpace: needsSpace(keep)};
    }
    const first = what === 'all' ? 0 : own.length - 1;
    const ranges = own.flatMap((e, i) => i < first || places[i] < 0 ? [] : [[places[i], places[i] + e.text.length]]);
    const rest = [...others, ...own.slice(0, first)];
    if (!ranges.length) return {...nothing, rest};
    let retype = '', from = ranges[0][1];
    for (const [a, b] of ranges.slice(1)) {
        retype += before.slice(from, a);
        from = b;
    }
    retype += before.slice(from);
    if (/(^|\s)$/.test(before.slice(0, ranges[0][0]))) retype = retype.replace(/^ /, '');   // no double space
    const left = before.slice(0, ranges[0][0]) + retype;
    const removed = ranges.map(([a, b]) => before.slice(a, b)).join('');
    return {...nothing, chars: length(before.slice(ranges[0][0])), retype, removed, rest, needSpace: needsSpace(left)};
}

/**
 * Does the next phrase start with a space after this text? Not at the start of a text or line, after signs that belong
 * to the next word, after a quote that was just opened, or in Chinese and Japanese, which are written without spaces.
 */
export function needsSpace(before) {
    const text = before.replace(/[\u200b\u2060]+$/, '');         // web editors keep such invisible characters in empty lines
    return text !== '' &&
        !/[\s([{¡¿—/\\@#_]$/.test(text) &&
        !/(?<!\d\s?)[$€£₹]$/.test(text) &&                       // before the number, not after it ("50 €")
        !/(^|[\s([{])["'`“”‘’„«]+$/.test(text) &&                // not the end of "the dogs'"
        !/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\u3000-\u303f\uff00-\uffef]$/u.test(text);
}

/** The text in pieces of at most `max` bytes: an app that gets more than 4096 bytes at once is thrown out by Wayland. */
export function pieces(text, max) {
    const list = [];
    let piece = '', size = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0), bytes = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
        if (size + bytes > max) {
            list.push(piece);
            piece = '';
            size = 0;
        }
        piece += ch;
        size += bytes;
    }
    return piece ? [...list, piece] : list;
}

// "undo": put back what was deleted last.
//
//  step    {before, after, removed}: the text before the cursor before and after it was deleted (null = unknown)
//  same    nothing was dictated or deleted since
//  now     the text before the cursor now, or null
//
// Returns {chars, text, exact}: delete `chars` characters, then type `text`. exact = all is as it was before;
// otherwise something else was written since, and the deleted words are added at the cursor.
export function putBack(step, same, now, needSpace) {
    const {before, after, removed} = step;
    if (now !== null && now === after) {
        let same = 0;
        while (same < after.length && after[same] === before[same]) same++;
        if (same && /[\uD800-\uDBFF]/.test(after[same - 1])) same--;             // never cut an emoji in half
        return {chars: length(after.slice(same)), text: before.slice(same), exact: true};
    }
    if (now === null && after === null && same) return {chars: 0, text: removed, exact: true};
    const space = now === null ? needSpace : needsSpace(now);
    const text = removed.replace(/^ +/, '');
    return {chars: 0, text: (space && !text.startsWith('\n') ? ' ' : '') + text, exact: false};
}
