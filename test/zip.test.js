import { test } from 'node:test'; import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process'; import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { Zip } from '../js/zip.js'; import { photoFiles } from '../js/model.js';
const ph = (...t) => Object.fromEntries(t.map(([id, at, del]) => [id, { at, ...(del && { del: 1 }) }]));
test('photos are named by item number, in the order taken, without clashes', () => {
  const list = { items: [{ id: 'A-1', code: 'A-1' }, { id: 'A-1~2', code: 'A-1' }, { id: 'x', code: 'B/2:3' }, { id: 'none', code: 'C' }] };
  const checks = { items: { 'A-1': { photos: ph(['late', 20], ['early', 10], ['gone', 5, true]) }, 'A-1~2': { photos: ph(['again', 1]) }, x: { photos: ph(['p', 1]) } } };
  assert.deepEqual(photoFiles(list, checks).map(f => [f.id, f.name]), [['early', 'A-1_1.jpg'], ['late', 'A-1_2.jpg'], ['again', 'A-1_3.jpg'], ['p', 'B-2-3_1.jpg']]);
  assert.deepEqual(photoFiles(list, undefined), []);
});
test('a standard unzip tool opens the file and gets the same bytes back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-')), zip = new Zip(), data = Array.from({ length: 30 }, (_, i) => Uint8Array.from({ length: i * 997 }, (_, j) => (j * 31 + i) & 255));
  try {
    for (const [i, d] of data.entries()) await zip.add(`ABC-${i}_1.jpg`, new Blob([d]), new Date(2027, 0, 1, 13, 30).getTime());
    assert.equal(zip.count, 30);
    writeFileSync(join(dir, 'a.zip'), new Uint8Array(await zip.finish().arrayBuffer()));
    execFileSync('unzip', ['-tq', join(dir, 'a.zip')]); execFileSync('unzip', ['-q', join(dir, 'a.zip'), '-d', join(dir, 'out')]);
    assert.equal(readdirSync(join(dir, 'out')).length, 30);
    data.forEach((d, i) => assert.ok(readFileSync(join(dir, 'out', `ABC-${i}_1.jpg`)).equals(Buffer.from(d))));
  } finally { rmSync(dir, { recursive: true }); }
});
