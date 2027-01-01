// Plain data helpers shared by the screens, storage and sync. No browser APIs here.
//
// checks document: { listId, items: { [itemId]: { f: { field: [value, time] }, photos: { [photoId]: { at, del? } } } } }
// Every field carries the time it was set, so edits from two devices merge field by field.

export const uid = (n = 8) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => (b % 36).toString(36)).join('');

/** JSON with sorted keys, so the same data always gives the same text. */
export function stable(v) {
  const sort = x => Array.isArray(x) ? x.map(sort)
    : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => [k, sort(x[k])])) : x;
  return JSON.stringify(sort(v), null, 1) + '\n';
}

const newer = (a, b) => !a ? b : !b ? a : b[1] > a[1] || (b[1] === a[1] && JSON.stringify(b[0]) > JSON.stringify(a[0])) ? b : a;

export function mergeChecks(a, b) {
  const out = { listId: a?.listId || b?.listId, items: {} };
  for (const id of new Set([...Object.keys(a?.items || {}), ...Object.keys(b?.items || {})])) {
    const x = a?.items[id] || {}, y = b?.items[id] || {}, f = {}, photos = {};
    for (const k of new Set([...Object.keys(x.f || {}), ...Object.keys(y.f || {})])) f[k] = newer(x.f?.[k], y.f?.[k]);
    for (const k of new Set([...Object.keys(x.photos || {}), ...Object.keys(y.photos || {})])) {
      const p = x.photos?.[k], q = y.photos?.[k];
      photos[k] = { at: (p || q).at, ...(p?.del || q?.del ? { del: 1 } : {}) }; // a deletion always wins
    }
    out.items[id] = { f, photos };
  }
  return out;
}

export const mergeList = (a, b) => !a ? b : !b ? a : (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;

export const val = (rec, k) => rec?.f?.[k]?.[0] ?? '';
export const photosOf = rec => Object.entries(rec?.photos || {}).filter(([, p]) => !p.del).sort((a, b) => a[1].at - b[1].at).map(([id]) => id);

export const totalPcs = item => item.lines.reduce((s, l) => s + (l.qty || 0), 0);
export const totalBoxes = item => item.lines.reduce((s, l) => s + (l.ctns || 0), 0);

export function status(rec) {
  const received = val(rec, 'st'), photo = photosOf(rec).length > 0;
  const size = ['h', 'w', 'd'].every(k => val(rec, k) !== '');
  return { received, photo, size, problem: received === 'bad', done: !!received && photo && size };
}

export const photoPath = (listId, itemId, photoId) => `lists/${listId}/photos/${itemId}_${photoId}.jpg`;

/** Every photo in a list with its file name: item number, then 1, 2, 3 in the order they were taken. */
export function photoFiles(list, checks) {
  const used = {}, out = [];
  for (const it of list.items) {
    const code = it.code.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, ''), r = checks?.items[it.id];
    for (const id of photosOf(r)) {
      const k = code.toLowerCase(); // the same item number can appear twice on one invoice
      used[k] = (used[k] || 0) + 1;
      out.push({ itemId: it.id, id, at: r.photos[id].at, name: `${code}_${used[k]}.jpg` });
    }
  }
  return out;
}

export function toCsv(list, checks) {
  const q = v => /[",\n]/.test(v = String(v ?? '')) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const rows = [['Item No', 'Description', 'Barcode', 'Boxes', 'Pcs per box', 'Total pcs', 'Price', 'Shares box with', 'Received', 'Boxes received', 'Pcs received', 'Damaged', 'H cm', 'W cm', 'D cm', 'Photos', 'Note']];
  for (const it of list.items) {
    const r = checks?.items[it.id], st = val(r, 'st'), bad = st === 'bad';
    rows.push([it.code, it.desc, it.barcode, it.lines.map(l => l.ctns ?? '').join(' + '), it.lines.map(l => l.pcs ?? '').join(' + '), totalPcs(it), it.lines[0]?.price ?? '',
      (it.sharedWith || []).join(' '), st === 'ok' ? 'Yes' : bad ? 'Problem' : '',
      st === 'ok' ? totalBoxes(it) : bad ? val(r, 'boxes') : '', st === 'ok' ? totalPcs(it) : bad ? val(r, 'pcs') : '', bad ? val(r, 'dmg') : '',
      val(r, 'h'), val(r, 'w'), val(r, 'd'), photosOf(r).length, val(r, 'note')]);
  }
  return rows.map(r => r.map(q).join(',')).join('\n') + '\n';
}
