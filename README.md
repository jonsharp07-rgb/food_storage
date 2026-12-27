# Food Storage Inventory

An easy-to-use inventory for long-term food storage. It runs on Windows, Mac, Android and iOS as an installable Progressive Web App (PWA). It needs **no server of your own**: the app is a set of static files, your data stays on your devices, and sync goes through a file in your own cloud storage.

- Works fully offline after the first visit.
- Plain HTML/CSS/JavaScript with no build step and no dependencies to install.

## Features

- **Dashboard**: expired items, items expiring soon (the threshold is set in Settings), what to use first, and low stock. On supported platforms the app icon shows a badge count.
- **Items**: name, brand, barcode, category, location, shelf, unit, notes and a photo.
  - **Storage type** (mylar bag, vacuum sealed, #10 can, bucket, jar…) and **preservation type** (canned, freeze dried, dehydrated…). You can add or remove values in Settings.
- **Batches and rotation (FIFO)**: each item holds one or more batches, each with a quantity, purchase date and best-by date.
  - Stock is always listed oldest first.
  - **Use** takes from the oldest batch, with Undo.
- **Restock thresholds**: when the total quantity is at or below the minimum, the item appears under Low stock and on the shopping list. The suggested amount fills up to the target quantity.
- **Shopping list**: generated from low stock, plus your own items. Checking off a restock item can add the stock straight back.
- **Barcode scanning** with the camera:
  - Uses the built-in BarcodeDetector where available (Android Chrome, Safari 17+ on some devices, macOS); otherwise uses a bundled ZXing decoder.
  - You can also scan from a photo or type the code.
  - Scanning an unknown code starts a new item. If you're online, the app looks the barcode up on Open Food Facts to fill in the product name.
- **Search, filter and sort** that stays fast with thousands of items. Filter by location, category, storage or preservation type, or status (expired, soon, low, out); sort by name, expiry, oldest purchase, quantity, location or recently updated.
- **Photos** are resized on the device: about 800 px for the full photo and a small thumbnail for lists.
- **Locations, bins and buckets** (see below): see what is in each place, broken down by category, preservation type or storage type, and print QR labels for your containers.

## Locations, bins and buckets

Open **Items → Locations** (or **Locations & bins** on the home screen).

- **Locations** are rooms or areas, such as *Basement pantry* or *Garage*.
- **Containers** (bins, buckets, totes, boxes…) sit in a location. Each one has a short **label code** such as `B-012`, assigned automatically or chosen by you, and an optional kind and notes.
- **Each batch of stock can be in its own container.** Pick the container when you add stock, record a purchase from the shopping list, or edit a batch; it defaults to the container you used last for that item. *+ New container…* in the list creates one on the spot. Items list several containers if their stock is spread out (e.g. *Basement · 2 containers*).
- The **Locations** page shows, for every location and container, how many items it holds and the total quantity per unit (e.g. *24 can · 35 lb*). Choose **Break down by** category, preservation type or storage type. Location totals include their containers.
- Open a location or container to see its **contents** with quantities and the earliest best-by date in that place. **−1** uses stock from that place, oldest first. **Add item here** starts a new item already placed there. Deleting a container keeps the stock, just unassigned.
- In **Items**, the location filter also lists every container, and search matches container names and codes.

### QR labels

**Print labels** (on the Locations page or a single location/container) makes a sheet of labels with a QR code, the big label code, name and location. You can optionally include the current contents. Labels are about 3.5 × 1.5 in, two per row on letter/A4 paper. Tape them on, or use sticker paper.

- Scan a label with the app's **Scan** button to jump straight to that container. This is the most reliable way.
- Your phone's camera app also reads the label: it is a link to the app's page for that container. On Android an installed app usually opens it. **On iPhone, links open in Safari, which keeps its data separate from the home-screen app**, so use the app's own Scan button there.
- If a label is damaged, type its code (e.g. `B-012`) into Scan → *enter manually*.
- **Print labels from your published address** (e.g. `https://you.github.io/food_storage/`), not from `localhost`, so that the links work on every device. The app warns you if you're on a local address.
- Containers sync like everything else, so a label printed on one device works on all synced devices.

## Install on each device

The app must be opened over **HTTPS** (for example from GitHub Pages; see below). Then:

| Platform | How to install |
|---|---|
| iPhone / iPad | Open the site in **Safari** → Share → **Add to Home Screen**. |
| Android | Open in **Chrome** → menu → **Install app** (or accept the install banner). |
| Windows / Mac | Open in **Chrome** or **Edge** → install icon in the address bar (or menu → *Install*). Safari on macOS 14+: File → **Add to Dock**. |

Installing matters. It protects your data from automatic browser clean-up (especially on iOS, which can clear data for websites that haven't been used for a few weeks) and gives you an app icon. Even so, **keep backups or use sync**.

## Deploy to GitHub Pages (free HTTPS hosting)

1. Create a repository on GitHub (it can be private if your plan supports private Pages; public is fine since it holds no data).
2. Push this folder:
   ```
   git remote add origin https://github.com/<you>/food-storage.git
   git push -u origin master
   ```
3. On GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `master`, folder `/ (root)` → Save.
4. After a minute the app is live at `https://<you>.github.io/food-storage/`. Open that address on each device and install it.

Any static host works the same way (Netlify, Cloudflare Pages, etc.). Your data is never sent to the host.

**Releasing updates:** after changing any file, bump `CACHE` in `sw.js` (e.g. `food-storage-v2`) and `APP_VERSION` in `js/app.js`. Open apps will show an "Update available" prompt.

## Syncing between devices

Each device keeps its own full copy of the data in the browser's IndexedDB. Sync merges that copy with a single JSON file kept in your cloud storage:

- Each record (item, location, list entry, photo) carries a modification time, and the **newer change wins per record**. Editing different items on two devices never conflicts.
- Deletions are kept as "tombstones", so a deleted item doesn't come back from an older copy. Tombstones are purged after one year.
- If two devices edit *the same item* between syncs, the most recent edit wins.

Sync runs when the app opens, every minute while it's open, a few seconds after a change, and whenever you tap the sync indicator. Choose one method per device in **Settings → Sync between devices**.

### Option A: Linked file (Chrome/Edge on Windows, Mac, Linux)

1. Install the desktop app for OneDrive, Dropbox, Google Drive or iCloud Drive so it has a folder on your computer.
2. In the app: **Settings → Create new sync file…** and save it in that folder (e.g. `OneDrive\food-storage.json`).
3. On your other computers: **Link existing sync file…** and pick the same file once it has synced there.

Notes:
- The browser may ask again for permission to edit the file after a restart. Tap the sync indicator and allow it.
- If two computers write while the cloud client is offline, the cloud client may create a "conflicted copy". Link the main file again, then use **Import backup…** on the conflicted copy; the merge combines both.
- This option is not available on phones, or in Safari/Firefox on desktop. Those browsers lack the File System Access API.

### Option B: Dropbox (all devices, including iPhone and Android)

One-time setup, about two minutes:

1. Go to <https://www.dropbox.com/developers/apps> → **Create app**.
2. Choose **Scoped access** → **App folder** → name it (e.g. `my-food-storage`).
3. On the **Permissions** tab, enable `files.content.read` and `files.content.write`, then click **Submit**.
4. Copy the **App key** from the Settings tab. No redirect URI or app secret is needed; the app uses OAuth PKCE.

On each device:

1. **Settings → Dropbox** → paste the app key → **Get Dropbox sign-in link**.
2. Tap **Open Dropbox and allow access**, approve, and copy the access code Dropbox shows.
3. Back in the app, paste the code → **Connect**.

The data is kept in `Dropbox/Apps/<your app>/food-storage.json`. The app can only see its own app folder.

To avoid typing the key on every device, put it in `js/config.js` (`dropboxAppKey`) before deploying. The app key is not a secret.

Your app stays in Dropbox "development" status, which allows up to 500 users. That's plenty for a household, and you don't need to apply for production.

### Option C: Backup files (everything, everywhere)

**Settings → Backup & transfer:**

- **Download backup**: saves a `.json` file with all data, including photos.
- **Share backup…** (phones): send the file via AirDrop, email, messages, Google Drive, etc.
- **Import backup…**: **merges** by default (newer changes win, deletions are kept). Tick *Replace all data* to overwrite instead.
- On Android, once the app is installed, you can share a backup `.json` file *to* the app from Files or Drive and it imports it.

You can mix methods. For example, two computers can use a linked OneDrive file while a phone gets occasional backup imports. Because everything merges by record, nothing is lost as long as each device's changes eventually pass through the same file.

### Photos and sync size

Thumbnails (a few KB each) always sync. Full-size photos (about 50–150 KB each) sync only from devices where **Sync full-size photos** is ticked. Hundreds of full photos make the sync file large and slow on mobile data, so leave it off on phones if you like.

## Excel

**Standalone workbook:** `excel/Food-Storage-Inventory.xlsx` is a complete inventory that works in Excel without the web app (Windows, Mac, and Excel for iPhone/Android when stored in OneDrive). It uses only plain formulas (no macros or dynamic arrays). Sheets:

- **Start Here**: instructions. **Dashboard**: totals plus expired / expiring-soon list (change the "soon" days in C3).
- **Items** (fill columns A–L; M–Q calculate): total, Low/OK status, next best-by, buy amount. Room for 1,500 items.
- **Stock**: one row per batch (item, qty, purchased, best by, container code). Room for 3,000 rows; sorted "use order" is calculated.
- **Contents**: type a container code or location name to list what is in it, with a grouped quantity table (by category, preservation type or storage type).
- **Shopping**: automatic from low stock, plus a manual list. **Containers**, **Locations**, **Lists** (dropdown values), **Labels** (print-ready letter sheet, 100 labels, text only).

Regenerate it with `python tools/make_workbook.py` (needs `openpyxl`).

**In the app:** Settings → Excel → *Export to Excel* / *Import from Excel…* use the same Items / Stock / Containers / Locations layout, so you can move data between the app and the workbook either way. Import is merge-only: items match on barcode or name+brand, containers on code; nothing is deleted. If an item has rows on the Stock sheet, its batches are replaced by those rows.

**Quick-entry form (no server, no hosting):** `excel/Food-Storage-Entry.html` is a single local file that shows your current inventory (searchable, sortable, with low-stock and expiry flags, and where each batch is stored, with a Remove button per batch), adds stock, uses stock (oldest first), and adds items and containers, then writes straight into the workbook.

1. Close the workbook in Excel (Windows locks open files).
2. Double-click `Food-Storage-Entry.html` (it opens in Chrome or Edge on a computer).
3. Click *Open workbook…* and pick `Food-Storage-Inventory.xlsx`. It remembers the file; next time click *Reopen*.
4. Use the tabs (Inventory opens first). Each save re-reads the file, applies your change, and writes it back; formulas and formatting are kept. Reopen the workbook in Excel to see the results.

It needs desktop Chrome or Edge (the File System Access API). It does not work in Firefox, Safari or on phones. The file may live in a OneDrive/Dropbox folder.

Limits: the workbook has no barcode scanning, no one-tap "use 1", and no QR on labels (use the app's QR labels for that).

## Limits and design decisions

- **Google Drive direct sync is not included.** A browser-only app can get Google tokens that last about one hour, with no refresh token. The app would have to send you through Google sign-in again almost every time. Full Drive access also requires Google's app verification. Use the Google Drive *desktop* app with Option A, or use Dropbox for phones.
- **No push notifications.** Expiration alerts appear on the dashboard and as an app-icon badge when you open the app. Real push notifications would need a server.
- **Storage limits.** Browsers give each site a share of free disk space, usually plenty for thousands of items with photos. On iOS, keep the app installed and keep a backup or sync.
- **Barcode lookup** happens only when you add a new item with a barcode while online (or tap *Look up*). It sends just the barcode number to Open Food Facts. Nothing else ever leaves your device except the sync file going to *your* cloud.
- Clearing the browser's site data, or uninstalling the app on some platforms, removes local data. That's what sync and backups are for.

## Project layout

```
index.html              App shell
manifest.webmanifest    PWA manifest
sw.js                   Service worker (offline cache, Android share target)
css/app.css             Styles
js/app.js               UI, views and inventory logic
js/db.js                IndexedDB storage
js/merge.js             Sync merge logic (pure, tested)
js/sync.js              Linked file, Dropbox and backup sync
js/scanner.js           Camera / photo barcode scanning
js/config.js            Optional deployment settings (Dropbox app key)
js/excel.js             Excel import/export (uses vendor/xlsx.mini.min.js, SheetJS, Apache-2.0)
excel/                  Standalone Excel workbook (built by tools/make_workbook.py) and Food-Storage-Entry.html quick-entry form
vendor/zxing.min.js     ZXing barcode decoder (Apache-2.0, see vendor/ZXING-LICENSE)
icons/                  App icons (regenerate PNGs with: python tools/make_icons.py)
tests/                  Merge logic tests
```

## Running locally and testing

Serve the folder over HTTP (service workers don't run from `file://`):

```
python -m http.server 8000
```

Then open <http://localhost:8000/>. Camera access works on `localhost` without HTTPS.

Merge tests: open `tests/index.html` in a browser, or run `node tests/merge.test.js` if you have Node.js.
