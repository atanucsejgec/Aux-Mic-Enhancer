// "clear", "clear two", "clear all": work out what to delete. Kept apart from extension.js so it can be tested.
//
//  entries  what voice typing typed, newest last: {win, text, needSpace}
//  count    how many words to take back from the end, or 'all'
//
// Only the newest text typed into `win` is ever touched. Returns how many Backspaces to press (chars),
// the entries that stay (rest), and whether the next phrase starts with a space (needSpace).
export function takeBack(entries, win, count) {
    let start = entries.length;
    while (start > 0 && win && entries[start - 1].win === win) start--;
    const own = entries.slice(start);
    if (!own.length) return {chars: 0, rest: entries, needSpace: false};

    const all = own.map(e => e.text).join('');
    let keep = count === 'all' ? '' : all;
    for (let i = 0; keep && count !== 'all' && i < count; i++)
        keep = keep.trimEnd().replace(/\S+$/, '').replace(/[^\S\n]+$/, '');   // a new line before the word stays

    const rest = entries.slice(0, start);
    let left = keep;
    for (const e of own) {
        if (!left) break;
        const text = left.slice(0, e.text.length);
        left = left.slice(text.length);
        rest.push({...e, text});
    }
    return {
        chars: [...all.slice(keep.length)].length,
        rest,
        needSpace: keep ? !keep.endsWith('\n') : own[0].needSpace,
    };
}
