/*
  web-main.js (Dec 2026): the website's modules (Sales, Stock, Buying, Accounts, HR and the rest)
  inside the Neo OS window, instead of a separate browser. The pages stay on the website: none are in this app.

  A locked view: sandboxed, no Node, its own partition. It may only
  show https://erp.neotokyo.in; any other https link opens in the person's browser, and nothing else opens.
  Nobody signs in twice: Neo OS shows its session to the server, gets a 12-hour pass, and trades the pass
  for the website's own cookie, which stays in this partition. Signing out of Neo OS clears it.

  Required by main.js BEFORE main.js guards ipcMain.
*/
'use strict';
const { WebContentsView, ipcMain, session, shell } = require('electron');
const path = require('path');
const plainOn = ipcMain.on.bind(ipcMain);
const SERVER = 'https://erp.neotokyo.in', PARTITION = 'neo-os-web'; // no "persist:": kept in memory only, gone when Neo OS closes
const THEMES = ['system', 'light', 'dark', 'sand', 'midnight'], ACCENTS = ['pink', 'red', 'purple', 'blue', 'cyan', 'green', 'gold'];
const TARGETS = ['home', 'sales', 'staff', 'service', 'rma', 'care', 'bench'];
const LOADS = ['board', 'waterfront', 'launchpad', 'backwater', 'hills', 'silk', 'paper', 'studio']; // neo-loading.js
const pageFor = (id) => (id === 'home' ? '/home' : id === 'loading' ? '/home#loading' : id === 'sales' ? '/' : /^[a-z]{2,12}$/.test(id) ? '/erp/index.html#' + id : '/home');

function register({ getWindow, app, log }) {
  const L = log || console;
  const server = () => (!app.isPackaged && process.env.NEO_OS_SERVER) || SERVER;
  const origin = () => new URL(server()).origin;
  let view = null, token = '', pass = '', until = 0, person = 0, hooked = false, saving = Promise.resolve();
  const ses = () => session.fromPartition(PARTITION);
  const on = (ch, fn) => plainOn(ch, (event, ...a) => { try { if (fromView(event)) fn(...a); } catch (e) { L.warn('Web: ' + ch + ': ' + e.message); } });
  function fromView(event) {
    try { return !!view && event.sender === view.webContents && !!event.senderFrame && !event.senderFrame.parent && new URL(event.senderFrame.url).origin === origin(); } catch (e) { return false; }
  }
  const post = (u, bearer, body) => ses().fetch(server() + u, { method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000) });

  // Pass first, then the cookie. Also hands the person's saved theme and colour to the Neo OS page.
  async function connect() {
    if (pass && Date.now() < until) return '';
    const p = person; if (!token) return 'Sign in to Neo OS first.';
    try {
      const r = await post('/api/app-session', token), j = await r.json().catch(() => ({})); if (p !== person) return 'Signed out.';
      if (!r.ok) return String(j.error || 'The server did not accept this sign-in.').slice(0, 200);
      const w = await post('/api/me/web', String(j.pass || '')); if (p !== person) { await ses().clearStorageData(); return 'Signed out.'; }
      if (!w.ok) return 'The website did not accept this sign-in. Try again in a minute.';
      pass = j.pass; until = Date.now() + 11 * 3600e3; tellLook(j.prefs, j.site); tellModules(j.modules); return '';
    } catch (e) { L.warn('Web: server: ' + e.message); return 'Neo OS could not reach erp.neotokyo.in. Check the internet, then try again.'; }
  }
  // Only a look the person has saved (at > 0) changes this PC's; known values only.
  // The loading screen: the super admins' choice for everyone (site), or the person's own Home look.
  function tellLook(l, site) {
    const w = getWindow(); if (!l || !w || w.isDestroyed()) return;
    const o = {}, load = [l.loading, site && site.loading, l.home].find((x) => LOADS.includes(x)); if (load) o.loading = load;
    if (l.at === undefined || l.at) { if (THEMES.includes(l.theme)) o.theme = l.theme; if (ACCENTS.includes(l.accent)) o.accent = l.accent; }
    if (Object.keys(o).length) w.webContents.send('web:look', o);
  }
  // Names only, for the module switcher; what a person may open is decided by the website's server.
  function tellModules(l) { const w = getWindow(); if (!w || w.isDestroyed()) return; w.webContents.send('web:modules', (Array.isArray(l) ? l : []).filter((m) => m && /^[a-z]{2,12}$/.test(m.id)).slice(0, 40).map((m) => ({ id: m.id, name: String(m.name || '').slice(0, 40), what: String(m.what || '').slice(0, 120) }))); }
  function layout() { const w = getWindow(); if (!view || !w || w.isDestroyed()) return; const [width, height] = w.getContentSize(); view.setBounds({ x: 0, y: 0, width, height }); }
  const isOpen = () => { const w = getWindow(); return !!(view && w && !w.isDestroyed() && w.contentView.children.includes(view)); };
  function close(focusPage) { if (!isOpen()) return; const w = getWindow(); w.contentView.removeChildView(view); if (focusPage) w.webContents.focus(); }
  const outside = (u) => { try { if (new URL(u).protocol === 'https:') shell.openExternal(u); } catch (e) { /* not an address */ } };
  function create(w) {
    const s = ses(); s.setPermissionRequestHandler((_wc, what, ok) => ok(what === 'fullscreen')); s.setPermissionCheckHandler((_wc, what) => what === 'fullscreen');
    view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'web-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false, partition: PARTITION } });
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
    const guard = (e, url) => { let u; try { u = new URL(url); } catch (x) { e.preventDefault(); return; }
      if (u.origin !== origin()) { e.preventDefault(); outside(url); return; }
      if (u.pathname === '/signin') { e.preventDefault(); pass = ''; open({ page: 'home' }); } };
    wc.on('will-navigate', guard); wc.on('will-redirect', guard);
    wc.on('render-process-gone', (_e, d) => { L.warn('Web view stopped: ' + (d && d.reason)); close(true); });
    if (!hooked) { hooked = true; ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach((ev) => w.on(ev, layout)); w.webContents.on('did-start-navigation', (d) => { if (d && d.isMainFrame && !d.isSameDocument) close(); }); }
  }
  let opening = 0;
  async function open(o) {
    const w = getWindow(); if (!w || w.isDestroyed()) return; const mine = ++opening, p = person;
    if (o && typeof o.token === 'string' && o.token) token = o.token;
    await saving; const problem = await connect(); // a theme just picked here is saved before the page asks for it
    if (mine !== opening || p !== person) return;
    if (problem) { w.webContents.send('web:problem', problem); return; }
    if (!view) create(w);
    try { await view.webContents.loadURL(server() + pageFor(String((o && o.page) || 'home'))); } catch (e) { if (e.code !== 'ERR_ABORTED') { w.webContents.send('web:problem', 'The page did not load. Check the internet, then try again.'); return; } }
    if (mine !== opening || p !== person) return;
    // The page starts under the same colour the app is showing, then opens out of it (nav.js land).
    if (!isOpen()) { const id = String((o && o.page) || 'home'); await Promise.race([view.webContents.executeJavaScript('window.NeoNav&&NeoNav.land&&NeoNav.land(' + JSON.stringify(/^[a-z]{2,12}$/.test(id) ? id : 'home') + ')').catch(() => {}), new Promise((r) => setTimeout(r, 300))]); if (mine !== opening || p !== person) return; }
    if (!isOpen()) w.contentView.addChildView(view); layout(); view.webContents.focus(); w.webContents.send('web:opened');
  }
  // Back to Neo OS shows what was open underneath. Sales is one of the website's own pages. Another screen: Neo OS goes there.
  function leave(target) {
    if (target === 'sales') { open({ page: 'sales' }).catch((x) => L.warn('Web: open: ' + x.message)); return; }
    const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send('web:closed', { target });
    setTimeout(() => close(true), 60);
  }

  // From the Neo OS page (these go through main.js's guard: only the app page may use them).
  ipcMain.on('web:open', (_e, o) => { open(o).catch((x) => L.warn('Web: open: ' + x.message)); });
  ipcMain.on('web:hello', (_e, o) => { if (o && typeof o.token === 'string') token = o.token; connect().catch(() => {}); });
  ipcMain.on('web:save-look', (_e, l) => { if (!pass || !l) return; const o = {}; if (THEMES.includes(l.theme)) o.theme = l.theme; if (ACCENTS.includes(l.accent)) o.accent = l.accent; saving = saving.then(() => post('/api/me/prefs', pass, o)).then(async (r) => { await r.text(); if (!r.ok) L.warn('Web: look not saved: ' + r.status); }).catch((e) => L.warn('Web: look not saved: ' + e.message)); });
  ipcMain.on('web:signed-out', () => { person++; token = ''; pass = ''; until = 0; close(); if (view) { view.webContents.close(); view = null; } ses().clearStorageData().catch(() => {}); });
  // From the website's pages.
  on('neoweb:open', (id) => { if (TARGETS.includes(id)) leave(id); });
  on('neoweb:look', (l) => tellLook(l));
  on('neoweb:window', (a) => { const w = getWindow(); if (!w || w.isDestroyed()) return; if (a === 'minimize') w.minimize(); else if (a === 'maximize') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); } else if (a === 'close') w.close(); });
  return { open, isOpen, close, view: () => view };
}
module.exports = { register, pageFor, LOADS };
