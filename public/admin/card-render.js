// public/admin/card-render.js
// Draws an ID card from its template and data, and makes the print files. The preview, the
// template editor and the downloads all use render(), so what you see is what is printed.
(function () {
  'use strict';
  const { CARD, ITEMS, defaultLayout, attachmentZone } = window.CardLayout;
  const MM = 25.4;
  const PT = MM / 72; // one point in millimetres
  const loadImage = (src, optional) => new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => (optional ? resolve(null) : reject(new Error('An image on the card could not be loaded. Please try again.'))); i.src = src; });
  const isReal = (v) => typeof v === 'string' && !!v.trim() && !/^PLACEHOLDER_|^\[.*\]$/.test(v.trim());
  // A card date is a calendar day: it must print the same in every time zone
  const cardDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
  const FONT_LOADS = ['700 40px "Space Grotesk"', '600 40px "Space Grotesk"', '500 40px "Space Grotesk"', '400 40px Inter', '500 40px Inter', '600 40px Inter', '400 40px "JetBrains Mono"', '500 40px "JetBrains Mono"'];
  let fonts = null;
  const loadFonts = () => { fonts = fonts || Promise.all(FONT_LOADS.map(f => document.fonts.load(f).catch(() => {}))); return fonts; };

  /** The template a category uses: its own, else the default, else none (the plain built-in design). */
  function templateFor(category, templates) {
    const usable = templates.filter(t => t.is_active && t.current);
    return usable.find(t => category && t.id === category.template_id) || usable.find(t => t.is_default) || null;
  }

  /** What each text item says on this card. Empty items are not drawn. */
  function valuesOf({ card, category, company, settings, website }) {
    const rc = String(company.cac_number || '').trim();
    const phone = isReal(company.phone) ? company.phone.replace(/^tel:/i, '').trim() : '';
    const email = isReal(company.email) ? company.email.replace(/^mailto:/i, '').trim() : '';
    return {
      full_name: card.full_name, job_title: card.job_title, department: card.department, staff_id: card.staff_id, employee_number: card.employee_number,
      category: category && category.name, classification: card.classification, executive_number: card.executive_number, issue_date: cardDate(card.issue_date), expiry_date: cardDate(card.expiry_date),
      signatory_name: settings.signatory_name, signatory_title: settings.signatory_title, instructions: settings.verification_instructions,
      company_name: company.company_name, tagline: company.tagline, cac: isReal(rc) ? `CAC Reg. No: ${/^[a-z]/i.test(rc) ? rc : `RC ${rc}`}` : '',
      address: isReal(company.address) ? company.address : '', website, contact: phone || email
    };
  }

  // ---------- Stand-ins for the template editor and for a card that is not saved yet ----------
  function drawn(w, h, paint) { const c = document.createElement('canvas'); c.width = w; c.height = h; paint(c.getContext('2d')); return c; }
  const samplePhoto = () => drawn(350, 450, (x) => { x.fillStyle = '#dbe3ec'; x.fillRect(0, 0, 350, 450); x.fillStyle = '#93a3b5'; x.beginPath(); x.arc(175, 175, 78, 0, 7); x.fill(); x.beginPath(); x.ellipse(175, 440, 145, 160, 0, 0, 7); x.fill(); });
  const sampleQr = () => drawn(450, 450, (x) => {
    x.fillStyle = '#fff'; x.fillRect(0, 0, 450, 450); x.fillStyle = '#9aa5b1';
    const eye = (i, j) => { x.fillRect(i * 10, j * 10, 70, 70); x.clearRect(i * 10 + 10, j * 10 + 10, 50, 50); x.fillStyle = '#fff'; x.fillRect(i * 10 + 10, j * 10 + 10, 50, 50); x.fillStyle = '#9aa5b1'; x.fillRect(i * 10 + 20, j * 10 + 20, 30, 30); };
    let r = 7; for (let i = 4; i < 41; i += 1) for (let j = 4; j < 41; j += 1) { r = (r * 73 + 41) % 1009; const corner = (i < 12 && j < 12) || (i > 32 && j < 12) || (i < 12 && j > 32); if (!corner && r % 2) x.fillRect(i * 10, j * 10, 10, 10); }
    eye(4, 4); eye(34, 4); eye(4, 34);
    x.fillStyle = '#fff'; x.fillRect(125, 195, 200, 60); x.fillStyle = '#4b5563'; x.font = '700 40px Inter, Arial'; x.textAlign = 'center'; x.fillText('SAMPLE', 225, 240);
  });
  const SAMPLE = { full_name: 'Full Name Of Cardholder', job_title: 'Job Designation', department: 'Department', staff_id: 'SB-XXX-000', employee_number: 'STAFF-000', classification: 'Classification', executive_number: 'EXEC-000', issue_date: '2026-01-01', expiry_date: '2028-01-01' };

  // Images rarely change while the dashboard is open, so each is loaded once
  const cache = new Map();
  const cached = (key, make) => { if (!cache.has(key)) { const p = make(); cache.set(key, p); p.catch(() => cache.delete(key)); if (cache.size > 40) cache.delete(cache.keys().next().value); } return cache.get(key); };

  /** Loads everything a card needs. `photo` and `sample` are for cards that are not saved yet. */
  async function prepare({ card, category, catalogue, template, photo, sample }) {
    const base = '/api/identity-admin';
    const v = template && template.current;
    const saved = !!card.id;
    const [logo, qr, face, signature, front, back] = await Promise.all([
      cached('logo', () => loadImage('/assets/images/shereboy-tech-mark-transparent.webp')),
      saved ? loadImage(`${base}/cards/${card.id}/qr.png?preview=1&v=${encodeURIComponent(card.token_issued_at)}`) : sampleQr(),
      photo || (saved && card.has_photo ? cached(`p${card.id}${card.updated_at}`, () => loadImage(`${base}/cards/${card.id}/photo?v=${encodeURIComponent(card.updated_at)}`)) : samplePhoto()),
      catalogue.settings.has_signature ? cached(`s${catalogue.settings.updated_at}`, () => loadImage(`${base}/card-settings/signature?v=${encodeURIComponent(catalogue.settings.updated_at)}`)) : null,
      v && v.has_front ? cached(`f${v.id}`, () => loadImage(`${base}/template-artwork/${v.id}/front`)) : null,
      v && v.has_back ? cached(`b${v.id}`, () => loadImage(`${base}/template-artwork/${v.id}/back`)) : null,
      loadFonts()
    ]);
    return {
      images: { logo, qr, photo: face, signature, front, back }, template: template || null, category, company: catalogue.company, layout: v ? v.layout : defaultLayout(false), sample: !!sample,
      values: valuesOf({ card, category, company: catalogue.company, settings: { ...catalogue.settings, ...(sample ? { signatory_name: catalogue.settings.signatory_name || 'Signatory Name', signatory_title: catalogue.settings.signatory_title || 'Signatory Title' } : {}) }, website: catalogue.website }),
      design: template ? `${template.name}, version ${v.version}` : 'built-in plain design'
    };
  }

  // ---------- Drawing ----------
  function drawText(ctx, e, value, s) {
    const text = `${e.label ? `${e.label} ` : ''}${value}`;
    const words = (e.upper ? text.toUpperCase() : text).split(/\s+/).filter(Boolean);
    const max = e.w * s;
    ctx.fillStyle = e.color; ctx.textAlign = e.align; ctx.textBaseline = 'alphabetic';
    // Long names shrink to fit their box, down to 60% of the chosen size
    for (let size = e.size; ; size -= 0.2) {
      const px = size * PT * s;
      ctx.font = `${e.weight} ${px}px "${e.font}", Arial, sans-serif`;
      const lines = [];
      words.forEach((w) => { const last = lines[lines.length - 1]; if (last !== undefined && ctx.measureText(`${last} ${w}`).width <= max) lines[lines.length - 1] = `${last} ${w}`; else lines.push(w); });
      const gap = px * 1.18;
      const fits = lines.length <= e.lines && lines.every(l => ctx.measureText(l).width <= max) && gap * (lines.length - 1) + px <= e.h * s + 0.5;
      if (!fits && size > e.size * 0.6) continue;
      const used = lines.slice(0, e.lines);
      if (used.length < lines.length) used[used.length - 1] += '…';
      const top = (e.y * s) + (e.h * s - (gap * (used.length - 1) + px)) / 2;
      const x = { left: e.x, center: e.x + e.w / 2, right: e.x + e.w }[e.align] * s;
      used.forEach((l, i) => ctx.fillText(l, x, top + px * 0.82 + i * gap, max));
      return;
    }
  }
  const size = (i) => [i.naturalWidth || i.width, i.naturalHeight || i.height];
  function drawImage(ctx, key, e, img, s) {
    const [x, y, w, h] = [e.x * s, e.y * s, e.w * s, e.h * s];
    const [iw, ih] = size(img);
    if (key === 'photo') { // fills its frame; a little more is cut below the face than above it
      const k = Math.max(w / iw, h / ih); const sw = w / k; const sh = h / k;
      ctx.drawImage(img, (iw - sw) / 2, (ih - sh) * 0.3, sw, sh, x, y, w, h);
    } else if (key === 'qr') {
      ctx.fillStyle = '#ffffff'; ctx.fillRect(x, y, w, h);
      ctx.imageSmoothingEnabled = false; ctx.drawImage(img, x, y, w, h); ctx.imageSmoothingEnabled = true;
    } else { // logo and signature: whole image, centred
      const k = Math.min(w / iw, h / ih);
      ctx.drawImage(img, x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k);
    }
  }
  /** Artwork without its own bleed gets its edge colours stretched outwards. */
  function drawArtwork(ctx, img, own, bleed, s) {
    const [iw, ih] = size(img);
    const [x, y, w, h] = [-own * s, -own * s, (CARD.w + own * 2) * s, (CARD.h + own * 2) * s];
    const extra = (bleed - own) * s;
    if (extra > 0) {
      const strip = (sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
      const e = extra + 1;
      strip(0, 0, iw, 1, x, y - extra, w, e); strip(0, ih - 1, iw, 1, x, y + h - 1, w, e); strip(0, 0, 1, ih, x - extra, y, e, h); strip(iw - 1, 0, 1, ih, x + w - 1, y, e, h);
      strip(0, 0, 1, 1, x - extra, y - extra, e, e); strip(iw - 1, 0, 1, 1, x + w - 1, y - extra, e, e); strip(0, ih - 1, 1, 1, x - extra, y + h - 1, e, e); strip(iw - 1, ih - 1, 1, 1, x + w - 1, y + h - 1, e, e);
    }
    ctx.drawImage(img, x, y, w, h);
  }
  /** One side of the card as a canvas. bleed is in millimetres on every edge. */
  function render(d, side, { dpi = 300, bleed = 0, slot = false, rounded = false } = {}) {
    const s = dpi / MM;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round((CARD.w + bleed * 2) * s); canvas.height = Math.round((CARD.h + bleed * 2) * s);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (rounded && !bleed) { ctx.beginPath(); ctx.roundRect(0, 0, canvas.width, canvas.height, CARD.corner * s); ctx.clip(); }
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(bleed * s, bleed * s);
    const cat = d.category || {};
    const fill = (c, x, y, w, h) => { ctx.fillStyle = c; ctx.fillRect(x * s, y * s, w * s, h * s); };
    const b = bleed;
    if (d.images[side]) drawArtwork(ctx, d.images[side], Math.min(d.layout.artwork_bleed, bleed || d.layout.artwork_bleed), bleed, s);
    else if (!d.template) { // the plain design used until a template is uploaded
      const dark = d.company.brand_secondary_color || '#000000'; const main = d.company.brand_primary_color || '#0ea5e9';
      const deep = side === 'front' ? 21.6 : 16.6;
      fill(dark, -b, -b, CARD.w + b * 2, deep + b); fill(main, -b, deep, CARD.w + b * 2, 0.9);
      fill(main, -b, CARD.h - 1.6, CARD.w + b * 2, 1.6 + b);
    }
    if (cat.accent_style === 'border' && cat.accent_color) {
      const t = 1.1; [[-b, -b, CARD.w + b * 2, t + b], [-b, CARD.h - t, CARD.w + b * 2, t + b], [-b, -b, t + b, CARD.h + b * 2], [CARD.w - t, -b, t + b, CARD.h + b * 2]].forEach(r => fill(cat.accent_color, ...r));
    } else if (cat.accent_style === 'band' && cat.accent_color) fill(cat.accent_color, -b, CARD.h - 2.4, CARD.w + b * 2, 2.4 + b);
    const items = Object.entries(d.layout[side]).filter(([, e]) => e.on);
    items.filter(([k]) => ITEMS[k][1] === 'image').forEach(([k, e]) => { if (d.images[k]) drawImage(ctx, k, e, d.images[k], s); });
    items.filter(([k]) => ITEMS[k][1] === 'text').forEach(([k, e]) => { if (d.values[k]) drawText(ctx, e, d.values[k], s); });
    const zone = slot && attachmentZone(d.layout);
    if (zone && d.layout.attachment.type !== 'pin') { // on-screen only: how the punched slot will look
      const a = d.layout.attachment;
      ctx.fillStyle = '#c3cad4'; ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 0.15 * s;
      ctx.beginPath(); ctx.roundRect((CARD.w - a.w) / 2 * s, a.top * s, a.w * s, a.h * s, Math.min(a.w, a.h) / 2 * s); ctx.fill(); ctx.stroke();
    }
    return canvas;
  }

  // ---------- Files ----------
  const toBlob = (canvas, type, q) => new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The image could not be created. Please try again.'))), type, q));
  function crc32(bytes) { let c = ~0; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; }
  /** A PNG that carries its resolution, so it opens and prints at the real card size. */
  async function pngFile(canvas, dpi) {
    const src = new Uint8Array(await (await toBlob(canvas, 'image/png')).arrayBuffer());
    const chunk = new Uint8Array(21); const view = new DataView(chunk.buffer);
    const perMetre = Math.round(dpi / 0.0254);
    view.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); view.setUint32(8, perMetre); view.setUint32(12, perMetre); chunk[16] = 1;
    view.setUint32(17, crc32(chunk.subarray(4, 17)));
    return new Blob([src.subarray(0, 33), chunk, src.subarray(33)], { type: 'image/png' });
  }
  function sideBySide(front, back, dpi) {
    const gap = Math.round(6 * dpi / MM);
    return drawn(front.width + back.width + gap * 3, front.height + gap * 2, (x) => { x.fillStyle = '#ffffff'; x.fillRect(0, 0, 1e5, 1e5); x.drawImage(front, gap, gap); x.drawImage(back, front.width + gap * 2, gap); });
  }
  /**
   * A two-page PDF. Without bleed, each page is exactly the card. With bleed, the page is
   * larger and carries crop marks, a trim box and a bleed box for print shops.
   */
  async function pdfFile(sides, bleed) {
    const enc = new TextEncoder(); const parts = []; const offsets = []; let total = 0;
    const put = (d) => { const u = typeof d === 'string' ? enc.encode(d) : d; parts.push(u); total += u.length; };
    const obj = (n, ...body) => { offsets[n] = total; put(`${n} 0 obj\n`); body.forEach(put); put('\nendobj\n'); };
    const pt = (mm) => (mm / PT).toFixed(3);
    const edge = bleed ? bleed + 6 : 0;
    const box = (m) => `[${pt(m)} ${pt(m)} ${pt(CARD.w + edge * 2 - m)} ${pt(CARD.h + edge * 2 - m)}]`;
    put('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>');
    obj(2, `<< /Type /Pages /Count ${sides.length} /Kids [${sides.map((s, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
    for (let i = 0; i < sides.length; i += 1) {
      const n = 3 + i * 3;
      const jpg = new Uint8Array(await (await toBlob(sides[i], 'image/jpeg', 0.96)).arrayBuffer());
      const at = edge - bleed;
      let draw = `q ${pt(CARD.w + bleed * 2)} 0 0 ${pt(CARD.h + bleed * 2)} ${pt(at)} ${pt(at)} cm /Im Do Q`;
      if (bleed) {
        const [l, r, b, t] = [edge, edge + CARD.w, edge, edge + CARD.h]; const far = edge - bleed - 1;
        const line = (x1, y1, x2, y2) => `${pt(x1)} ${pt(y1)} m ${pt(x2)} ${pt(y2)} l S`;
        const end = CARD.h + edge * 2; const wide = CARD.w + edge * 2;
        draw += `\n0.25 w 0 G ${[l, r].flatMap(x => [line(x, 0, x, far), line(x, end - far, x, end)]).concat([b, t].flatMap(y => [line(0, y, far, y), line(wide - far, y, wide, y)])).join(' ')}`;
      }
      obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox ${box(0)} /BleedBox ${box(edge - bleed)} /TrimBox ${box(edge)} /Resources << /XObject << /Im ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`);
      obj(n + 1, `<< /Type /XObject /Subtype /Image /Width ${sides[i].width} /Height ${sides[i].height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream');
      obj(n + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    }
    const start = total;
    put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  /** Opens the browser's print window with one card side per page, at the real size. */
  async function print(sides) {
    const urls = await Promise.all(sides.map(async c => URL.createObjectURL(await toBlob(c, 'image/png'))));
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true'); frame.className = 'print-frame';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    const style = doc.createElement('style');
    style.textContent = `@page { size: ${CARD.w}mm ${CARD.h}mm; margin: 0 } html, body { margin: 0 } img { display: block; width: ${CARD.w}mm; height: ${CARD.h}mm; break-after: page; print-color-adjust: exact; -webkit-print-color-adjust: exact } img:last-child { break-after: auto }`;
    doc.head.appendChild(style);
    await Promise.all(urls.map(u => new Promise((r) => { const i = doc.createElement('img'); i.onload = r; i.onerror = r; i.src = u; doc.body.appendChild(i); })));
    const done = () => { frame.remove(); urls.forEach(u => URL.revokeObjectURL(u)); };
    frame.contentWindow.addEventListener('afterprint', () => setTimeout(done, 500));
    setTimeout(done, 5 * 60 * 1000);
    frame.contentWindow.focus(); frame.contentWindow.print();
  }

  window.CardRender = { SAMPLE, templateFor, prepare, render, pngFile, pdfFile, sideBySide, save, print, loadImage };
})();
