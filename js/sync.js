// Saves everything to a private GitHub repository, and brings in changes made on
// other devices. Uses GitHub's Git Data API so each sync is one commit.
//
//   lists/<id>/list.json    the imported invoice, with its small pictures
//   lists/<id>/checks.json  what was received, sizes, notes, photo index
//   lists/<id>/report.csv   the same thing, readable on GitHub or in Excel
//   lists/<id>/photos/      the photos, named by item number
import { stable, toCsv, photoPath } from './model.js';

const API = 'https://api.github.com';
const PHOTOS_PER_COMMIT = 20;

export class SyncError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

async function gitSha(text) {
  const body = new TextEncoder().encode(text), head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function base64(blob) {
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export class GitHub {
  constructor({ repo, token, branch }, fetcher = (...a) => fetch(...a)) { Object.assign(this, { repo, token, branch, fetcher }); }

  /** `raw` asks for a file itself instead of GitHub's description of it: 'json' or 'blob'. */
  async call(method, path, body, raw) {
    let r;
    // The body is read in here too: on a weak connection the answer starts, then breaks off halfway.
    try {
      r = await this.fetcher(`${API}/repos/${this.repo}${path}`, {
        method, cache: 'no-store', // GitHub lets browsers reuse answers for 60 s, which would hide new commits
        headers: { Authorization: `Bearer ${this.token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        body: body && JSON.stringify(body),
      });
      if (r.ok) return await (raw === 'blob' ? r.blob() : r.json());
    } catch (e) { console.warn(e); throw new SyncError('The connection to GitHub dropped or is too slow. The app keeps trying by itself. If this stays, try another network.', 0); }
    const msg = (await r.json().catch(() => ({}))).message || r.statusText;
    if (r.status === 401) throw new SyncError('GitHub did not accept the token. It may have expired; make a new one.', 401);
    if (r.status === 403 && /rate limit/i.test(msg)) throw new SyncError('GitHub asked to slow down. Sync will try again later.', 403);
    if (r.status === 403) throw new SyncError('The token is not allowed to write here. It needs "Contents: Read and write".', 403);
    throw new SyncError(`GitHub: ${msg}`, r.status);
  }

  /** Check the repository before saving the settings. Returns its main branch. */
  async check() {
    let info;
    try { info = await this.call('GET', ''); } catch (e) {
      if (e.status === 404) throw new SyncError(`"${this.repo}" was not found, or the token was not given access to it.`, 404);
      throw e;
    }
    if (!info.private) throw new SyncError('That repository is public, so anyone could see your prices. Make it private, then connect.');
    if (info.permissions && !info.permissions.push) throw new SyncError('The token can read this repository but not write to it.');
    return info.default_branch || 'main';
  }

  async head() {
    const get = async () => (await this.call('GET', `/git/ref/heads/${this.branch}`)).object.sha;
    try { return await get(); } catch (e) {
      if (e.status !== 409 && e.status !== 404) throw e;
      // Brand new repository: it needs a first file before anything else works.
      await this.call('PUT', '/contents/README.md', { message: 'Start stock check data', content: btoa('# Stock check data\n\nSaved by the stock check app. Each folder in `lists` is one invoice; open `report.csv` to read it.\n'), branch: this.branch });
      return get();
    }
  }

  async photo(path) {
    const b = await this.call('GET', `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(this.branch)}`, null, 'blob');
    return new Blob([b], { type: 'image/jpeg' });
  }
}

/** One full sync. Safe to run again at any point: unfinished work is picked up next time. */
export async function sync(gh, store, progress = () => {}) {
  for (let attempt = 0; attempt < 6;) {
    const head = await gh.head();
    const { tree: { sha: baseTree } } = await gh.call('GET', `/git/commits/${head}`);
    const { tree, truncated } = await gh.call('GET', `/git/trees/${baseTree}?recursive=1`);
    if (truncated) throw new SyncError('The repository has too many files to sync. Start a new one for new lists.');
    const remote = new Map(tree.filter(t => t.type === 'blob').map(t => [t.path, t.sha]));
    const known = (await store.meta('known')) || {};

    // Bring in anything that changed on GitHub since the last time.
    for (const kind of ['list', 'checks']) for (const [path, sha] of remote) {
      if (!new RegExp(`^lists/[^/]+/${kind}\\.json$`).test(path) || known[path] === sha) continue;
      progress({ getting: true });
      const data = await gh.call('GET', `/git/blobs/${sha}`, null, 'json');
      await (kind === 'list' ? store.takeList(data) : store.takeChecks(data));
      known[path] = sha;
      await store.setMeta('known', known); // so a dropped connection does not start over
    }
    await store.setMeta('known', known);

    // Work out what GitHub is missing.
    const changes = [], written = {}, deleted = new Set();
    const pending = (await store.pendingPhotos()).filter(p => !store.lists.get(p.listId)?.deleted);
    const batch = pending.slice(0, PHOTOS_PER_COMMIT);
    for (const [n, p] of batch.entries()) {
      progress({ done: n, total: pending.length });
      const path = photoPath(p.listId, p.itemId, p.id);
      let sha = p.blobSha;
      if (!sha) {
        sha = (await gh.call('POST', '/git/blobs', { content: await base64(p.blob), encoding: 'base64' })).sha;
        await store.patchPhoto(p.id, { blobSha: sha });
      }
      changes.push({ path, mode: '100644', type: 'blob', sha });
    }
    for (const list of store.lists.values()) {
      const dir = `lists/${list.id}/`, files = { 'list.json': stable(list) };
      const checks = store.checks.get(list.id);
      if (!list.deleted && checks) files['checks.json'] = stable(checks);
      if (!list.deleted) files['report.csv'] = toCsv(list, checks);
      for (const [name, content] of Object.entries(files)) {
        const sha = await gitSha(content);
        if (remote.get(dir + name) === sha) { known[dir + name] = sha; continue; }
        written[dir + name] = sha;
        changes.push({ path: dir + name, mode: '100644', type: 'blob', content });
      }
      for (const [itemId, r] of Object.entries(checks?.items || {})) for (const [id, p] of Object.entries(r.photos)) {
        const path = photoPath(list.id, itemId, id);
        if (p.del && remote.has(path)) { deleted.add(path); changes.push({ path, mode: '100644', type: 'blob', sha: null }); }
      }
    }
    // A photo deleted while it was being uploaded must not come back.
    const live = changes.filter(c => !(c.sha && deleted.has(c.path)));
    if (!live.length) { await store.setMeta('known', known); return; }

    try {
      const t = await gh.call('POST', '/git/trees', { base_tree: baseTree, tree: live });
      const commit = await gh.call('POST', '/git/commits', { message: message(store, batch, written), tree: t.sha, parents: [head] });
      await gh.call('PATCH', `/git/refs/heads/${gh.branch}`, { sha: commit.sha, force: false });
    } catch (e) {
      if (e.status !== 422 && e.status !== 409) throw e;
      // Another device saved first (or GitHub dropped an unused upload): read again and redo.
      if (!/fast forward/i.test(e.message)) for (const p of batch) await store.patchPhoto(p.id, { blobSha: null });
      attempt++;
      continue;
    }
    for (const p of batch) await store.patchPhoto(p.id, { uploaded: 1 });
    await store.setMeta('known', { ...known, ...written });
    if (pending.length <= batch.length) return;
  }
  throw new SyncError('GitHub kept changing while saving. Sync will try again.');
}

function message(store, photos, written) {
  const names = [...new Set([...Object.keys(written).map(p => p.split('/')[1]), ...photos.map(p => p.listId)])].map(id => store.lists.get(id)?.name || id);
  return `Update ${names.join(', ')}${photos.length ? ` (${photos.length} photo${photos.length > 1 ? 's' : ''})` : ''}`;
}
