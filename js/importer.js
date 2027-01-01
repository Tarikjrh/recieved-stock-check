// Opens a PDF in the browser and turns it into a list: text via parser.js, pictures via pdf.js.
import { extractPage, parsePages } from './parser.js';

const PIC_MAX = 480;

function toDataUrl(img) {
  const k = Math.min(1, PIC_MAX / Math.max(img.width, img.height));
  const src = document.createElement('canvas');
  src.width = img.width; src.height = img.height;
  const c = src.getContext('2d');
  if (img.bitmap) c.drawImage(img.bitmap, 0, 0);
  else {
    const px = c.createImageData(img.width, img.height), d = img.data, n = img.width * img.height;
    if (img.kind === 3) px.data.set(d.subarray(0, n * 4));
    else if (img.kind === 2) for (let i = 0; i < n; i++) { px.data[i * 4] = d[i * 3]; px.data[i * 4 + 1] = d[i * 3 + 1]; px.data[i * 4 + 2] = d[i * 3 + 2]; px.data[i * 4 + 3] = 255; }
    else return null;
    c.putImageData(px, 0, 0);
  }
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(img.width * k)); out.height = Math.max(1, Math.round(img.height * k));
  const o = out.getContext('2d');
  o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height);
  o.imageSmoothingQuality = 'high';
  o.drawImage(src, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.86);
}

export async function importPdf(file, progress = () => {}) {
  const pdfjs = await import('../vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 });
  try {
    const doc = await task.promise, pages = [], handles = [];
    for (let i = 1; i <= doc.numPages; i++) {
      progress(`Reading page ${i} of ${doc.numPages}`);
      const page = await doc.getPage(i);
      handles.push(page);
      pages.push(await extractPage(page, pdfjs.OPS));
    }
    const r = parsePages(pages), images = {}, keys = new Map();
    progress('Saving pictures');
    for (const it of r.items) {
      const list = [];
      for (const p of it.pics) {
        const k = p.ref.startsWith('g_') ? p.ref : `${p.page}/${p.ref}`;
        if (!keys.has(k)) {
          const objs = p.ref.startsWith('g_') ? handles[p.page].commonObjs : handles[p.page].objs;
          const img = await new Promise(ok => { const t = setTimeout(() => ok(null), 5000); objs.get(p.ref, v => { clearTimeout(t); ok(v); }); });
          const url = img && toDataUrl(img);
          const id = 'p' + (keys.size + 1);
          if (url) images[id] = url;
          keys.set(k, url ? id : null);
        }
        if (keys.get(k)) list.push(keys.get(k));
      }
      it.pics = list;
    }
    return { ...r, images };
  } finally { task.destroy(); }
}

/** Shrink a camera photo so a few hundred of them still fit on a phone and on GitHub. */
export async function shrinkPhoto(file, max = 1600) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {
    const url = URL.createObjectURL(file);
    try { src = new Image(); src.src = url; await src.decode(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height, k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  src.close?.();
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.82));
  if (!blob) throw new Error('This photo could not be read.');
  return blob;
}
