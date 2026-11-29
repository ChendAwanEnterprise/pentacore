/**
 * Pentacore order form — Google Apps Script back end (hardened)
 *
 * Setup (once):
 *  1. Create a Google Sheet. Extensions → Apps Script. Paste this file as Code.gs.
 *  2. SHEET_ID and RECEIPT_FOLDER_ID below are already filled in for the Pentacore Sheet and folder.
 *     (To use a different Sheet or folder, replace the IDs from their URLs.)
 *  3. Project Settings (⚙) → Script properties:
 *       ADMIN_PASSWORD      long random password (16+ characters)
 *       TELEGRAM_BOT_TOKEN  token from BotFather (optional, for alerts)
 *  4. Run `setup` once from the editor (▶) and accept the permissions.
 *     This creates the "Orders", "Stock" and "Audit" tabs.
 *  5. Deploy → New deployment → Web app.
 *       Execute as: Me    Who has access: Anyone
 *     Copy the /exec URL into `endpoint` in js/config.js.
 *  6. After any code change: Deploy → Manage deployments → Edit → Version: New version.
 *     (The /exec URL stays the same.)
 *
 * Security model
 *  - Customers can only submit orders. Everything is re-validated here: prices, product names,
 *    colours, sizes, states and totals come from SETTINGS, never from the browser.
 *  - Admin: the password is sent once (op "login") and exchanged for a random session token that
 *    expires after SESSION_MINUTES of inactivity. The password is never stored in the browser.
 *  - Every text value written to the Sheet is neutralised so it can't run as a formula.
 *  - Receipts: only JPG/PNG/WEBP/HEIC/PDF, checked by file signature, saved privately in Drive.
 *  - Admin logins, failed logins, status and shop changes are written to the "Audit" tab.
 */

const SETTINGS = {
  SHEET_ID: '1W8c9Mq1TXhiMtfPgLCgv3oOmOpw4NDv92RZnG89t3Ps',          // Pentacore orders Google Sheet
  RECEIPT_FOLDER_ID: '1U-_1dbewvVmJSJU2UpUu5S-f0ITeHW1f',         // Drive folder for receipts
  ORDERS_SHEET: 'Orders',
  STOCK_SHEET: 'Stock',
  AUDIT_SHEET: 'Audit',
  MAX_RECEIPT_MB: 5,
  PREORDER_CLOSE: '',           // fallback close date 'YYYY-MM-DD'. Normally set open/close from the admin panel instead.

  // Server-side catalogue. Prices, names and colours come from here, never from the browser.
  // Keep in sync with js/config.js.
  PRODUCTS: {
    'ss-collar': { name: 'Pentacore Jersey — Short Sleeve', price: 35, colours: ['Core Black'] },
    'ls-round':  { name: 'Pentacore Jersey — Long Sleeve',  price: 35, colours: ['Core Black'] },
  },
  SIZES: ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'],
  SIZE_SURCHARGE: { '4XL': 5, '5XL': 5 },
  SHIPPING: { pickup: 0, west: 7, east: 14 },
  STATES: ['Johor', 'Kedah', 'Kelantan', 'Melaka', 'Negeri Sembilan', 'Pahang', 'Perak', 'Perlis', 'Pulau Pinang',
    'Sabah', 'Sarawak', 'Selangor', 'Terengganu', 'W.P. Kuala Lumpur', 'W.P. Labuan', 'W.P. Putrajaya'],
  EAST_STATES: ['Sabah', 'Sarawak', 'W.P. Labuan'],

  // Limits
  MAX_LINES: 20,                // different items in one order
  MAX_QTY_PER_LINE: 50,
  MAX_QTY_PER_ORDER: 100,
  ORDER_RATE: { max: 30, windowSec: 600 },   // at most 30 orders per 10 min for the whole shop (anti-spam)

  // Admin security
  SESSION_MINUTES: 120,         // admin is signed out after this long without activity
  LOGIN_MAX_FAILS: 10,          // wrong passwords allowed per LOGIN_LOCK_MIN...
  LOGIN_LOCK_MIN: 15,           // ...before admin login is locked for this many minutes

  // Optional alerts — leave empty to turn off.
  NOTIFY_EMAIL: '',             // e.g. 'orders@yourdomain.com'
  // Telegram alerts (@PentaCore_uitm_bot). The bot TOKEN is secret: it is NOT stored here.
  // Add it in Apps Script → Project Settings → Script properties → TELEGRAM_BOT_TOKEN.
  TELEGRAM_CHAT_ID: '5695409718', // who receives the alerts (a group ID also works)
};

const HEADERS = [
  'Order ID', 'Submitted', 'Status', 'Name', 'WhatsApp', 'Email', 'Fulfilment', 'Address',
  'Items', 'Qty', 'Subtotal (RM)', 'Shipping (RM)', 'Total (RM)', 'Client total (RM)',
  'Receipt', 'Notes', 'T&C agreed', 'Admin notes', 'Items (data)',
];
const STATUSES = ['Pending verification', 'Confirmed', 'Completed', 'Rejected'];
const AUDIT_HEADERS = ['Time', 'Event', 'Order ID', 'Details'];
const RECEIPT_TYPES = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf',
};
const MAX_BODY_CHARS = 9 * 1024 * 1024; // 5 MB receipt ≈ 6.7 MB base64 + order data

/* ---------- Setup ---------- */
function setup() {
  const ss = book_();
  let sh = ss.getSheetByName(SETTINGS.ORDERS_SHEET) || ss.insertSheet(SETTINGS.ORDERS_SHEET);
  sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold').setBackground('#111').setFontColor('#fff');
  sh.setFrozenRows(1);
  const statusCol = HEADERS.indexOf('Status') + 1;
  sh.getRange(2, statusCol, sh.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build());
  // colour-code status
  const rng = sh.getRange(2, statusCol, sh.getMaxRows() - 1, 1);
  const rule = (text, bg) => SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(text).setBackground(bg).setRanges([rng]).build();
  sh.setConditionalFormatRules([
    rule('Pending verification', '#fff2cc'), rule('Confirmed', '#cfe2ff'),
    rule('Completed', '#d9ead3'), rule('Rejected', '#f4cccc'),
  ]);

  let st = ss.getSheetByName(SETTINGS.STOCK_SHEET);
  if (!st) {
    st = ss.insertSheet(SETTINGS.STOCK_SHEET);
    const rows = [['Product ID', 'Size', 'Stock (blank = unlimited)']];
    Object.keys(SETTINGS.PRODUCTS).forEach((id) => SETTINGS.SIZES.forEach((s) => rows.push([id, s, ''])));
    st.getRange(1, 1, rows.length, 3).setValues(rows);
    st.getRange(1, 1, 1, 3).setFontWeight('bold');
    st.setFrozenRows(1);
  }
  sh.hideColumns(HEADERS.indexOf('Items (data)') + 1); // used by the admin panel's size totals
  auditSheet_();

  const pass = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!pass) console.warn('No admin password yet: Project Settings → Script properties → add ADMIN_PASSWORD.');
  else if (pass.length < 16) console.warn('ADMIN_PASSWORD is short (' + pass.length + ' chars). Use 16+ random characters.');
}

/* ---------- HTTP ---------- */
function doGet(e) {
  try {
    if (e && e.parameter && e.parameter.action === 'stock') return json({ ok: true, stock: readStock_(), shop: shop_() });
    return json({ ok: true, service: 'pentacore-orders' });
  } catch (err) {
    console.error(err);
    return json({ ok: false, error: 'Service unavailable, please try again.' });
  }
}

function doPost(e) {
  let o;
  try {
    const body = e && e.postData && e.postData.contents;
    if (!body) return json({ ok: false, error: 'Empty request' });
    if (body.length > MAX_BODY_CHARS) return json({ ok: false, error: 'Request is too large. Receipts must be under ' + SETTINGS.MAX_RECEIPT_MB + ' MB.' });
    try { o = JSON.parse(body); } catch (_) { return json({ ok: false, error: 'Invalid request' }); }
    if (!o || typeof o !== 'object') return json({ ok: false, error: 'Invalid request' });

    if (o.action === 'admin') return json(admin_(o));
    return json(placeOrder_(o));
  } catch (err) {
    if (err && err.user) return json({ ok: false, error: err.message });
    console.error(err && err.stack || err);
    return json({ ok: false, error: 'Something went wrong on our side. Please try again in a minute.' });
  }
}

/* ---------- Orders ---------- */
function placeOrder_(raw) {
  rateLimit_('orders', SETTINGS.ORDER_RATE.max, SETTINGS.ORDER_RATE.windowSec,
    'We’re receiving a lot of orders right now. Please try again in a few minutes.');
  const o = cleanOrder_(raw);            // throws a user error on anything invalid
  const receipt = decodeReceipt_(raw.receipt); // validated before taking the lock

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw userErr_('The shop is busy. Please try again.');
  let id, total, itemsText, fileUrl;
  try {
    if (!shop_().open) throw userErr_('Sorry, the pre-order is closed. Orders are no longer accepted.');
    const sh = book_().getSheetByName(SETTINGS.ORDERS_SHEET);
    const lastRow = sh.getLastRow();
    const existing = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, HEADERS.length).getValues() : [];

    // Same order sent twice (e.g. retry after a timeout): return the saved order instead of a duplicate.
    const col = (n) => HEADERS.indexOf(n);
    const dup = existing.find((r) => String(r[col('Order ID')]) === o.orderId &&
      String(r[col('WhatsApp')]).replace(/^'/, '') === o.customer.phone);
    if (dup) return { ok: true, orderId: o.orderId, total: Number(dup[col('Total (RM)')]), duplicate: true };

    // Order ID clash with someone else's order: give this one a new suffix.
    id = o.orderId;
    const ids = existing.map((r) => String(r[0]));
    if (ids.indexOf(id) >= 0) { let n = 2; while (ids.indexOf(id + '-' + n) >= 0) n++; id = id + '-' + n; }

    // Server-side totals
    let subtotal = 0, qty = 0;
    o.items.forEach((i) => { subtotal += i.unitPrice * i.qty; qty += i.qty; });
    const shipping = o.fulfilment === 'delivery'
      ? (SETTINGS.EAST_STATES.indexOf(o.address.state) >= 0 ? SETTINGS.SHIPPING.east : SETTINGS.SHIPPING.west)
      : SETTINGS.SHIPPING.pickup;
    total = subtotal + shipping;

    reserveStock_(o.items); // throws if not enough stock — checked before the receipt is saved

    // Save receipt privately to Drive
    const file = DriveApp.getFolderById(SETTINGS.RECEIPT_FOLDER_ID)
      .createFile(Utilities.newBlob(receipt.bytes, receipt.type, id + '.' + RECEIPT_TYPES[receipt.type]));
    try { file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (e) { console.warn('setSharing: ' + e); }
    file.setDescription((o.customer.name + ' · ' + o.customer.phone + ' · RM ' + total).slice(0, 500));
    fileUrl = file.getUrl();

    const addr = o.address
      ? [o.address.line1, o.address.line2, (o.address.postcode + ' ' + o.address.city).trim(), o.address.state].filter(String).join(', ')
      : '';
    itemsText = o.items.map((i) => i.qty + ' × ' + i.name + ' [' + i.colour + ', ' + i.size + '] @ RM' + i.unitPrice).join('\n');
    const clientTotal = Number(raw.total);

    sh.appendRow([
      id, new Date(), STATUSES[0], cell_(o.customer.name), "'" + o.customer.phone, cell_(o.customer.email),
      o.fulfilment === 'delivery' ? 'Postage' : 'Self pickup', cell_(addr),
      cell_(itemsText), qty, subtotal, shipping, total, isFinite(clientTotal) ? clientTotal : '',
      fileUrl, '', o.agreedTerms, clientTotal !== total ? 'CHECK: client total differs' : '',
      JSON.stringify(o.items.map((i) => ({ p: i.productId, n: i.name, s: i.size, q: i.qty, u: i.unitPrice }))),
    ]);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  notify_(id, o, itemsText, total, fileUrl);
  return { ok: true, orderId: id, total: total };
}

/** Validate and normalise everything the customer sent. Returns a clean copy. */
function cleanOrder_(r) {
  const c = r.customer || {};
  const out = {};

  out.orderId = /^PC-[A-Z0-9]{4,10}$/.test(String(r.orderId || '')) ? String(r.orderId) : newOrderId_();

  const name = text_(c.name, 80);
  if (name.length < 2) throw userErr_('Please enter your full name.');
  let ph = String(c.phone || '').replace(/\D/g, '');
  if (ph.indexOf('60') === 0) ph = ph.slice(2);
  if (ph.indexOf('0') === 0) ph = ph.slice(1);
  if (!/^1\d{8,9}$/.test(ph)) throw userErr_('Please enter a valid Malaysian mobile number.');
  const email = text_(c.email, 100);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw userErr_('That email address doesn’t look right.');
  out.customer = { name: name, phone: '+60' + ph, email: email };

  if (r.fulfilment !== 'pickup' && r.fulfilment !== 'delivery') throw userErr_('Please choose pickup or postage.');
  out.fulfilment = r.fulfilment;
  out.address = null;
  if (out.fulfilment === 'delivery') {
    const a = r.address || {};
    const addr = {
      line1: text_(a.line1, 120), line2: text_(a.line2, 120),
      postcode: String(a.postcode || '').replace(/\D/g, ''), city: text_(a.city, 60), state: String(a.state || ''),
    };
    if (!addr.line1) throw userErr_('Please enter your delivery address.');
    if (!/^\d{5}$/.test(addr.postcode)) throw userErr_('Please enter a 5-digit postcode.');
    if (!addr.city) throw userErr_('Please enter your city.');
    if (SETTINGS.STATES.indexOf(addr.state) < 0) throw userErr_('Please choose your state.');
    out.address = addr;
  }

  if (!Array.isArray(r.items) || !r.items.length) throw userErr_('Your cart is empty.');
  if (r.items.length > SETTINGS.MAX_LINES) throw userErr_('Too many items in one order.');
  let totalQty = 0;
  out.items = r.items.map((i) => {
    const p = SETTINGS.PRODUCTS[i && i.productId];
    if (!p) throw userErr_('One of the items is no longer available. Please refresh the page.');
    const size = String(i.size || '');
    if (SETTINGS.SIZES.indexOf(size) < 0) throw userErr_('Please choose a valid size.');
    const colour = p.colours.indexOf(i.colour) >= 0 ? i.colour : p.colours[0];
    const qty = parseInt(i.qty, 10);
    if (!(qty >= 1 && qty <= SETTINGS.MAX_QTY_PER_LINE)) throw userErr_('Quantity must be between 1 and ' + SETTINGS.MAX_QTY_PER_LINE + '.');
    totalQty += qty;
    return { productId: i.productId, name: p.name, colour: colour, size: size, qty: qty,
      unitPrice: p.price + (SETTINGS.SIZE_SURCHARGE[size] || 0) };
  });
  if (totalQty > SETTINGS.MAX_QTY_PER_ORDER) throw userErr_('Too many pieces in one order. Please contact us for bulk orders.');

  const agreed = new Date(r.agreedTerms);
  if (!r.agreedTerms || isNaN(agreed.getTime())) throw userErr_('Please agree to the pre-order terms first.');
  out.agreedTerms = agreed;

  return out;
}

/**
 * Decode the receipt and work out its real type from the file's own bytes (the browser's
 * claimed type and filename are ignored). Only JPG, PNG, WEBP, HEIC/HEIF and PDF are accepted.
 */
function decodeReceipt_(rc) {
  const data = String((rc && rc.data) || '');
  if (!data) throw userErr_('Payment receipt is required.');
  const max = SETTINGS.MAX_RECEIPT_MB * 1024 * 1024;
  if (data.length * 0.75 > max + 4) throw userErr_('Receipt file is too large (max ' + SETTINGS.MAX_RECEIPT_MB + ' MB).');
  let bytes;
  try { bytes = Utilities.base64Decode(data.replace(/^data:[^,]*,/, '')); } catch (_) { throw userErr_('The receipt file could not be read.'); }
  if (bytes.length < 100 || bytes.length > max) throw userErr_('Receipt file is too large or empty.');
  const b = (i) => bytes[i] & 0xff;
  const ascii = (from, to) => String.fromCharCode.apply(null, bytes.slice(from, to).map((x) => x & 0xff));
  let type = '';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) type = 'image/jpeg';
  else if (b(0) === 0x89 && ascii(1, 4) === 'PNG') type = 'image/png';
  else if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') type = 'image/webp';
  else if (ascii(0, 5) === '%PDF-') type = 'application/pdf';
  else if (ascii(4, 8) === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(8, 12))) type = ascii(8, 12) === 'mif1' ? 'image/heif' : 'image/heic';
  if (!type) throw userErr_('Receipt must be a JPG, PNG, WEBP, HEIC image or a PDF. Please upload the original screenshot or PDF.');
  return { bytes: bytes, type: type };
}

/* ---------- Admin panel API ----------
 * The admin password is NOT in this file (so the code is safe on GitHub).
 * Set it in Apps Script: Project Settings (⚙) → Script properties → Add → ADMIN_PASSWORD = your password.
 *
 *   { action:'admin', op:'login',  password }      → { ok, token, expiresIn }
 *   { action:'admin', op:'list'|'shop'|'update'|'logout', token, ... }
 */
function admin_(req) {
  const cache = CacheService.getScriptCache();

  if (req.op === 'login') {
    const pass = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
    if (!pass) return { ok: false, error: 'Admin password is not set. Add ADMIN_PASSWORD in Apps Script → Project Settings → Script properties.' };

    const fails = Number(cache.get('admin_fails') || 0);
    if (fails >= SETTINGS.LOGIN_MAX_FAILS) {
      return { ok: false, error: 'Too many wrong passwords. Admin login is locked for ' + SETTINGS.LOGIN_LOCK_MIN + ' minutes.' };
    }
    Utilities.sleep(400 + Math.floor(Math.random() * 400)); // same delay for right and wrong, slows guessing
    if (!safeEqual_(String(req.password || ''), pass)) {
      const n = fails + 1;
      cache.put('admin_fails', String(n), SETTINGS.LOGIN_LOCK_MIN * 60);
      audit_('Login failed', '', 'Attempt ' + n + ' of ' + SETTINGS.LOGIN_MAX_FAILS);
      if (n === SETTINGS.LOGIN_MAX_FAILS) {
        try { telegram_('⚠️ Pentacore admin login locked after ' + n + ' wrong passwords. If this wasn’t you, change ADMIN_PASSWORD.'); } catch (e) { console.error(e); }
      }
      return { ok: false, error: 'Wrong password', auth: false };
    }
    cache.remove('admin_fails');
    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    cache.put('admin_sess_' + sha256_(token), '1', SETTINGS.SESSION_MINUTES * 60);
    audit_('Login', '', '');
    return { ok: true, token: token, expiresIn: SETTINGS.SESSION_MINUTES * 60 };
  }

  // Every other op needs a valid session token.
  const token = String(req.token || '');
  const key = /^[a-f0-9]{64}$/.test(token) ? 'admin_sess_' + sha256_(token) : '';
  if (!key || !cache.get(key)) return { ok: false, error: 'Session expired. Please sign in again.', auth: false };

  if (req.op === 'logout') { cache.remove(key); audit_('Logout', '', ''); return { ok: true }; }
  cache.put(key, '1', SETTINGS.SESSION_MINUTES * 60); // sliding expiry

  const sh = book_().getSheetByName(SETTINGS.ORDERS_SHEET);
  if (req.op === 'list') return { ok: true, orders: readOrders_(sh), statuses: STATUSES, shop: shop_() };

  if (req.op === 'shop') {
    const p = PropertiesService.getScriptProperties();
    const changes = [];
    if (req.open !== undefined) { p.setProperty('SHOP_OPEN', req.open ? 'yes' : 'no'); changes.push(req.open ? 'opened' : 'closed'); }
    if (req.closeDate !== undefined) {
      if (req.closeDate && !/^\d{4}-\d{2}-\d{2}$/.test(req.closeDate)) return { ok: false, error: 'Close date must be YYYY-MM-DD' };
      p.setProperty('CLOSE_DATE', req.closeDate || '');
      changes.push('close date ' + (req.closeDate || 'removed'));
    }
    audit_('Shop', '', changes.join(', '));
    return { ok: true, shop: shop_() };
  }

  if (req.op === 'update') {
    const orderId = String(req.orderId || '');
    if (!/^PC-[A-Z0-9-]{4,20}$/.test(orderId)) return { ok: false, error: 'Invalid order ID' };
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return { ok: false, error: 'Busy, please try again.' };
    try {
      const ids = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().flat().map(String) : [];
      const i = ids.indexOf(orderId);
      if (i < 0) return { ok: false, error: 'Order not found: ' + orderId };
      const row = i + 2;
      if (req.status !== undefined) {
        if (STATUSES.indexOf(req.status) < 0) return { ok: false, error: 'Unknown status' };
        const cell = sh.getRange(row, HEADERS.indexOf('Status') + 1);
        const before = cell.getValue();
        cell.setValue(req.status);
        audit_('Status', orderId, before + ' → ' + req.status);
      }
      if (req.adminNotes !== undefined) {
        sh.getRange(row, HEADERS.indexOf('Admin notes') + 1).setValue(cell_(text_(req.adminNotes, 1000, true)));
        audit_('Admin note', orderId, '');
      }
      return { ok: true };
    } finally { lock.releaseLock(); }
  }
  return { ok: false, error: 'Unknown admin action' };
}

function readOrders_(sh) {
  if (sh.getLastRow() < 2) return [];
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = (name) => head.indexOf(name);
  const val = (v) => (typeof v === 'string' ? v.replace(/^'(?=[=+\-@\t\r])/, '') : v); // undo the formula guard for display
  return sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues()
    .filter((r) => r[0])
    .map((r) => {
      let items = [];
      try { items = JSON.parse(r[col('Items (data)')] || '[]'); } catch (e) {}
      const d = r[col('Submitted')];
      return {
        id: String(r[col('Order ID')]),
        submitted: d instanceof Date ? d.toISOString() : String(d),
        status: r[col('Status')],
        name: val(r[col('Name')]),
        phone: String(r[col('WhatsApp')]),
        email: val(r[col('Email')]),
        fulfilment: r[col('Fulfilment')],
        address: val(r[col('Address')]),
        itemsText: r[col('Items')],
        items: items,
        qty: r[col('Qty')],
        total: r[col('Total (RM)')],
        receipt: r[col('Receipt')],
        notes: val(r[col('Notes')]),
        adminNotes: val(r[col('Admin notes')]),
      };
    })
    .reverse(); // newest first
}

/* ---------- Open / close orders (set from the admin panel) ----------
 * SHOP_OPEN  'yes' | 'no'  — manual switch (default yes)
 * CLOSE_DATE 'YYYY-MM-DD'  — closes automatically after 23:59 Malaysia time that day
 */
function shop_() {
  const p = PropertiesService.getScriptProperties();
  const manualOpen = p.getProperty('SHOP_OPEN') !== 'no';
  const closeDate = p.getProperty('CLOSE_DATE') || SETTINGS.PREORDER_CLOSE || '';
  const pastDate = !!closeDate && new Date() > new Date(closeDate + 'T23:59:59+08:00');
  return { open: manualOpen && !pastDate, manualOpen: manualOpen, closeDate: closeDate, pastDate: pastDate };
}

/* ---------- Stock ---------- */
function readStock_() {
  const st = book_().getSheetByName(SETTINGS.STOCK_SHEET);
  const out = {};
  if (!st || st.getLastRow() < 2) return out;
  st.getRange(2, 1, st.getLastRow() - 1, 3).getValues().forEach((r) => {
    const [pid, size, n] = r;
    if (!pid || !size) return;
    out[pid] = out[pid] || {};
    out[pid][size] = n === '' ? null : Number(n);
  });
  return out;
}

function reserveStock_(items) {
  const st = book_().getSheetByName(SETTINGS.STOCK_SHEET);
  if (!st || st.getLastRow() < 2) return;
  const rng = st.getRange(2, 1, st.getLastRow() - 1, 3);
  const rows = rng.getValues();
  const need = {};
  items.forEach((i) => { const k = i.productId + '|' + i.size; need[k] = (need[k] || 0) + i.qty; });
  Object.keys(need).forEach((k) => {
    const row = rows.find((r) => r[0] + '|' + r[1] === k);
    if (!row || row[2] === '') return; // unlimited
    if (Number(row[2]) < need[k]) throw userErr_('Sorry, ' + k.split('|')[1] + ' has only ' + row[2] + ' left. Please update your cart.');
  });
  Object.keys(need).forEach((k) => {
    const row = rows.find((r) => r[0] + '|' + r[1] === k);
    if (row && row[2] !== '') row[2] = Number(row[2]) - need[k];
  });
  rng.setValues(rows);
}

/* ---------- Alerts ---------- */
function notify_(id, o, items, total, receiptUrl) {
  const text = ('🛒 New order ' + id + '\n' + o.customer.name + ' · ' + o.customer.phone + '\n' + items +
    '\nTotal: RM ' + total + ' (' + (o.fulfilment === 'delivery' ? 'Postage to ' + o.address.state : 'Pickup') + ')\nReceipt: ' + receiptUrl).slice(0, 3900);
  try {
    if (SETTINGS.NOTIFY_EMAIL) MailApp.sendEmail(SETTINGS.NOTIFY_EMAIL, 'New Pentacore order ' + id, text);
  } catch (e) { console.error(e); }
  try { telegram_(text); } catch (e) { console.error(e); }
}

function telegram_(text) {
  const token = PropertiesService.getScriptProperties().getProperty('TELEGRAM_BOT_TOKEN');
  if (!token || !SETTINGS.TELEGRAM_CHAT_ID) return 'Telegram is off: TELEGRAM_BOT_TOKEN script property or chat ID missing.';
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ chat_id: SETTINGS.TELEGRAM_CHAT_ID, text: String(text).slice(0, 4000), disable_web_page_preview: true }),
  });
  return res.getResponseCode() + (res.getResponseCode() === 200 ? ' OK' : ' ' + res.getContentText().slice(0, 200));
}

/** Run this once from the editor (▶) to check Telegram alerts work. */
function testTelegram() {
  console.log(telegram_('✅ Pentacore order alerts are connected. New orders will appear here.'));
}

/* ---------- Audit log ---------- */
function auditSheet_() {
  const ss = book_();
  let a = ss.getSheetByName(SETTINGS.AUDIT_SHEET);
  if (!a) {
    a = ss.insertSheet(SETTINGS.AUDIT_SHEET);
    a.getRange(1, 1, 1, AUDIT_HEADERS.length).setValues([AUDIT_HEADERS]).setFontWeight('bold');
    a.setFrozenRows(1);
  }
  return a;
}

function audit_(event, orderId, details) {
  try { auditSheet_().appendRow([new Date(), event, orderId || '', cell_(text_(details, 300))]); }
  catch (e) { console.error('audit: ' + e); }
}

/* ---------- Helpers ---------- */
function book_() {
  return SETTINGS.SHEET_ID ? SpreadsheetApp.openById(SETTINGS.SHEET_ID) : SpreadsheetApp.getActive();
}

/** An error whose message is safe to show the customer. */
function userErr_(msg) { const e = new Error(msg); e.user = true; return e; }

/** Trim, drop control characters, cap length. multiline keeps line breaks. */
function text_(v, max, multiline) {
  let s = String(v === undefined || v === null ? '' : v);
  s = multiline ? s.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '') : s.replace(/[\u0000-\u001F\u007F]+/g, ' ');
  return s.trim().slice(0, max);
}

/** Stop text from being run as a Sheets formula (=, +, -, @ at the start). */
function cell_(s) {
  s = String(s === undefined || s === null ? '' : s);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function newOrderId_() {
  const A = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const hex = Utilities.getUuid().replace(/-/g, '');
  let id = 'PC-';
  for (let i = 0; i < 5; i++) id += A[parseInt(hex.substr(i * 4, 4), 16) % A.length];
  return id;
}

/** Shop-wide rate limit using the script cache. */
function rateLimit_(name, max, windowSec, msg) {
  const cache = CacheService.getScriptCache();
  const bucket = 'rl_' + name + '_' + Math.floor(Date.now() / 1000 / windowSec);
  const n = Number(cache.get(bucket) || 0);
  if (n >= max) throw userErr_(msg);
  cache.put(bucket, String(n + 1), windowSec + 60);
}

function sha256_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map((b) => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

/** Compare two secrets without leaking where they differ. */
function safeEqual_(a, b) {
  const x = sha256_(a), y = sha256_(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
