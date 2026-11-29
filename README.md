# Pentacore Jersey Order Form

Mobile-first, step-by-step pre-order form: **Jersey → Details → Pay (DuitNow QR) → Upload receipt → Done**,
plus an **admin panel** to verify payments. No build step, no frameworks — plain HTML/CSS/JS.
Orders are saved to a **Google Sheet**, receipts to **Google Drive**, through a Google Apps Script web app.

```
index.html            order form (customers)
admin/index.html      admin panel at /admin (committee) — not linked from the form
css/style.css         styling (brand colours are CSS variables at the top)
css/admin.css         admin panel styling
js/config.js          ← EDIT THIS: products, prices, size chart, fees, QR, WhatsApp, pre-order, terms, endpoint
js/app.js             order form logic
js/admin.js           admin panel logic
assets/img/           web-optimised images
apps-script/Code.gs   back end — runs on Google, NOT on your server
```

## How it fits together
```
Your server / GitHub Pages            Google (always)
index.html  ── order + receipt ──►    Apps Script web app (Code.gs) ──► Google Sheet "Orders" tab
/admin ─ server login ─► /admin/api relay (adds ADMIN_API_KEY) ─►  └─► Drive folder (receipts)
```

## 1. Connect the back end (once, ≈10 min)
`apps-script/Code.gs` already contains the Pentacore Sheet ID, Drive folder ID, prices and postage.
1. Open the Google Sheet → **Extensions → Apps Script** → delete the sample code → paste all of `apps-script/Code.gs` → Save.
2. **Set the admin API key** (kept out of the code so it's safe on GitHub):
   ⚙ **Project Settings → Script properties → Add script property** → `ADMIN_API_KEY` = the key in `/etc/pentacore/admin-api.env` on the server → Save.
3. Choose `setup` in the function dropdown → **▶ Run** → allow permissions
   ("Google hasn't verified this app" → **Advanced → Go to … → Allow** — it's your own script).
   This creates the **Orders** and **Stock** tabs.
4. **Deploy → New deployment → ⚙ Web app** → *Execute as: Me* · *Who has access: Anyone* → Deploy.
5. Copy the **Web app URL** (ends in `/exec`) into `endpoint` in `js/config.js`.
6. **Telegram alerts** (@PentaCore_uitm_bot): open the bot in Telegram and press **Start** once. Then add script property
   `TELEGRAM_BOT_TOKEN` = the token from BotFather, and run `testTelegram` (▶) — you should get a message.
   `TELEGRAM_CHAT_ID` in Code.gs says who receives alerts. Optional: `NOTIFY_EMAIL` for email alerts.

**After editing Code.gs:** Deploy → Manage deployments → ✏ Edit → Version: **New version** → Deploy (the `/exec` URL stays the same).

Keep the Sheet and the receipts folder **Restricted** (Share → General access), shared only with the committee.

## 2. Admin panel
Open `https://pentacore.chendawan.com/admin` and sign in with the server login (browser pop-up). It shows:
- totals (orders, jerseys, payments to verify, confirmed payments)
- **size totals per jersey** for the supplier, with a *Copy for supplier* button (Rejected orders excluded)
- every order: items, total, pickup/postage + address, **View receipt** (opens the Drive file — you must be
  signed in to a Google account that can see the folder), **WhatsApp** with a ready message, status dropdown,
  private admin note
- filter by status and search by name / phone / order ID

Status flow: *Pending verification → Confirmed → Completed*, or *Rejected*. Changes are written to the Sheet.
The page talks to `/admin/api` on the server (systemd `pentacore-admin-api`), which adds `ADMIN_API_KEY` and calls Apps Script; the key never reaches the browser. Changes are logged in the Audit tab.

## 3. Host it
The site is static files, so it works on any web server (cPanel, Nginx/Apache, Netlify, Vercel, GitHub Pages).
- Upload: `index.html`, `admin/`, `css/`, `js/`, `assets/` (Code.gs is not needed on the server).
- Needs **HTTPS** (phones block uploads/Save QR on plain http) and a public address.
- Safe to push to GitHub: there are no passwords or keys in the repo. `.gitignore` skips the large design
  originals in the project root. The Sheet ID, folder ID and `/exec` URL are visible but only work with your
  Google account's permission / through the checks in Code.gs.

## Still to set (marked `TODO` in config.js)
- Production time (`preorder.productionTime`). Open/close orders and the close date are set in the admin panel.
- Postage fees (config.js **and** `SHIPPING` in Code.gs)
- Long-sleeve sleeve length (the size chart covers pit to pit and length only)

> Prices / surcharges / postage live in both `js/config.js` and `Code.gs` — keep them in sync.

## Run locally
Start Laragon and visit `http://localhost/pentacore/Pentacore/` (or any static server).
With `endpoint` empty the form and admin panel run in **demo mode** — nothing is saved, the admin shows sample orders.

## Adding richer product media later
Each colour in `config.js` accepts optional `model` (GLB → 3D tab via `<model-viewer>`, lazy-loaded),
`spin` (`{ pattern: 'assets/spin/ss/##.jpg', frames: 36 }` → drag-to-rotate 360°) and `video` (5–10 s clip).
