// public/admin/card-layout.js
// The ID card's physical size, the items that can be placed on it, and the rules for a
// layout. Used by the browser (drawing and editing) and by the server (checking what is
// saved), so both always agree. All measurements are millimetres from the top left
// corner of the finished card.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CardLayout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // CR80 PVC card, portrait
  const CARD = { w: 54, h: 85.6, corner: 3.18, bleed: 3, safe: 3 };
  const SIDES = ['front', 'back'];
  const FONTS = ['Inter', 'Space Grotesk', 'JetBrains Mono', 'Arial', 'Georgia'];
  const ATTACHMENTS = { none: 'No attachment', lanyard: 'Lanyard slot', clip: 'Pocket clip slot', pin: 'Pin on the back' };

  // key: [label, type]
  const ITEMS = {
    logo: ['Company logo', 'image'],
    photo: ['Passport photograph', 'image'],
    full_name: ['Full name', 'text'],
    job_title: ['Job designation', 'text'],
    department: ['Department', 'text'],
    staff_id: ['Company ID number', 'text'],
    employee_number: ['Staff ID number', 'text'],
    category: ['ID category', 'text'],
    classification: ['Classification', 'text'],
    executive_number: ['Executive ID number', 'text'],
    issue_date: ['Issue date', 'text'],
    expiry_date: ['Expiry date', 'text'],
    qr: ['QR code', 'image'],
    signature: ['Authorized signature', 'image'],
    signatory_name: ['Signatory name', 'text'],
    signatory_title: ['Signatory title', 'text'],
    company_name: ['Company name', 'text'],
    tagline: ['Company tagline', 'text'],
    cac: ['CAC registration', 'text'],
    address: ['Company address', 'text'],
    website: ['Company website', 'text'],
    contact: ['Company contact', 'text'],
    instructions: ['Verification instructions', 'text']
  };
  const QR_MIN = 16; // smaller codes stop scanning reliably

  const box = (x, y, w, h) => ({ on: true, x, y, w, h });
  const text = (x, y, w, h, size, more) => ({ on: true, x, y, w, h, size, color: '#0b0f17', align: 'center', weight: 500, font: 'Inter', lines: 1, label: '', upper: false, ...more });

  /** Starting positions. For uploaded artwork, the logo and company name are off: they are normally part of the artwork. */
  function defaultLayout(uploaded) {
    const own = !uploaded;
    return {
      attachment: { type: 'lanyard', w: 14, h: 3, top: 3, margin: 1.5 },
      artwork_bleed: 0,
      front: {
        logo: { ...box(19, 9.5, 16, 6), on: own },
        company_name: text(4, 16, 46, 4.4, 9, { weight: 700, font: 'Space Grotesk', color: own ? '#ffffff' : '#0b0f17', on: own }),
        photo: box(15.5, 24, 23, 29.5),
        full_name: text(4, 55, 46, 8.4, 11, { weight: 700, font: 'Space Grotesk', lines: 2 }),
        job_title: text(4, 63.8, 46, 4, 7.5, { weight: 600, color: '#0369a1' }),
        department: text(4, 68, 46, 3.4, 6.2, { color: '#374151' }),
        staff_id: text(4, 72.4, 46, 4.2, 8.5, { weight: 500, font: 'JetBrains Mono' }),
        issue_date: text(4, 78.2, 22.5, 3, 5.6, { label: 'Issued', align: 'left', color: '#374151' }),
        expiry_date: text(27.5, 78.2, 22.5, 3, 5.6, { label: 'Expires', align: 'right', color: '#374151' })
      },
      back: {
        company_name: text(4, 10.4, 46, 4.4, 9, { weight: 700, font: 'Space Grotesk', color: own ? '#ffffff' : '#0b0f17', on: own }),
        qr: box(13, 20, 28, 28),
        instructions: text(5, 49, 44, 5.6, 5.4, { lines: 2, color: '#374151' }),
        signature: box(15, 55.6, 24, 7),
        signatory_name: text(6, 63.4, 42, 3.2, 6.2, { weight: 600 }),
        signatory_title: text(6, 66.6, 42, 2.8, 5.2, { label: '', color: '#374151' }),
        cac: text(4, 71, 46, 2.8, 5.2, { weight: 600 }),
        address: text(4, 73.9, 46, 4.8, 4.8, { lines: 2, color: '#374151' }),
        website: text(4, 79.2, 22.5, 2.8, 4.8, { align: 'left', color: '#0369a1' }),
        contact: text(27.5, 79.2, 22.5, 2.8, 4.8, { align: 'right', color: '#374151' })
      }
    };
  }

  /** The area the slot, clip or pin needs, and the sides it affects. Null when there is none. */
  function attachmentZone(layout) {
    const a = layout.attachment;
    if (!a || a.type === 'none') return null;
    const w = a.w + a.margin * 2;
    return { x: (CARD.w - w) / 2, y: Math.max(0, a.top - a.margin), w, h: a.h + a.margin * 2, sides: a.type === 'pin' ? ['back'] : SIDES };
  }
  const overlap = (a, b) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;

  /** Items the lanyard slot, clip or pin would cover: these must be moved before saving. */
  function blocked(layout) {
    const zone = attachmentZone(layout);
    if (!zone) return [];
    return zone.sides.flatMap(side => Object.entries(layout[side]).filter(([, e]) => e.on && overlap(e, zone)).map(([key]) => ({ side, key, label: ITEMS[key][0] })));
  }
  /** Items closer to the edge than the safe margin: a warning only. */
  function nearEdge(layout) {
    return SIDES.flatMap(side => Object.entries(layout[side]).filter(([, e]) => e.on && (e.x < CARD.safe - 0.01 || e.y < CARD.safe - 0.01 || e.x + e.w > CARD.w - CARD.safe + 0.01 || e.y + e.h > CARD.h - CARD.safe + 0.01))
      .map(([key]) => ({ side, key, label: ITEMS[key][0] })));
  }

  const num = (v, min, max, fallback) => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n)) * 100) / 100 : fallback; };
  const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);

  /** Returns a safe, complete layout from anything: unknown items and values are dropped. */
  function cleanLayout(input, uploaded) {
    const src = input && typeof input === 'object' ? input : {};
    const base = defaultLayout(uploaded);
    const a = src.attachment && typeof src.attachment === 'object' ? src.attachment : {};
    const d = base.attachment;
    const out = {
      attachment: { type: pick(a.type, Object.keys(ATTACHMENTS), d.type), w: num(a.w, 2, 40, d.w), h: num(a.h, 1, 20, d.h), top: num(a.top, 1, 40, d.top), margin: num(a.margin, 0, 6, d.margin) },
      artwork_bleed: num(src.artwork_bleed, 0, CARD.bleed, 0)
    };
    SIDES.forEach((side) => {
      const items = src[side] && typeof src[side] === 'object' ? src[side] : base[side];
      out[side] = {};
      Object.keys(ITEMS).forEach((key) => {
        const e = Object.prototype.hasOwnProperty.call(items, key) ? items[key] : null;
        if (!e || typeof e !== 'object') return;
        const isText = ITEMS[key][1] === 'text';
        const min = key === 'qr' ? QR_MIN : 2;
        const c = { on: e.on !== false, w: num(e.w, min, CARD.w, 20), h: num(e.h, min, CARD.h, isText ? 4 : 20) };
        if (key === 'qr') { c.w = Math.min(c.w, c.h); c.h = c.w; } // always square
        c.x = num(e.x, 0, CARD.w - c.w, 0); c.y = num(e.y, 0, CARD.h - c.h, 0);
        if (isText) {
          Object.assign(c, {
            size: num(e.size, 3, 30, 7), color: /^#[0-9a-f]{6}$/i.test(e.color) ? e.color.toLowerCase() : '#0b0f17',
            align: pick(e.align, ['left', 'center', 'right'], 'center'), weight: pick(Number(e.weight), [400, 500, 600, 700], 500),
            font: pick(e.font, FONTS, 'Inter'), lines: Math.round(num(e.lines, 1, 6, 1)),
            label: typeof e.label === 'string' ? e.label.replace(/[<>]/g, '').slice(0, 40) : '', upper: e.upper === true
          });
        }
        out[side][key] = c;
      });
    });
    return out;
  }

  return { CARD, SIDES, FONTS, ITEMS, ATTACHMENTS, QR_MIN, defaultLayout, cleanLayout, attachmentZone, blocked, nearEdge };
});
