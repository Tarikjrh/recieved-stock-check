// Writes a plain ZIP file. Photos are already compressed JPEGs, so they are stored as they are.
// The result is built from the original blobs, so hundreds of photos do not have to fit in memory at once.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/** Numbers to little-endian bytes: [[value, size], …] */
function pack(fields) {
  const b = new Uint8Array(fields.reduce((s, f) => s + f[1], 0)), v = new DataView(b.buffer);
  let at = 0;
  for (const [n, size] of fields) { size === 4 ? v.setUint32(at, n, true) : v.setUint16(at, n, true); at += size; }
  return b;
}

export class Zip {
  #parts = []; #index = []; #offset = 0;
  get count() { return this.#index.length / 2; }

  async add(name, blob, time = Date.now()) {
    const bytes = new Uint8Array(await blob.arrayBuffer()), file = new TextEncoder().encode(name), d = new Date(time);
    if (this.#offset + bytes.length > 0xf0000000 || this.count >= 65000) throw new Error('There are too many photos for one ZIP file.');
    const info = [
      [20, 2], [0x0800, 2], [0, 2], // version, names are UTF-8, not compressed
      [d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, 2], [Math.max(0, d.getFullYear() - 1980) << 9 | d.getMonth() + 1 << 5 | d.getDate(), 2],
      [crc32(bytes), 4], [bytes.length, 4], [bytes.length, 4], [file.length, 2], [0, 2],
    ];
    const head = pack([[0x04034b50, 4], ...info]);
    this.#parts.push(head, file, blob);
    this.#index.push(pack([[0x02014b50, 4], [20, 2], ...info, [0, 2], [0, 2], [0, 2], [0, 4], [this.#offset, 4]]), file);
    this.#offset += head.length + file.length + bytes.length;
  }

  finish() {
    const size = this.#index.reduce((s, p) => s + p.length, 0), n = this.count;
    return new Blob([...this.#parts, ...this.#index, pack([[0x06054b50, 4], [0, 2], [0, 2], [n, 2], [n, 2], [size, 4], [this.#offset, 4], [0, 2]])], { type: 'application/zip' });
  }
}
