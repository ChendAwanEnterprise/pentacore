/* =============================================================
   PENTACORE ORDER FORM — EDIT THIS FILE
   Everything a non-developer needs to change lives here.
   Values marked TODO are placeholders.
   ============================================================= */

window.CONFIG = {
  brand: {
    name: 'Pentacore',
    tagline: 'Five Pillars · One Core',
    event: 'SULAM FSKM UiTM Jasin 2026/2027',
    whatsapp: '60177877958',
  },

  // Google Apps Script web-app URL (ends in /exec). Leave empty for DEMO MODE:
  // the form works end to end but nothing is saved.
  endpoint: 'https://script.google.com/macros/s/AKfycbyeqi8l-C1dUdfERbwfjJ307-Pm5TO6Se_X97ro7upSl0XqBdUPiPpLSayH2beN5r5u7g/exec',

  payment: {
    qrImage: 'assets/img/qr-duitnow.png',
    accountName: 'Afif Zuhdi Bin Suhardi',
    bank: 'DuitNow QR',
    qrShowsName: false, // the cropped QR has no label, so show 'DuitNow QR · account name' under it
  },

  receipt: {
    maxMB: 5,
    accept: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'],
  },

  currency: 'RM',

  // Extra charge for big sizes (added per piece). Set to {} to disable.
  sizeSurcharge: { '4XL': 5, '5XL': 5 },

  products: [
    {
      id: 'ss-collar',
      name: 'Pentacore Jersey — Short Sleeve',
      subtitle: 'Collar · button placket',
      price: 35,
      sizes: ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'],
      // Remaining stock per size. null = unlimited. 0 = sold out (shown greyed out).
      // If the back end is connected, the "Stock" sheet overrides these.
      stock: { XS: null, S: null, M: null, L: null, XL: null, '2XL': null, '3XL': null, '4XL': null, '5XL': null },
      sizeChart: 'jersey',
      colours: [
        {
          name: 'Core Black',
          hex: '#141416',
          views: [
            { label: 'Front', src: 'assets/img/ss-front-720.webp', zoom: 'assets/img/ss-front-1600.webp' },
            { label: 'Back',  src: 'assets/img/ss-back-720.webp',  zoom: 'assets/img/ss-back-1600.webp' },
          ],
          // Optional layers — add when the assets exist:
          // model: 'assets/3d/ss-collar.glb',          // <model-viewer> 3D tab (aim for 1–3 MB, Draco)
          // spin: { pattern: 'assets/spin/ss/##.jpg', frames: 36 }, // 360° photo spin
          // video: 'assets/video/ss-collar.mp4',       // 5–10 s fabric-in-motion clip
        },
      ],
    },
    {
      id: 'ls-round',
      name: 'Pentacore Jersey — Long Sleeve',
      subtitle: 'Round neck',
      price: 35,
      sizes: ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'],
      stock: { XS: null, S: null, M: null, L: null, XL: null, '2XL': null, '3XL': null, '4XL': null, '5XL': null },
      sizeChart: 'jersey',
      colours: [
        {
          name: 'Core Black',
          hex: '#141416',
          views: [
            { label: 'Front', src: 'assets/img/ls-front-720.webp', zoom: 'assets/img/ls-front-1600.webp' },
            { label: 'Back',  src: 'assets/img/ls-back-720.webp',  zoom: 'assets/img/ls-back-1600.webp' },
          ],
        },
      ],
    },
  ],

  // From "PENTACORE SHIRT SIZE CHART.png". Values in inches; the form also shows cm.
  // Both jerseys use this chart. To give long sleeve its own, copy the entry and add a 'Sleeve' column.
  sizeCharts: {
    jersey: {
      title: 'Pentacore Jersey Size Chart',
      unit: 'in',
      image: 'assets/img/size-chart.webp',
      columns: ['Size', 'Pit to pit', 'Length'],
      rows: [
        ['XS', 18, 26], ['S', 19, 27], ['M', 20, 28], ['L', 21, 29], ['XL', 22, 30],
        ['2XL', 23, 31], ['3XL', 24, 32], ['4XL', 25, 33], ['5XL', 26, 34],
      ],
    },
  },
  sizeChartNote: 'Measured flat: pit to pit = straight across from armpit to armpit. Allow ±0.5 inch.',

  fulfilment: {
    pickup: {
      label: 'Self pickup',
      detail: 'Collect at FSKM, UiTM Jasin. We’ll WhatsApp you when it’s ready.', // TODO
      fee: 0,
    },
    delivery: {
      label: 'Postage',
      detail: 'Tracked parcel to your address.',
      fee: { west: 7, east: 14 }, // Semenanjung / Sabah, Sarawak, Labuan
    },
  },

  // PRE-ORDER — shown as a notice on the first page and used inside the terms below.
  preorder: {
    closeDate: '',                                   // TODO 'YYYY-MM-DD'. After this date (Malaysia time) ordering closes automatically.
    productionTime: '3–4 weeks',                     // TODO — how long production takes after closing
    pickupWindow: 14,                                // days to collect after we notify you
  },

  // TERMS & CONDITIONS — {close}, {production} and {pickupWindow} are filled in from `preorder`.
  terms: [
    { title: 'Pre-order', body: 'This is a pre-order. Jerseys are made to order, and production starts only after the pre-order closes on {close}. Estimated ready time is {production} after the pre-order closes. Dates may shift slightly if the supplier is delayed; we will update you on WhatsApp.' },
    { title: 'Payment', body: 'Full payment is required when ordering. Your order is confirmed only after we match your receipt with our bank statement. Orders with fake, edited, unclear or incomplete-payment receipts will be rejected.' },
    { title: 'Cancellation & refund', body: 'Because every jersey is produced to order, orders cannot be cancelled or refunded once payment is made. If we cancel the production for any reason, you will get a full refund.' },
    { title: 'Size', body: 'Please check the size chart before ordering. Sizes cannot be exchanged after the order is placed. Measurements may differ by about ±0.5–1 inch.' },
    { title: 'Design & colour', body: 'Mockups and images are for illustration. Actual print colours may differ slightly from what you see on screen.' },
    { title: 'Defects', body: 'If your jersey has a production defect (wrong size sent, misprint, torn fabric), tell us on WhatsApp within 7 days of receiving it, with photos. We will repair or replace it.' },
    { title: 'Pickup & postage', body: 'Pickup orders must be collected within {pickupWindow} days after we notify you. For postage, make sure your address is correct; we are not responsible for courier delays or parcels lost because of a wrong address.' },
    { title: 'Your data', body: 'Your name, phone number and address are used only to process and deliver this order.' },
  ],
};
