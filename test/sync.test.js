import { test } from 'node:test'; import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { Store } from '../js/store.js'; import { GitHub, sync } from '../js/sync.js'; import { val, photosOf } from '../js/model.js';
import { fakeGitHub } from './fake-github.js';
let n = 0;
const device = gh => new Store().open('db' + ++n).then(s => Object.assign(s, { go: () => sync(new GitHub({ repo: 'me/data', token: 'good', branch: 'main' }, gh.fetch), s) }));
const list = () => ({ id: 'L1', name: 'قائمة 1', createdAt: 1, items: [{ id: 'A-1', code: 'A-1', desc: 'Vase, "big"', lines: [{ ctns: 2, pcs: 3, qty: 6, price: 5 }], pics: [] }], images: {} });
const jpg = (s = 'x') => new Blob([s], { type: 'image/jpeg' });

test('empty repository, then a second device sees everything', async () => {
  const gh = fakeGitHub(), a = await device(gh), b = await device(gh);
  await a.saveList(list()); await a.setFields('L1', 'A-1', { st: 'ok', h: '12.5' }); await a.addPhoto('L1', 'A-1', 'p1', jpg('hello'));
  await a.go();
  assert.deepEqual([...gh.files().keys()].sort(), ['README.md', 'lists/L1/checks.json', 'lists/L1/list.json', 'lists/L1/photos/A-1_p1.jpg', 'lists/L1/report.csv']);
  assert.match(gh.text('lists/L1/report.csv'), /A-1,"Vase, ""big""",,2,3,6,5,,Yes,2,6,,12\.5/);
  await b.go();
  assert.equal(b.lists.get('L1').name, 'قائمة 1'); assert.equal(val(b.rec('L1', 'A-1'), 'h'), '12.5');
  assert.equal(await (await new GitHub({ repo: 'me/data', token: 'good', branch: 'main' }, gh.fetch).photo('lists/L1/photos/A-1_p1.jpg')).text(), 'hello');
  const c = gh.commits(); await a.go(); await b.go(); assert.equal(gh.commits(), c, 'nothing changed, so no new commit');
});
test('edits on two devices merge, even when both save at once', async () => {
  const gh = fakeGitHub(), a = await device(gh), b = await device(gh);
  await a.saveList(list()); await a.go(); await b.go();
  await a.setFields('L1', 'A-1', { h: '1' }); await b.setFields('L1', 'A-1', { w: '2' }); await b.addPhoto('L1', 'A-1', 'pb', jpg());
  gh.beforePatch = () => b.go();
  await a.go(); await b.go();
  for (const d of [a, b]) { const r = d.rec('L1', 'A-1'); assert.deepEqual([val(r, 'h'), val(r, 'w'), photosOf(r)], ['1', '2', ['pb']]); }
});
test('edits made while a sync is running are kept and sent next time', async () => {
  const gh = fakeGitHub(), a = await device(gh); await a.saveList(list()); await a.go();
  await a.setFields('L1', 'A-1', { h: '1' }); gh.beforePatch = () => a.setFields('L1', 'A-1', { h: '2' });
  await a.go(); assert.equal(val(a.rec('L1', 'A-1'), 'h'), '2'); await a.go(); assert.match(gh.text('lists/L1/checks.json'), /"2"/);
});
test('losing the connection midway loses nothing and does not re-send finished photos', async () => {
  const gh = fakeGitHub(), a = await device(gh); await a.saveList(list());
  for (let i = 0; i < 25; i++) await a.addPhoto('L1', 'A-1', 'p' + i, jpg('photo' + i));
  let sent = 0; gh.fail = k => k === 'POST /git/blobs' && ++sent > 7 ? 'net' : null;
  await assert.rejects(a.go(), /connection to GitHub dropped/); gh.fail = null; gh.log.length = 0; await a.go();
  assert.equal(gh.log.filter(k => k === 'POST /git/blobs').length, 18);
  assert.equal([...gh.files().keys()].filter(k => k.endsWith('.jpg')).length, 25); assert.equal((await a.pendingPhotos()).length, 0);
});
test('uploads GitHub has forgotten are sent again', async () => {
  const gh = fakeGitHub(), a = await device(gh); await a.saveList(list()); await a.go(); await a.addPhoto('L1', 'A-1', 'p', jpg('zz'));
  gh.fail = k => k === 'POST /git/trees' ? 'net' : null; await assert.rejects(a.go()); gh.fail = null;
  gh.blobs.delete((await a.photo('p')).blobSha); await a.go(); assert.ok(gh.files().has('lists/L1/photos/A-1_p.jpg'));
});
test('deleted photos and lists stay deleted everywhere', async () => {
  const gh = fakeGitHub(), a = await device(gh), b = await device(gh); await a.saveList(list()); await a.addPhoto('L1', 'A-1', 'p', jpg()); await a.go(); await b.go();
  await b.removePhoto('L1', 'A-1', 'p'); await b.go(); assert.ok(!gh.files().has('lists/L1/photos/A-1_p.jpg')); await a.go(); assert.deepEqual(photosOf(a.rec('L1', 'A-1')), []);
  await a.deleteList('L1'); await a.go(); await b.go(); assert.equal(b.lists.get('L1').deleted, true); const c = gh.commits(); await b.go(); assert.equal(gh.commits(), c);
});
test('bad token and public repository are refused', async () => {
  const t = (gh, token) => new GitHub({ repo: 'me/data', token }, gh.fetch).check();
  await assert.rejects(t(fakeGitHub(), 'nope'), /token/); await assert.rejects(t(fakeGitHub({ isPrivate: false }), 'good'), /public/); assert.equal(await t(fakeGitHub(), 'good'), 'main');
});
test('a download that breaks off halfway is a connection error, and the next try carries on', async () => {
  const gh = fakeGitHub(), a = await device(gh), b = await device(gh); await a.saveList(list()); await a.setFields('L1', 'A-1', { h: '7' }); await a.go();
  const broken = () => { let n = 0; return new Response(new ReadableStream({ pull(c) { n++ ? c.error(new TypeError('network error')) : c.enqueue(new TextEncoder().encode('{"id":')); } })); };
  let blobs = 0; gh.fail = k => k.startsWith('GET /git/blobs') && ++blobs === 2 ? broken() : null;
  await assert.rejects(b.go(), e => e.status === 0 && /dropped/.test(e.message));
  assert.ok(b.lists.has('L1')); blobs = 5; await b.go(); assert.equal(blobs, 6, 'the list is not downloaded again'); assert.equal(val(b.rec('L1', 'A-1'), 'h'), '7');
});
