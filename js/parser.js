// Reads a supplier invoice / packing list PDF into a list of items.
// It finds the header row, then uses the table's ruled lines to work out which
// cell every piece of text and every picture belongs to. Nothing here is tied
// to one supplier's column positions, only to the header names below.

const HEADERS = {
  item: /^(ITEMNO|ITEM|ITEMCODE|ITEMNUMBER|CODE|MODEL|MODELNO|ARTNO|ARTICLENO|SKU|STYLENO)$/,
  desc: /^(DESCRIPTION|DESCRIPTIONS|DESCRIPTIONOFGOODS|NAME|ITEMNAME|PRODUCT|PRODUCTNAME|GOODS)$/,
  barcode: /^(BARCODE|EAN|UPC)$/,
  pic: /^(PIC|PICS|PICTURE|PICTURES|PHOTO|PHOTOS|IMAGE|IMAGES)$/,
  ctns: /^(CTNS?|CARTONS?|BOXES|BOX|TOTALCTNS?|QTYCTNS?|NOOFCTNS?)$/,
  pcs: /^(PCSCTN|PCSPERCTN|QTYCTN|PCSBOX|QTYBOX|PACKING|PCSCARTON|UNITCTN|UNITSCTN)$/,
  qty: /^(TOTALQTY|QTY|QUANTITY|TOTALPCS|TOTALQUANTITY|PCS)$/,
  price: /^(PRICE|UNITPRICE|UPRICE|PRICERMB|PRICEUSD|UNITPRICERMB|UNITPRICEUSD)$/,
  amount: /^(TOTALAMOUNT|AMOUNT|TOTALPRICE|AMOUNTRMB|AMOUNTUSD)$/,
};

const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function box(m, x0, y0, x1, y1) {
  const p = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  const xs = p.map(a => a[0]), ys = p.map(a => a[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** Pull text, ruled lines and picture positions out of one pdf.js page. */
export async function extractPage(page, OPS) {
  const [ops, content] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
  const texts = content.items
    .filter(t => t.str && t.str.trim())
    .map(t => ({ s: t.str.trim(), x: t.transform[4], y: t.transform[5], w: t.width, cx: t.transform[4] + t.width / 2, h: Math.abs(t.transform[3]) || t.height || 6 }));
  const h = [], v = [], images = [], stack = [];
  let m = [1, 0, 0, 1, 0, 0];
  const painted = new Set([OPS.fill, OPS.eoFill, OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  ops.fnArray.forEach((fn, i) => {
    const a = ops.argsArray[i];
    if (fn === OPS.save) stack.push(m);
    else if (fn === OPS.restore) m = stack.pop() || m;
    else if (fn === OPS.transform) m = mul(m, a);
    else if (fn === OPS.constructPath && painted.has(a[0]) && a[2]) {
      const b = box(m, a[2][0], a[2][1], a[2][2], a[2][3]);
      if (b.y1 - b.y0 < 2 && b.x1 - b.x0 > 3) h.push({ y: (b.y0 + b.y1) / 2, x0: b.x0, x1: b.x1 });
      if (b.x1 - b.x0 < 2 && b.y1 - b.y0 > 3) v.push({ x: (b.x0 + b.x1) / 2, y0: b.y0, y1: b.y1 });
    } else if (fn === OPS.paintImageXObject) {
      images.push({ ref: a[0], ...box(m, 0, 0, 1, 1) });
    }
  });
  const seen = new Set();
  return {
    texts, h, v,
    images: images.filter(im => {
      const k = [im.ref, im.x0.toFixed(0), im.y0.toFixed(0)].join();
      return !seen.has(k) && seen.add(k);
    }),
  };
}

const norm = s => s.toUpperCase().replace(/[^A-Z]/g, '');
const num = s => {
  const t = String(s ?? '').replace(/[^\d.\-]/g, '');
  return t && !isNaN(+t) ? +t : null;
};
const uniq = (arr, tol = 1.5) => {
  const out = [];
  [...arr].sort((a, b) => a - b).forEach(n => { if (!out.length || n - out[out.length - 1] > tol) out.push(n); });
  return out;
};
const overlap = (a, b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);

function joinText(ts) {
  const lines = [];
  [...ts].sort((a, b) => b.y - a.y || a.x - b.x).forEach(t => {
    const l = lines[lines.length - 1];
    if (l && Math.abs(l.y - t.y) < 2.5) l.t.push(t); else lines.push({ y: t.y, t: [t] });
  });
  return lines.map(l => {
    let s = '', end = null;
    l.t.sort((a, b) => a.x - b.x).forEach(t => { s += (end !== null && t.x - end > 1 ? ' ' : '') + t.s; end = t.x + t.w; });
    return s;
  }).join(' ').replace(/\s+/g, ' ').trim();
}

function findColumns(pg) {
  for (const t of pg.texts.filter(t => HEADERS.item.test(norm(t.s)))) {
    const above = pg.h.filter(l => l.x0 <= t.cx && l.x1 >= t.cx && l.y > t.y + 1).map(l => l.y);
    const below = pg.h.filter(l => l.x0 <= t.cx && l.x1 >= t.cx && l.y < t.y - 0.5).map(l => l.y);
    if (!above.length || !below.length) continue;
    const top = Math.min(...above), bottom = Math.max(...below), mid = (top + bottom) / 2;
    const xs = uniq(pg.v.filter(l => l.y0 <= mid && l.y1 >= mid).map(l => l.x));
    const cols = {};
    for (let i = 0; i < xs.length - 1; i++) {
      const name = norm(joinText(pg.texts.filter(t => t.cx > xs[i] && t.cx < xs[i + 1] && t.y > bottom - 1 && t.y < top)));
      const key = Object.keys(HEADERS).find(k => !cols[k] && HEADERS[k].test(name));
      if (key) cols[key] = { x0: xs[i], x1: xs[i + 1] };
    }
    if (cols.item && (cols.ctns || cols.qty)) return { cols, bottom };
  }
  return null;
}

/** Drop printed page numbers ("第 3 页", "Page 3"), which can sit on top of the table. */
function dropPageNumbers(texts) {
  const drop = new Set();
  for (const t of texts) {
    if (/^第\s*\d+\s*页$|^page\s*\d+(\s*(of|\/)\s*\d+)?$/i.test(t.s)) drop.add(t);
    if (!t.s.startsWith('第')) continue;
    const end = texts.find(e => e.s.endsWith('页') && Math.abs(e.y - t.y) < 3 && e.x >= t.x && e.x - t.x < 50);
    if (end) texts.filter(e => Math.abs(e.y - t.y) < 3 && e.x >= t.x && e.x <= end.x).forEach(e => drop.add(e));
  }
  return texts.filter(t => !drop.has(t));
}

/**
 * Split one column of a page into cells using the lines that cross it.
 * A merged cell cut by a page break has no line on the cut side; it is closed at
 * the edge of the table and marked openTop / openBottom.
 */
function cells(pg, col, top, edge) {
  const mid = (col.x0 + col.x1) / 2;
  // Long rows are drawn as several short segments, so look for any that cover the middle.
  const ys = uniq(pg.h.filter(l => l.x0 <= mid && l.x1 >= mid && l.y <= top + 1).map(l => l.y)).reverse();
  const openTop = top === Infinity && edge.y1 - (ys[0] ?? -Infinity) > 3, openBottom = (ys[ys.length - 1] ?? Infinity) - edge.y0 > 3;
  if (openTop) ys.unshift(edge.y1);
  if (openBottom) ys.push(edge.y0);
  const out = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const c = { y1: ys[i], y0: ys[i + 1], first: i === 0, last: i === ys.length - 2 };
    c.openTop = c.first && openTop; c.openBottom = c.last && openBottom;
    // Text centred in a cut cell is printed half over the edge of the page.
    const hi = c.y1 + (c.openTop ? 8 : 0), lo = c.y0 - (c.openBottom ? 8 : 0);
    c.text = joinText(pg.texts.filter(t => t.cx > col.x0 && t.cx < col.x1 && t.y + t.h * 0.3 < hi && t.y + t.h * 0.3 > lo));
    out.push(c);
  }
  return out;
}

const isCode = s => /\d/.test(s) && s.length >= 2 && s.length <= 40 && !/total|commis|deposit|balance/i.test(s);

export function parsePages(pages) {
  const items = [], charges = [], totals = [];
  let cols = null, group = 0, currency = '';
  let openGroup = null; // carton cell that may continue from the previous page
  const meta = {};

  pages.forEach((pg, pi) => {
    pg = { ...pg, texts: dropPageNumbers(pg.texts) };
    const found = findColumns(pg);
    if (found) cols = found.cols;
    if (!cols) return;
    const top = found ? found.bottom : Infinity;
    for (const t of pg.texts) {
      const c = /Container\s*No\s*[:：]\s*(.+)/i.exec(t.s), d = /Date\s*[:：]\s*(\d{4}-\d{1,2}-\d{1,2})/i.exec(t.s);
      if (c && !meta.container) meta.container = c[1].trim();
      if (d && !meta.date) meta.date = d[1];
    }
    const ruled = pg.v.filter(l => l.x > cols.item.x0 - 3);
    const edge = { y0: Math.min(...ruled.map(l => l.y0)), y1: Math.max(...ruled.map(l => l.y1)) };
    const grid = Object.fromEntries(Object.entries(cols).map(([k, c]) => [k, cells(pg, c, top, edge)]));
    const at = (k, y) => grid[k]?.find(c => c.y0 <= y && c.y1 >= y);
    const pics = pg.images.filter(im => cols.pic && (im.x0 + im.x1) / 2 > cols.pic.x0 - 8 && (im.x0 + im.x1) / 2 < cols.pic.x1 + 8);

    for (const row of grid.item) {
      const mid = (row.y0 + row.y1) / 2;
      const code = row.text.replace(/\s+/g, '');
      if (!isCode(code)) {
        // Merged "wooden case" / "shipping cost" / "TOTAL" rows have no item number.
        const label = [row.text, at('desc', mid)?.text].filter(Boolean).join(' ');
        const amount = num(at('amount', mid)?.text), ctns = num(at('ctns', mid)?.text);
        const priceText = at('price', mid)?.text || '';
        if (/total/i.test(label + priceText) || /commis/i.test(label + priceText)) totals.push({ label: label || priceText, ctns, amount });
        else if (label && amount !== null) charges.push({ label, amount });
        continue;
      }
      const lineCells = (grid.pcs || grid.qty).filter(c => overlap(c, row) > 2 && (c.y0 + c.y1) / 2 > row.y0 && (c.y0 + c.y1) / 2 < row.y1 && c.text);
      const lines = (lineCells.length ? lineCells : [row]).map(c => {
        const y = (c.y0 + c.y1) / 2, ctn = at('ctns', y);
        let ctns = num(ctn?.text), shared = null;
        if (ctn) {
          const spans = ctn.y1 > row.y1 + 2 || ctn.y0 < row.y0 - 2;
          const resumes = ctn.first && !found && pi > 0 && openGroup && (ctn.openTop || ctns === null || openGroup.ctns === null);
          if (resumes) { ctn.group = openGroup; if (openGroup.ctns === null) openGroup.ctns = ctns; }
          if (spans || resumes || ctn.openBottom || (ctns === null && ctn.last)) {
            ctn.group ||= { id: 'g' + ++group, ctns };
            shared = ctn.group;
          }
        }
        const pt = at('price', y)?.text || '';
        currency ||= (/[￥¥$€£]|RMB|USD/i.exec(pt) || [''])[0];
        return { ctns, pcs: num(at('pcs', y)?.text), qty: num(at('qty', y)?.text), price: num(pt), amount: num(at('amount', y)?.text), shared };
      });
      const inRow = pics.filter(im => overlap(im, row) > 0.5 * (im.y1 - im.y0));
      if (!inRow.length && pics.length) {
        const best = [...pics].sort((a, b) => overlap(b, row) - overlap(a, row))[0];
        if (overlap(best, row) > 0.25 * Math.min(best.y1 - best.y0, row.y1 - row.y0)) inRow.push(best);
        else {
          // Several items share one merged picture cell.
          const cell = at('pic', mid);
          const c = cell && [...pics].sort((a, b) => overlap(b, cell) - overlap(a, cell))[0];
          if (c && overlap(c, cell) > 0.5 * (c.y1 - c.y0)) inRow.push(c);
        }
      }
      inRow.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0));
      const refs = new Set();
      items.push({
        code, desc: at('desc', mid)?.text || '', barcode: at('barcode', mid)?.text.replace(/\s/g, '') || '',
        lines, pics: inRow.filter(im => !refs.has(im.ref) && refs.add(im.ref)).slice(0, 3).map(im => ({ page: pi, ref: im.ref })),
      });
    }
    const lastCtn = grid.ctns?.[grid.ctns.length - 1];
    openGroup = (lastCtn?.last && lastCtn.group) || null;
  });

  if (!cols) throw new Error('No table with an "ITEM NO" column and a cartons or quantity column was found in this PDF.');

  // Resolve shared cartons now that every page has been read.
  const members = {};
  items.forEach(it => it.lines.forEach(l => { if (l.shared) (members[l.shared.id] ||= { g: l.shared, codes: new Set() }).codes.add(it.code); }));
  let ctns = 0, amount = charges.reduce((s, c) => s + c.amount, 0);
  const counted = new Set(), warnings = [];
  const seen = {};
  items.forEach(it => {
    it.id = it.code.replace(/[^\w.-]/g, '_');
    if (seen[it.id]) it.id += '~' + ++seen[it.id]; else seen[it.id] = 1;
    it.lines = it.lines.map(l => {
      const o = { ctns: l.shared ? l.shared.ctns : l.ctns, pcs: l.pcs, qty: l.qty, price: l.price };
      if (o.qty === null && o.ctns !== null && o.pcs !== null) o.qty = o.ctns * o.pcs;
      if (l.shared && members[l.shared.id].codes.size > 1) { o.group = l.shared.id; it.sharedWith = [...members[l.shared.id].codes].filter(c => c !== it.code); }
      if (!o.group) ctns += o.ctns || 0;
      else if (!counted.has(o.group)) { counted.add(o.group); ctns += o.ctns || 0; }
      amount += l.amount ?? (o.qty || 0) * (o.price || 0);
      if (o.ctns === null || o.qty === null) warnings.push(`${it.code}: cartons or quantity could not be read`);
      else if (!o.group && o.pcs !== null && o.ctns * o.pcs !== o.qty) warnings.push(`${it.code}: ${o.ctns} × ${o.pcs} is not ${o.qty}`);
      return o;
    });
    if (!it.desc) warnings.push(`${it.code}: no description`);
  });
  const max = k => totals.reduce((m, t) => (t[k] !== null && !/commis/i.test(t.label) && (k === 'ctns' || t.ctns !== null) ? Math.max(m ?? 0, t[k]) : m), null);
  return { meta, currency, items, charges, warnings, sums: { ctns, amount: Math.round(amount * 100) / 100 }, stated: { ctns: max('ctns'), amount: max('amount') } };
}
