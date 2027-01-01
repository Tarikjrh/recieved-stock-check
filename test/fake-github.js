// A small in-memory stand-in for the GitHub endpoints sync.js uses, including the awkward answers.
import { createHash } from 'node:crypto';
const json = (status, body) => new Response(JSON.stringify(body), { status });
export function fakeGitHub({ isPrivate = true } = {}) {
  const blobs = new Map(), trees = new Map(), commits = new Map(), log = []; let ref = null, n = 0;
  const addBlob = buf => { const sha = createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex'); blobs.set(sha, buf); return sha; };
  const api = {
    log, fail: null, beforePatch: null, blobs,
    files: () => trees.get(commits.get(ref).tree), commits: () => commits.size,
    text: p => blobs.get(api.files().get(p)).toString(),
    async fetch(url, o) {
      const p = new URL(url).pathname.replace(/^\/repos\/me\/data/, ''), b = o.body && JSON.parse(o.body), key = `${o.method} ${p}`; log.push(key);
      if (o.headers.Authorization !== 'Bearer good') return json(401, { message: 'Bad credentials' });
      const f = api.fail?.(key); if (f === 'net') throw new TypeError('offline'); if (f) return f;
      if (key === 'GET ') return json(200, { private: isPrivate, default_branch: 'main', permissions: { push: true } });
      if (key === 'PUT /contents/README.md') { const t = new Map([['README.md', addBlob(Buffer.from(b.content, 'base64'))]]); trees.set('t0', t); commits.set('c0', { tree: 't0' }); ref = 'c0'; return json(201, {}); }
      if (!ref) return json(409, { message: 'Git Repository is empty.' });
      if (key === 'GET /git/ref/heads/main') return json(200, { object: { sha: ref } });
      let m;
      if (m = /^GET \/git\/commits\/(.+)/.exec(key)) return json(200, { tree: { sha: commits.get(m[1]).tree } });
      if (m = /^GET \/git\/trees\/(.+)/.exec(key)) return json(200, { truncated: false, tree: [...trees.get(m[1])].map(([path, sha]) => ({ path, sha, type: 'blob' })) });
      if (m = /^GET \/git\/blobs\/(.+)/.exec(key)) return new Response(blobs.get(m[1]));
      if (m = /^GET \/contents\/(.+)/.exec(key)) { const s = api.files().get(decodeURIComponent(m[1])); return s ? new Response(blobs.get(s)) : json(404, { message: 'Not Found' }); }
      if (key === 'POST /git/blobs') return json(201, { sha: addBlob(Buffer.from(b.content, 'base64')) });
      if (key === 'POST /git/trees') {
        const t = new Map(trees.get(b.base_tree));
        for (const e of b.tree) { if (e.sha === null) { if (!t.delete(e.path)) return json(422, { message: 'GitRPC::BadObjectState' }); } else if (e.sha && !blobs.has(e.sha)) return json(422, { message: 'tree.sha is not a valid blob' }); else t.set(e.path, e.sha || addBlob(Buffer.from(e.content))); }
        const sha = 't' + ++n; trees.set(sha, t); return json(201, { sha });
      }
      if (key === 'POST /git/commits') { const sha = 'c' + ++n; commits.set(sha, { tree: b.tree, parent: b.parents[0], message: b.message }); return json(201, { sha }); }
      if (key === 'PATCH /git/refs/heads/main') { const h = api.beforePatch; api.beforePatch = null; await h?.(); if (commits.get(b.sha).parent !== ref) return json(422, { message: 'Update is not a fast forward' }); ref = b.sha; return json(200, {}); }
      throw new Error('unhandled ' + key);
    },
  };
  return api;
}
