import { Store } from './store.js';
import { GitHub, sync } from './sync.js';
import { importPdf, shrinkPhoto } from './importer.js';
import { Zip } from './zip.js';
import { uid, val, photoFiles, photosOf, status, totalPcs, totalBoxes, toCsv, photoPath } from './model.js';

const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = n => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const app = $('#app'), dlg = $('#dlg'), viewer = $('#viewer');
const store = new Store();
const plural = (n, w, many = w + 's') => `${n} ${n === 1 ? w : many}`;

/* ---------- small helpers ---------- */

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
}
/** Opens the dialog and resolves with the pressed button's value ('' if dismissed). */
function ask(html, wide) {
  dlg.className = wide ? 'wide' : '';
  dlg.innerHTML = `<form method="dialog">${html}</form>`;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(ok => dlg.addEventListener('close', () => ok(dlg.returnValue), { once: true }));
}
dlg.addEventListener('click', e => { if (e.target === dlg && !dlg.dataset.busy) dlg.close(''); });
dlg.addEventListener('cancel', e => { if (dlg.dataset.busy) e.preventDefault(); });

const money = (list, n) => n === null || n === undefined || n === '' ? '–' : `${list.currency || ''}${Number(n).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "ABC2609-B162" → the part people actually look for, B162, stands out. */
const codeHtml = c => { const i = c.lastIndexOf('-'); return i > 0 && i < c.length - 1 ? `<small>${esc(c.slice(0, i + 1))}</small>${esc(c.slice(i + 1))}` : esc(c); };
const shortCode = c => c.slice(c.lastIndexOf('-') + 1) || c;
const pic = (list, item) => item.pics?.[0] && list.images?.[item.pics[0]];
const packing = item => item.lines.map(l => `${l.ctns ?? '?'} ${l.ctns === 1 ? 'box' : 'boxes'} × ${l.pcs ?? '?'}`).join(' + ');
const live = () => [...store.lists.values()].filter(l => !l.deleted).sort((a, b) => b.createdAt - a.createdAt);

/* ---------- sync ---------- */

const settings = { get: () => JSON.parse(localStorage.getItem('github') || 'null'), set: v => v ? localStorage.setItem('github', JSON.stringify(v)) : localStorage.removeItem('github') };
const syncState = { busy: false, error: '', text: '', last: +localStorage.getItem('lastSync') || 0 };
let edits = 0, syncTimer;
const waiting = () => localStorage.getItem('waiting') === '1';

function syncLabel() {
  if (!settings.get()) return ['On this device only', 'warn'];
  if (syncState.busy) return [syncState.text || 'Saving to GitHub…', ''];
  if (!navigator.onLine) return [waiting() ? 'Offline, will save later' : 'Offline', ''];
  if (syncState.error) return [syncState.retry ? 'Not up to date, retrying' : 'Not saved to GitHub', 'bad'];
  if (waiting()) return ['Changes waiting…', ''];
  return [syncState.last ? `Saved to GitHub ${new Date(syncState.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Connected to GitHub', 'ok'];
}
function paintSync() { const [t, c] = syncLabel(); $$('.sync').forEach(b => { b.textContent = t; b.className = `sync ${c}`; }); }

async function runSync() {
  const cfg = settings.get();
  clearTimeout(syncTimer);
  if (!cfg || syncState.busy) return;
  if (!navigator.onLine) return paintSync();
  Object.assign(syncState, { busy: true, error: '', text: '' }); paintSync();
  const at = edits;
  const go = () => sync(new GitHub(cfg), store, p => { syncState.text = p.getting ? 'Getting changes…' : p.total > 1 ? `Saving photo ${p.done + 1} of ${p.total}` : ''; paintSync(); });
  try {
    await (navigator.locks ? navigator.locks.request('stock-check-sync', go) : go());
    syncState.last = Date.now(); localStorage.setItem('lastSync', syncState.last);
    if (at === edits) localStorage.removeItem('waiting');
  } catch (e) {
    console.error(e);
    syncState.error = e.message;
    syncState.retry = e.status === 0 || e.status === 403 || e.status >= 500;
    if (syncState.retry) syncTimer = setTimeout(runSync, e.status ? 120000 : 20000);
  }
  syncState.busy = false; paintSync();
  if (at !== edits) scheduleSync();
}
function scheduleSync(ms = 12000) { clearTimeout(syncTimer); if (settings.get()) syncTimer = setTimeout(runSync, ms); }

store.addEventListener('change', e => {
  if (e.detail.local) { edits++; localStorage.setItem('waiting', '1'); scheduleSync(); paintSync(); }
  else remoteRefresh();
});
// Something arrived from GitHub: redraw, unless the person is typing.
let refreshTimer;
function remoteRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return remoteRefresh(); render(true); }, 300);
}
addEventListener('online', () => { paintSync(); scheduleSync(500); });
addEventListener('offline', paintSync);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - syncState.last > 60000) scheduleSync(1500); });

/* ---------- screens ---------- */

const view = { filter: {}, query: {}, scroll: {}, order: null };
let urls = [];
const go = h => { location.hash = h; };
const route = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);

let shown = '';
function render(keep) {
  urls.forEach(URL.revokeObjectURL); urls = [];
  const [kind, listId, itemId] = route(), list = store.lists.get(listId);
  const y = scrollY;
  if (shown.startsWith('list:') && !keep) view.scroll[shown.slice(5)] = view.lastY ?? 0;
  if (kind === 'list' && list && !list.deleted) {
    const i = itemId ? list.items.findIndex(x => x.id === itemId) : -1;
    if (i >= 0) { shown = 'item'; renderItem(list, list.items[i]); scrollTo(0, keep ? y : 0); }
    else { view.order = null; shown = 'list:' + listId; renderList(list); scrollTo(0, keep ? y : view.scroll[listId] || 0); }
  } else { shown = 'home'; renderHome(); scrollTo(0, 0); }
  paintSync();
}
addEventListener('hashchange', () => render());
addEventListener('scroll', () => { if (shown.startsWith('list:')) view.lastY = scrollY; }, { passive: true });

const counts = list => {
  const c = { all: list.items.length, left: 0, noReceived: 0, noPhoto: 0, noSize: 0, problem: 0, done: 0 };
  for (const it of list.items) {
    const s = status(store.rec(list.id, it.id));
    if (s.done) c.done++; else c.left++;
    if (!s.received) c.noReceived++;
    if (!s.photo) c.noPhoto++;
    if (!s.size) c.noSize++;
    if (s.problem) c.problem++;
  }
  return c;
};
const bar = (n, of) => `<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${of}" aria-valuenow="${n}" aria-label="Items done"><i style="width:${of ? n / of * 100 : 0}%"></i></div>`;

function renderHome() {
  document.title = 'Stock check';
  const lists = live();
  app.innerHTML = `<header class="top"><h1>Stock check</h1><button class="sync" data-do="settings"></button></header>
  <div class="page">
    ${lists.length ? `<ul class="lists">${lists.map(l => {
      const c = counts(l);
      return `<li><a href="#/list/${encodeURIComponent(l.id)}"><strong dir="auto">${esc(l.name)}</strong>
        <span class="muted">${esc([l.meta?.date, l.meta?.container, plural(c.all, 'item')].filter(Boolean).join(' · '))}</span>
        ${bar(c.done, c.all)}<span>${c.done} of ${c.all} done${c.problem ? `, <b class="bad">${plural(c.problem, 'problem')}</b>` : ''}</span></a></li>`;
    }).join('')}</ul>` : `<div class="empty"><h2>No lists yet</h2><p>Import a supplier invoice as a PDF. The app reads the item numbers, pictures, boxes and prices, and turns them into a checklist.</p></div>`}
    <div class="row"><button class="primary" data-do="import">Import PDF</button><button data-do="blank">New empty list</button></div>
  </div>`;
}

const FILTERS = [['all', 'All'], ['left', 'To do'], ['noReceived', 'Not checked'], ['noPhoto', 'No photo'], ['noSize', 'No size'], ['problem', 'Problems'], ['done', 'Done']];
function matches(list, it, f, q) {
  const s = status(store.rec(list.id, it.id));
  const ok = { all: true, left: !s.done, done: s.done, noReceived: !s.received, noPhoto: !s.photo, noSize: !s.size, problem: s.problem }[f];
  return ok && (!q || `${it.code} ${it.desc} ${it.barcode || ''}`.toLowerCase().includes(q));
}
const visible = list => { const q = (view.query[list.id] || '').trim().toLowerCase(), f = view.filter[list.id] || 'all'; return list.items.filter(it => matches(list, it, f, q)); };

function marks(s) {
  const m = (on, n, t, bad) => `<span class="mark ${bad ? 'bad' : on ? 'on' : ''}" title="${t}">${icon(n)}<span class="sr">${t}</span></span>`;
  return `<span class="marks">${m(s.received, 'box', s.problem ? 'Problem with delivery' : s.received ? 'Received' : 'Not checked', s.problem)}${m(s.photo, 'cam', s.photo ? 'Has photo' : 'No photo')}${m(s.size, 'rule', s.size ? 'Measured' : 'Not measured')}</span>`;
}
function rowHtml(list, it) {
  const r = store.rec(list.id, it.id), s = status(r), p = pic(list, it);
  const size = ['h', 'w', 'd'].map(k => val(r, k)).some(v => v !== '') ? ['h', 'w', 'd'].map(k => val(r, k) || '–').join(' × ') : '';
  return `<li class="${s.done ? 'done' : ''}"><a href="#/list/${encodeURIComponent(list.id)}/${encodeURIComponent(it.id)}">
    <span class="thumb">${p ? `<img src="${p}" alt="" loading="lazy" decoding="async">` : '<span class="nopic">No picture</span>'}</span>
    <span class="code">${codeHtml(it.code)}</span>
    <span class="desc" dir="auto">${esc(it.desc)}</span>
    <span class="pack">${packing(it)}<span class="pcs"> = ${totalPcs(it)} pcs</span>${it.sharedWith ? '<span class="shared">, shared</span>' : ''}</span>
    <span class="price">${money(list, it.lines[0]?.price)}</span>
    <span class="size">${size}</span>
    ${marks(s)}</a></li>`;
}

function renderList(list) {
  document.title = `${list.name} · Stock check`;
  app.innerHTML = `<header class="top"><a class="iconbtn" href="#/" aria-label="All lists">${icon('back')}</a><h1 dir="auto">${esc(list.name)}</h1><button class="sync" data-do="settings"></button><button class="iconbtn" data-do="list-menu" aria-label="List options">${icon('more')}</button></header>
  <div class="tools"><input type="search" id="q" placeholder="Item number or name" aria-label="Search items" autocomplete="off" enterkeyhint="search" value="${esc(view.query[list.id] || '')}"><div class="chips" role="group" aria-label="Filter"></div></div>
  <div class="page listpage"><div class="heads" aria-hidden="true"><span>Picture</span><span>Item no</span><span>Description</span><span>Boxes × pcs in box</span><span>Price</span><span>H × W × D cm</span><span>Status</span></div><ul class="items"></ul></div>`;
  fillList(list);
  $('#q').addEventListener('input', e => { view.query[list.id] = e.target.value; fillList(list); });
}
function fillList(list) {
  const c = counts(list), f = view.filter[list.id] || 'all';
  const chips = $('.chips'), left = chips.scrollLeft;
  chips.innerHTML = FILTERS.filter(([k]) => k === f || !['problem', 'done'].includes(k) || c[k]).map(([k, t]) => `<button data-filter="${k}" aria-pressed="${k === f}">${t} <b>${c[k]}</b></button>`).join('');
  chips.scrollLeft = left;
  const sel = $('[aria-pressed=true]', chips), a = sel.offsetLeft - chips.offsetLeft;
  if (a < chips.scrollLeft || a + sel.offsetWidth > chips.scrollLeft + chips.clientWidth) chips.scrollLeft = a - 16;
  const rows = visible(list);
  $('.items').innerHTML = rows.map(it => rowHtml(list, it)).join('') || `<li class="none">${list.items.length ? 'No items match.' : 'This list is empty. Use the menu at the top to add items.'}</li>`;
}

function renderItem(list, it) {
  const r = store.rec(list.id, it.id), st = val(r, 'st');
  document.title = `${it.code} · ${list.name}`;
  if (!view.order?.includes(it.id)) { const v = list.items.filter(x => matches(list, x, view.filter[list.id] || 'all', '')).map(x => x.id); view.order = v.includes(it.id) ? v : list.items.map(x => x.id); }
  const o = view.order, i = o.indexOf(it.id), href = id => `#/list/${encodeURIComponent(list.id)}/${encodeURIComponent(id)}`;
  const nav = (id, n, label) => id ? `<a class="iconbtn" href="${href(id)}" data-replace aria-label="${label}">${icon(n)}</a>` : `<span class="iconbtn off">${icon(n)}</span>`;
  app.innerHTML = `<header class="top"><a class="iconbtn" href="#/list/${encodeURIComponent(list.id)}" aria-label="Back to list">${icon('back')}</a><h1 class="code">${codeHtml(it.code)}</h1><span class="muted pos">${i + 1} of ${o.length}</span><button class="iconbtn" data-do="item-menu" aria-label="Item options">${icon('more')}</button></header>
  <div class="page item" data-list="${esc(list.id)}" data-item="${esc(it.id)}">
    <section class="facts">
      <div class="ref">${it.pics?.map(p => `<button data-do="see-ref" data-src="${p}"><img src="${list.images[p]}" alt="Supplier picture of ${esc(it.desc)}"></button>`).join('') || '<span class="nopic">No supplier picture</span>'}</div>
      <div><h2 dir="auto">${esc(it.desc) || 'No description'}</h2>
      <table><tr><th>Boxes</th><th>Per box</th><th>Price</th></tr>${it.lines.map(l => `<tr><td>${l.ctns ?? '–'}</td><td>${l.pcs ?? '–'}</td><td>${money(list, l.price)}</td></tr>`).join('')}</table>
      <p>Expect <b>${plural(totalPcs(it), 'piece')}</b>${it.lines.length > 1 ? ` in ${plural(totalBoxes(it), 'box', 'boxes')}` : ''}.</p>
      ${it.sharedWith ? `<p>Packed in the same box as ${it.sharedWith.map(c => { const x = list.items.find(y => y.code === c); return x ? `<a href="${href(x.id)}" data-replace>${esc(shortCode(c))}</a>` : esc(c); }).join(', ')}.</p>` : ''}
      ${it.barcode ? `<p class="muted">Barcode ${esc(it.barcode)}</p>` : ''}</div>
    </section>

    <section><h3>Received</h3>
      <div class="seg" role="group" aria-label="Received"><button data-st="ok" aria-pressed="${st === 'ok'}">All ${totalPcs(it)} received</button><button data-st="bad" aria-pressed="${st === 'bad'}">There's a problem</button></div>
      <div class="problem" ${st === 'bad' ? '' : 'hidden'}>
        ${[['boxes', 'Boxes received', totalBoxes(it)], ['pcs', 'Pieces received', totalPcs(it)], ['dmg', 'Damaged pieces', 0]].map(([k, t, n]) => `<label>${t}<input data-f="${k}" inputmode="numeric" autocomplete="off" value="${esc(val(r, k))}" placeholder="${n}"></label>`).join('')}
      </div>
    </section>

    <section><h3>Photos</h3><div class="photos"></div></section>

    <section><h3>Size in cm</h3>
      <div class="dims">${[['h', 'Height'], ['w', 'Width'], ['d', 'Depth']].map(([k, t]) => `<label>${t}<input data-f="${k}" inputmode="decimal" autocomplete="off" enterkeyhint="${k === 'd' ? 'done' : 'next'}" value="${esc(val(r, k))}"></label>`).join('')}</div>
    </section>

    <section><label class="note"><h3>Note</h3><textarea data-f="note" rows="2" dir="auto">${esc(val(r, 'note'))}</textarea></label></section>
  </div>
  <nav class="dock">${nav(o[i - 1], 'back', 'Previous item')}<button class="primary" data-do="camera">${icon('cam')} Take photo</button>${nav(o[i + 1], 'next', 'Next item')}</nav>`;
  paintPhotos(list, it);
}

async function paintPhotos(list, it) {
  const el = $('.photos'), ids = photosOf(store.rec(list.id, it.id));
  el.innerHTML = ids.map(id => `<button data-photo="${id}" aria-label="Open photo"><span class="nopic">Loading…</span></button>`).join('') + `<button class="add" data-do="gallery">Add from gallery</button>`;
  for (const id of ids) {
    const url = await photoUrl(list.id, it.id, id).catch(e => { console.warn(e); return null; });
    const b = $(`[data-photo="${id}"]`, el);
    if (b) b.innerHTML = url ? `<img src="${url}" alt="Your photo of ${esc(it.code)}">` : `<span class="nopic">${navigator.onLine ? 'Not uploaded yet from the other device' : 'Opens when online'}</span>`;
  }
}
/** The photo from this device, or fetched once from GitHub if another device took it. */
async function photoBlob(listId, itemId, id) {
  let blob = (await store.photo(id))?.blob;
  if (!blob) {
    const cfg = settings.get();
    if (!cfg || !navigator.onLine) return null;
    blob = await new GitHub(cfg).photo(photoPath(listId, itemId, id));
    await store.patchPhoto(id, { listId, itemId, blob, uploaded: 1 });
  }
  return blob;
}
async function photoUrl(listId, itemId, id) {
  const blob = await photoBlob(listId, itemId, id);
  if (!blob) return null;
  const u = URL.createObjectURL(blob);
  urls.push(u);
  return u;
}

/* ---------- actions ---------- */

const current = () => { const [, l, i] = route(), list = store.lists.get(l); return { list, it: list?.items.find(x => x.id === i) }; };

const actions = {
  import: () => $('#pick-pdf').click(),
  camera: () => $('#pick-cam').click(),
  gallery: () => $('#pick-img').click(),
  settings: openSettings,
  'see-ref': b => { const { list } = current(); viewer.innerHTML = `<img src="${list.images[b.dataset.src]}" alt=""><div class="row"><button data-close>Close</button></div>`; viewer.showModal(); },
  async blank() {
    if (await ask(`<h2>New empty list</h2><label>Name<input id="n" required autocomplete="off"></label><div class="row"><button class="primary" value="ok">Create</button><button value="" formnovalidate>Cancel</button></div>`) !== 'ok') return;
    const list = newList($('#n', dlg).value.trim() || 'Stock check', { items: [], images: {}, charges: [], currency: '￥', meta: {} });
    await store.saveList(list);
    go(`/list/${list.id}`);
  },
  async 'list-menu'() {
    const { list } = current();
    const r = await ask(`<h2 dir="auto">${esc(list.name)}</h2><p class="muted">${plural(list.items.length, 'item')}${list.sums ? `, ${list.sums.ctns} boxes, ${money(list, list.sums.amount)}` : ''}</p>
      <div class="menu"><button value="csv">Download as spreadsheet (CSV)</button><button value="zip">Download photos (ZIP)</button><button value="add">Add an item</button><button value="rename">Rename list</button><button value="delete" class="bad">Delete list</button></div><div class="row"><button value="">Close</button></div>`);
    if (r === 'csv') download(new Blob(['\ufeff' + toCsv(list, store.checks.get(list.id))], { type: 'text/csv' }), list.name.replace(/[\\/:*?"<>|]/g, '-') + '.csv');
    if (r === 'zip') exportPhotos(list);
    if (r === 'add') editItem(list);
    if (r === 'rename' && await ask(`<h2>Rename list</h2><label>Name<input id="n" required dir="auto" autocomplete="off" value="${esc(list.name)}"></label><div class="row"><button class="primary" value="ok">Save</button><button value="" formnovalidate>Cancel</button></div>`) === 'ok') {
      list.name = $('#n', dlg).value.trim() || list.name; await store.saveList(list); render(true);
    }
    if (r === 'delete' && await ask(`<h2>Delete this list?</h2><p>Removes the list and its photos from this device, and hides it on your other devices. ${settings.get() ? 'Photos already saved to GitHub stay there.' : 'It is not backed up anywhere, so this cannot be undone.'}</p><div class="row"><button class="danger" value="ok">Delete list</button><button value="" autofocus>Keep it</button></div>`) === 'ok') {
      await store.deleteList(list.id); go('/');
    }
  },
  async 'item-menu'() {
    const { list, it } = current();
    const r = await ask(`<h2>${esc(it.code)}</h2><div class="menu"><button value="edit">Edit item details</button><button value="clear">Clear received, size and note</button><button value="remove" class="bad">Remove from list</button></div><div class="row"><button value="">Close</button></div>`);
    if (r === 'edit') editItem(list, it);
    if (r === 'clear') { await store.setFields(list.id, it.id, Object.fromEntries(['st', 'boxes', 'pcs', 'dmg', 'h', 'w', 'd', 'note'].map(k => [k, '']))); render(true); }
    if (r === 'remove' && await ask(`<h2>Remove ${esc(it.code)}?</h2><p>It will no longer be counted in this list.</p><div class="row"><button class="danger" value="ok">Remove item</button><button value="" autofocus>Keep it</button></div>`) === 'ok') {
      list.items = list.items.filter(x => x.id !== it.id); await store.saveList(list); go(`/list/${list.id}`);
    }
  },
};

const newList = (name, r) => ({ id: `${r.meta?.date || new Date().toISOString().slice(0, 10)}-${uid(6)}`, name, createdAt: Date.now(), updatedAt: 0, meta: r.meta, currency: r.currency, items: r.items, images: r.images, charges: r.charges, sums: r.sums, stated: r.stated });

async function editItem(list, it) {
  const lines = it?.lines || [{ ctns: 1, pcs: 1, price: '' }];
  const f = (id, t, v, mode) => `<label>${t}<input id="${id}" value="${esc(v)}" autocomplete="off" ${mode ? `inputmode="${mode}"` : 'dir="auto"'}></label>`;
  const r = await ask(`<h2>${it ? 'Edit item' : 'Add an item'}</h2>${it ? `<p class="muted">${esc(it.code)}</p>` : f('e-code', 'Item no', '')}${f('e-desc', 'Description', it?.desc || '')}
    ${lines.map((l, i) => `<div class="dims">${f(`e-c${i}`, 'Boxes', l.ctns ?? '', 'numeric')}${f(`e-p${i}`, 'In each box', l.pcs ?? '', 'numeric')}${f(`e-m${i}`, 'Price', l.price ?? '', 'decimal')}</div>`).join('')}
    <div class="row"><button class="primary" value="ok">Save</button><button value="">Cancel</button></div>`);
  if (r !== 'ok') return;
  const g = id => $(`#${id}`, dlg).value.trim(), n = id => { const v = parseFloat(toNumber(g(id))); return isNaN(v) ? null : v; };
  const next = lines.map((l, i) => { const ctns = n(`e-c${i}`), pcs = n(`e-p${i}`); return { ...l, ctns, pcs, qty: l.ctns === ctns && l.pcs === pcs && it ? l.qty : (ctns || 0) * (pcs || 0), price: n(`e-m${i}`) }; });
  if (it) Object.assign(it, { desc: g('e-desc'), lines: next });
  else {
    const code = g('e-code');
    if (!code) return toast('An item number is needed.');
    if (list.items.some(x => x.code === code)) return toast(`${code} is already in this list.`);
    it = { id: code.replace(/[^\w.-]/g, '_') + '~' + uid(3), code, desc: g('e-desc'), barcode: '', lines: next, pics: [] };
    list.items.push(it);
  }
  await store.saveList(list);
  location.hash === `#/list/${list.id}/${encodeURIComponent(it.id)}` ? render(true) : go(`/list/${list.id}/${encodeURIComponent(it.id)}`);
}

function download(blob, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function exportPhotos(list) {
  const files = photoFiles(list, store.checks.get(list.id)), zip = new Zip(), missing = [];
  if (!files.length) return toast('This list has no photos yet.');
  let stopped = false;
  const closed = ask(`<h2>Preparing photos</h2><p id="prog">Starting…</p><div class="row"><button value="">Cancel</button></div>`).then(() => { stopped = true; });
  let blob;
  try {
    for (const [i, f] of files.entries()) {
      if (stopped) return;
      $('#prog', dlg).textContent = `Photo ${i + 1} of ${files.length}`;
      const b = await photoBlob(list.id, f.itemId, f.id).catch(e => { console.warn(e); return null; });
      if (b) await zip.add(f.name, b, f.at); else missing.push(f.name);
    }
    if (stopped) return;
    if (zip.count) blob = zip.finish();
  } catch (e) { console.error(e); if (!stopped) { dlg.close(''); await closed; toast(e.message); } return; }
  dlg.close(''); await closed;
  const mb = blob ? blob.size / 1048576 : 0, name = list.name.replace(/[\\/:*?"<>|]/g, '-') + ' photos.zip';
  const gap = missing.length ? `<p class="bad">${plural(missing.length, 'photo')} could not be included: ${esc(missing.slice(0, 8).join(', '))}${missing.length > 8 ? '…' : ''}</p><p>They were taken on another device. ${navigator.onLine ? 'They may not be uploaded yet.' : 'Connect to the internet and try again.'}</p>` : '';
  if (!blob) return void ask(`<h2>No photos to download</h2>${gap}<div class="row"><button value="">Close</button></div>`);
  // Saving waits for a tap: browsers block downloads that start long after the last one.
  if (await ask(`<h2>${plural(zip.count, 'photo')} ready</h2><p class="muted">${mb < 0.1 ? 'Under 0.1' : mb.toFixed(1)} MB</p>${gap}<div class="row"><button class="primary" value="ok">Save ZIP</button><button value="">Cancel</button></div>`) !== 'ok') return;
  const file = new File([blob], name, { type: 'application/zip' });
  // An iPhone home screen app has no downloads, so it uses the share sheet (Save to Files).
  if (navigator.standalone && navigator.canShare?.({ files: [file] })) navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') { console.error(e); toast('The ZIP could not be saved here. Try it on a computer.'); } });
  else download(blob, name);
}

$('#pick-pdf').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const name = file.name.replace(/\.pdf$/i, '').normalize('NFC');
  dlg.dataset.busy = 1;
  const closed = ask(`<h2>Reading the invoice</h2><p id="prog">Opening…</p>`);
  let r, err;
  try { r = await importPdf(file, t => { $('#prog', dlg).textContent = t; }); if (!r.items.length) throw new Error('The table was found, but it has no item numbers in it.'); } catch (x) { console.error(x); err = x; }
  delete dlg.dataset.busy; dlg.close(''); await closed;
  if (err) return void ask(`<h2>This PDF could not be imported</h2><p>${esc(err.message)}</p><p class="muted">The app needs a PDF saved from Excel with a ruled table, not a scan or a photo.</p><div class="row"><button value="">Close</button></div>`);

  const same = live().find(l => l.name === name), { sums, stated, warnings } = r;
  const check = (got, want, show) => want === null ? show(got) : Math.abs(got - want) < 1 ? `${show(got)} <span class="ok">matches the invoice total</span>` : `${show(got)} <span class="bad">invoice says ${show(want)}</span>`;
  const shared = r.items.filter(i => i.sharedWith).length, nopic = r.items.filter(i => !i.pics.length);
  const choice = await ask(`<h2>Found ${plural(r.items.length, 'item')}</h2><p class="muted" dir="auto">${esc(name)}</p>
    <dl><dt>Boxes</dt><dd>${check(sums.ctns, stated.ctns, String)}</dd><dt>Amount</dt><dd>${check(sums.amount, stated.amount, n => money(r, n))}</dd>
    ${r.charges.length ? `<dt>Extra charges</dt><dd>${money(r, r.charges.reduce((s, c) => s + c.amount, 0))} <span class="muted">shipping and wooden cases, not added as items</span></dd>` : ''}
    ${shared ? `<dt>Shared boxes</dt><dd>${shared} items are packed with others</dd>` : ''}
    ${nopic.length ? `<dt>No picture</dt><dd>${nopic.slice(0, 12).map(i => esc(shortCode(i.code))).join(', ')}${nopic.length > 12 ? '…' : ''}</dd>` : ''}</dl>
    ${warnings.length ? `<p><b>Check these against the PDF</b></p><ul class="warns">${warnings.slice(0, 20).map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    ${same ? `<p>You already have a list with this name. Updating it keeps your photos, sizes and checks.</p><div class="row"><button class="primary" value="update">Update that list</button><button value="new">Add as new</button><button value="">Cancel</button></div>`
      : `<div class="row"><button class="primary" value="new">Add list</button><button value="">Cancel</button></div>`}`);
  if (!choice) return;
  const list = newList(name, r);
  if (choice === 'update') Object.assign(list, { id: same.id, createdAt: same.createdAt, updatedAt: same.updatedAt, items: [...r.items, ...same.items.filter(i => i.id.includes('~') && !r.items.some(x => x.id === i.id))] });
  try { await store.saveList(list); } catch (x) { console.error(x); return toast('Could not save. The device may be out of space.'); }
  navigator.storage?.persist?.();
  go(`/list/${list.id}`);
});

async function addPhotos(e) {
  const files = [...e.target.files], { list, it } = current(); e.target.value = '';
  if (!files.length || !it) return;
  for (const f of files) {
    try { await store.addPhoto(list.id, it.id, uid(10), await shrinkPhoto(f)); } catch (x) { console.error(x); toast(x.name === 'QuotaExceededError' ? 'This device is out of space. The photo was not saved.' : 'That photo could not be saved.'); }
  }
  if (current().it?.id === it.id) paintPhotos(list, it);
}
$('#pick-cam').addEventListener('change', addPhotos);
$('#pick-img').addEventListener('change', addPhotos);

/** Accept Arabic digits and a comma as the decimal point. */
const toNumber = s => s.replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6f0).replace(/[,٫]/g, '.').replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');

app.addEventListener('input', e => {
  const k = e.target.dataset.f; if (!k) return;
  const { list, it } = current();
  let v = e.target.value;
  if (k !== 'note') { const c = toNumber(v); if (c !== v) e.target.value = v = c; }
  store.setFields(list.id, it.id, { [k]: v }).catch(saveFailed);
});
const saveFailed = x => { console.error(x); toast('Could not save on this device. It may be out of space.'); };
app.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.matches('.dims input, .problem input')) return;
  e.preventDefault();
  const all = $$('input', e.target.closest('section')), n = all[all.indexOf(e.target) + 1];
  n ? n.focus() : e.target.blur();
});

document.addEventListener('click', async e => {
  const b = e.target.closest('button, a'); if (!b) return;
  if (b.dataset.replace !== undefined) { e.preventDefault(); history.replaceState(null, '', b.getAttribute('href')); render(); }
  else if (b.dataset.do) actions[b.dataset.do]?.(b);
  else if (b.dataset.close !== undefined) viewer.close();
  else if (b.dataset.filter) { const { list } = current(); view.filter[list.id] = b.dataset.filter; fillList(list); scrollTo(0, 0); }
  else if (b.dataset.st) {
    const { list, it } = current(), v = b.getAttribute('aria-pressed') === 'true' ? '' : b.dataset.st;
    $$('.seg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.st === v));
    $('.problem').hidden = v !== 'bad';
    store.setFields(list.id, it.id, { st: v }).catch(saveFailed);
  } else if (b.dataset.photo) {
    const src = $('img', b)?.src, { list, it } = current(); if (!src) return;
    viewer.innerHTML = `<img src="${src}" alt="Your photo of ${esc(it.code)}"><div class="row"><button data-close>Close</button><button class="danger" id="del">Delete photo</button></div>`;
    viewer.showModal();
    $('#del').onclick = async ev => {
      if (!ev.target.dataset.sure) { ev.target.dataset.sure = 1; ev.target.textContent = 'Tap again to delete'; return; }
      await store.removePhoto(list.id, it.id, b.dataset.photo); viewer.close(); paintPhotos(list, it);
    };
  }
});

/* ---------- GitHub settings ---------- */

async function openSettings() {
  const cfg = settings.get();
  if (cfg) {
    const r = await ask(`<h2>${syncState.error ? 'Not up to date with GitHub' : 'Connected to GitHub'}</h2><p>Repository <b>${esc(cfg.repo)}</b></p>
      ${syncState.error ? `<p class="bad">${esc(syncState.error)}</p>` : `<p class="muted">${esc(syncLabel()[0])}</p>`}
      <p>Changes save on this device straight away, and go to GitHub a few seconds later when you are online.</p>
      <div class="row"><button class="primary" value="sync">Sync now</button><button value="off">Disconnect</button><button value="">Close</button></div>`);
    if (r === 'sync') runSync();
    if (r === 'off') { settings.set(null); syncState.error = ''; paintSync(); toast('Disconnected. Your lists are still on this device.'); }
    return;
  }
  const closed = ask(`<h2>Save to GitHub</h2><p>Right now everything is stored only on this device. Connect a private repository to back it up and to see the same lists on another device.</p>
    <ol><li><a href="https://github.com/new?name=stock-check-data&visibility=private" target="_blank" rel="noopener">Create a repository</a> called stock-check-data. Choose <b>Private</b>.</li>
    <li><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Create a token</a>. Under Repository access pick only that repository. Under Permissions, set <b>Contents</b> to <b>Read and write</b>.</li>
    <li>Fill in both here.</li></ol>
    <label>Repository<input id="g-repo" placeholder="your-name/stock-check-data" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"></label>
    <label>Token<input id="g-token" type="password" autocomplete="off" placeholder="github_pat_…"></label>
    <p class="muted">The token is kept only in this browser.</p><p class="bad" id="g-err" role="alert"></p>
    <div class="row"><button type="button" class="primary" id="g-go">Connect</button><button value="">Cancel</button></div>`, true);
  $('#g-go').onclick = async ev => {
    const btn = ev.target, err = $('#g-err'), repo = $('#g-repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, ''), token = $('#g-token').value.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return void (err.textContent = 'Write the repository as owner/name.');
    if (!token) return void (err.textContent = 'Paste the token.');
    btn.disabled = true; btn.textContent = 'Connecting…'; err.textContent = '';
    try {
      const branch = await new GitHub({ repo, token }).check();
      if ((await store.meta('knownRepo')) !== repo) { await store.setMeta('known', {}); await store.setMeta('knownRepo', repo); await reuploadAll(); }
      settings.set({ repo, token, branch });
      dlg.close(''); runSync();
    } catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Connect'; }
  };
  await closed;
}
/** A different repository starts empty, so every photo on this device has to be sent again. */
async function reuploadAll() {
  for (const [, c] of store.checks) for (const r of Object.values(c.items)) for (const id of photosOf(r)) if (await store.photo(id)) await store.patchPhoto(id, { uploaded: 0, blobSha: null });
}

/* ---------- start ---------- */

try {
  await store.open();
  render();
  scheduleSync(800);
} catch (e) {
  console.error(e);
  app.innerHTML = `<div class="page empty"><h2>Storage is not available</h2><p>This browser is blocking on-device storage, often because of a private window. Open the app in a normal window.</p></div>`;
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn('Offline mode unavailable', e));
