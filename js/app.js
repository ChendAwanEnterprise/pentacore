/* Pentacore order form — app logic (no build step, no dependencies) */
(() => {
  'use strict';

  const C = window.CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => `${C.currency} ${Number.isInteger(n) ? n : n.toFixed(2)}`;
  const productById = (id) => C.products.find((p) => p.id === id);
  const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;

  const STATES = ['Johor', 'Kedah', 'Kelantan', 'Melaka', 'Negeri Sembilan', 'Pahang', 'Perak', 'Perlis', 'Pulau Pinang',
    'Sabah', 'Sarawak', 'Selangor', 'Terengganu', 'W.P. Kuala Lumpur', 'W.P. Labuan', 'W.P. Putrajaya'];
  const EAST = ['Sabah', 'Sarawak', 'W.P. Labuan'];
  const STORE_KEY = 'pentacore-order-v1';

  /* ---------------- State ---------------- */
  const blank = () => ({
    step: 0,
    cart: [],
    details: { name: '', phone: '', email: '', addr1: '', addr2: '', postcode: '', city: '', state: '', notes: '' },
    fulfilment: 'pickup',
    agreedTerms: null, // ISO time the customer ticked the T&C box
    orderId: null,
    lastOrder: null,
  });
  let state = Object.assign(blank(), load());
  if (state.step >= 4) state.step = 0;
  let receipt = null; // { file, dataUrl? } — never persisted
  const ui = {}; // per-product UI: { colour, view, size, qty }
  C.products.forEach((p) => (ui[p.id] = { colour: 0, view: 0, size: null, qty: 1 }));

  function load() { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; } }
  function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* private mode */ } }

  /* ---------------- Pricing & stock ---------------- */
  const unitPrice = (p, size) => p.price + ((C.sizeSurcharge || {})[size] || 0);
  const subtotal = () => state.cart.reduce((s, l) => s + unitPrice(productById(l.productId), l.size) * l.qty, 0);
  const itemCount = () => state.cart.reduce((s, l) => s + l.qty, 0);
  function shippingFee() {
    if (state.fulfilment !== 'delivery') return C.fulfilment.pickup.fee || 0;
    const f = C.fulfilment.delivery.fee;
    if (typeof f === 'number') return f;
    if (!state.details.state) return f.west;
    return EAST.includes(state.details.state) ? f.east : f.west;
  }
  const total = () => subtotal() + (state.cart.length ? shippingFee() : 0);
  const inCart = (pid, colour, size) => state.cart.filter((l) => l.productId === pid && l.colour === colour && l.size === size).reduce((s, l) => s + l.qty, 0);
  function remaining(p, size, colour) {
    const v = (p.stock || {})[size];
    if (v === null || v === undefined) return Infinity;
    return Math.max(0, v - inCart(p.id, colour, size));
  }

  /* ---------------- Pre-order & terms ---------------- */
  const P = C.preorder || {};
  let serverShop = null; // { open, manualOpen, closeDate } from the admin panel, via the back end
  const closeAt = () => (P.closeDate ? new Date(`${P.closeDate}T23:59:59+08:00`) : null); // Malaysia time
  const preorderClosed = () => {
    if (serverShop) return !serverShop.open;
    const d = closeAt(); return !!d && Date.now() > d.getTime();
  };
  const closeText = () => (P.closeDate
    ? closeAt().toLocaleDateString('en-MY', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' })
    : 'the announced closing date');
  const fillTokens = (s) => s.replace('{close}', closeText()).replace('{production}', P.productionTime || 'a few weeks')
    .replace('{pickupWindow}', P.pickupWindow || 14);

  function renderPreorder() {
    const box = $('#preorderBox');
    const closed = preorderClosed();
    box.classList.toggle('is-closed', closed);
    box.innerHTML = closed
      ? `<strong>PRE-ORDER CLOSED</strong><span>${serverShop && serverShop.manualOpen === false ? 'Orders are closed.' : `Orders closed on ${esc(closeText())}.`} Thank you for your support! Questions? WhatsApp us at +${esc(C.brand.whatsapp)}.</span>`
      : `<strong>PRE-ORDER</strong>
         <span>${P.closeDate ? `Order before <b>${esc(closeText())}</b>. ` : ''}Production starts after the pre-order closes — ready approx. ${esc(P.productionTime || 'a few weeks')} after closing.</span>
         <button type="button" class="link" data-terms>Read terms &amp; conditions</button>`;
    $('#donePreorder').textContent = `Reminder: this is a pre-order. Production starts after orders close${P.closeDate ? ` on ${closeText()}` : ''}; ready approx. ${P.productionTime || 'a few weeks'} after closing.`;
  }

  function renderTerms() {
    $('#termsBody').innerHTML = (C.terms || []).map((t, i) =>
      `<h4>${i + 1}. ${esc(t.title)}</h4><p>${esc(fillTokens(t.body))}</p>`).join('');
  }

  /* ---------------- Order ID ---------------- */
  function makeOrderId() {
    const A = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O/1/I/L confusion
    const r = crypto.getRandomValues(new Uint32Array(5));
    return 'PC-' + [...r].map((n) => A[n % A.length]).join('');
  }

  /* ---------------- Products ---------------- */
  function renderProducts() {
    $('#productList').innerHTML = C.products.map((p) => `
      <article class="card" data-pid="${p.id}">
        <div class="viewer"></div>
        <div class="card__body"></div>
      </article>`).join('');
    C.products.forEach((p) => { renderViewer(p); renderCardBody(p); });
  }

  function renderViewer(p) {
    const u = ui[p.id];
    const col = p.colours[u.colour];
    const layers = col.views.map((v) => ({ kind: 'image', label: v.label, ...v }));
    if (col.spin) layers.push({ kind: 'spin', label: '360°', ...col.spin });
    if (col.model) layers.push({ kind: 'model', label: '3D', src: col.model, poster: col.views[0].src });
    if (col.video) layers.push({ kind: 'video', label: 'Video', src: col.video, poster: col.views[0].src });
    u.layers = layers;
    u.view = Math.min(u.view, layers.length - 1);

    const el = $(`.card[data-pid="${p.id}"] .viewer`);
    el.innerHTML = `
      <div class="viewer__track" style="transform:translateX(-${u.view * 100}%)">
        ${layers.map((l, i) => `<div class="viewer__slide" data-kind="${l.kind}" data-i="${i}">
          ${l.kind === 'image' ? `<img src="${esc(l.src)}" alt="${esc(p.name)} — ${esc(l.label)}" loading="${i ? 'lazy' : 'eager'}" draggable="false">${canHover ? '<div class="viewer__lens"></div>' : ''}` : ''}
          ${l.kind !== 'image' ? `<img src="${esc(l.poster || col.views[0].src)}" alt="" draggable="false">` : ''}
        </div>`).join('')}
      </div>
      <button type="button" class="viewer__zoom" aria-label="Zoom in">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M10 3a7 7 0 015.6 11.2l5.1 5.1-1.4 1.4-5.1-5.1A7 7 0 1110 3zm0 2a5 5 0 100 10 5 5 0 000-10zm-1 2h2v2h2v2h-2v2H9v-2H7V9h2V7z"/></svg>
      </button>
      ${layers.length > 1 ? `<div class="viewer__tabs" role="tablist">${layers.map((l, i) =>
        `<button type="button" role="tab" class="viewer__tab${i === u.view ? ' is-active' : ''}" data-view="${i}" aria-selected="${i === u.view}">${esc(l.label)}</button>`).join('')}</div>` : ''}`;
    activateLayer(p, u.view);
  }

  function setView(p, i) {
    const u = ui[p.id];
    u.view = (i + u.layers.length) % u.layers.length;
    const el = $(`.card[data-pid="${p.id}"] .viewer`);
    $('.viewer__track', el).style.transform = `translateX(-${u.view * 100}%)`;
    $$('.viewer__tab', el).forEach((t, k) => { t.classList.toggle('is-active', k === u.view); t.setAttribute('aria-selected', k === u.view); });
    activateLayer(p, u.view);
  }

  // Heavy layers (3D model, video, 360 spin) are only loaded once the user opens them.
  function activateLayer(p, i) {
    const u = ui[p.id];
    const l = u.layers[i];
    const slide = $(`.card[data-pid="${p.id}"] .viewer__slide[data-i="${i}"]`);
    if (!slide || slide.dataset.ready) return;
    if (l.kind === 'model') {
      loadModelViewer();
      slide.innerHTML = `<model-viewer src="${esc(l.src)}" poster="${esc(l.poster)}" alt="${esc(p.name)} 3D model" camera-controls auto-rotate ar touch-action="pan-y" shadow-intensity="1"></model-viewer>`;
    } else if (l.kind === 'video') {
      slide.innerHTML = `<video src="${esc(l.src)}" poster="${esc(l.poster)}" muted loop playsinline autoplay></video>`;
    } else if (l.kind === 'spin') {
      initSpin(slide, l);
    } else return;
    slide.dataset.ready = '1';
  }

  let mvLoaded = false;
  function loadModelViewer() {
    if (mvLoaded) return;
    mvLoaded = true;
    const s = document.createElement('script');
    s.type = 'module';
    s.src = 'https://ajax.googleapis.com/ajax/libs/model-viewer/3.5.0/model-viewer.min.js';
    document.head.appendChild(s);
  }

  function initSpin(slide, l) {
    const frames = [...Array(l.frames)].map((_, i) => l.pattern.replace('##', String(i + 1).padStart(2, '0')));
    frames.forEach((src) => { new Image().src = src; });
    const img = $('img', slide);
    img.src = frames[0];
    let f = 0, startX = null, startF = 0;
    slide.style.cursor = 'ew-resize';
    slide.style.touchAction = 'pan-y';
    slide.addEventListener('pointerdown', (e) => { startX = e.clientX; startF = f; slide.setPointerCapture(e.pointerId); });
    slide.addEventListener('pointermove', (e) => {
      if (startX === null) return;
      f = ((startF - Math.round((e.clientX - startX) / 8)) % l.frames + l.frames) % l.frames;
      img.src = frames[f];
    });
    slide.addEventListener('pointerup', () => { startX = null; });
  }

  function renderCardBody(p) {
    const u = ui[p.id];
    const col = p.colours[u.colour];
    if (u.size && remaining(p, u.size, u.colour) === 0) u.size = null;
    const max = u.size ? remaining(p, u.size, u.colour) : Infinity;
    if (u.qty > max) u.qty = Math.max(1, max);
    const unit = u.size ? unitPrice(p, u.size) : p.price;
    const body = $(`.card[data-pid="${p.id}"] .card__body`);
    body.innerHTML = `
      <div class="card__head">
        <div><h3 class="card__name">${esc(p.name)}</h3><p class="card__sub">${esc(p.subtitle || '')}</p></div>
        <div class="card__price">${fmt(unit)}</div>
      </div>
      ${p.colours.length > 1 ? `<div>
        <div class="row-label"><span>Colour: ${esc(col.name)}</span></div>
        <div class="swatches">${p.colours.map((c, i) => `<button type="button" class="swatch${i === u.colour ? ' is-active' : ''}" style="background:${esc(c.hex)}" data-colour="${i}" aria-label="${esc(c.name)}"></button>`).join('')}</div>
      </div>` : ''}
      <div>
        <div class="row-label"><span>Size${u.size ? `: ${u.size}` : ''}</span><button type="button" class="link" data-sizechart>Size chart &amp; finder</button></div>
        <div class="sizes">${p.sizes.map((s) => {
          const left = remaining(p, s, u.colour);
          const sur = (C.sizeSurcharge || {})[s];
          const raw = (p.stock || {})[s];
          const tag = raw === 0 ? '' : (left <= 5 && left > 0) ? `<span class="size__tag size__tag--low">${left} left</span>` : sur ? `<span class="size__tag">+${sur}</span>` : '';
          return `<button type="button" class="size${u.size === s ? ' is-active' : ''}" data-size="${s}" ${raw === 0 || left === 0 ? 'disabled aria-label="' + s + ' sold out"' : ''}>${s}${tag}</button>`;
        }).join('')}</div>
      </div>
      <div class="card__actions">
        <div class="qty" aria-label="Quantity">
          <button type="button" data-qty="-1" aria-label="Decrease" ${u.qty <= 1 ? 'disabled' : ''}>−</button>
          <output>${u.qty}</output>
          <button type="button" data-qty="1" aria-label="Increase" ${u.qty >= Math.min(max, 20) ? 'disabled' : ''}>+</button>
        </div>
        <button type="button" class="btn btn--primary" data-add ${u.size && !preorderClosed() ? '' : 'disabled'}>${preorderClosed() ? 'Pre-order closed' : u.size ? `Add · ${fmt(unit * u.qty)}` : 'Select a size'}</button>
      </div>`;
  }

  function addToCart(p) {
    const u = ui[p.id];
    if (!u.size || preorderClosed()) return;
    const left = remaining(p, u.size, u.colour);
    const qty = Math.min(u.qty, left);
    if (qty <= 0) return toast('Sorry, that size is sold out', true);
    const key = `${p.id}|${u.colour}|${u.size}`;
    const line = state.cart.find((l) => l.key === key);
    if (line) line.qty += qty; else state.cart.push({ key, productId: p.id, colour: u.colour, size: u.size, qty });
    u.qty = 1;
    save();
    renderCardBody(p);
    renderCart(true);
    toast(`Added ${qty} × ${p.name.split('—').pop().trim()} (${u.size})`);
  }

  function renderCart(bump) {
    const wrap = $('#cart');
    wrap.hidden = !state.cart.length;
    $('#cartList').innerHTML = state.cart.map((l) => {
      const p = productById(l.productId);
      const col = p.colours[l.colour];
      return `<li class="cart__item" data-key="${esc(l.key)}">
        <img src="${esc(col.views[0].src)}" alt="">
        <div><strong>${esc(p.name)}</strong><small>${esc(col.name)} · ${l.size} · ${fmt(unitPrice(p, l.size))}</small></div>
        <div class="cart__right">
          <strong>${fmt(unitPrice(p, l.size) * l.qty)}</strong>
          <div class="cart__mini">
            <button type="button" data-line="-1" aria-label="Remove one">${l.qty === 1 ? '×' : '−'}</button>
            <span>${l.qty}</span>
            <button type="button" data-line="1" aria-label="Add one" ${remaining(p, l.size, l.colour) <= 0 ? 'disabled' : ''}>+</button>
          </div>
        </div>
      </li>`;
    }).join('');
    updateBar(bump);
  }

  /* ---------------- Details ---------------- */
  function renderDetails() {
    const f = C.fulfilment;
    const d = f.delivery.fee;
    const deliveryFee = typeof d === 'number' ? fmt(d) : `from ${fmt(Math.min(d.west, d.east))}`;
    $('#fulfilmentChoices').innerHTML = ['pickup', 'delivery'].filter((k) => f[k]).map((k) => `
      <label class="choice">
        <input type="radio" name="fulfilment" value="${k}" ${state.fulfilment === k ? 'checked' : ''}>
        <span class="choice__box">
          <strong>${esc(f[k].label)}</strong>
          <small>${esc(f[k].detail)}</small>
          <span class="choice__fee">${k === 'pickup' ? (f.pickup.fee ? fmt(f.pickup.fee) : 'Free') : deliveryFee}</span>
        </span>
      </label>`).join('');
    $('#f-state').innerHTML = '<option value="">Select state</option>' + STATES.map((s) => `<option>${s}</option>`).join('');
    const form = $('#detailsForm');
    Object.entries(state.details).forEach(([k, v]) => { if (form.elements[k]) form.elements[k].value = v; });
    $('#f-terms').checked = !!state.agreedTerms;
    $('#addressFields').hidden = state.fulfilment !== 'delivery';
  }

  function normalisePhone(raw) {
    let d = String(raw).replace(/\D/g, '');
    if (d.startsWith('60')) d = d.slice(2);
    if (d.startsWith('0')) d = d.slice(1);
    return d;
  }

  function validateDetails() {
    const form = $('#detailsForm');
    const d = state.details;
    const errs = {};
    if (d.name.trim().length < 2) errs.name = 'Please enter your full name';
    const ph = normalisePhone(d.phone);
    if (!/^1\d{8,9}$/.test(ph)) errs.phone = 'Enter a Malaysian mobile number, e.g. 12 345 6789';
    if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) errs.email = 'That email doesn’t look right';
    if (state.fulfilment === 'delivery') {
      if (!d.addr1.trim()) errs.addr1 = 'Address is required for postage';
      if (!/^\d{5}$/.test(d.postcode)) errs.postcode = '5-digit postcode';
      if (!d.city.trim()) errs.city = 'City is required';
      if (!d.state) errs.state = 'Choose a state';
    }
    if (!state.agreedTerms) errs.terms = 'Please tick this box to continue — it confirms you understand this is a pre-order.';
    $$('.field', form).forEach((f) => { f.classList.remove('has-err'); const e = $('.field__err', f); if (e) e.textContent = ''; });
    Object.entries(errs).forEach(([k, msg]) => {
      const field = form.elements[k].closest('.field');
      field.classList.add('has-err');
      $('.field__err', field).textContent = msg;
    });
    const first = Object.keys(errs)[0];
    if (first) { form.elements[first].focus(); form.elements[first].scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    return !first;
  }

  /* ---------------- Payment ---------------- */
  function renderPayment() {
    if (!state.orderId) { state.orderId = makeOrderId(); save(); }
    $('#payTotal').textContent = fmt(total());
    const lines = state.cart.map((l) => {
      const p = productById(l.productId);
      return `<li><span>${l.qty} × ${esc(p.name.replace(/^Pentacore Jersey — /, ''))} (${l.size})</span><span>${fmt(unitPrice(p, l.size) * l.qty)}</span></li>`;
    });
    const ship = shippingFee();
    lines.push(`<li><span>${state.fulfilment === 'delivery' ? `Postage (${esc(state.details.state)})` : 'Self pickup'}</span><span>${ship ? fmt(ship) : 'Free'}</span></li>`);
    lines.push(`<li class="total"><span>Total</span><span>${fmt(total())}</span></li>`);
    $('#paySummary').innerHTML = lines.join('');
    $('#qrImg').src = C.payment.qrImage;
    $('#qrCaption').textContent = `${C.payment.bank} · ${C.payment.accountName}`;
    $('#qrCaption').hidden = !!C.payment.qrShowsName;
    syncTokens();
  }

  function syncTokens() {
    $$('.js-orderid').forEach((e) => (e.textContent = state.orderId || state.lastOrder?.orderId || ''));
    $$('.js-total').forEach((e) => (e.textContent = fmt(total())));
    $('#orderId').textContent = state.orderId || '';
  }

  async function saveQr() {
    const src = C.payment.qrImage;
    try {
      const blob = await (await fetch(src)).blob();
      const ext = (blob.type.split('/')[1] || 'png').replace('svg+xml', 'svg');
      const file = new File([blob], `Pentacore-DuitNow-QR.${ext}`, { type: blob.type });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ files: [file], title: 'Pentacore payment QR' });
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('QR saved');
    } catch (e) {
      if (e.name !== 'AbortError') window.open(src, '_blank');
    }
  }

  /* ---------------- Receipt ---------------- */
  const maxBytes = C.receipt.maxMB * 1024 * 1024;

  async function handleFile(file) {
    $('#receiptErr').textContent = '';
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isImg = file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name);
    if (!isPdf && !isImg) return receiptError('Please upload an image (JPG/PNG) or PDF.');
    let out = file;
    if (isImg && /image\/(jpeg|png|webp)/.test(file.type) && file.size > 1.2 * 1024 * 1024) {
      try { out = await compressImage(file); } catch { out = file; }
    }
    if (out.size > maxBytes) return receiptError(`File is too large (${(out.size / 1048576).toFixed(1)} MB). Max ${C.receipt.maxMB} MB.`);
    receipt = { file: out, isPdf };
    showPreview();
    updateSubmit();
  }

  function receiptError(msg) {
    receipt = null;
    $('#receiptInput').value = '';
    $('#receiptErr').textContent = msg;
    showPreview();
    updateSubmit();
  }

  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const MAX = 2000;
        const k = Math.min(1, MAX / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        c.toBlob((b) => {
          URL.revokeObjectURL(img.src);
          if (!b) return reject(new Error('compress'));
          resolve(new File([b], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.85);
      };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }

  let previewUrl = null;
  function showPreview() {
    const has = !!receipt;
    $('#dropEmpty').hidden = has;
    $('#dropPreview').hidden = !has;
    $('#drop').classList.toggle('has-file', has);
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
    if (!has) return;
    const canShow = !receipt.isPdf && /image\/(jpeg|png|webp|gif)/.test(receipt.file.type);
    $('#previewImg').hidden = !canShow;
    $('#previewPdf').hidden = canShow;
    if (canShow) { previewUrl = URL.createObjectURL(receipt.file); $('#previewImg').src = previewUrl; }
    $('#previewName').textContent = `${receipt.file.name} · ${(receipt.file.size / 1024).toFixed(0)} KB`;
  }

  function updateSubmit() {
    if (state.step !== 3) return;
    $('#nextBtn').disabled = !(receipt && $('#confirmPaid').checked);
  }

  /* ---------------- Submit ---------------- */
  const toBase64 = (file) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(file);
  });

  async function submitOrder() {
    if (!receipt) return;
    const btn = $('#nextBtn');
    btn.disabled = true; btn.classList.add('is-loading'); btn.textContent = 'Submitting';
    try {
      const d = state.details;
      const payload = {
        orderId: state.orderId,
        createdAt: new Date().toISOString(),
        customer: { name: d.name.trim(), phone: '+60' + normalisePhone(d.phone), email: d.email.trim() },
        fulfilment: state.fulfilment,
        address: state.fulfilment === 'delivery' ? { line1: d.addr1, line2: d.addr2, postcode: d.postcode, city: d.city, state: d.state } : null,
        items: state.cart.map((l) => {
          const p = productById(l.productId);
          return { productId: p.id, name: p.name, colour: p.colours[l.colour].name, size: l.size, qty: l.qty, unitPrice: unitPrice(p, l.size) };
        }),
        subtotal: subtotal(),
        shipping: shippingFee(),
        total: total(),
        agreedTerms: state.agreedTerms,
        receipt: { name: receipt.file.name, type: receipt.file.type || 'application/octet-stream', data: await toBase64(receipt.file) },
      };

      let result;
      if (!C.endpoint) {
        await new Promise((r) => setTimeout(r, 1200));
        result = { ok: true, orderId: payload.orderId, demo: true };
      } else {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 90000);
        // text/plain keeps this a "simple" CORS request (Apps Script can't answer preflights)
        const res = await fetch(C.endpoint, { method: 'POST', body: JSON.stringify(payload), signal: ctrl.signal, redirect: 'follow' });
        clearTimeout(timer);
        result = await res.json();
      }
      if (!result.ok) throw new Error(result.error || 'Something went wrong');

      state.lastOrder = { orderId: result.orderId || payload.orderId, name: payload.customer.name, total: payload.total, items: payload.items,
        fulfilment: payload.fulfilment, shipping: payload.shipping, state: payload.address ? payload.address.state : '' };
      state.cart = [];
      state.orderId = null;
      state.agreedTerms = null; // each order must agree again
      receipt = null;
      save();
      goTo(4);
    } catch (e) {
      const msg = e.name === 'AbortError' ? 'The upload timed out. Check your connection and try again.' : e.message;
      toast(msg, true);
    } finally {
      btn.classList.remove('is-loading');
      updateBar();
    }
  }

  function renderSuccess() {
    const o = state.lastOrder;
    if (!o) return;
    $('#doneName').textContent = o.name.split(' ')[0];
    $$('.js-orderid').forEach((e) => (e.textContent = o.orderId));
    $('#doneItems').innerHTML = o.items.map((i) => `<li><span>${i.qty}× ${esc(i.name.replace(/^Pentacore Jersey — /, ''))} <em>${esc(i.colour || '')} · ${esc(i.size)}</em></span><span>${fmt(i.qty * i.unitPrice)}</span></li>`).join('');
    const post = o.fulfilment === 'delivery';
    $('#doneFulfil').textContent = post ? `Postage${o.state ? ` (${o.state})` : ''}` : 'Self pickup';
    $('#doneShip').textContent = o.shipping ? fmt(o.shipping) : 'Free';
    $('#doneTotal').textContent = fmt(o.total);
    $('#doneProduction').textContent = `Starts after the pre-order closes${P.closeDate ? ` on ${closeText()}` : ''}; ready approx. ${P.productionTime || 'a few weeks'} after closing.`;
    $('#doneLastTitle').textContent = post ? 'Postage' : 'Pickup';
    $('#doneLast').textContent = post ? 'We’ll post it to the address you gave us.' : (C.fulfilment.pickup.detail || 'We’ll let you know when it’s ready to collect.');
  }

  /* ---------------- Navigation ---------------- */
  const NEXT_LABEL = ['Continue', 'Continue to payment', 'I’ve paid', 'Submit order'];

  function goTo(n, { pop = false } = {}) {
    if (n > 0 && n < 4 && !state.cart.length) n = 0;
    const back = n < state.step;
    state.step = n;
    save();
    $$('.step').forEach((s) => {
      const on = Number(s.dataset.step) === n;
      s.hidden = !on;
      if (on) { s.classList.toggle('is-back', back); s.style.animation = 'none'; void s.offsetWidth; s.style.animation = ''; }
    });
    $$('.stepper li').forEach((li) => {
      const i = Number(li.dataset.step);
      li.classList.toggle('is-active', i === n);
      li.classList.toggle('is-done', i < n);
    });
    $('.stepper').classList.toggle('is-hidden', n === 4);
    if (n === 1) renderDetails();
    if (n === 2) renderPayment();
    if (n === 3) { syncTokens(); showPreview(); }
    if (n === 4) renderSuccess();
    updateBar();
    window.scrollTo(0, 0);
    if (!pop) history[n === 0 ? 'replaceState' : 'pushState']({ step: n }, '');
    const h = $(`.step[data-step="${n}"] .step__title`);
    if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }

  function updateBar(bump) {
    const n = state.step;
    const bar = $('#bar');
    bar.classList.toggle('is-hidden', n === 4);
    $('#backBtn').hidden = n === 0;
    const next = $('#nextBtn');
    next.textContent = NEXT_LABEL[n] || '';
    const count = itemCount();
    $('#barLabel').textContent = n === 0
      ? (count ? `${count} item${count > 1 ? 's' : ''}` : 'Your cart is empty')
      : n >= 1 && state.cart.length ? (state.fulfilment === 'delivery' ? 'Total incl. postage' : 'Total') : 'Total';
    const t = $('#barTotal');
    t.textContent = fmt(n === 0 ? subtotal() : total());
    if (bump) { t.classList.remove('bump'); void t.offsetWidth; t.classList.add('bump'); }
    next.disabled = n === 0 ? !state.cart.length || preorderClosed() : false;
    if (n === 3) updateSubmit();
  }

  function onNext() {
    const n = state.step;
    if (n === 0 && state.cart.length) return goTo(1);
    if (n === 1 && validateDetails()) return goTo(2);
    if (n === 2) return goTo(3);
    if (n === 3) return submitOrder();
  }

  /* ---------------- Size chart modal ---------------- */
  let sizeFor = null;
  function openSizeChart(p, tab = 'chart') {
    sizeFor = p;
    const chart = C.sizeCharts[p.sizeChart];
    $('#sizeModalTitle').textContent = chart ? chart.title : 'Size chart';
    const inch = chart && chart.unit === 'in';
    const cell = (c, i) => (i === 0 || !inch ? esc(c) : `${esc(c)}"<small>${Math.round(c * 2.54)} cm</small>`);
    $('#sizeTable').innerHTML = chart ? `<thead><tr>${chart.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${chart.rows.map((r) => `<tr data-size="${r[0]}" class="${ui[p.id].size === r[0] ? 'is-hl' : ''}">${r.map((c, i) => `<td>${cell(c, i)}</td>`).join('')}</tr>`).join('')}</tbody>` : '';
    $('#sizeUnit').textContent = inch ? 'Measurements in inches (cm in grey).' : 'All measurements in cm.';
    $('#sizeNote').textContent = C.sizeChartNote || '';
    const img = $('#sizeImg');
    img.hidden = !chart?.image;
    if (chart?.image) img.src = chart.image;
    $('#finderOut').innerHTML = '';
    setTab(tab);
    $('#sizeModal').showModal();
  }
  function setTab(name) {
    $$('#sizeModal .tab').forEach((t) => { t.classList.toggle('is-active', t.dataset.tab === name); t.setAttribute('aria-selected', t.dataset.tab === name); });
    $$('#sizeModal .tabpanel').forEach((p) => (p.hidden = p.dataset.panel !== name));
  }
  // Rough estimate from height + weight; tuned for regular-fit sports jerseys.
  function recommendSize(h, w, loose) {
    const order = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];
    const score = w + (h - 165) * 0.35;
    const cuts = [48, 56, 64, 72, 80, 89, 99, 110];
    let i = cuts.findIndex((c) => score < c);
    if (i === -1) i = order.length - 1;
    return order[Math.min(order.length - 1, i + (loose ? 1 : 0))];
  }

  /* ---------------- Zoom lightbox (pinch / wheel / drag) ---------------- */
  const zoom = { s: 1, x: 0, y: 0, pts: new Map(), last: null, lastTap: 0 };
  function openZoom(src, alt) {
    const img = $('#zoomImg');
    img.src = src; img.alt = alt || '';
    zoom.s = 1; zoom.x = 0; zoom.y = 0; applyZoom();
    $('#zoomModal').showModal();
  }
  function applyZoom() { $('#zoomImg').style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`; }
  function zoomAt(px, py, ns) {
    ns = Math.min(6, Math.max(1, ns));
    const img = $('#zoomImg');
    // transform-origin is top-left of the image's layout box
    const ir = img.getBoundingClientRect();
    const ox = ir.left - zoom.x, oy = ir.top - zoom.y;
    const qx = (px - ox - zoom.x) / zoom.s, qy = (py - oy - zoom.y) / zoom.s;
    zoom.x = px - ox - ns * qx; zoom.y = py - oy - ns * qy; zoom.s = ns;
    if (ns === 1) { zoom.x = 0; zoom.y = 0; }
    applyZoom();
  }
  function bindZoom() {
    const stage = $('#zoomStage');
    stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, zoom.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });
    stage.addEventListener('pointerdown', (e) => {
      stage.setPointerCapture(e.pointerId);
      zoom.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      zoom.last = null;
      const now = Date.now();
      if (zoom.pts.size === 1 && now - zoom.lastTap < 300) zoomAt(e.clientX, e.clientY, zoom.s > 1 ? 1 : 2.5);
      zoom.lastTap = now;
    });
    stage.addEventListener('pointermove', (e) => {
      if (!zoom.pts.has(e.pointerId)) return;
      zoom.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const p = [...zoom.pts.values()];
      if (p.length === 1) {
        const cur = { x: p[0].x, y: p[0].y, d: 0 };
        if (zoom.last && zoom.s > 1) { zoom.x += cur.x - zoom.last.x; zoom.y += cur.y - zoom.last.y; applyZoom(); }
        zoom.last = cur;
      } else {
        const cur = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2, d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) };
        if (zoom.last && zoom.last.d) {
          zoom.x += cur.x - zoom.last.x; zoom.y += cur.y - zoom.last.y;
          zoomAt(cur.x, cur.y, zoom.s * (cur.d / zoom.last.d));
        }
        zoom.last = cur;
      }
    });
    const end = (e) => { zoom.pts.delete(e.pointerId); zoom.last = null; };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
  }

  /* ---------------- Toast ---------------- */
  let toastTimer;
  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('is-err', !!err);
    t.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('is-on'), err ? 4200 : 2200);
  }

  /* ---------------- Live stock from the back end ---------------- */
  async function fetchStock() {
    if (!C.endpoint) return;
    try {
      const res = await fetch(`${C.endpoint}?action=stock`);
      const data = await res.json();
      if (!data.ok || !data.stock) return;
      C.products.forEach((p) => { if (data.stock[p.id]) p.stock = Object.assign({}, p.stock, data.stock[p.id]); });
      if (data.shop) {
        serverShop = data.shop;
        if (data.shop.closeDate) P.closeDate = data.shop.closeDate;
        renderPreorder();
        renderTerms();
      }
      C.products.forEach(renderCardBody);
      renderCart();
    } catch { /* keep config stock */ }
  }

  /* ---------------- Events ---------------- */
  function bind() {
    // Product cards (delegated)
    $('#productList').addEventListener('click', (e) => {
      const card = e.target.closest('.card');
      if (!card) return;
      const p = productById(card.dataset.pid);
      const u = ui[p.id];
      const t = e.target.closest('button, .viewer__slide');
      if (!t) return;
      if (t.dataset.view !== undefined) return setView(p, Number(t.dataset.view));
      if (t.dataset.size) { u.size = t.dataset.size; return renderCardBody(p); }
      if (t.dataset.qty) { u.qty = Math.max(1, u.qty + Number(t.dataset.qty)); return renderCardBody(p); }
      if (t.dataset.colour !== undefined) { u.colour = Number(t.dataset.colour); renderViewer(p); return renderCardBody(p); }
      if (t.hasAttribute('data-add')) return addToCart(p);
      if (t.hasAttribute('data-sizechart')) return openSizeChart(p);
      const layer = u.layers[u.view];
      if ((t.classList.contains('viewer__zoom') || (t.classList.contains('viewer__slide') && t.dataset.kind === 'image')) && layer.kind === 'image') {
        if (card.dataset.swiped) return;
        openZoom(layer.zoom || layer.src, `${p.name} — ${layer.label}`);
      }
    });

    // Swipe between viewer layers on touch
    let sx = null, sy = null;
    $('#productList').addEventListener('touchstart', (e) => {
      const slide = e.target.closest('.viewer__slide[data-kind="image"]');
      sx = slide ? e.touches[0].clientX : null; sy = slide ? e.touches[0].clientY : null;
    }, { passive: true });
    $('#productList').addEventListener('touchend', (e) => {
      if (sx === null) return;
      const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      const card = e.target.closest('.card');
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) && card) {
        setView(productById(card.dataset.pid), ui[card.dataset.pid].view + (dx < 0 ? 1 : -1));
        card.dataset.swiped = '1';
        setTimeout(() => delete card.dataset.swiped, 350);
      }
      sx = null;
    });

    // Hover magnifier (desktop)
    if (canHover) {
      $('#productList').addEventListener('mousemove', (e) => {
        const slide = e.target.closest('.viewer__slide[data-kind="image"]');
        if (!slide) return;
        const card = slide.closest('.card');
        const layer = ui[card.dataset.pid].layers[Number(slide.dataset.i)];
        const lens = $('.viewer__lens', slide);
        if (!lens) return;
        const r = slide.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top, Z = 2.6;
        if (!lens.dataset.bg) { lens.style.backgroundImage = `url("${layer.zoom || layer.src}")`; lens.dataset.bg = 1; }
        lens.classList.add('is-on');
        lens.style.left = `${x - 80}px`; lens.style.top = `${y - 80}px`;
        lens.style.backgroundSize = `${r.width * Z}px ${r.height * Z}px`;
        lens.style.backgroundPosition = `${-(x * Z - 80)}px ${-(y * Z - 80)}px`;
      });
    }

    // Cart line +/-
    $('#cartList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-line]');
      if (!b) return;
      const key = b.closest('.cart__item').dataset.key;
      const line = state.cart.find((l) => l.key === key);
      line.qty += Number(b.dataset.line);
      if (line.qty <= 0) state.cart = state.cart.filter((l) => l !== line);
      save();
      renderCart(true);
      C.products.forEach(renderCardBody);
    });

    // Details form
    const form = $('#detailsForm');
    form.addEventListener('input', (e) => {
      const el = e.target;
      if (el.name === 'fulfilment') return;
      if (el.name in state.details) state.details[el.name] = el.value;
      if (el.name === 'postcode') el.value = state.details.postcode = el.value.replace(/\D/g, '').slice(0, 5);
      const field = el.closest('.field');
      if (field?.classList.contains('has-err')) { field.classList.remove('has-err'); $('.field__err', field).textContent = ''; }
      save();
      if (el.name === 'state') updateBar(true);
    });
    form.addEventListener('change', (e) => {
      if (e.target.name === 'terms') {
        state.agreedTerms = e.target.checked ? new Date().toISOString() : null;
        const field = e.target.closest('.field');
        field.classList.remove('has-err'); $('.field__err', field).textContent = '';
        return save();
      }
      if (e.target.name !== 'fulfilment') return;
      state.fulfilment = e.target.value;
      $('#addressFields').hidden = state.fulfilment !== 'delivery';
      save();
      updateBar(true);
    });
    form.addEventListener('submit', (e) => { e.preventDefault(); onNext(); });

    // Payment
    $('#copyId').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(state.orderId); toast('Order ID copied'); }
      catch { toast(state.orderId); }
    });
    $('#saveQr').addEventListener('click', saveQr);

    // Receipt
    const drop = $('#drop');
    $('#receiptInput').addEventListener('change', (e) => handleFile(e.target.files[0]));
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
    drop.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));
    $('#removeReceipt').addEventListener('click', (e) => { e.preventDefault(); $('#receiptInput').value = ''; $('#receiptInput').click(); });
    $('#confirmPaid').addEventListener('change', updateSubmit);

    // Nav
    $('#nextBtn').addEventListener('click', onNext);
    $('#backBtn').addEventListener('click', () => history.back());
    window.addEventListener('popstate', (e) => {
      const n = e.state?.step ?? 0;
      if (state.step === 4) return goTo(0, { pop: true });
      goTo(Math.min(n, state.step), { pop: true });
    });
    $('#copyOrderId').addEventListener('click', async (e) => {
      const id = state.lastOrder && state.lastOrder.orderId; if (!id) return;
      try { await navigator.clipboard.writeText(id); e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy'), 1500); }
      catch { toast('Copy failed. Please note it down.', true); }
    });
    $('#newOrder').addEventListener('click', () => { state.lastOrder = null; $('#confirmPaid').checked = false; goTo(0); renderProducts(); renderCart(); });

    // Modals
    $$('dialog').forEach((d) => {
      d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    });
    $$('#sizeModal .tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
    $('#sizeImg').addEventListener('click', (e) => openZoom(e.target.src, 'Pentacore jersey size chart'));
    $('#poster').addEventListener('click', (e) => openZoom(e.target.dataset.zoom || e.target.currentSrc || e.target.src, e.target.alt));

    // Terms & conditions
    document.addEventListener('click', (e) => {
      if (!e.target.closest('[data-terms]')) return;
      e.preventDefault();
      $('#termsModal').showModal();
    });
    $('#agreeTerms').addEventListener('click', () => {
      const box = $('#f-terms');
      if (!box.checked) { box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true })); }
      $('#termsModal').close();
    });
    $('#finderForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const h = Number($('#fh').value), w = Number($('#fw').value);
      const loose = $('#finderForm').elements.fit.value === '1';
      const s = recommendSize(h, w, loose);
      const p = sizeFor;
      const sold = p && remaining(p, s, ui[p.id].colour) === 0;
      $('#finderOut').innerHTML = `We suggest <strong>${s}</strong>${sold ? '<span class="muted small">That size is sold out — check the chart for the nearest fit.</span>' : `<button type="button" class="btn btn--ghost btn--sm" id="useSize">Select ${s}</button>`}<br><span class="muted small">This is an estimate — check the chart to be sure.</span>`;
      $('#useSize')?.addEventListener('click', () => { ui[p.id].size = s; renderCardBody(p); $('#sizeModal').close(); toast(`Size ${s} selected`); });
    });
    bindZoom();
  }

  /* ---------------- Init ---------------- */
  function init() {
    $('#eventName').textContent = C.brand.event;
    $('#maxMb').textContent = C.receipt.maxMB;
    $('#demoBanner').hidden = !!C.endpoint;
    renderPreorder();
    renderTerms();
    renderProducts();
    renderCart();
    bind();
    history.replaceState({ step: 0 }, '');
    const start = state.step;
    state.step = 0;
    goTo(0, { pop: true });
    if (start > 0) { for (let i = 1; i <= start; i++) goTo(i); }
    fetchStock();
  }
  init();
})();
