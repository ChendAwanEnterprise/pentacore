/**
 * Pentacore order form — Google Apps Script back end
 *
 * Setup (once):
 *  1. Create a Google Sheet. Extensions → Apps Script. Paste this file as Code.gs.
 *  2. SHEET_ID and RECEIPT_FOLDER_ID below are already filled in for the Pentacore Sheet and folder.
 *     (To use a different Sheet or folder, replace the IDs from their URLs.)
 *  3. Run `setup` once from the editor (▶) and accept the permissions.
 *     This creates the "Orders" and "Stock" tabs.
 *  4. Deploy → New deployment → Web app.
 *       Execute as: Me    Who has access: Anyone
 *     Copy the /exec URL into `endpoint` in js/config.js.
 *  5. After any code change: Deploy → Manage deployments → Edit → Version: New version.
 *     (The /exec URL stays the same.)
 */

const SETTINGS = {
  SHEET_ID: '1W8c9Mq1TXhiMtfPgLCgv3oOmOpw4NDv92RZnG89t3Ps',          // Pentacore orders Google Sheet
  RECEIPT_FOLDER_ID: '1U-_1dbewvVmJSJU2UpUu5S-f0ITeHW1f',         // Drive folder for receipts
  ORDERS_SHEET: 'Orders',
  STOCK_SHEET: 'Stock',
  MAX_RECEIPT_MB: 5,
  PREORDER_CLOSE: '',           // fallback close date 'YYYY-MM-DD'. Normally set open/close from the admin panel instead.

  // Server-side prices. The total is recalculated here so nobody can edit prices in the browser.
  // Keep in sync with js/config.js.
  PRICES: { 'ss-collar': 35, 'ls-round': 35 },
  SIZE_SURCHARGE: { '4XL': 5, '5XL': 5 },
  SHIPPING: { pickup: 0, west: 8, east: 15 },
  EAST_STATES: ['Sabah', 'Sarawak', 'W.P. Labuan'],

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
    const sizes = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];
    const rows = [['Product ID', 'Size', 'Stock (blank = unlimited)']];
    Object.keys(SETTINGS.PRICES).forEach((id) => sizes.forEach((s) => rows.push([id, s, ''])));
    st.getRange(1, 1, rows.length, 3).setValues(rows);
    st.getRange(1, 1, 1, 3).setFontWeight('bold');
    st.setFrozenRows(1);
  }
  sh.hideColumns(HEADERS.indexOf('Items (data)') + 1); // used by the admin panel's size totals

  if (!PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD')) {
    console.warn('No admin password yet: Project Settings → Script properties → add ADMIN_PASSWORD.');
  }
}

/* ---------- HTTP ---------- */
function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'stock') return json({ ok: true, stock: readStock_(), shop: shop_() });
  return json({ ok: true, service: 'pentacore-orders' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    const o = JSON.parse(e.postData.contents);
    if (o && o.action === 'admin') { lock.releaseLock(); return json(admin_(o)); }
    validate_(o);

    // Recalculate totals server-side
    let subtotal = 0, qty = 0;
    o.items.forEach((i) => {
      const base = SETTINGS.PRICES[i.productId];
      if (base === undefined) throw new Error('Unknown product: ' + i.productId);
      i.unitPrice = base + (SETTINGS.SIZE_SURCHARGE[i.size] || 0);
      subtotal += i.unitPrice * i.qty;
      qty += i.qty;
    });
    let shipping = SETTINGS.SHIPPING.pickup;
    if (o.fulfilment === 'delivery') {
      shipping = SETTINGS.EAST_STATES.indexOf(o.address.state) >= 0 ? SETTINGS.SHIPPING.east : SETTINGS.SHIPPING.west;
    }
    const total = subtotal + shipping;

    reserveStock_(o.items); // throws if not enough stock — checked before the receipt is saved

    // Unique order ID (the customer already used it as payment reference, so keep it if possible)
    const sh = book_().getSheetByName(SETTINGS.ORDERS_SHEET);
    let id = String(o.orderId).replace(/[^A-Z0-9-]/gi, '').slice(0, 20) || 'PC-' + Date.now();
    const ids = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().flat() : [];
    if (ids.indexOf(id) >= 0) id = id + '-' + (ids.filter((x) => String(x).indexOf(id) === 0).length + 1);

    // Save receipt to Drive
    const bytes = Utilities.base64Decode(o.receipt.data);
    if (bytes.length > SETTINGS.MAX_RECEIPT_MB * 1024 * 1024) throw new Error('Receipt file is too large');
    const ext = (o.receipt.name.match(/\.(\w+)$/) || [, o.receipt.type === 'application/pdf' ? 'pdf' : 'jpg'])[1];
    const blob = Utilities.newBlob(bytes, o.receipt.type, id + '.' + ext);
    const file = DriveApp.getFolderById(SETTINGS.RECEIPT_FOLDER_ID).createFile(blob);
    file.setDescription(o.customer.name + ' · ' + o.customer.phone + ' · RM ' + total);

    const addr = o.address ? [o.address.line1, o.address.line2, o.address.postcode + ' ' + o.address.city, o.address.state].filter(String).join(', ') : '';
    const items = o.items.map((i) => i.qty + ' × ' + i.name + ' [' + i.colour + ', ' + i.size + '] @ RM' + i.unitPrice).join('\n');

    sh.appendRow([
      id, new Date(), STATUSES[0], o.customer.name, "'" + o.customer.phone, o.customer.email || '',
      o.fulfilment === 'delivery' ? 'Postage' : 'Self pickup', addr,
      items, qty, subtotal, shipping, total, Number(o.total) || '',
      file.getUrl(), o.notes || '', o.agreedTerms ? new Date(o.agreedTerms) : '', Number(o.total) !== total ? 'CHECK: client total differs' : '',
      JSON.stringify(o.items.map((i) => ({ p: i.productId, n: i.name, s: i.size, q: i.qty, u: i.unitPrice }))),
    ]);

    lock.releaseLock();
    notify_(id, o, items, total, file.getUrl());
    return json({ ok: true, orderId: id, total: total });
  } catch (err) {
    try { lock.releaseLock(); } catch (_) {}
    return json({ ok: false, error: String(err.message || err) });
  }
}

/* ---------- Admin panel API ----------
 * The admin password is NOT in this file (so the code is safe on GitHub).
 * Set it in Apps Script: Project Settings (⚙) → Script properties → Add → ADMIN_PASSWORD = your password.
 */
function admin_(req) {
  const props = PropertiesService.getScriptProperties();
  const pass = props.getProperty('ADMIN_PASSWORD');
  if (!pass) return { ok: false, error: 'Admin password is not set. Add ADMIN_PASSWORD in Apps Script → Project Settings → Script properties.' };

  // Slow down password guessing: lock admin for 10 min after 10 wrong tries.
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('admin_fails') || 0);
  if (fails >= 10) return { ok: false, error: 'Too many wrong passwords. Try again in 10 minutes.' };
  if (String(req.password || '') !== pass) {
    cache.put('admin_fails', String(fails + 1), 600);
    Utilities.sleep(800);
    return { ok: false, error: 'Wrong password', auth: false };
  }

  const sh = book_().getSheetByName(SETTINGS.ORDERS_SHEET);
  if (req.op === 'list') return { ok: true, orders: readOrders_(sh), statuses: STATUSES, shop: shop_() };

  if (req.op === 'shop') {
    const p = PropertiesService.getScriptProperties();
    if (req.open !== undefined) p.setProperty('SHOP_OPEN', req.open ? 'yes' : 'no');
    if (req.closeDate !== undefined) {
      if (req.closeDate && !/^\d{4}-\d{2}-\d{2}$/.test(req.closeDate)) return { ok: false, error: 'Close date must be YYYY-MM-DD' };
      p.setProperty('CLOSE_DATE', req.closeDate || '');
    }
    return { ok: true, shop: shop_() };
  }

  if (req.op === 'update') {
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const ids = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().flat().map(String) : [];
      const i = ids.indexOf(String(req.orderId));
      if (i < 0) return { ok: false, error: 'Order not found: ' + req.orderId };
      const row = i + 2;
      if (req.status !== undefined) {
        if (STATUSES.indexOf(req.status) < 0) return { ok: false, error: 'Unknown status' };
        sh.getRange(row, HEADERS.indexOf('Status') + 1).setValue(req.status);
      }
      if (req.adminNotes !== undefined) sh.getRange(row, HEADERS.indexOf('Admin notes') + 1).setValue(String(req.adminNotes).slice(0, 1000));
      return { ok: true };
    } finally { lock.releaseLock(); }
  }
  return { ok: false, error: 'Unknown admin action' };
}

function readOrders_(sh) {
  if (sh.getLastRow() < 2) return [];
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = (name) => head.indexOf(name);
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
        name: r[col('Name')],
        phone: String(r[col('WhatsApp')]),
        email: r[col('Email')],
        fulfilment: r[col('Fulfilment')],
        address: r[col('Address')],
        itemsText: r[col('Items')],
        items: items,
        qty: r[col('Qty')],
        total: r[col('Total (RM)')],
        receipt: r[col('Receipt')],
        notes: r[col('Notes')],
        adminNotes: r[col('Admin notes')],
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

/* ---------- Helpers ---------- */
function book_() {
  return SETTINGS.SHEET_ID ? SpreadsheetApp.openById(SETTINGS.SHEET_ID) : SpreadsheetApp.getActive();
}

function validate_(o) {
  if (!o || !o.orderId) throw new Error('Missing order ID');
  if (!o.customer || !o.customer.name || !o.customer.phone) throw new Error('Missing customer details');
  if (!Array.isArray(o.items) || !o.items.length) throw new Error('Your cart is empty');
  o.items.forEach((i) => { i.qty = Math.max(1, Math.min(50, parseInt(i.qty, 10) || 0)); });
  if (o.fulfilment === 'delivery' && (!o.address || !o.address.line1 || !o.address.state)) throw new Error('Missing delivery address');
  if (!o.receipt || !o.receipt.data) throw new Error('Payment receipt is required');
  if (!o.agreedTerms) throw new Error('Please agree to the pre-order terms first');
  if (!shop_().open) throw new Error('Sorry, the pre-order is closed. Orders are no longer accepted.');
}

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
    if (Number(row[2]) < need[k]) throw new Error('Sorry, ' + k.split('|')[1] + ' has only ' + row[2] + ' left. Please update your cart.');
  });
  Object.keys(need).forEach((k) => {
    const row = rows.find((r) => r[0] + '|' + r[1] === k);
    if (row && row[2] !== '') row[2] = Number(row[2]) - need[k];
  });
  rng.setValues(rows);
}

function notify_(id, o, items, total, receiptUrl) {
  const text = '🛒 New order ' + id + '\n' + o.customer.name + ' · ' + o.customer.phone + '\n' + items +
    '\nTotal: RM ' + total + ' (' + (o.fulfilment === 'delivery' ? 'Postage' : 'Pickup') + ')\nReceipt: ' + receiptUrl;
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
    payload: JSON.stringify({ chat_id: SETTINGS.TELEGRAM_CHAT_ID, text: text, disable_web_page_preview: true }),
  });
  return res.getResponseCode() + ' ' + res.getContentText();
}

/** Run this once from the editor (▶) to check Telegram alerts work. */
function testTelegram() {
  console.log(telegram_('✅ Pentacore order alerts are connected. New orders will appear here.'));
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
