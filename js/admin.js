/* Pentacore admin panel — reads/updates orders through the Apps Script web app */
(() => {
  'use strict';
  const C = window.CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rm = (n) => `RM ${Number(n || 0).toLocaleString('en-MY', { maximumFractionDigits: 2 })}`;
  const TOKEN_KEY = 'pentacore-admin-token'; // short-lived session token, never the password
  sessionStorage.removeItem('pentacore-admin-pw'); // clear the old stored password from earlier versions
  const DEMO = !C.endpoint;
  const STATUSES = ['Pending verification', 'Confirmed', 'Completed', 'Rejected'];
  const SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];

  let orders = [];
  let shop = { open: true, manualOpen: true, closeDate: '', pastDate: false };
  let filter = 'all';
  let query = '';

  /* ---------- API ---------- */
  async function api(op, extra = {}) {
    if (DEMO) return demoApi(op, extra);
    const res = await fetch(C.endpoint, {
      method: 'POST',
      body: JSON.stringify({ action: 'admin', op, token: sessionStorage.getItem(TOKEN_KEY) || '', ...extra }),
    });
    const data = await res.json();
    if (data.auth === false) { clearSession(); throw new Error(data.error || 'Please sign in again'); }
    if (!data.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  /* ---------- Views ---------- */
  function showDash(on) {
    $('#loginView').hidden = on;
    $('#dashView').hidden = !on;
    $('#logout').hidden = !on;
  }

  async function load() {
    $('#refresh').classList.add('is-loading');
    try {
      const data = await api('list');
      orders = data.orders || [];
      if (data.shop) shop = data.shop;
      render();
      $('#updated').textContent = `Updated ${new Date().toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' })}`;
    } catch (e) {
      toast(e.message, true);
    } finally {
      $('#refresh').classList.remove('is-loading');
    }
  }

  function render() { renderShop(); renderStats(); renderSizes(); renderChips(); renderList(); }

  function fmtDate(d) {
    return new Date(`${d}T00:00:00+08:00`).toLocaleDateString('en-MY', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' });
  }

  function renderShop() {
    const panel = $('#shopPanel');
    panel.classList.toggle('is-closed', !shop.open);
    $('#shopTitle').textContent = shop.open ? 'Orders are OPEN' : 'Orders are CLOSED';
    $('#shopSub').textContent = !shop.manualOpen
      ? 'Closed by admin. Customers see "Pre-order closed" and can’t order.'
      : shop.pastDate
        ? `Closed automatically — the close date (${fmtDate(shop.closeDate)}) has passed. Clear or change the date to reopen.`
        : shop.closeDate
          ? `Customers can order until ${fmtDate(shop.closeDate)}, 11:59 pm.`
          : 'No close date set — open until you close it.';
    $('#shopToggle').textContent = shop.manualOpen ? 'Close orders now' : 'Open orders';
    $('#closeDate').value = shop.closeDate || '';
  }

  async function updateShop(change, okMsg) {
    try {
      const data = await api('shop', change);
      shop = data.shop;
      renderShop();
      toast(okMsg);
    } catch (e) { toast(e.message, true); }
  }

  function renderStats() {
    const live = orders.filter((o) => o.status !== 'Rejected');
    const pieces = live.reduce((s, o) => s + Number(o.qty || 0), 0);
    const pending = orders.filter((o) => o.status === 'Pending verification').length;
    const paid = orders.filter((o) => o.status === 'Confirmed' || o.status === 'Completed').reduce((s, o) => s + Number(o.total || 0), 0);
    $('#stats').innerHTML = `
      <div class="a-stat"><span>Orders</span><strong>${live.length}</strong></div>
      <div class="a-stat"><span>Jerseys</span><strong>${pieces}</strong></div>
      <div class="a-stat a-stat--warn"><span>To verify</span><strong>${pending}</strong></div>
      <div class="a-stat a-stat--ok"><span>Confirmed payments</span><strong>${rm(paid)}</strong></div>`;
  }

  function sizeTotals() {
    const names = {};
    C.products.forEach((p) => (names[p.id] = p.name.replace(/^Pentacore Jersey — /, '')));
    const t = {};
    orders.filter((o) => o.status !== 'Rejected').forEach((o) => (o.items || []).forEach((i) => {
      const key = i.p || i.n;
      if (!names[key]) names[key] = i.n || key;
      t[key] = t[key] || {};
      t[key][i.s] = (t[key][i.s] || 0) + Number(i.q || 0);
    }));
    return { t, names };
  }

  function renderSizes() {
    const { t, names } = sizeTotals();
    const keys = Object.keys(names).filter((k) => t[k] || C.products.some((p) => p.id === k));
    const colTotal = (s) => keys.reduce((n, k) => n + ((t[k] || {})[s] || 0), 0);
    const rowTotal = (k) => SIZES.reduce((n, s) => n + ((t[k] || {})[s] || 0), 0);
    const cell = (n) => `<td class="${n ? '' : 'zero'}">${n}</td>`;
    $('#sizeTable').innerHTML = `
      <thead><tr><th>Jersey</th>${SIZES.map((s) => `<th>${s}</th>`).join('')}<th>Total</th></tr></thead>
      <tbody>
        ${keys.map((k) => `<tr><td>${esc(names[k])}</td>${SIZES.map((s) => cell((t[k] || {})[s] || 0)).join('')}<td>${rowTotal(k)}</td></tr>`).join('')}
        <tr><td>All</td>${SIZES.map((s) => cell(colTotal(s))).join('')}<td>${keys.reduce((n, k) => n + rowTotal(k), 0)}</td></tr>
      </tbody>`;
  }

  function renderChips() {
    const count = (s) => (s === 'all' ? orders.length : orders.filter((o) => o.status === s).length);
    const label = { all: 'All', 'Pending verification': 'To verify' };
    $('#chips').innerHTML = ['all', ...STATUSES].map((s) =>
      `<button type="button" role="tab" class="a-chip${filter === s ? ' is-active' : ''}" data-filter="${esc(s)}">${esc(label[s] || s)}<b>${count(s)}</b></button>`).join('');
  }

  function waLink(o) {
    const num = String(o.phone).replace(/\D/g, '');
    const first = String(o.name).split(' ')[0];
    const msg = {
      'Pending verification': `Hi ${first}, this is Pentacore about your order ${o.id}. `,
      Confirmed: `Hi ${first}! Your Pentacore order ${o.id} is confirmed — payment received. We'll update you when the jerseys are ready. Thank you!`,
      Completed: `Hi ${first}! Your Pentacore order ${o.id} is complete. Thank you for your support!`,
      Rejected: `Hi ${first}, we couldn't verify the payment for Pentacore order ${o.id}. Could you send us your payment receipt again?`,
    }[o.status] || `Hi ${first}, about your Pentacore order ${o.id}: `;
    return `https://wa.me/${num}?text=${encodeURIComponent(msg)}`;
  }

  function renderList() {
    const q = query.trim().toLowerCase();
    const list = orders.filter((o) => (filter === 'all' || o.status === filter) &&
      (!q || [o.id, o.name, o.phone, o.email].some((v) => String(v || '').toLowerCase().includes(q))));
    if (!list.length) { $('#list').innerHTML = `<p class="a-empty">${orders.length ? 'No orders match.' : 'No orders yet.'}</p>`; return; }
    $('#list').innerHTML = list.map((o) => {
      const when = o.submitted ? new Date(o.submitted).toLocaleString('en-MY', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      const items = (o.items && o.items.length)
        ? o.items.map((i) => `<li><span>${i.q} × ${esc(String(i.n).replace(/^Pentacore Jersey — /, ''))} (${esc(i.s)})</span><span>${rm(i.u * i.q)}</span></li>`).join('')
        : `<li><span>${esc(o.itemsText).replace(/\n/g, '<br>')}</span></li>`;
      return `<article class="a-order" data-id="${esc(o.id)}" data-status="${esc(o.status)}">
        <div class="a-order__top"><span class="a-order__id">${esc(o.id)}</span><span class="a-order__time">${esc(when)}</span></div>
        <div class="a-order__who"><strong>${esc(o.name)}</strong> · <a href="${waLink(o)}" target="_blank" rel="noopener">${esc(o.phone)}</a>${o.email ? ` · ${esc(o.email)}` : ''}</div>
        <ul class="a-order__items">${items}</ul>
        <div class="a-order__total"><span>${o.qty} pc · ${esc(o.fulfilment)}</span><span>${rm(o.total)}</span></div>
        ${o.address ? `<div class="a-order__meta"><b>Address:</b> ${esc(o.address)}</div>` : ''}
        ${o.notes ? `<div class="a-order__meta"><b>Customer note:</b> ${esc(o.notes)}</div>` : ''}
        <div class="a-order__actions">
          ${o.receipt ? `<a class="btn btn--sm btn--receipt" href="${esc(o.receipt)}" target="_blank" rel="noopener">View receipt</a>` : '<span class="muted small">No receipt</span>'}
          <a class="btn btn--sm btn--wa2" href="${waLink(o)}" target="_blank" rel="noopener">WhatsApp</a>
          <select data-status aria-label="Status for ${esc(o.id)}">${STATUSES.map((s) => `<option${s === o.status ? ' selected' : ''}>${s}</option>`).join('')}</select>
        </div>
        <textarea data-note placeholder="Admin note (only you see this)" rows="1">${esc(o.adminNotes || '')}</textarea>
      </article>`;
    }).join('');
  }

  /* ---------- Actions ---------- */
  async function setStatus(id, status, select) {
    const o = orders.find((x) => x.id === id);
    const prev = o.status;
    o.status = status;
    select.closest('.a-order').dataset.status = status;
    try {
      await api('update', { orderId: id, status });
      toast(`${id} → ${status}`);
      renderStats(); renderSizes(); renderChips();
    } catch (e) {
      o.status = prev; select.value = prev; select.closest('.a-order').dataset.status = prev;
      toast(e.message, true);
    }
  }

  async function saveNote(id, text) {
    const o = orders.find((x) => x.id === id);
    if ((o.adminNotes || '') === text) return;
    try { await api('update', { orderId: id, adminNotes: text }); o.adminNotes = text; toast('Note saved'); }
    catch (e) { toast(e.message, true); }
  }

  function copySizes() {
    const { t, names } = sizeTotals();
    const lines = ['PENTACORE JERSEY — ORDER TOTALS', ''];
    Object.keys(t).forEach((k) => {
      lines.push(names[k].toUpperCase());
      SIZES.forEach((s) => { if (t[k][s]) lines.push(`  ${s}: ${t[k][s]}`); });
      lines.push(`  Total: ${SIZES.reduce((n, s) => n + (t[k][s] || 0), 0)}`, '');
    });
    navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Copied size totals'), () => toast('Copy failed', true));
  }

  function clearSession() { sessionStorage.removeItem(TOKEN_KEY); orders = []; showDash(false); $('#pw').value = ''; }
  function logout() {
    if (!DEMO && sessionStorage.getItem(TOKEN_KEY)) api('logout').catch(() => {});
    setTimeout(clearSession, 0);
  }

  let toastTimer;
  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg; t.classList.toggle('is-err', !!err); t.classList.add('is-on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('is-on'), err ? 4000 : 2000);
  }

  /* ---------- Demo data (only when no endpoint is set) ---------- */
  let demo = null;
  function demoApi(op, extra) {
    if (!demo) {
      const mk = (id, mins, status, name, phone, items, ful, addr) => ({
        id, submitted: new Date(Date.now() - mins * 60000).toISOString(), status, name, phone, email: '', fulfilment: ful, address: addr || '',
        items, qty: items.reduce((s, i) => s + i.q, 0), total: items.reduce((s, i) => s + i.q * i.u, 0) + (ful === 'Postage' ? 7 : 0),
        receipt: 'https://drive.google.com/', notes: '', adminNotes: '',
      });
      const SS = 'Pentacore Jersey — Short Sleeve', LS = 'Pentacore Jersey — Long Sleeve';
      demo = [
        mk('PC-7KQ2M', 12, 'Pending verification', 'Nur Aina Binti Ali', '+60123456789', [{ p: 'ss-collar', n: SS, s: 'M', q: 1, u: 35 }, { p: 'ls-round', n: LS, s: 'L', q: 1, u: 35 }], 'Self pickup'),
        mk('PC-H3XPA', 95, 'Confirmed', 'Muhammad Hakim', '+60198765432', [{ p: 'ss-collar', n: SS, s: '4XL', q: 2, u: 40 }], 'Postage', 'No 1, Jalan Ujian, 77300 Merlimau, Melaka'),
        mk('PC-9MZ4T', 300, 'Completed', 'Siti Sarah', '+60112223344', [{ p: 'ls-round', n: LS, s: 'S', q: 1, u: 35 }], 'Self pickup'),
        mk('PC-QW8RN', 640, 'Rejected', 'Test Person', '+60135556677', [{ p: 'ss-collar', n: SS, s: 'XL', q: 1, u: 35 }], 'Self pickup'),
      ];
    }
    if (!demo.shop) demo.shop = { manualOpen: true, closeDate: '' };
    const demoShop = () => {
      const past = !!demo.shop.closeDate && Date.now() > new Date(`${demo.shop.closeDate}T23:59:59+08:00`).getTime();
      return { open: demo.shop.manualOpen && !past, manualOpen: demo.shop.manualOpen, closeDate: demo.shop.closeDate, pastDate: past };
    };
    if (op === 'list') return Promise.resolve({ ok: true, orders: JSON.parse(JSON.stringify(demo)), shop: demoShop() });
    if (op === 'shop') {
      if (extra.open !== undefined) demo.shop.manualOpen = extra.open;
      if (extra.closeDate !== undefined) demo.shop.closeDate = extra.closeDate;
      return Promise.resolve({ ok: true, shop: demoShop() });
    }
    const o = demo.find((x) => x.id === extra.orderId);
    if (extra.status) o.status = extra.status;
    if (extra.adminNotes !== undefined) o.adminNotes = extra.adminNotes;
    return Promise.resolve({ ok: true });
  }

  /* ---------- Events ---------- */
  $('#demoBanner').hidden = !DEMO;
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#loginBtn');
    btn.classList.add('is-loading'); btn.disabled = true;
    $('#loginErr').textContent = '';
    try {
      if (!DEMO) {
        const login = await api('login', { password: $('#pw').value });
        if (!login.token) throw new Error('Sign-in failed. Please refresh the page and try again.');
        sessionStorage.setItem(TOKEN_KEY, login.token);
      }
      $('#pw').value = '';
      const data = await api('list');
      orders = data.orders || [];
      if (data.shop) shop = data.shop;
      showDash(true); render();
      $('#updated').textContent = `Updated ${new Date().toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' })}`;
    } catch (err) {
      sessionStorage.removeItem(TOKEN_KEY);
      $('#loginErr').textContent = err.message;
    } finally { btn.classList.remove('is-loading'); btn.disabled = false; }
  });
  $('#logout').addEventListener('click', logout);
  $('#refresh').addEventListener('click', load);
  $('#copySizes').addEventListener('click', copySizes);
  $('#shopToggle').addEventListener('click', () => {
    const closing = shop.manualOpen;
    if (closing && !confirm('Close orders now? Customers will see "Pre-order closed" and won’t be able to order.')) return;
    updateShop({ open: !closing }, closing ? 'Orders closed' : 'Orders opened');
  });
  $('#saveDate').addEventListener('click', () => {
    const d = $('#closeDate').value;
    updateShop({ closeDate: d }, d ? `Auto-close set: ${fmtDate(d)}` : 'Close date removed');
  });
  $('#chips').addEventListener('click', (e) => { const b = e.target.closest('[data-filter]'); if (!b) return; filter = b.dataset.filter; renderChips(); renderList(); });
  $('#search').addEventListener('input', (e) => { query = e.target.value; renderList(); });
  $('#list').addEventListener('change', (e) => {
    if (e.target.matches('[data-status]')) setStatus(e.target.closest('.a-order').dataset.id, e.target.value, e.target);
  });
  $('#list').addEventListener('focusout', (e) => {
    if (e.target.matches('[data-note]')) saveNote(e.target.closest('.a-order').dataset.id, e.target.value.trim());
  });

  // Stay signed in for this browser tab
  if (!DEMO && sessionStorage.getItem(TOKEN_KEY)) { showDash(true); load(); }
})();
