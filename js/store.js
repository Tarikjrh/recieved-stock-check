// On-device storage. IndexedDB rather than localStorage, because localStorage
// stops at about 5 MB and a single list with photos is far bigger than that.
import { mergeChecks, mergeList } from './model.js';

const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const done = tx => new Promise((ok, no) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => no(tx.error); });

export class Store extends EventTarget {
  lists = new Map();
  checks = new Map();

  async open(name = 'stock-check') {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('lists', { keyPath: 'id' });
      db.createObjectStore('checks', { keyPath: 'listId' });
      db.createObjectStore('photos', { keyPath: 'id' }).createIndex('uploaded', 'uploaded');
      db.createObjectStore('meta');
    };
    this.db = await req(r);
    const tx = this.db.transaction(['lists', 'checks']);
    const [lists, checks] = await Promise.all([req(tx.objectStore('lists').getAll()), req(tx.objectStore('checks').getAll())]);
    lists.forEach(l => this.lists.set(l.id, l));
    checks.forEach(c => this.checks.set(c.listId, c));
    return this;
  }

  changed(local) { this.dispatchEvent(new CustomEvent('change', { detail: { local } })); }

  // Writes merge with what is on disk, so a second open tab cannot wipe this one's edits.
  async #put(name, key, merge, get, set) {
    const tx = this.db.transaction(name, 'readwrite'), os = tx.objectStore(name), end = done(tx);
    const old = await req(os.get(key));
    const v = merge(old, get());
    os.put(v);
    await end;
    set(merge(v, get()));
  }
  #saveList(id) { return this.#put('lists', id, mergeList, () => this.lists.get(id), v => this.lists.set(id, v)); }
  #saveChecks(id) { return this.#put('checks', id, mergeChecks, () => this.checks.get(id), v => this.checks.set(id, v)); }

  async saveList(list) {
    list.updatedAt = Math.max(Date.now(), (list.updatedAt || 0) + 1);
    this.lists.set(list.id, list);
    await this.#saveList(list.id);
    this.changed(true);
  }
  async deleteList(id) {
    const l = this.lists.get(id);
    await this.saveList({ id, name: l.name, deleted: true, items: [], updatedAt: l.updatedAt });
    await this.dropPhotos(id);
  }
  async dropPhotos(listId) {
    const tx = this.db.transaction('photos', 'readwrite'), os = tx.objectStore('photos'), end = done(tx);
    os.openCursor().onsuccess = e => { const c = e.target.result; if (c) { if (c.value.listId === listId) c.delete(); c.continue(); } };
    await end;
  }

  rec(listId, itemId) { return this.checks.get(listId)?.items[itemId]; }
  #ensure(listId, itemId) {
    if (!this.checks.has(listId)) this.checks.set(listId, { listId, items: {} });
    return this.checks.get(listId).items[itemId] ||= { f: {}, photos: {} };
  }
  async setFields(listId, itemId, fields) {
    const r = this.#ensure(listId, itemId), t = Date.now();
    for (const [k, v] of Object.entries(fields)) r.f[k] = [v, Math.max(t, (r.f[k]?.[1] || 0) + 1)];
    await this.#saveChecks(listId);
    this.changed(true);
  }

  async addPhoto(listId, itemId, id, blob) {
    const tx = this.db.transaction('photos', 'readwrite'), end = done(tx);
    tx.objectStore('photos').put({ id, listId, itemId, blob, uploaded: 0 });
    await end;
    this.#ensure(listId, itemId).photos[id] = { at: Date.now() };
    await this.#saveChecks(listId);
    this.changed(true);
  }
  async removePhoto(listId, itemId, id) {
    const r = this.#ensure(listId, itemId);
    r.photos[id] = { ...r.photos[id], del: 1 };
    await this.#saveChecks(listId);
    const tx = this.db.transaction('photos', 'readwrite'), end = done(tx);
    tx.objectStore('photos').delete(id);
    await end;
    this.changed(true);
  }
  photo(id) { return req(this.db.transaction('photos').objectStore('photos').get(id)); }
  async patchPhoto(id, patch) {
    const tx = this.db.transaction('photos', 'readwrite'), os = tx.objectStore('photos'), end = done(tx);
    const p = await req(os.get(id));
    if (p || patch.blob) os.put({ ...p, ...patch, id });
    await end;
  }
  pendingPhotos() { return req(this.db.transaction('photos').objectStore('photos').index('uploaded').getAll(0)); }

  // Called by sync with what came from GitHub.
  async takeList(remote) {
    const id = remote.id, before = this.lists.get(id);
    this.lists.set(id, mergeList(before, remote));
    await this.#saveList(id);
    if (remote.deleted && before && !before.deleted && this.lists.get(id).deleted) await this.dropPhotos(id);
    this.changed(false);
  }
  async takeChecks(remote) {
    this.checks.set(remote.listId, mergeChecks(this.checks.get(remote.listId), remote));
    await this.#saveChecks(remote.listId);
    this.changed(false);
  }

  meta(k) { return req(this.db.transaction('meta').objectStore('meta').get(k)); }
  async setMeta(k, v) { const tx = this.db.transaction('meta', 'readwrite'), end = done(tx); tx.objectStore('meta').put(v, k); await end; }
}
