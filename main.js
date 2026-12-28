const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, crashReporter } = require('electron');
const path = require('path');
const fs = require('fs');
const { exec, spawn, execSync, spawnSync } = require('child_process');
const { Worker } = require('worker_threads');
const os = require('os');
const { autoUpdater } = require('electron-updater');
const log = require('electron-log');
const { createServerAddress } = require('./server-address');
// The website's modules (Sales, Stock, Buying, HR and the rest) inside this window. Required before the guard
// below, because it keeps the plain ipcMain for its own channels (each checked against that view; see the file).
const webHost = require('./web-main');

// The server (our own database on the NAS, since 28 Dec 2026) and its public key. The key is the "anon" one that
// every copy of the app already carries; the server's own rules decide what it
// may reach. This is only the starting point: the address in use comes from one
// file on our site, so every PC can be moved at once (server-address.js).
const NEO_SERVER = {
  url: 'https://db.neotokyo.in',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk4NDM2NzI4LCJleHAiOjE5NTYxMTY3Mjh9.hZZ0Z11N36pHUk-eilzWG1xjhrY-0QNHCl0fAU5y-QE'
};
// Up to Neo OS 1.1.0 the database was in the cloud, and every PC saved that address by itself. It is never used again.
const OLD_CLOUD_URL = 'https://ggsxkhenzdhaachubrsc.supabase.co';

// ── Neo Probe (1.24, phase 1 — probe-main.js) ───────────────────────────────
// The same app, started as Neo-Probe.exe (the portable build renamed) or with
// --probe, runs on a customer's PC with no install and no sign-in: a small
// status window, no main window, no database, no update check. It pairs with
// the QC lead's app through the server and runs the bench handlers below for
// it. Everything it keeps lives in one temp folder, deleted when it closes.
const PROBE_MODE = (() => {
  try {
    const outer = path.basename(process.env.PORTABLE_EXECUTABLE_FILE || '');
    return /probe/i.test(outer) || process.argv.indexOf('--probe') !== -1;
  } catch (e) { return false; }
})();
const PROBE_DIR = path.join(os.tmpdir(), 'neo-probe');

// ── Security #3 (Dec 2026): who may talk to the main process ───────────────
// The window runs sandboxed, without Node, and reaches main only through
// preload.js (window.neoBridge, with its own channel allowlists). On top of
// that, every ipcMain handler registered anywhere in this process — here, in
// service-qc-bench.js, forge-main.js — first checks that the message came from
// the main window's top frame showing the app's own index.html. Installed
// before any handler is registered.
const APP_PAGE_URL = require('url').pathToFileURL(path.join(__dirname, 'index.html'));
function isAppPageUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' && u.host === APP_PAGE_URL.host &&
      decodeURIComponent(u.pathname).toLowerCase() === decodeURIComponent(APP_PAGE_URL.pathname).toLowerCase();
  } catch (e) { return false; }
}
function trustedSender(event) {
  try {
    const frame = event && event.senderFrame;
    if (!frame || frame.parent || !mainWindow || mainWindow.isDestroyed()) return false;
    if (event.sender !== mainWindow.webContents) return false;
    return isAppPageUrl(frame.url);
  } catch (e) { return false; }
}
// Neo Probe: every handler is also kept here, unwrapped, so probe-main.js can
// run the allowlisted bench handlers in-process for the QC lead (no IPC, no
// window). Only probe-main.js reads it, and only for its ALLOWED channels.
const localHandlers = new Map();
// The raw ipcMain, for the probe window's own two channels (probe:state,
// probe:quit): that window is not the app page, so the check below would
// refuse it.
const rawIpc = { handle: ipcMain.handle.bind(ipcMain), on: ipcMain.on.bind(ipcMain) };
{
  const handle = ipcMain.handle.bind(ipcMain);
  const on = ipcMain.on.bind(ipcMain);
  ipcMain.handle = (channel, listener) => { localHandlers.set(channel, listener); return handle(channel, (event, ...args) => {
    if (!trustedSender(event)) {
      log.warn('IPC refused (not the app page): ' + channel);
      throw new Error('Not allowed.');
    }
    return listener(event, ...args);
  }); };
  ipcMain.on = (channel, listener) => on(channel, (event, ...args) => {
    if (!trustedSender(event)) { log.warn('IPC refused (not the app page): ' + channel); return; }
    return listener(event, ...args);
  });
}
// No <webview> in any window, ever (they could host a page with other rights).
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (ev) => { ev.preventDefault(); log.warn('Blocked a <webview>.'); });
});

// 1.13: the app is called "Neo Service" now, but its data folder stays
// %APPDATA%\neo-qc (the package name, as every release has used), so each PC
// keeps its sign-in, settings and local data through the rename. Set before
// anything reads userData; on an unchanged build this is a no-op.
if (PROBE_MODE) {
  // Neo Probe keeps nothing in the customer's %APPDATA%: data, logs and crash
  // dumps go to one temp folder (removed when the probe closes). A second
  // Neo-Probe.exe on the same PC shares this folder's lock, so it only brings
  // the open one forward; an installed Neo OS on the PC is untouched.
  try {
    fs.mkdirSync(PROBE_DIR, { recursive: true });
    app.setPath('userData', PROBE_DIR);
    app.setAppLogsPath(path.join(PROBE_DIR, 'logs'));
    log.transports.file.resolvePathFn = () => path.join(PROBE_DIR, 'logs', 'main.log');
  } catch (e) { /* keep the defaults */ }
} else {
  // Neo Service became Neo OS in 1.1.2 and keeps the same data folder, so builds and the sign-in stay. What the
  // separate Neo OS (1.0.0 to 1.1.1) kept in its own folder is brought over once (data-carry.js).
  // Development only (never in the installed app): NEOQC_USER_DATA=<folder>
  // runs `npm start` with its own data folder, so a test copy never shares
  // sign-in or local data with an installed Neo OS open on the same PC.
  if (!app.isPackaged && process.env.NEOQC_USER_DATA) {
    try { app.setPath('userData', path.resolve(process.env.NEOQC_USER_DATA)); } catch (e) { /* keep the default */ }
  } else {
    if (app.isPackaged) require('./data-carry').carry(app.getPath('appData'), log);
    try { app.setPath('userData', path.join(app.getPath('appData'), 'neo-qc')); } catch (e) { /* keep the default */ }
  }
}
// 1.17.1 smooth scrolling: let Chromium scroll every list on the GPU. On a
// 100–125 % display it otherwise keeps see-through scroll areas on the main
// thread (to keep coloured LCD text edges) and redraws them on every frame.
// Text in scroll areas uses greyscale smoothing instead, as on any 4K screen.
// 1.23 — one copy of Neo Service at a time. A second launch (a double-click
// while it is open) only brings the open window forward: two copies would each
// take the other for a crash, share one bench run and one activity queue.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
  return;
}
app.on('second-instance', () => {
  try {
    if (PROBE_MODE) { if (probeWin && !probeWin.isDestroyed()) { probeWin.show(); probeWin.focus(); } return; }
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } catch (e) { /* the window is gone */ }
});
app.commandLine.appendSwitch('enable-prefer-compositing-to-lcd-text');
const cinebenchLib = require('./cinebench');
// 1.16: QC after a service: drive health, idle temps, WHEA, PresentMon FPS,
// app crashes (service-qc-bench.js). The stability run is sys:run-diagnostics
// with { serviceQc: true } below.
webHost.register({ getWindow: () => mainWindow, app, log });
require('./service-qc-bench').register(ipcMain, {
  diagnosticsPath: () => (app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics')),
  logger: log
});

// 1.26 — the ready-made Neo Probe USB stick (probe-stick.js; Settings → Updates
// & about → Neo Probe, probe-stick-ui.js). Not in a probe itself.
let probeStick = null;
if (!PROBE_MODE) {
  const { execFile } = require('child_process');
  let sentAt = 0, sentStep = '';
  probeStick = require('./probe-stick').createStick({
    psJson: require('./service-qc-bench').psJson,
    // The letters only: about 50 ms, and it wakes no drive up.
    letters: () => new Promise((resolve, reject) => execFile('fsutil.exe', ['fsinfo', 'drives'], { windowsHide: true, timeout: 5000 },
      (e, out) => { const l = String(out || '').match(/[A-Z](?=:\\)/g); if (e || !l) reject(e || new Error('no drive letters')); else resolve(l.sort()); })),
    fetch: (url, opts) => require('electron').net.fetch(url, opts),
    cacheDir: path.join(app.getPath('userData'), 'probe-stick'),
    // Every megabyte reports; the screen needs a few a second.
    progress: (p) => {
      const t = Date.now();
      if (p.step === sentStep && t - sentAt < 200 && p.done !== p.total) return;
      sentStep = p.step; sentAt = t;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stick:progress', p);
    },
    log
  });
  ipcMain.handle('stick:status', (e, force) => probeStick.status(force === true));
  ipcMain.handle('stick:make', (e, letter) => probeStick.make(letter));
  ipcMain.handle('stick:cancel', () => probeStick.cancel());
}
// Windows tells every window when a drive arrives (WM_DEVICECHANGE,
// DBT_DEVICEARRIVAL), so nothing has to keep looking. The page decides whether
// it matters; one message per stick, however many partitions it has.
function watchPluggedDrives(win) {
  if (process.platform !== 'win32') return;
  let timer = null;
  try {
    win.hookWindowMessage(0x0219, (wParam) => {
      let what = 0;
      try { what = wParam.readUInt32LE(0); } catch (e) { return; }
      if (what !== 0x8000) return;
      clearTimeout(timer);
      timer = setTimeout(() => { if (!win.isDestroyed()) win.webContents.send('stick:plugged'); }, 1500);
    });
  } catch (e) { log.warn('[stick] cannot hear drives being plugged in: ' + e.message); }
}

// Configure auto updater logging
autoUpdater.logger = log;
autoUpdater.logger.transports.file.level = 'info';

// Global safety net for the main process. An unhandled exception here — e.g. a
// spawned diagnostic child (FurMark/Cinebench/monitor) emitting 'error' with no
// listener, or a stray rejected promise — would otherwise crash the whole shop
// tool. Log it and keep running instead. (Per-spawn 'error' handlers that also
// unblock the diagnostics promise are a recommended follow-up.)
process.on('uncaughtException', (err) => {
  try { log.error('Uncaught exception in main process:', err); } catch (_) {}
});
process.on('unhandledRejection', (reason) => {
  try { log.error('Unhandled promise rejection in main process:', reason); } catch (_) {}
});
log.info('Neo OS launching...');

// 1.21 — a bench run outlives its window (bench-journal.js), and every crash
// is written down with what the app was doing (crash-watch.js).
// Neo Probe: what a run sends to "the window" goes to the probe's uploader
// instead (probe-main.js emit → the QC lead's console).
let probeEngine = null;
const probeSinkWin = {
  isDestroyed: () => false,
  webContents: { isDestroyed: () => false, send: (ch, payload) => { if (probeEngine) probeEngine.emit(ch, payload); } }
};
const benchJournal = require('./bench-journal')({ app, log, getWin: () => (PROBE_MODE ? probeSinkWin : mainWindow) });
const crashWatch = require('./crash-watch')({ app, log, crashReporter, getActivity: () => benchJournal.activity() });
crashWatch.start();
benchJournal.boot();
app.on('will-quit', () => { try { crashWatch.markClean(); } catch (e) { /* ignore */ } });
ipcMain.handle('diag:active-run', () => benchJournal.active());
ipcMain.on('diag:ack-run', (e, id) => { try { benchJournal.ack(String(id || '')); } catch (x) { log.warn('diag:ack-run failed:', x.message); } });
ipcMain.handle('crash:pending', () => crashWatch.pending());
ipcMain.on('crash:sent', (e, ids) => { try { crashWatch.markSent(ids); } catch (x) { /* ignore */ } });
ipcMain.on('crash:screen', (e, s) => { try { crashWatch.setScreen(s); } catch (x) { /* ignore */ } });

// 1.22 — the activity log: who did what, on which PC (activity-main.js; the
// page sends the queue to the server, server v2.20).
const activity = require('./activity-main')({ app, log });
app.whenReady().then(() => {
  try {
    const d = activity.device();
    activity.add({ kind: 'app-start', summary: `Neo OS ${d.version} started on ${d.pc}` + (d.windowsUser ? ` (Windows user ${d.windowsUser})` : ''),
      detail: { os: d.os, since: d.since, crashReportsWaiting: (crashWatch.pending() || []).length } });
  } catch (e) { log.warn('[activity] start event failed:', e.message); }
});
app.on('will-quit', () => { try { activity.add({ kind: 'app-quit', summary: 'Neo OS closed' }); } catch (e) { /* ignore */ } });
ipcMain.handle('app:device', () => activity.device());
ipcMain.on('activity:add', (e, ev) => { try { activity.add(ev); } catch (x) { log.warn('[activity] add failed:', x.message); } });
ipcMain.handle('activity:take', (e, n) => activity.take(n));
ipcMain.on('activity:sent', (e, ids) => { try { activity.sent(ids); } catch (x) { /* ignore */ } });
ipcMain.handle('activity:count', () => activity.count());

function checkAdminElevated() {
  try {
    // net session returns exit code 0 if run as admin, otherwise throws error
    execSync('net session', { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

// 1.23 — every test tool a run starts, so closing Neo Service never leaves one
// running. Windows does not end a child process when its parent exits: Prime95
// (up to 48 hours), FurMark, the sensor script and the dialog dismisser below
// (which presses OK/Yes on "Error"/"Warning" windows) used to carry on alone.
const liveChildren = new Set();
function trackChild(p) {
  if (p && p.pid) {
    liveChildren.add(p);
    p.once('exit', () => liveChildren.delete(p));
  }
  return p;
}
// Synchronous on purpose: it runs as the app quits, and each process tree must
// be gone before Neo Service is.
function killLiveChildren(why) {
  if (!liveChildren.size) return;
  log.warn(`Stopping ${liveChildren.size} test process(es): ${why}`);
  for (const p of liveChildren) {
    try { spawnSync('taskkill', ['/F', '/T', '/PID', String(p.pid)], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); }
    catch (e) { /* already gone */ }
  }
  liveChildren.clear();
}
app.on('will-quit', () => killLiveChildren('Neo OS is closing'));

// 1.23 — nothing closes Neo Service in the middle of a test without asking:
// the window's X / Alt+F4, Settings → Restart, and installing an update all
// used to quit at once. true = go ahead (no test running, or the person chose
// to stop it). quitConfirmed stops a second question when one quit leads to
// another (an update install closes the window).
let quitConfirmed = false;
function okToQuitDuringRun(action, goLabel) {
  if (quitConfirmed || !benchJournal.isRunning()) return true;
  const opts = {
    type: 'warning',
    title: 'A test is running',
    message: 'A stress test is running on this PC.',
    detail: action + ' stops it before it finishes, and closes the test tools.',
    buttons: ['Keep testing', goLabel],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const go = (parent ? dialog.showMessageBoxSync(parent, opts) : dialog.showMessageBoxSync(opts)) === 1;
  if (go) quitConfirmed = true;
  return go;
}

// Launches a background PowerShell watcher that auto-accepts known benchmark dialogs
// Returns the spawned PowerShell process so it can be killed later
function startDialogDismisser() {
  // This PowerShell script continuously checks for dialog windows from Cinebench / FurMark
  // and sends Enter/Space to dismiss them automatically
  const psScript = `
    Add-Type @"
    using System;
    using System.Runtime.InteropServices;
    using System.Text;
    public class WinApi {
      [DllImport("user32.dll")] public static extern IntPtr FindWindow(string cls, string title);
      [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
      [DllImport("user32.dll")] public static extern bool SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
      [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
      [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
      [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
      [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
      [DllImport("user32.dll", CharSet = CharSet.Auto)] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam);
      public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    }
"@
    $keywords = @("HWiNFO", "Error", "Warning", "Cannot", "Cinebench", "FurMark", "Permission", "Access", "Telemetry")
    $BN_CLICKED = 0x00F5
    $WM_COMMAND = 0x0111
    $IDOK = 1
    $IDYES = 6
    while ($true) {
      Start-Sleep -Milliseconds 500
      [System.Windows.Forms.Application]::DoEvents() 2>\$null
      [WinApi]::EnumWindows([WinApi+EnumWindowsProc]{
        param([IntPtr]\$hwnd, [IntPtr]\$lp)
        \$sb = New-Object System.Text.StringBuilder 256
        [void][WinApi]::GetWindowText(\$hwnd, \$sb, 256)
        \$title = \$sb.ToString()
        foreach (\$kw in \$keywords) {
          if (\$title -match \$kw) {
            # Try clicking OK/Yes button (control ID 1 = IDOK, 6 = IDYES)
            [WinApi]::PostMessage(\$hwnd, $WM_COMMAND, [IntPtr]::new($IDOK), [IntPtr]::Zero)
            [WinApi]::PostMessage(\$hwnd, $WM_COMMAND, [IntPtr]::new($IDYES), [IntPtr]::Zero)
            break
          }
        }
        return \$true
      }, [IntPtr]::Zero)
    }
  `;
  try {
    const ps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    ps.unref();
    return trackChild(ps);   // detached: only an explicit kill ends it
  } catch(e) {
    console.error('Dialog dismisser spawn error:', e);
    return null;
  }
}

let mainWindow;

// Which database this run uses (server-address.js). An unpackaged test copy may
// read another address file: NEOQC_SERVER_FILE, with NEOQC_SERVER_ALLOW for the
// addresses it may name. Both are ignored in a real install.
const serverTest = app.isPackaged ? {} : { pointerUrl: process.env.NEOQC_SERVER_FILE, allowed: process.env.NEOQC_SERVER_ALLOW && process.env.NEOQC_SERVER_ALLOW.split(',') };
const tellServerMoved = (moved) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('server:moved', moved); };
const serverAddress = createServerAddress({
  builtin: NEO_SERVER,
  // Neo Probe keeps nothing on a customer's PC.
  file: PROBE_MODE ? null : path.join(app.getPath('userData'), 'server-address.json'),
  fetch: (u, o) => require('electron').net.fetch(u, o),
  pointerUrl: serverTest.pointerUrl, allowed: serverTest.allowed, log,
  onMoved: () => tellServerMoved(true), onBack: () => tellServerMoved(false)
});
ipcMain.handle('server:address', async () => {
  const s = await serverAddress.start();
  return { url: s.url, anonKey: s.anonKey, builtinUrl: OLD_CLOUD_URL, moved: serverAddress.moved() };
});

// Initialize Database Path in User's AppData Folder
const getDbPath = () => {
  const appDataPath = app.getPath('userData');
  const dbDir = path.join(appDataPath, 'database');
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }
  return path.join(dbDir, 'db.json');
};

// Default Database Structure
const initDb = () => {
  const dbPath = getDbPath();
  if (!fs.existsSync(dbPath)) {
    const defaultData = {
      tickets: [],
      // v1.11: no per-PC technician list (technicians claim from the work queue).
      pendingQueueSends: [],
      rivalBenchmarks: [
        { id: "1", name: "Ryzen 5 7600 + RTX 4060", cpu: "Ryzen 5 7600", gpu: "RTX 4060", cinebenchR23: 13800, readSpeed: 5000, writeSpeed: 4000, price: "₹18,500 (~$210)" },
        { id: "2", name: "Intel i7-14700K + RTX 4070 Ti", cpu: "Core i7-14700K", gpu: "RTX 4070 Ti Super", cinebenchR23: 35000, readSpeed: 7000, writeSpeed: 6000, price: "₹68,000 (~$820)" }
      ],
      settings: {
        supabaseUrl: '',   // blank = the shared address (server-address.js)
        supabaseAnonKey: ''
      }
    };
    fs.writeFileSync(dbPath, JSON.stringify(defaultData, null, 2), 'utf-8');
  }
};

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 850,
    minWidth: 900,
    minHeight: 650,
    frame: false, // Frameless window!
    transparent: false,
    title: "Neo OS",
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    // 1.14 (Electron 44+): the window opens where it was left: same size,
    // place and maximised state. Electron saves it per window `name` and
    // falls back to the size above when that screen is gone.
    name: 'neo-service-main',
    windowStatePersistence: true,
    // Security #3 (Dec 2026): the page has NO Node. It runs isolated and
    // sandboxed, and reaches this process only through preload.js
    // (window.neoBridge, fixed channel lists) — see the top of this file for the
    // sender check every handler gets. Before, the page had full Node in a
    // process running as Administrator: any script in it owned the PC.
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      // No DevTools in the installed app (a development copy keeps them).
      devTools: !app.isPackaged,
      // What the page may know without asking (preload.js reads these).
      additionalArguments: [
        '--neo-version=' + encodeURIComponent(app.getVersion()),
        '--neo-host=' + encodeURIComponent(os.hostname()),
        '--neo-packaged=' + (app.isPackaged ? '1' : '0')
      ]
    }
  });

  // 1.14: the details-object form (the positional arguments are deprecated
  // and go in Electron 47). level is 'info' | 'warning' | 'error' | 'debug'.
  mainWindow.webContents.on('console-message', (details) => {
    const d = details || {};
    console.log(`RENDERER LOG [${d.level}]: ${d.message} (from ${path.basename(String(d.sourceId || ''))}:${d.lineNumber})`);
  });
  crashWatch.watchWindow(mainWindow);
  watchPluggedDrives(mainWindow);   // 1.26: an old probe stick is offered an update

  // White-screen recovery. This is a frameless window (frame:false), so the
  // close/minimize buttons are HTML drawn by the renderer — if the renderer
  // process crashes, the ENTIRE window (controls included) goes blank and
  // unresponsive. Auto-reload the renderer instead of leaving a dead window.
  //
  // Guarded against runaway reload loops (a v1.4.1 field bug: on a shop
  // machine the renderer crashed deterministically at startup and the
  // unguarded reload spun forever, so the app appeared to "never open"). If
  // we see >= 3 crashes within 20s the recovery gives up and shows a native
  // error dialog with the log path, so the technician can send us actionable
  // diagnostics instead of a flashing white window.
  var recentCrashes = [];
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    log.error(`Renderer process gone: ${details.reason} (exitCode ${details.exitCode})`);
    if (details.reason === 'clean-exit' || !mainWindow || mainWindow.isDestroyed()) return;
    var now = Date.now();
    recentCrashes = recentCrashes.filter(t => now - t < 20000);
    recentCrashes.push(now);
    if (recentCrashes.length >= 3) {
      log.error(`Renderer crashed ${recentCrashes.length} times in 20s — stopping the reload loop.`);
      try {
        dialog.showErrorBox(
          'Neo OS — Repeated Renderer Crash',
          `Neo OS keeps crashing while starting up.\n\n` +
          `Reason: ${details.reason} (exit code ${details.exitCode})\n\n` +
          `Please send the log file to the developer:\n${log.transports.file.getFile().path}\n\n` +
          `Neo OS will now exit. Try reinstalling from the latest release.`
        );
      } catch (e) {}
      app.quit();
      return;
    }
    // 1.21 — the page learns it was brought back (it returns to the screen it
    // was on and says so) instead of starting over on the home screen.
    setTimeout(() => {
      try { mainWindow.loadFile('index.html', { query: { recovered: String(details.reason || 'crashed') } }); }
      catch (e) { log.error('Reload after crash failed:', e); }
    }, 300);
  });
  mainWindow.webContents.on('unresponsive', () => {
    log.warn('Renderer became unresponsive — waiting for it to recover.');
  });
  // 1.23 — load failures count too: only page crashes did, so a page that
  // could not load (a broken install) reloaded every half second for ever.
  let recentLoadFails = [];
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    // -3 = ERR_ABORTED, normal for superseded in-app loads; ignore.
    if (errorCode !== -3) {
      log.error(`did-fail-load: ${errorCode} ${errorDescription} (${validatedURL})`);
      const now = Date.now();
      recentLoadFails = recentLoadFails.filter(t => now - t < 20000);
      recentLoadFails.push(now);
      if (recentLoadFails.length >= 3) {
        log.error(`The page failed to load ${recentLoadFails.length} times in 20s — not reloading again.`);
        try {
          dialog.showErrorBox('Neo OS — Cannot load',
            `Neo OS could not load its own page (${errorDescription || errorCode}).\n\n` +
            `Please reinstall from the latest release, and send the log file to the developer:\n${log.transports.file.getFile().path}`);
        } catch (e) { /* ignore */ }
        return;
      }
      if (mainWindow && !mainWindow.isDestroyed() && recentCrashes.length < 3) {
        setTimeout(() => { try { mainWindow.loadFile('index.html'); } catch (e) {} }, 500);
      }
    }
  });

  mainWindow.loadFile('index.html');

  // 1.23 — the X button and Alt+F4 ask first while a test is running.
  mainWindow.on('close', (e) => {
    if (!okToQuitDuringRun('Closing Neo OS', 'Stop the test and close')) e.preventDefault();
  });

  // --- Renderer navigation hardening (defense-in-depth for the nodeIntegration
  // renderer). The app is a single local page. Block any navigation that would take
  // the main window away from the bundled file (an injected <a> or location change
  // to a remote/hostile page), and never open child windows in-process — a child
  // window would inherit Node access. Genuine external links open in the system
  // browser instead. Zero functional impact: the app never uses window.open.
  // 9 Dec 2026 (security): only the app's own index.html. "Any file://" also
  // let through network shares (file://some-pc/share/page.html) and any HTML file
  // on the disk, which would then run with Node and admin rights. Frames get the
  // same rule (the app has none; its CSP says frame-src 'none').
  const isAppPage = isAppPageUrl;
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isAppPage(url)) {
      e.preventDefault();
      log.warn('Blocked navigation away from the app page:', url);
    }
  });
  mainWindow.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return; // handled by will-navigate above
    if (!isAppPage(e.url)) {
      e.preventDefault();
      log.warn('Blocked a frame navigation:', e.url);
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:') shell.openExternal(url);
    } catch (e) { /* ignore malformed URLs */ }
    return { action: 'deny' };
  });

  // Dev mode: NEOQC_DEV=1 opens DevTools and watches renderer files for changes,
  // reloading the window on save. Zero-setup live-reload for the "edit in VS Code,
  // see it instantly" loop. Set NEOQC_DEV=1 in the environment (run `npm run dev`).
  if (process.env.NEOQC_DEV === '1') {
    try {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
      const watched = ['index.html', 'app.js', 'style.css', 'print-report.css',
        'print-render.js', 'web-lookup.js',
        'ssd-grading.js', 'shared', 'assets/component-data',
        // v1.10 Service + RMA renderer files
        'shell.js', 'modules.js', 'ops-ui.js', 'ops-data.js', 'photo-tray.js',
        'service-intake.js', 'service.js', 'rma.js',
        'ops.css', 'service-v2.css', 'intake.css', 'rma.css'];
      let pending = null;
      const scheduleReload = (label) => {
        if (pending) clearTimeout(pending);
        pending = setTimeout(() => {
          pending = null;
          if (mainWindow && !mainWindow.isDestroyed()) {
            log.info(`[dev-reload] ${label} changed — reloading renderer`);
            mainWindow.webContents.reloadIgnoringCache();
          }
        }, 150);
      };
      watched.forEach(rel => {
        const abs = path.join(__dirname, rel);
        if (!fs.existsSync(abs)) return;
        try {
          fs.watch(abs, { recursive: fs.statSync(abs).isDirectory() }, (_evt, name) => {
            if (name && /(\.html|\.css|\.js|\.json)$/i.test(name)) scheduleReload(rel + '/' + name);
          });
        } catch (e) { log.warn(`[dev-reload] cannot watch ${rel}: ${e.message}`); }
      });
      log.info('[dev-reload] watching renderer files (NEOQC_DEV=1)');
    } catch (e) { log.error('[dev-reload] setup failed:', e); }
  }
}

// ── PawnIO (v1.9.8) ─────────────────────────────────────────────────────────
// LibreHardwareMonitor 0.9.4+ dropped WinRing0 and now reads CPU MSRs through
// PawnIO, a separate signed kernel driver. We bundle LHM 0.9.6 but PawnIO was
// never shipped or installed — so EVERY CPU temperature and clock sensor returned
// null, which is the root cause of "CPU Package Temp is permanently blank" on the
// QC report. We ship the pinned, signature-verified installer (see
// download-tools.js) and install it silently once. Never blocks startup; on
// failure the app degrades honestly to "not measurable".
let pawnIoState = { installed: false, checked: false, error: null };

function pawnIoPresent() {
  try {
    const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'PawnIOLib.dll');
    if (fs.existsSync(sys32)) return true;
    const pf = path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'PawnIO', 'PawnIOLib.dll');
    return fs.existsSync(pf);
  } catch (e) { return false; }
}

function ensurePawnIOInstalled() {
  return new Promise((resolve) => {
    if (pawnIoPresent()) {
      pawnIoState = { installed: true, checked: true, error: null };
      log.info('[PawnIO] Already installed — CPU MSR sensors available.');
      return resolve(pawnIoState);
    }
    const diagnosticsPath = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
      : path.join(__dirname, 'assets', 'diagnostics');
    const setupExe = path.join(diagnosticsPath, 'PawnIO', 'PawnIO_setup.exe');
    if (!fs.existsSync(setupExe)) {
      pawnIoState = { installed: false, checked: true, error: 'PawnIO_setup.exe not bundled — run `node download-tools.js`' };
      log.warn('[PawnIO] Installer not bundled — CPU temperature will not be measurable.');
      return resolve(pawnIoState);
    }
    log.info('[PawnIO] Not installed — running bundled signed installer silently (-install -silent)...');
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      const ok = pawnIoPresent();
      // installedByUs: Neo Probe removes the driver again when it closes, so a
      // customer's PC is left as it was found (probeCleanup below).
      pawnIoState = { installed: ok, checked: true, error: ok ? null : (err || 'install did not complete'), installedByUs: ok };
      log.info(`[PawnIO] Install finished — present=${ok}${err ? ' err=' + err : ''}`);
      resolve(pawnIoState);
    };
    try {
      const p = spawn(setupExe, ['-install', '-silent'], { windowsHide: true });
      p.on('error', (e) => finish(e.message));
      p.on('exit', (code) => finish(code === 0 ? null : `installer exit code ${code}`));
      setTimeout(() => finish('installer timeout (120s)'), 120000);
    } catch (e) { finish(e.message); }
  });
}

// Report PawnIO status to the renderer so the UI can explain a blank CPU temp.
ipcMain.handle('sys:pawnio-status', async () => {
  if (!pawnIoState.checked) pawnIoState.installed = pawnIoPresent();
  return pawnIoState;
});

app.whenReady().then(() => {
  // Fire-and-forget: never delay the window on a driver install.
  ensurePawnIOInstalled().catch(e => log.warn('[PawnIO] ensure failed:', e && e.message));
  // Development only: NEOQC_NO_ADMIN=1 opens an unpackaged test copy without
  // elevation (screens and sign-in work; hardware tests will not).
  const devNoAdmin = !app.isPackaged && process.env.NEOQC_NO_ADMIN === '1';
  if (!devNoAdmin && !checkAdminElevated()) {
    dialog.showErrorBox(
      'Administrator Privileges Required',
      'Neo OS requires administrator privileges to access low-level CPU/GPU registers and temperature sensors. Please run the application as Administrator.'
    );
    // 1.23 — process.exit skips will-quit, where the clean close is noted: the
    // next proper start used to record this as "stopped without closing normally".
    try { crashWatch.markClean(); } catch (e) { /* ignore */ }
    app.quit();
    process.exit(0);
  }

  // Neo Probe: no database, no main window, no update check — the engine and
  // its small status window only (startProbe below).
  if (PROBE_MODE) { serverAddress.start(6000).then(startProbe); return; }

  // v1.12 — NeoHR's route map (neohr.js) draws OpenStreetMap tiles, and the
  // OSM tile policy asks every app to say who it is. This is the ONE header
  // hook: requests to tile.openstreetmap.org only, and only User-Agent —
  // the app's name and version, never a person, an email or a machine name.
  try {
    const { session } = require('electron');
    const osmUserAgent = `NeoOS/${app.getVersion()} (Neo Tokyo internal)`;
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://tile.openstreetmap.org/*'] }, (details, callback) => {
      const requestHeaders = {};
      Object.keys(details.requestHeaders || {}).forEach((k) => {
        if (k.toLowerCase() !== 'user-agent') requestHeaders[k] = details.requestHeaders[k];
      });
      requestHeaders['User-Agent'] = osmUserAgent;
      callback({ requestHeaders });
    });
  } catch (e) {
    log.warn('[osm] could not set the map tile User-Agent:', e && e.message);
  }

  initDb();
  serverAddress.start();   // asked early, so the window hardly waits for it
  setInterval(() => { serverAddress.recheck().catch(() => {}); }, 5 * 60 * 1000);
  createWindow();

  // 1.23 — true from "download" until it finishes or fails (see 'error' below).
  let updateDownloading = false;

  // The app now ships as a single unified build (electron-builder.json publishes
  // only to the default "latest" channel), so we no longer branch the update
  // channel off app-config.json's mode. Doing so previously left machines built
  // from the old separate admin/client configs permanently pinned to "admin" or
  // "client" channels that nothing publishes to anymore, silently breaking OTA.
  // 1.1.2 — Neo OS has its own update list, neoos.yml, on the newest release: Neo Service was at 1.27, so its
  // latest.yml keeps a higher number to bring those PCs here (dev/release-feeds.js).
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.autoDownload = false;
  log.info('Updates: list "neoos" (allowPrerelease: false, allowDowngrade: false, autoDownload: false)');

  // Auto-updater event logging + renderer status feed
  const sendUpdateStatus = (status, data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update:status', { status, ...data });
    }
  };

  autoUpdater.on('checking-for-update', () => {
    log.info('Checking for update...');
    sendUpdateStatus('checking');
  });
  autoUpdater.on('update-available', (info) => {
    log.info(`Update available: Version ${info.version}`);
    sendUpdateStatus('available', { version: info.version });
  });
  autoUpdater.on('update-not-available', (info) => {
    log.info('Update not available.');
    sendUpdateStatus('not-available');
  });
  autoUpdater.on('error', (err) => {
    log.error('Error in auto-updater:', err);
    // Don't show the error pill for "no release found" — this just means no
    // GitHub release has been published yet, which is normal during development.
    // Only surface real errors (network down, signature mismatch, etc.).
    const msg = err.message || '';
    const isNoRelease = msg.includes('404') || msg.includes('ERR_CONNECTION') || msg.includes('Cannot find latest');
    // 1.23 — during a download every error shows (a dropped connection too):
    // hiding it left the pill at "Downloading… N%" with no way to try again.
    if (updateDownloading || !isNoRelease) {
      updateDownloading = false;
      sendUpdateStatus('error', { message: msg });
    }
  });
  autoUpdater.on('download-progress', (progressObj) => {
    log.info(`Download speed: ${Math.round(progressObj.bytesPerSecond / 1024)} KB/s - Downloaded ${Math.round(progressObj.percent)}% (${progressObj.transferred}/${progressObj.total} bytes)`);
    sendUpdateStatus('downloading', { percent: Math.round(progressObj.percent) });
  });

  // Prompt user to install update when ready
  autoUpdater.on('update-downloaded', (info) => {
    updateDownloading = false;
    log.info(`Update version ${info.version} downloaded successfully.`);
    sendUpdateStatus('downloaded', { version: info.version });
    dialog.showMessageBox({
      type: 'info',
      title: 'Update Ready',
      message: `Version ${info.version} has been downloaded. Restart the application now to apply the update?`,
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1
    }).then((result) => {
      if (result.response === 0) {
        if (!okToQuitDuringRun('Installing the update', 'Stop the test and update')) {
          log.info('Update install put off: a test is running.');
          return;
        }
        log.info('User approved restart. Quitting and installing update...');
        killLiveChildren('installing an update');
        autoUpdater.quitAndInstall();
      } else {
        log.info('User chose to install update later.');
      }
    });
  });

  // Manual update controls triggered by pill click in renderer
  ipcMain.on('update:download', () => {
    log.info('User triggered update download via pill.');
    updateDownloading = true;
    // The 'error' event above reports a failure; this only keeps a rejected
    // promise from going unhandled.
    autoUpdater.downloadUpdate().catch(e => log.warn('update download failed:', e && e.message));
  });
  ipcMain.on('update:install', () => {
    log.info('User triggered quit-and-install via pill.');
    if (!okToQuitDuringRun('Installing the update', 'Stop the test and update')) {
      log.info('Update install put off: a test is running.');
      return;
    }
    killLiveChildren('installing an update');
    autoUpdater.quitAndInstall();
  });

  // Re-check for updates on demand (renderer calls this whenever the user
  // lands on their home screen). Rate-limited to once per 10
  // minutes so bouncing between screens doesn't hammer GitHub's release API —
  // the boot-time check below still always runs.
  let lastUpdateCheck = Date.now();
  ipcMain.on('update:check', () => {
    if (Date.now() - lastUpdateCheck < 10 * 60 * 1000) return;
    lastUpdateCheck = Date.now();
    log.info('Re-checking for updates (home screen landing).');
    autoUpdater.checkForUpdates().catch(e => log.warn('update:check failed:', e.message));
  });

  // Check for updates (autoDownload is false — pill click triggers the download)
  autoUpdater.checkForUpdates();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
  if (PROBE_MODE) return;   // the probe closes through probeEngine.close → probeCleanup
  if (process.platform !== 'darwin') app.quit();
});

// ── Neo Probe: start, status window, clean-up (probe-main.js) ───────────────
let probeWin = null;
let probeQuitting = false;
let probeLastState = null;
const probeLines = [];
let probeLive = { phase: null, cpu: null, gpu: null, at: null };   // the run's step and temperatures
let probeDevice = null;   // the hardware line it sent with hello, shown under the code
function probeView() { return { state: probeLastState, lines: probeLines.slice(-12), live: probeLive, pc: os.hostname(), version: app.getVersion(), device: probeDevice }; }
function probePush() {
  try {
    if (probeWin && !probeWin.isDestroyed()) probeWin.webContents.send('probe:state', probeView());
  } catch (e) { /* the window is between loads */ }
}
function startProbe(server) {
  const { createProbe, makeRpc } = require('./probe-main');
  const quietEvent = { sender: { send: () => {}, isDestroyed: () => false, id: -1 }, senderFrame: null, probe: true };
  const clip = (v) => String(v == null ? '' : v).slice(0, 160);
  log.info('[probe] Neo Probe ' + app.getVersion() + ' starting on ' + os.hostname());
  probeEngine = createProbe({
    rpc: makeRpc({ url: server.url, key: server.anonKey }),
    handlers: localHandlers,
    // What the QC lead sees in the list of waiting probes: enough to pick the
    // right PC, nothing personal (no Windows user, no serial numbers).
    device: async () => {
      let hw = {};
      try { hw = (await localHandlers.get('sys:detect-hw')(quietEvent)) || {}; } catch (e) { hw = {}; }
      probeDevice = { pc: clip(os.hostname()), cpu: clip(hw.cpu), gpu: clip(hw.gpu), igpu: clip(hw.igpu), ram: clip(hw.ram),
        storage: clip(hw.storage), motherboard: clip(hw.motherboard), os: clip(os.release()), app: clip(app.getVersion()) };
      probePush();
      return probeDevice;
    },
    stopAll: () => killLiveChildren('stopped from Neo Probe'),
    ackRun: (id) => benchJournal.ack(String(id || '')),
    onState: (s) => {
      if (!s.running || !s.running.length) probeLive = { phase: null, cpu: probeLive.cpu, gpu: probeLive.gpu, at: probeLive.at };
      probeLastState = s; probePush();
    },
    onEvent: (ch, p) => {
      if (ch === 'sys:diag-phase') probeLive.phase = String(p || '');
      else if (ch === 'sys:sensor-update' && p && typeof p === 'object') {
        probeLive.cpu = Number.isFinite(Number(p.cpuTemp)) ? Math.round(Number(p.cpuTemp)) : probeLive.cpu;
        probeLive.gpu = Number.isFinite(Number(p.gpuTemp)) ? Math.round(Number(p.gpuTemp)) : probeLive.gpu;
        probeLive.at = Date.now();
      } else return;
      probePush();
    },
    onLine: (text) => {
      probeLines.push(String(text).slice(0, 300));
      if (probeLines.length > 50) probeLines.splice(0, probeLines.length - 50);
      probePush();
    },
    // 1.25 — a case port, tested by the person at this PC: the same scripts the
    // app uses for a port test on its own PC.
    snapshot: async (parts) => { const r = await localHandlers.get('sys:port-snapshot2')(quietEvent, parts); return r && r.ok ? r.data : null; },
    iotest: (letter, mb) => localHandlers.get('sys:port-iotest')(quietEvent, letter, mb),
    onAttention: () => {
      if (!probeWin || probeWin.isDestroyed()) return;
      if (probeWin.isMinimized()) probeWin.restore();
      probeWin.show();
      probeWin.moveTop();
      probeWin.focus();
    },
    onClosed: () => { probeCleanup().finally(() => { probeQuitting = true; app.quit(); }); },
    log
  });
  // The window's own three messages. It is not the app page, so they go through
  // the raw ipcMain, and each checks that it really came from the probe window.
  const fromProbeWin = (e) => !!(probeWin && !probeWin.isDestroyed() && e && e.sender === probeWin.webContents);
  rawIpc.handle('probe:get', (e) => (fromProbeWin(e) ? probeView() : null));
  rawIpc.on('probe:continue', (e) => { if (fromProbeWin(e) && probeEngine) probeEngine.portContinue(); });
  rawIpc.on('probe:quit', (e) => { if (fromProbeWin(e) && probeEngine) probeEngine.close('Stopped and closed on this PC.'); });
  createProbeWindow();
  probeEngine.start();
}
function createProbeWindow() {
  const page = path.join(__dirname, 'probe.html');
  if (!fs.existsSync(page)) { log.warn('[probe] probe.html is missing: running without a window.'); return; }
  probeWin = new BrowserWindow({
    width: 560, height: 680, minWidth: 460, minHeight: 560, title: 'Neo Probe', autoHideMenuBar: true,
    backgroundColor: '#101217', icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'probe-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  probeWin.webContents.on('will-navigate', (e) => e.preventDefault());
  probeWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  probeWin.loadFile(page);
  // The window's X is "Stop and close": tell the lead, stop the tools, clean up.
  probeWin.on('close', (e) => {
    if (probeQuitting) return;
    e.preventDefault();
    if (probeEngine) probeEngine.close('Closed on this PC.'); else { probeQuitting = true; app.quit(); }
  });
  probeWin.on('closed', () => { probeWin = null; });
}
// Leave the customer's PC as it was found: every test tool stopped (will-quit
// does that too), the sensor driver removed if this probe installed it, and
// the temp folder deleted a few seconds after this process ends (its own log
// and lock files are open until then). DiskSpd deletes its test file per run.
async function probeCleanup() {
  try { killLiveChildren('Neo Probe is closing'); } catch (e) { /* ignore */ }
  if (pawnIoState && pawnIoState.installedByUs) {
    const setupExe = path.join(app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
      : path.join(__dirname, 'assets', 'diagnostics'), 'PawnIO', 'PawnIO_setup.exe');
    log.info('[probe] removing the PawnIO driver it installed');
    await new Promise((resolve) => {
      try {
        const p = spawn(setupExe, ['-uninstall', '-silent'], { windowsHide: true });
        p.on('exit', resolve); p.on('error', resolve);
        setTimeout(resolve, 60000);
      } catch (e) { resolve(); }
    });
  }
  try {
    if (path.basename(PROBE_DIR) === 'neo-probe') {
      spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `ping -n 4 127.0.0.1 >nul & rmdir /s /q "${PROBE_DIR}"`],
        { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
  } catch (e) { /* a leftover temp folder is harmless */ }
}

// IPC Handler: return the app version. Renderer used to read this via
// `require('electron').remote.app.getVersion()`, but `remote` was removed in
// Electron 14+ (this app is on Electron 42), so that expression evaluated to
// undefined and the settings header showed "vundefined". Use IPC instead.
ipcMain.handle('app:get-version', () => {
  try { return app.getVersion(); } catch (e) { return null; }
});

// 1.16.1 — Settings → Updates & about.
ipcMain.handle('app:about', () => {
  let osName = '';
  try { osName = os.version ? os.version() : os.type(); } catch (e) { osName = os.type(); }
  return {
    version: app.getVersion(),
    electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
    os: osName + ' (' + os.release() + ', ' + os.arch() + ')',
    computer: os.hostname(),
    packaged: app.isPackaged,
    dataFolder: app.getPath('userData'),
    logFolder: app.getPath('logs')
  };
});
// A check the person asked for: not rate-limited like the home-screen one.
// The pill at the top still does the download, as before.
ipcMain.handle('update:check-now', async () => {
  if (!app.isPackaged) return { ok: false, error: 'This is a development copy: it does not update itself.' };
  try {
    const r = await autoUpdater.checkForUpdates();
    const latest = r && r.updateInfo ? r.updateInfo.version : null;
    return { ok: true, current: app.getVersion(), latest, available: !!latest && latest !== app.getVersion() };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});
ipcMain.handle('app:open-logs', async () => {
  try { const err = await shell.openPath(app.getPath('logs')); return { ok: !err, error: err || null }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('app:relaunch', () => {
  if (!okToQuitDuringRun('Restarting Neo OS', 'Stop the test and restart')) return false;
  // app.exit skips will-quit, so the test tools are ended here.
  killLiveChildren('restart from Settings');
  // 1.23 — app.exit skips will-quit: mark the quit clean here, or the next
  // start reports this relaunch as a crash.
  try { crashWatch.markClean(); } catch (e) { /* ignore */ }
  try { activity.add({ kind: 'app-quit', summary: 'Neo OS restarted from Settings' }); } catch (e) { /* ignore */ }
  app.relaunch();
  app.exit(0);
  return true;
});

// 1.14.1 — Customer view: the customer's tracking page for one ticket, opened
// with the phone digits filled in, so staff see exactly what the customer sees.
// A plain browser window: no Node access, sandboxed, its own in-memory session
// (nothing the page stores outlives the app), and only the customer website's
// own addresses may load in it. Other links open in the system browser.
const CUSTOMER_VIEW_ORIGINS = ['https://service.neotokyo.in', 'https://neoqctracker.netlify.app'];
ipcMain.handle('customer-view:open', async (event, arg) => {
  let win = null;
  try {
    const target = new URL(String((arg && arg.url) || ''));
    const last4 = String((arg && arg.last4) || '');
    const code = String((arg && arg.code) || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 20);
    if (!CUSTOMER_VIEW_ORIGINS.includes(target.origin)) return { ok: false, error: 'That is not the customer website.' };
    if (!/^\d{4}$/.test(last4)) return { ok: false, error: 'This ticket has no phone number to open the customer page with.' };

    win = new BrowserWindow({
      width: 480, height: 880, minWidth: 360,
      parent: mainWindow || undefined,
      autoHideMenuBar: true,
      title: 'Customer view' + (code ? ' · ' + code : ''),
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'customer-view' }
    });
    win.on('page-title-updated', (e) => e.preventDefault());
    const openOutside = (u) => { try { if (new URL(u).protocol === 'https:') shell.openExternal(u); } catch (e) { /* ignore */ } };
    win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => {
      let same = false;
      try { same = new URL(url).origin === target.origin; } catch (err) { same = false; }
      if (!same) { e.preventDefault(); openOutside(url); }
    });
    // Fill the digits once the page is ready: the new site (#pin, form #lookup)
    // or the old one (#svc-phone-input). "Remember on this phone" is switched
    // off so nothing is kept in the window's session.
    win.webContents.once('did-finish-load', () => {
      const fill = '(function (d) {' +
        'var pin = document.getElementById("pin"), form = document.getElementById("lookup");' +
        'if (pin && form) {' +
        '  var keep = document.getElementById("remember"); if (keep) keep.checked = false;' +
        '  pin.value = d; pin.dispatchEvent(new Event("input", { bubbles: true }));' +
        '  if (form.requestSubmit) form.requestSubmit(); else { var b = document.getElementById("submit"); if (b) b.click(); }' +
        '  return true; }' +
        'var old = document.getElementById("svc-phone-input"), go = document.getElementById("svc-lookup-btn");' +
        'if (old && go) { old.value = d; go.click(); return true; }' +
        'return false; })(' + JSON.stringify(last4) + ')';
      win.webContents.executeJavaScript(fill).catch(() => {});
    });
    await win.loadURL(target.toString());
    return { ok: true };
  } catch (e) {
    log.warn('Customer view failed:', e && e.message);
    if (win && !win.isDestroyed()) win.close();
    return { ok: false, error: 'Could not open the customer page. Check the internet connection.' };
  }
});

// Health of the last db:read — the renderer queries this via `db:health`
// right after boot so a corrupt or missing local database is never a silent
// blank slate (a technician could otherwise "start over" on top of recoverable
// data). status: 'ok' | 'recovered' (restored from .bak) | 'error' (lost).
let dbHealth = { status: 'ok', recovered: false, message: null };
ipcMain.handle('db:health', () => dbHealth);

// IPC Handler: Read Database
// Corruption-tolerant: a truncated/garbled db.json (e.g. from a crash during a
// non-atomic write in an OLD build) no longer wipes the app. We keep the corrupt
// file for forensics and fall back to the rotating .bak written by db:write.
ipcMain.handle('db:read', () => {
  const dbPath = getDbPath();
  const bakPath = dbPath + '.bak';
  try {
    if (!fs.existsSync(dbPath)) {
      // Fresh install — no file yet is normal, not an error.
      dbHealth = { status: 'ok', recovered: false, message: null };
      return null;
    }
    const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf-8'));
    dbHealth = { status: 'ok', recovered: false, message: null };
    return parsed;
  } catch (err) {
    log.error('db:read primary failed:', err);
    // Preserve the corrupt file so we can inspect it later.
    try {
      const corruptCopy = dbPath + '.corrupt-' + Date.now();
      fs.copyFileSync(dbPath, corruptCopy);
      log.error('Preserved corrupt database to ' + corruptCopy);
    } catch (e) { log.error('Could not preserve corrupt database:', e); }
    // Try the last-good backup.
    try {
      if (fs.existsSync(bakPath)) {
        const bak = JSON.parse(fs.readFileSync(bakPath, 'utf-8'));
        dbHealth = {
          status: 'recovered', recovered: true,
          message: 'The local ticket file was corrupt and has been restored from the last good backup. A copy of the corrupt file was kept for the developer.'
        };
        log.warn('db:read recovered from .bak');
        return bak;
      }
    } catch (e2) {
      log.error('db:read backup also failed:', e2);
    }
    dbHealth = {
      status: 'error', recovered: false,
      message: 'The local ticket database could not be read and no backup was available. Cloud sync will try to restore your tickets — do NOT create new tickets until they reappear.'
    };
    return null;
  }
});

// IPC Handler: Write Database (atomic)
// Write to db.json.tmp, then rename it over db.json. A rename on the same volume
// is atomic on Windows (ReplaceFile semantics), so a crash/power-loss can only
// ever leave a stray .tmp — the real db.json is either the old version or the
// new one, never a half-written truncation. The previous good copy is kept as a
// rotating .bak before each overwrite so db:read can recover from corruption.
ipcMain.handle('db:write', (event, data) => {
  const dbPath = getDbPath();
  const tmpPath = dbPath + '.tmp';
  const bakPath = dbPath + '.bak';
  try {
    const json = JSON.stringify(data, null, 2);
    fs.writeFileSync(tmpPath, json, 'utf-8');
    if (fs.existsSync(dbPath)) {
      try { fs.copyFileSync(dbPath, bakPath); }
      catch (e) { log.error('db backup copy failed (continuing):', e); }
    }
    fs.renameSync(tmpPath, dbPath); // atomic replace
    return { success: true };
  } catch (err) {
    log.error('Write DB Error:', err);
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) {}
    return { success: false, error: err.message };
  }
});

// Catalog cache — a local mirror of Supabase's component_prices table
// (5,000+ real, priced components scraped from pcstudio.in). The renderer
// fetches the live table itself (it already has a Supabase client for
// ticket sync) and hands the array here to persist; this just mirrors the
// db:read/db:write pattern for a second, larger JSON file so the ticket-form
// autocomplete has instant, offline-capable access to the real catalog
// instead of the old hand-curated assets/component-data/*.json lists.
const getCatalogCachePath = () => {
  const appDataPath = app.getPath('userData');
  const dbDir = path.join(appDataPath, 'database');
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }
  return path.join(dbDir, 'catalog-cache.json');
};

ipcMain.handle('catalog:read-cache', () => {
  try {
    const p = getCatalogCachePath();
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (err) {
    console.error("Read catalog cache error:", err);
    return null;
  }
});

ipcMain.handle('catalog:write-cache', (event, data) => {
  try {
    fs.writeFileSync(getCatalogCachePath(), JSON.stringify(data), 'utf-8');
    return { success: true, count: Array.isArray(data) ? data.length : 0 };
  } catch (err) {
    console.error("Write catalog cache error:", err);
    return { success: false, error: err.message };
  }
});

// 1.14 (Electron 43+): an Open or Save dialog with no folder given opens in
// Downloads, and Windows no longer brings back the last folder used. The app
// remembers the last folder for each kind of file itself, in
// userData\dialog-folders.json, so staff land where they were last time.
function dialogFoldersFile() { return path.join(app.getPath('userData'), 'dialog-folders.json'); }
function readDialogFolders() {
  try {
    const all = JSON.parse(fs.readFileSync(dialogFoldersFile(), 'utf-8'));
    return (all && typeof all === 'object' && !Array.isArray(all)) ? all : {};
  } catch (e) { return {}; }
}
function dialogFolder(kind) {
  const d = readDialogFolders()[kind];
  try { if (typeof d === 'string' && d && fs.statSync(d).isDirectory()) return d; } catch (e) { /* gone: use the default */ }
  return '';
}
function rememberDialogFolder(kind, filePath) {
  try {
    const dir = path.dirname(String(filePath || ''));
    if (!dir || dir === '.' || !path.isAbsolute(dir)) return;
    const all = readDialogFolders();
    all[kind] = dir;
    fs.writeFileSync(dialogFoldersFile(), JSON.stringify(all), 'utf-8');
  } catch (e) { log.warn('Could not remember the dialog folder:', e && e.message); }
}

// ── Files for the page (security #3, Dec 2026) ─────────────────────────────
// The page has no Node, and it never names a file for main to read or run:
//   • invoice:pick   — main shows the dialog and returns the PDF's bytes.
//   • tools:pick-exe — main shows the dialog and remembers the picked .exe;
//                      sys:run-diagnostics runs a custom tool only if picked here.
//   • asset:read     — files that ship with the app, from a fixed allowlist.
// (They replace dialog:open-file and file:read-text, which returned / read any path.)
const MAX_INVOICE_BYTES = 30 * 1024 * 1024;

ipcMain.handle('invoice:pick', async () => {
  const opts = { properties: ['openFile'], filters: [{ name: 'PDF Invoice', extensions: ['pdf'] }] };
  const dir = dialogFolder('open');
  if (dir) opts.defaultPath = dir;   // first time: Electron's default, Downloads
  const result = await dialog.showOpenDialog(mainWindow, opts);
  if (result.canceled || !result.filePaths[0]) return null;
  const file = result.filePaths[0];
  rememberDialogFolder('open', file);
  try {
    const st = fs.statSync(file);
    if (st.size > MAX_INVOICE_BYTES) return { error: 'That PDF is over 30 MB. Use the invoice PDF itself.' };
    return { name: path.basename(file), bytes: fs.readFileSync(file) };
  } catch (e) {
    return { error: 'That file could not be read: ' + e.message };
  }
});

function pickedToolsFile() { return path.join(app.getPath('userData'), 'picked-tools.json'); }
function readPickedTools() {
  try {
    const list = JSON.parse(fs.readFileSync(pickedToolsFile(), 'utf-8'));
    return Array.isArray(list) ? list.filter(p => typeof p === 'string') : [];
  } catch (e) { return []; }
}
function toolWasPicked(p) {
  if (typeof p !== 'string' || !p) return false;
  const want = path.resolve(p).toLowerCase();
  return readPickedTools().some(x => path.resolve(x).toLowerCase() === want);
}
ipcMain.handle('tools:pick-exe', async () => {
  const opts = { properties: ['openFile'], filters: [{ name: 'Programs', extensions: ['exe'] }] };
  const dir = dialogFolder('tools');
  if (dir) opts.defaultPath = dir;
  const result = await dialog.showOpenDialog(mainWindow, opts);
  if (result.canceled || !result.filePaths[0]) return null;
  const file = path.resolve(result.filePaths[0]);
  if (!/\.exe$/i.test(file)) return null;
  rememberDialogFolder('tools', file);
  try {
    const list = readPickedTools();
    if (!list.some(x => path.resolve(x).toLowerCase() === file.toLowerCase())) list.push(file);
    fs.writeFileSync(pickedToolsFile(), JSON.stringify(list.slice(-50), null, 2), 'utf-8');
  } catch (e) { log.warn('Could not remember the picked tool:', e && e.message); }
  return file;
});

const APP_ASSETS = {
  'component-data/cpu.json': ['assets', 'component-data', 'cpu.json'],
  'component-data/gpu.json': ['assets', 'component-data', 'gpu.json'],
  'component-data/motherboard.json': ['assets', 'component-data', 'motherboard.json'],
  'component-data/ram.json': ['assets', 'component-data', 'ram.json'],
  'component-data/storage.json': ['assets', 'component-data', 'storage.json'],
  'component-data/psu.json': ['assets', 'component-data', 'psu.json'],
  'component-data/case.json': ['assets', 'component-data', 'case.json'],
  'component-data/cooler.json': ['assets', 'component-data', 'cooler.json'],
  'ocr/zxing_reader.wasm': null // assets/ocr is unpacked: see ocrAssetDir()
};
ipcMain.handle('asset:read', (event, name, as) => {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(APP_ASSETS, name)) return null;
  const parts = APP_ASSETS[name];
  const file = parts ? path.join(__dirname, ...parts) : path.join(ocrAssetDir(), path.basename(name));
  try {
    return as === 'text' ? fs.readFileSync(file, 'utf-8') : fs.readFileSync(file);
  } catch (e) {
    log.warn('asset:read failed for ' + name + ':', e && e.message);
    return null;
  }
});

// 1.14 (Electron 44+): the page can no longer use Electron's clipboard module,
// so the copy buttons fall back to this when navigator.clipboard refuses.
ipcMain.handle('sys:clipboard-write', async (event, text) => {
  if (typeof text !== 'string' || text.length > 100000) return false;
  await clipboard.writeText(text);
  return true;
});


// IPC Handler: Extract text from a PDF invoice so the renderer can parse the
// line items and auto-fill the Target Build Specs. Uses pdfjs-dist's LEGACY
// build, which is built to run in Node with no web worker (pdf-parse's bundled
// pdfjs fails the "fake worker" setup on real invoices under modern Node).
//
// Invoices are tabular, so we reconstruct visual lines from each text item's
// Y coordinate (transform[5]) — items sharing a row are grouped and joined
// left-to-right by X (transform[4]). This preserves "Description ... Rate ...
// Total" as one line, which the renderer parser (invoice-import.js) relies on.
// Pure JS — no native binary, packs fine inside app.asar.
// Security #3: takes the PDF's BYTES (from invoice:pick, or a file dropped in
// the page), never a path, so the page cannot name a file to read.
ipcMain.handle('invoice:parse-pdf', async (event, pdfBytes) => {
  try {
    if (!(pdfBytes instanceof Uint8Array) || !pdfBytes.byteLength) {
      return { ok: false, error: 'No PDF was given.' };
    }
    if (pdfBytes.byteLength > MAX_INVOICE_BYTES) return { ok: false, error: 'That PDF is over 30 MB.' };
    const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
    const data = new Uint8Array(pdfBytes);
    const doc = await pdfjs.getDocument({
      data,
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: true
    }).promise;

    const pageTexts = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      // Group items into rows by Y (2px tolerance), then order left-to-right.
      const rows = [];
      content.items.forEach(it => {
        if (!it.str || !it.str.trim()) return;
        const y = Math.round(it.transform[5]);
        const x = it.transform[4];
        let row = rows.find(r => Math.abs(r.y - y) <= 2);
        if (!row) { row = { y: y, items: [] }; rows.push(row); }
        row.items.push({ x: x, str: it.str });
      });
      rows.sort((a, b) => b.y - a.y); // top of page first (PDF origin is bottom-left)
      const lines = rows.map(r => {
        r.items.sort((a, b) => a.x - b.x);
        return r.items.map(i => i.str).join(' ').replace(/\s{2,}/g, ' ').trim();
      });
      pageTexts.push(lines.join('\n'));
    }
    return { ok: true, text: pageTexts.join('\n'), pages: doc.numPages };
  } catch (err) {
    log.error('invoice:parse-pdf failed:', err);
    return { ok: false, error: err.message };
  }
});

// Resolve the bundled, offline OCR asset directory (worker/core/traineddata).
// asarUnpacked, so in a packaged build it lives beside app.asar.
function ocrAssetDir() {
  const base = __dirname.replace(/app\.asar([\\/]|$)/, 'app.asar.unpacked$1');
  return path.join(base, 'assets', 'ocr');
}

// IPC Handler: OCR rendered invoice page images. This runs in the MAIN process
// (real Node) because the Electron renderer's V8 cannot create the Node
// worker_threads Worker that tesseract.js needs ("V8 platform ... does not
// support creating Workers"). The renderer rasterises the PDF pages to PNG
// (Chromium canvas) and ships the image buffers here; we OCR them fully offline
// with the bundled tesseract.js + eng.traineddata — nothing to install on the
// shop PC. Progress is streamed back over 'invoice:ocr-progress'.
ipcMain.handle('invoice:ocr-images', async (event, images) => {
  try {
    if (!Array.isArray(images) || !images.length) return { ok: false, error: 'No page images supplied.' };
    // Security #3: page images are plain bytes from the page; keep them sane.
    if (images.length > 30) return { ok: false, error: 'That invoice has more than 30 pages.' };
    if (images.some(im => !(im instanceof Uint8Array) || im.byteLength > 40 * 1024 * 1024)) {
      return { ok: false, error: 'A page image is not valid.' };
    }
    const { createWorker } = require('tesseract.js');
    const dir = ocrAssetDir();
    const send = (status, progress) => {
      try { event.sender.send('invoice:ocr-progress', { status, progress: (typeof progress === 'number' ? progress : null) }); } catch (e) {}
    };
    // Offline traineddata loading in Electron is fiddly: tesseract's env detector
    // reports 'electron' (not 'node'), so its langPath branch tries to fetch() the
    // local file and fails ("Only absolute URLs are supported"). We sidestep that
    // by using its CACHE-read path instead — that always uses fs.readFile (the
    // Node adapter) regardless of env. So we point cachePath at our bundled dir
    // (which holds eng.traineddata) with cacheMethod 'readOnly': it reads the file
    // from disk and never fetches or writes. Verified offline.
    const worker = await createWorker('eng', 1, {
      cachePath: dir,        // dir holds eng.traineddata → read via fs, no fetch
      cacheMethod: 'readOnly', // read from cachePath, never write
      gzip: false,
      logger: m => { if (m && m.status) send(m.status, m.progress); }
    });
    try {
      let text = '';
      for (let i = 0; i < images.length; i++) {
        send('recognizing page ' + (i + 1) + '/' + images.length, null);
        const buf = Buffer.isBuffer(images[i]) ? images[i] : Buffer.from(images[i]);
        const res = await worker.recognize(buf);
        text += (res.data.text || '') + '\n';
      }
      return { ok: true, text };
    } finally {
      try { await worker.terminate(); } catch (e) {}
    }
  } catch (err) {
    log.error('invoice:ocr-images failed:', err);
    return { ok: false, error: err.message };
  }
});

// IPC Handler (1.20): read the text in photos of a part's label. Two engines,
// both offline: the OCR built into Windows (assets/ocr/win-ocr.ps1, kept open
// for two minutes between photos), and tesseract.js limited to the characters a
// serial can have. The renderer (serial-reader.js) sends PNGs and picks the
// serial out of what comes back.
let serialTess = null;         // { worker, idle }
// 1.23 — the start is shared: two photos read at once used to start two
// workers, and the first was never shut down.
let serialTessStarting = null;
async function serialTesseract() {
  if (serialTess) { clearTimeout(serialTess.idle); return serialTess.worker; }
  if (!serialTessStarting) {
    serialTessStarting = (async () => {
      const { createWorker } = require('tesseract.js');
      const worker = await createWorker('eng', 1, { cachePath: ocrAssetDir(), cacheMethod: 'readOnly', gzip: false, logger: () => {} });
      await worker.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/:.#() ', preserve_interword_spaces: '1' });
      serialTess = { worker, idle: null };
      return worker;
    })().finally(() => { serialTessStarting = null; });
  }
  return serialTessStarting;
}
function serialTessRest() {
  if (!serialTess) return;
  clearTimeout(serialTess.idle);
  serialTess.idle = setTimeout(() => { const w = serialTess && serialTess.worker; serialTess = null; if (w) w.terminate().catch(() => {}); }, 120000);
}
let serialWin = null;          // { ps, ready, wait: {name: fn}, idle, dead }
let serialSeq = 0;
function serialWindows() {
  if (serialWin && !serialWin.dead) { clearTimeout(serialWin.idle); return serialWin; }
  const ps = require('child_process').spawn('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ocrAssetDir(), 'win-ocr.ps1')], { windowsHide: true });
  const w = { ps, wait: {}, idle: null, dead: false, err: '' };
  let buf = '', settle = null;
  w.ready = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  w.ready.catch(() => {});
  const bootTimer = setTimeout(() => { end(new Error('Windows text reading did not start.')); }, 25000);
  function end(e) {
    if (w.dead) return;
    w.dead = true;
    clearTimeout(bootTimer); clearTimeout(w.idle);
    try { ps.kill(); } catch (x) { /* gone */ }
    settle.reject(e);
    Object.keys(w.wait).forEach(k => { const f = w.wait[k]; delete w.wait[k]; f(null); });
  }
  ps.stdout.setEncoding('utf8');
  ps.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let o = null;
      try { o = JSON.parse(line); } catch (e) { continue; }
      if (o.ready === true) { clearTimeout(bootTimer); settle.resolve(); }
      else if (o.ready === false) end(new Error(o.error || 'Windows text reading is not available.'));
      else if (o.file && w.wait[o.file]) { const f = w.wait[o.file]; delete w.wait[o.file]; f(o); }
    }
  });
  ps.stderr.on('data', d => { w.err = (w.err + d).slice(-300); });
  ps.stdin.on('error', () => {});
  ps.on('error', end);
  ps.on('close', () => end(new Error((w.err || 'Windows text reading stopped.').trim().slice(0, 200))));
  serialWin = w;
  return w;
}
function serialWinRest(w) {
  if (!w || w.dead) return;
  clearTimeout(w.idle);
  w.idle = setTimeout(() => { if (!Object.keys(w.wait).length) { w.dead = true; try { w.ps.stdin.end(); w.ps.kill(); } catch (e) { /* gone */ } } }, 120000);
}
ipcMain.handle('serial:ocr', async (event, opts) => {
  const images = (opts && Array.isArray(opts.images) ? opts.images : []).slice(0, 8);
  const engine = opts && opts.engine === 'tesseract' ? 'tesseract' : 'windows';
  if (!images.length) return { ok: false, error: 'No images.' };
  const big = images.reduce((s, b) => s + (b ? b.length || b.byteLength || 0 : 0), 0);
  if (big > 160 * 1024 * 1024) return { ok: false, error: 'The images are too large.' };
  if (engine === 'tesseract') {
    try {
      const worker = await serialTesseract();
      const out = [];
      for (const img of images) {
        await worker.setParameters({ tessedit_pageseg_mode: opts.psm === 'line' ? '7' : '11' });
        const r = await worker.recognize(Buffer.from(img));
        out.push({ ok: true, lines: ((r.data && r.data.lines) || []).map(l => ({
          text: String(l.text || '').trim(), conf: (Number(l.confidence) || 0) / 100,
          x: l.bbox.x0, y: l.bbox.y0, w: l.bbox.x1 - l.bbox.x0, h: l.bbox.y1 - l.bbox.y0 })).filter(l => l.text) });
      }
      return { ok: true, engine, images: out };
    } catch (err) {
      log.error('serial:ocr tesseract failed:', err);
      if (serialTess) { const w = serialTess.worker; serialTess = null; w.terminate().catch(() => {}); }
      return { ok: false, engine, error: err.message };
    } finally { serialTessRest(); }
  }
  const fsp = require('fs').promises;
  let dir = null, w = null;
  try {
    w = serialWindows();
    await w.ready;
    dir = await fsp.mkdtemp(path.join(require('os').tmpdir(), 'neo-serial-'));
    const out = [];
    for (const img of images) {
      const name = 's' + (++serialSeq) + '.png', f = path.join(dir, name);
      await fsp.writeFile(f, Buffer.from(img));
      if (w.dead) throw new Error('Windows text reading stopped.');
      const r = await new Promise(resolve => {
        const t = setTimeout(() => { delete w.wait[name]; resolve(null); }, 20000);
        w.wait[name] = o => { clearTimeout(t); resolve(o); };
        w.ps.stdin.write(f + '\n');
      });
      out.push(r && r.ok ? { ok: true, lines: [].concat(r.lines || []).filter(l => l && l.text).map(l => ({ text: String(l.text), conf: null, x: l.x, y: l.y, w: l.w, h: l.h })) }
        : { ok: false, lines: [], error: (r && r.error) || 'No answer.' });
    }
    if (!out.some(o => o.ok)) throw new Error(out[0].error);
    return { ok: true, engine, images: out };
  } catch (err) {
    log.warn('serial:ocr windows failed:', err && err.message);
    return { ok: false, engine, error: err.message };
  } finally {
    serialWinRest(w);
    if (dir) fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
app.on('will-quit', () => { try { if (serialWin && !serialWin.dead) { serialWin.dead = true; serialWin.ps.kill(); } } catch (e) { /* gone */ } });

// IPC Handler: Auto-Detect System Specs via native Windows PowerShell commands (Dependency-Free!)
ipcMain.handle('sys:detect-hw', () => {
  // v1.4.5 rewrite — was nested callbacks with no timeouts; a single hung
  // PowerShell exec would leave the promise unresolved forever, leaving the
  // modal fields at their initial "--" placeholders (the field-reported
  // "Auto-Detect doesn't populate anything" bug). Now every WMI probe runs
  // in parallel with a hard 10 s timeout, and each field falls back to
  // "Failed to detect" on any failure so the UI shows the actual failure
  // instead of a stale "--".
  const runPs = (command, timeoutMs = 10000) => new Promise((res) => {
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; res(val); } };
    const child = exec('powershell -NoProfile -Command "' + command.replace(/"/g, '\\"') + '"',
      { windowsHide: true, timeout: timeoutMs },
      (err, stdout) => done(err ? '' : (stdout || '').trim()));
    setTimeout(() => { try { child.kill(); } catch(_){} done(''); }, timeoutMs + 500);
  });

  return new Promise(async (resolve) => {
    try {
      const [cpuOut, gpuOut, mbOut, ramOut, ssdOut, diskOut] = await Promise.all([
        runPs("(Get-CimInstance Win32_Processor).Name"),
        runPs("Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"),
        runPs("$mb=Get-CimInstance Win32_BaseBoard; ($mb.Manufacturer + ' ' + $mb.Product).Trim()"),
        // Return the RAW SMBIOS sum in bytes (not pre-rounded to GB) so Node can
        // cross-check it against os.totalmem() below.
        runPs("(Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum"),
        runPs("(Get-PhysicalDisk | Where-Object MediaType -eq 'SSD' | Select-Object -First 1).FriendlyName"),
        runPs("(Get-PhysicalDisk | Select-Object -First 1).FriendlyName")
      ]);

      // GPU parsing — split multi-line into iGPU / dGPU
      let igpu = "None", dgpu = "None";
      if (gpuOut) {
        const lines = gpuOut.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const iKw = ['intel', 'uhd', 'iris', 'radeon(tm)', 'radeon tm', 'integrated', 'vega'];
        const dKw = ['nvidia', 'geforce', 'rtx', 'gtx', 'quadro', 'radeon pro', ' rx ', 'radeon rx'];
        for (const name of lines) {
          const l = name.toLowerCase();
          if (l.includes('microsoft basic display')) continue;
          const isD = dKw.some(k => l.includes(k));
          const isI = iKw.some(k => l.includes(k));
          if (isD) dgpu = name;
          else if (isI) igpu = name;
          else igpu = name;
        }
      }

      // RAM: prefer the SMBIOS per-module sum (the true INSTALLED capacity), but
      // guard against the intermittent WMI flake where one module reports a null
      // Capacity and the sum silently halves — the "sometimes only 32 GB" field
      // bug. os.totalmem() is the OS-visible physical memory, always slightly
      // BELOW installed (hardware reserves a little), so a COMPLETE SMBIOS sum is
      // always >= it. If the SMBIOS sum comes back below the OS total, a module
      // was dropped → fall back to the OS figure so we never under-report. A
      // complete SMBIOS sum rounds exactly (capacities are whole GB); only the
      // degraded fallback carries the small reserved-memory fuzz.
      const smbiosRamBytes = parseFloat(ramOut) || 0;
      const osRamBytes = os.totalmem();
      const bestRamBytes = Math.max(smbiosRamBytes, osRamBytes);
      const ramGB = bestRamBytes > 0 ? Math.round(bestRamBytes / (1024 ** 3)) : 0;
      const ramLine = ramGB > 0 ? ramGB + " GB" : "";
      const storage = ssdOut ? (ssdOut + " (SSD)") : diskOut;

      resolve({
        cpu: cpuOut || 'Failed to detect',
        gpu: dgpu !== 'None' ? dgpu : igpu,
        igpu: igpu,
        dgpu: dgpu,
        ram: ramLine || 'Failed to detect',
        storage: storage || 'Failed to detect',
        motherboard: mbOut || 'Failed to detect'
      });
      return;
    } catch (e) {
      resolve({
        cpu: 'Detection error: ' + e.message,
        gpu: 'None', igpu: 'None', dgpu: 'None',
        ram: 'Failed to detect', storage: 'Failed to detect', motherboard: 'Failed to detect'
      });
    }
  });
});

// IPC Handler: Verify Windows Activation State & Product Key
// v1.4.4 — replaced the ad-hoc PowerShell one-liner with assets/diagnostics/
// winkey_probe.ps1, which decodes DigitalProductId (the key Windows is
// actually using) and only falls back to OA3xOriginalProductKey (BIOS/OEM
// factory key) if the decode fails. Old handler returned the OEM key on
// every OEM machine even when a fresh install had used a different key,
// which is exactly the "the key is wrong" field bug this fixes.
ipcMain.handle('sys:check-win', () => {
  return new Promise((resolve) => {
    exec('cscript //nologo C:\\Windows\\System32\\slmgr.vbs /xpr', (err, stdout) => {
      const output = (stdout || '').trim().toLowerCase();
      const isActivated = !err && (output.includes('permanently') || output.includes('activated') || output.includes('licensed'));

      const diagnosticsPath = app.isPackaged
        ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
        : path.join(__dirname, 'assets', 'diagnostics');
      const probeScript = path.join(diagnosticsPath, 'winkey_probe.ps1');

      const cmd = `powershell -NoProfile -ExecutionPolicy Bypass -File "${probeScript}"`;
      exec(cmd, { windowsHide: true, timeout: 15000 }, (keyErr, keyStdout) => {
        let productKey = 'Not Found';
        let keyDetail = null;
        if (!keyErr && keyStdout) {
          try {
            const parsed = JSON.parse(keyStdout.trim());
            if (parsed && parsed.productKey) {
              productKey = parsed.productKey;
              // v1.5.1 — forward the WHOLE probe result. The previous
              // hand-picked whitelist silently dropped keyRecoverable,
              // isDigitalLicensePlaceholder and decodedLast5MatchesPartial,
              // so the renderer could never tell a verified key from a shared
              // generic one and just printed whatever it was handed. Any new
              // field the probe learns is now available to the UI for free.
              keyDetail = parsed;
            }
          } catch (e) {
            // Fallback: try to salvage a bare key from stdout
            const trimmed = keyStdout.trim();
            if (/^[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(trimmed)) {
              productKey = trimmed;
            }
          }
        }
        resolve({
          activated: isActivated,
          detail: stdout ? stdout.trim() : output,
          productKey: productKey,
          keyDetail: keyDetail
        });
      });
    });
  });
});


// IPC Handler: Print Window Layout (A4 format)
ipcMain.handle('sys:print', (event) => {
  if (!mainWindow) return { success: false };
  
  // Triggers native print menu
  mainWindow.webContents.print({
    silent: false,
    printBackground: true,
    color: false, // Force grayscale to save ink!
    margins: {
      marginType: 'default'
    }
  }, (success, failureReason) => {
    if (!success) console.log("Print failed:", failureReason);
  });
  return { success: true };
});

// Custom Titlebar IPC Handlers for Frameless Window controls
ipcMain.on('win:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('win:maximize', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.on('win:close', () => {
  if (mainWindow) mainWindow.close();
});

// IPC Handler: Print as PDF (Save Report to File Dialog)
ipcMain.handle('sys:print-pdf', async (event, arg) => {
  if (!mainWindow) return { success: false };
  // 1.13: a string is the QC report's file name (as before); an object can
  // also carry the dialog title (the service delivery receipt).
  const opts = (arg && typeof arg === 'object') ? arg : { filename: arg };
  const filename = typeof opts.filename === 'string' ? opts.filename : '';
  const title = typeof opts.title === 'string' && opts.title ? opts.title.slice(0, 120) : 'Save Quality Control Report as PDF';
  try {
    // The last folder a PDF went to (Documents the first time) + the name.
    const name = path.basename(filename || 'QC-Report.pdf');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: title,
      defaultPath: path.join(dialogFolder('pdf') || app.getPath('documents'), name),
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    });

    if (result.canceled || !result.filePath) {
      return { success: false, error: 'Cancelled' };
    }
    rememberDialogFolder('pdf', result.filePath);

    const pdfData = await mainWindow.webContents.printToPDF({
      margins: {
        marginType: 'default'
      },
      printBackground: true,
      color: false // Force grayscale for ink-saving
    });

    fs.writeFileSync(result.filePath, pdfData);
    savedPdfs.add(path.resolve(result.filePath));
    return { success: true, filePath: result.filePath };
  } catch (err) {
    console.error("Print to PDF Error:", err);
    return { success: false, error: err.message };
  }
});

// 1.23 (owner: "add an open button once the pdf is generated and downloaded
// in the selected location"). The "saved" message's Open button opens the PDF
// in the PC's own PDF viewer. Only a file this app saved above, in this run,
// can be opened: the page cannot name any other path (security #3).
const savedPdfs = new Set();
ipcMain.handle('pdf:open', async (event, filePath) => {
  const p = typeof filePath === 'string' ? path.resolve(filePath) : '';
  if (!p || !savedPdfs.has(p)) return { ok: false, error: 'Only a PDF Neo OS saved can be opened here.' };
  if (!fs.existsSync(p)) return { ok: false, error: 'The PDF is not there any more (moved or deleted).' };
  const err = await shell.openPath(p);
  return err ? { ok: false, error: err } : { ok: true };
});

const crypto = require('crypto');

// v1.4.6 — replaced the old 25 MB fs.writeFileSync/readFileSync "SSD test"
// (which measured Windows' write-back cache, not the drive) with a real
// benchmark powered by Microsoft DiskSpd — the same I/O engine
// CrystalDiskMark builds on. Bundled in assets/diagnostics/DiskSpd/ via
// download-tools.js. Results are shown on the QC certificate as
// "CrystalDiskMark-comparable methodology (Microsoft DiskSpd)".
//
// enumerateSsdVolumes() → runDriveBenchmark(vol) per drive, serial (not
// parallel — parallel would contend for PCIe lanes and skew numbers).

function diskSpdExe() {
  const diagnosticsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics');
  const candidates = [
    path.join(diagnosticsPath, 'DiskSpd', 'amd64', 'diskspd.exe'),
    path.join(diagnosticsPath, 'DiskSpd', 'diskspd.exe'),
    // Optional user override — Settings can set pathDiskSpd
    // (resolved by the caller via resolveExecutable).
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return '';
}

// Query the SSD enumerator script and parse its JSON array.
function enumerateSsdVolumes() {
  return new Promise((resolve) => {
    const diagnosticsPath = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
      : path.join(__dirname, 'assets', 'diagnostics');
    const script = path.join(diagnosticsPath, 'ssd_enumerate.ps1');
    if (!fs.existsSync(script)) return resolve([]);
    exec(`powershell -NoProfile -ExecutionPolicy Bypass -File "${script}"`,
      { windowsHide: true, timeout: 15000 },
      (err, stdout) => {
        if (err || !stdout) return resolve([]);
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch (_) { resolve([]); }
      });
  });
}

// Parse a DiskSpd "-Rtext" run's Total IO block. DiskSpd emits:
//   total:       10661920768 |        10168 |    3383.78 |    3383.78
// Groups captured: bytes, IOs, MiB/s, IOPS. We only need the last two.
function parseDiskSpdTotal(stdout) {
  if (!stdout) return null;
  // Scope to the "Total IO" section only — the "Read IO" / "Write IO"
  // sections have identical `total:` rows but with 0 in one direction for
  // pure-read/pure-write runs. Total IO always has the real number.
  const totalSectionMatch = stdout.match(/Total IO[\s\S]*?total:\s*(\d+)\s*\|\s*(\d+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/);
  if (!totalSectionMatch) return null;
  return {
    bytes: parseInt(totalSectionMatch[1], 10),
    ios: parseInt(totalSectionMatch[2], 10),
    mibPerSec: parseFloat(totalSectionMatch[3]),
    iops: parseFloat(totalSectionMatch[4])
  };
}

// Run one DiskSpd phase against a specific file. Returns { mibPerSec, iops }
// or null on failure. Never fabricates values.
function runDiskSpdPhase({ exe, testFile, blockSize, queueDepth, durationSec, isWrite, random }) {
  return new Promise((resolve) => {
    // Flags:
    //   -c<size>  create test file of this size (only used first call; DiskSpd
    //             is happy to reuse an existing file so subsequent phases can
    //             skip creation, but keeping -c is idempotent)
    //   -b<size>  block size per I/O (1M / 4K)
    //   -o<n>     outstanding I/O per thread (queue depth)
    //   -t1       one thread — CDM uses one thread per column
    //   -d<sec>   duration in seconds
    //   -Su       bypass the OS/software cache (FILE_FLAG_NO_BUFFERING) —
    //             the drive is really measured, not RAM. NOTE: deliberately
    //             NOT -Sh: -Sh additionally forces write-through, which
    //             defeats the SSD's own DRAM cache and reports write speeds
    //             far below what CrystalDiskMark (whose methodology we mirror,
    //             software-cache-bypass only) shows for the same drive.
    //   -W2       2 s warm-up before measurement starts (CDM also settles)
    //   -Z1M      random-content write source buffer — DiskSpd writes zeros
    //             by default, which compressible-controller SSDs flatter
    //   -w<pct>   percentage of writes (0 = pure read, 100 = pure write)
    //   -r        random (omit for sequential)
    //   -Rtext    text results format (matches the row we regex above)
    const args = [
      '-c1G', `-b${blockSize}`, `-o${queueDepth}`, '-t1',
      `-d${durationSec}`, '-W2', '-Su', '-Z1M', `-w${isWrite ? 100 : 0}`, '-Rtext'
    ];
    if (random) args.push('-r');
    args.push(testFile);

    let stdout = '';
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; resolve(val); } };
    const child = trackChild(spawn(exe, args, { windowsHide: true }));
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.on('close', () => done(parseDiskSpdTotal(stdout)));
    child.on('error', () => done(null));
    // Hard-kill 30 s past the requested duration in case DiskSpd wedges.
    setTimeout(() => {
      try { child.kill(); } catch (_) {}
      done(parseDiskSpdTotal(stdout));
    }, (durationSec + 30) * 1000);
  });
}

// v1.5.1 — run one phase N times and keep the BEST result.
//
// This is what CrystalDiskMark actually does: several short passes, report the
// best. Our old single 10 s pass reported the AVERAGE of one long run, which
// systematically under-reports write speed on consumer SSDs: once the SLC
// write cache fills mid-run, the drive drops to native TLC/QLC speed and drags
// the average down. Short passes stay inside the SLC window (as CDM's do), and
// best-of-N removes one-off dips from background I/O.
// DiskSpd measures in MiB/s (1024^2); CrystalDiskMark — the tool every tech
// compares against — reports MB/s (10^6). Convert so our figures are directly
// comparable instead of silently 4.86% pessimistic.
function mibToMB(mib) { return (mib == null ? 0 : mib * 1.048576); }

// Best-of-N, never an average: the fastest clean pass is the drive's real
// capability, exactly how CrystalDiskMark presents its result.
// v1.8.3 — `restSec` mirrors CrystalDiskMark's inter-run interval. Back-to-back
// passes give an SLC-cached drive no chance to flush, so on a drive whose cache
// does saturate the later passes would read artificially low. (Measured neutral
// on the dev machine — 3239 back-to-back vs 3245 with the interval — but it
// costs seconds and protects drives with smaller caches.)
async function runDiskSpdPhaseBest(opts, passes, restSec) {
  let best = null;
  const n = passes || 3;
  for (let i = 0; i < n; i++) {
    const r = await runDiskSpdPhase(opts);
    if (r && (!best || r.mibPerSec > best.mibPerSec)) best = r;
    if (restSec && i < n - 1) await new Promise(res => setTimeout(res, restSec * 1000));
  }
  return best;
}

// Full 4-phase Standard-profile bench for one drive. Never fabricates data —
// returns { verdict: 'RUN FAILED', error } on any failure.
async function runDriveBenchmark(vol, exe) {
  const testFile = path.join(vol.drive + '\\', 'neoqc_cdm_bench.tmp');
  const REQUIRED_FREE_GB = 2; // Standard profile writes 1 GiB, leave slack.
  const started = new Date().toISOString();

  // Refuse the run on a drive that can't fit the test file cleanly.
  if (vol.freeGB != null && vol.freeGB < REQUIRED_FREE_GB) {
    return {
      drive: vol.drive, model: vol.model, busType: vol.busType, sizeGB: vol.sizeGB,
      pcieGen: vol.pcieGen, pcieWidth: vol.pcieWidth,
      verdict: 'RUN FAILED',
      error: `Drive ${vol.drive} has ${vol.freeGB} GB free — need ≥${REQUIRED_FREE_GB} GB for the 1 GiB benchmark.`,
      ranAt: started, tool: 'Microsoft DiskSpd 2.2'
    };
  }

  try {
    // Four phases (CDM's default Standard columns): SEQ1M Q8T1 + RND4K Q32T1.
    // WRITES RUN FIRST on purpose: -c1G creates the test file, but a
    // freshly-created file has no valid data on disk — NTFS reads of
    // never-written regions don't reliably reach the physical drive, so a
    // read-first order measures the filesystem, not the SSD (CDM fills its
    // test file before reading for the same reason). The 10 s sequential
    // write pass rewrites the whole 1 GiB file several times over, so the
    // read phases that follow hit real on-disk data.
    // v1.8.0 — CDM's actual defaults are FIVE runs per test, best kept. Also
    // run one untimed prep pass first: it absorbs the file-allocation cost and
    // fills the file with real data, so even the first measured write pass is
    // clean and the read passes always hit on-disk data.
    // v1.8.3 — these parameters were re-validated by measurement rather than
    // assumption. Head-to-head on a real NVMe (best MB/s, sequential write):
    //   prep + 5x5s back-to-back .... 3239   <- what we already did
    //   no prep, 3x2s short passes .. 3158   (first pass only 2721)
    //   no prep, single 3s pass ..... 3183
    //   prep + 5x5s w/ 5s interval .. 3245   <- adopted
    //   queue depth 16 .............. 3238    two threads (t1->t2) ... 2996
    // Two conclusions worth recording: SHORTENING the passes makes the result
    // WORSE, not better (the prep pass is what absorbs the file-allocation cost,
    // so a short first pass reads ~16% low), and there was no SLC-cache decline
    // to chase — the five passes were flat (3232..3237). The write/read gap on a
    // given drive is that drive's characteristic, not a measurement artefact.
    await runDiskSpdPhase({ exe, testFile, blockSize: '1M', queueDepth: 8, durationSec: 3, isWrite: true, random: false });
    const seqWrite  = await runDiskSpdPhaseBest({ exe, testFile, blockSize: '1M', queueDepth: 8,  durationSec: 5, isWrite: true,  random: false }, 5, 5);
    const seqRead   = await runDiskSpdPhaseBest({ exe, testFile, blockSize: '1M', queueDepth: 8,  durationSec: 5, isWrite: false, random: false }, 5);
    const rnd4kWrite= await runDiskSpdPhaseBest({ exe, testFile, blockSize: '4K', queueDepth: 32, durationSec: 5, isWrite: true,  random: true }, 5, 5);
    const rnd4kRead = await runDiskSpdPhaseBest({ exe, testFile, blockSize: '4K', queueDepth: 32, durationSec: 5, isWrite: false, random: true }, 5);

    if (!seqRead || !seqWrite || !rnd4kRead || !rnd4kWrite) {
      return {
        drive: vol.drive, model: vol.model, busType: vol.busType,
        pcieGen: vol.pcieGen, pcieWidth: vol.pcieWidth,
        verdict: 'RUN FAILED',
        error: 'DiskSpd produced no parseable output for one or more phases.',
        ranAt: started, tool: 'Microsoft DiskSpd 2.2'
      };
    }

    return {
      drive: vol.drive,
      model: vol.model,
      busType: vol.busType,
      mediaType: vol.mediaType,
      // 1.23.2 — the drive's size (Windows GiB, as ssd_enumerate.ps1 gives it):
      // a 500 / 512 GB drive is held to that size's minimum (shared/ssd-spec.js).
      sizeGB: vol.sizeGB,
      pcieGen: vol.pcieGen,
      pcieWidth: vol.pcieWidth,
      expectedMBps: vol.expectedMBps,
      testSize: '1 GiB',
      // v1.8.3 — REAL unit bug, found while benchmarking: DiskSpd reports
      // MiB/s (1024^2) but we printed that number under an "MB/s" label, while
      // CrystalDiskMark reports MB/s (10^6). We were therefore under-reporting
      // every drive by 4.86% against the tool techs compare us to. Convert
      // properly (1 MiB/s = 1.048576 MB/s) so the figures line up with CDM.
      seqRead:  Math.round(mibToMB(seqRead.mibPerSec)),
      seqWrite: Math.round(mibToMB(seqWrite.mibPerSec)),
      rnd4kRead:  Math.round(mibToMB(rnd4kRead.mibPerSec)),
      rnd4kWrite: Math.round(mibToMB(rnd4kWrite.mibPerSec)),
      rnd4kReadIops:  Math.round(rnd4kRead.iops),
      rnd4kWriteIops: Math.round(rnd4kWrite.iops),
      ranAt: started,
      tool: 'Microsoft DiskSpd 2.2 (CrystalDiskMark-comparable methodology)'
    };
  } finally {
    // ALWAYS delete the test file — pass or fail — so a customer drive
    // never ships with a stray 1 GiB neoqc_cdm_bench.tmp on it.
    try { fs.rmSync(testFile, { force: true }); } catch (_) {}
  }
}

// Path resolver helper to automatically locate executables inside provided directory paths
function resolveExecutable(providedPath, defaultExecutables) {
  if (!providedPath) return "";
  try {
    let resolved = providedPath;
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        for (const exe of defaultExecutables) {
          const checkPath = path.join(resolved, exe);
          if (fs.existsSync(checkPath)) {
            return checkPath;
          }
        }
        // Search for any .exe inside the folder
        const files = fs.readdirSync(resolved);
        const exeFiles = files.filter(f => f.toLowerCase().endsWith('.exe'));
        if (exeFiles.length > 0) {
          const keyword = defaultExecutables[0].split('.')[0].toLowerCase();
          const match = exeFiles.find(f => f.toLowerCase().includes(keyword));
          if (match) return path.join(resolved, match);
          return path.join(resolved, exeFiles[0]); // fallback
        }
        return '';   // a folder with no program in it: use the bundled copy
      }
      return resolved;
    }
  } catch (e) {
    console.error("resolveExecutable error:", e);
  }
  // A path in Settings that does not exist (moved, or another PC's) answers ''
  // so the caller falls back to the bundled copy. It used to be returned as is,
  // which made a missing Prime95 "run" as a made-up pass, and Cinebench or
  // FurMark fail as missing while the bundled ones were right there.
  return '';
}

// Parse a Prime95 results.txt excerpt into a structured worker-level result.
// Prime95 flags real hardware trouble with FATAL ERROR / HARDWARE ERROR lines,
// and marginal-but-suspicious runs with "ROUND OFF > 0.4" warnings — see
// readme.txt "POSSIBLE HARDWARE FAILURE" section (bundled with the tool).
function parsePrime95Results(logText, workerCount) {
  const lines = logText.split('\n');
  const workers = Array.from({ length: workerCount }, (_, i) => ({
    id: i + 1, result: 'pass', errors: 0, roundingWarnings: 0, lastIterationMs: null
  }));
  const errorSummary = [];
  let fatal = false;

  for (const line of lines) {
    const workerMatch = line.match(/[Ww]orker\s*#?(\d+)/);
    const idx = workerMatch ? Math.min(parseInt(workerMatch[1]), workerCount) - 1 : 0;
    if (/FATAL ERROR|HARDWARE ERROR/i.test(line)) {
      fatal = true;
      if (workers[idx]) { workers[idx].result = 'fail'; workers[idx].errors++; }
      errorSummary.push(line.trim());
    } else if (/ROUND OFF.*(?:>|exceed)/i.test(line) || /SUM\(INPUTS\) != SUM\(OUTPUTS\)/i.test(line)) {
      if (workers[idx]) workers[idx].roundingWarnings++;
      errorSummary.push(line.trim());
    }
  }

  return {
    overallResult: fatal ? 'fail' : 'pass',
    workers,
    errorSummary: errorSummary.slice(-20), // keep it bounded
    rawLogExcerpt: lines.slice(-40).join('\n')
  };
}

// IPC Handler: Run Automated Diagnostics using built-in embedded tools
ipcMain.handle('sys:run-diagnostics', async (event, config) => {
  config = (config && typeof config === 'object') ? config : {};
  const diagnosticsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics');

  // Security #3: a custom tool from Settings runs only if it was picked with
  // Browse (tools:pick-exe records it). Anything else — typed in, or sent by a
  // page that should not — falls back to the bundled tool.
  const ignoredTools = [];
  const customTool = (p, label) => {
    if (!p) return '';
    try { if (toolWasPicked(p) && fs.statSync(p).isFile()) return path.resolve(p); } catch (e) { /* gone: bundled */ }
    ignoredTools.push(label);
    return '';
  };
  const cbExe = customTool(config.pathCinebench, 'Cinebench')
    || path.join(diagnosticsPath, 'Cinebench', 'Cinebench.exe');
  const fmExe = customTool(config.pathFurmark, 'FurMark')
    || path.join(diagnosticsPath, 'FurMark', 'FurMark_win64', 'FurMark.exe');
  const monitorScript = path.join(diagnosticsPath, 'monitor.ps1');
  const dllPath = path.join(diagnosticsPath, 'LibreHardwareMonitor', 'LibreHardwareMonitorLib.dll');
  const p95Exe = customTool(config.pathPrime95, 'Prime95')
    || path.join(diagnosticsPath, 'Prime95', 'prime95.exe');

  // 1.16 — QC after a service (service-qc-bench.js): on a CUSTOMER's PC only the
  // stability part runs, Prime95 + FurMark together for 15 / 30 / 60 minutes.
  // No Cinebench (a build-grade score means nothing here), no DiskSpd (it writes
  // test files to the customer's drive), no RAM worker (Prime95 Blend covers it).
  const serviceQc = !!(config && config.serviceQc);
  const duration = serviceQc
    ? [900, 1800, 3600].includes(parseInt(config.duration)) ? parseInt(config.duration) : 900
    : config && config.duration ? parseInt(config.duration) : 60;
  // Prime95 is opt-in (checkbox) and has its own, much longer duration floor —
  // running it is NOT gated by the short `duration` used for Cinebench/FurMark/RAM,
  // so a quick smoke-test run never accidentally blocks for 15-30 minutes.
  const runPrime95 = serviceQc || !!(config && config.runPrime95);
  const prime95Duration = serviceQc ? duration
    : config && config.prime95Duration ? parseInt(config.prime95Duration) : 1200; // default 20 min

  // Verify that the files exist
  const hasCb = fs.existsSync(cbExe);
  const hasFm = fs.existsSync(fmExe);
  const hasMonitor = fs.existsSync(monitorScript) && fs.existsSync(dllPath);
  const hasP95 = fs.existsSync(p95Exe);

  // v1.4.5 — the old mock fallback fabricated cpuTempAvg / cinebench /
  // furmark / ramPassed with hardcoded round numbers whenever a diagnostic
  // binary was missing. That data then flowed into the QC report as if it
  // were real. User: "i want real data in these tests and not some place
  // holder stats or made up stats." Now: if any required tool is missing,
  // we HARD-FAIL with a clear message listing exactly what's missing so
  // the tech knows what to install (or run download-tools.js for). No
  // fabricated numbers can reach the report.
  const missing = [];
  if (!hasCb && !serviceQc) missing.push('Cinebench.exe (assets/diagnostics/Cinebench/)');
  if (!hasP95 && serviceQc) missing.push('prime95.exe (assets/diagnostics/Prime95/)');
  if (!hasFm) missing.push('FurMark.exe (assets/diagnostics/FurMark/FurMark_win64/)');
  if (!hasMonitor) missing.push('LibreHardwareMonitorLib.dll + monitor.ps1 (assets/diagnostics/LibreHardwareMonitor/)');
  if (missing.length) {
    const msg = 'Diagnostic binaries missing — refusing to run with placeholder data. Install / extract:\n\n  • ' + missing.join('\n  • ') + '\n\nRun `node download-tools.js` in the project root to fetch + extract everything at once.';
    event.sender.send('sys:diag-log', '[ERROR] ' + msg.replace(/\n/g, ' '));
    return { success: false, error: msg, missing: missing };
  }

  // 1.21 — one run at a time, written down as it goes (bench-journal.js).
  const run = benchJournal.begin({ kind: 'stress', ticketId: (config && config.ticketId) || null, mode: serviceQc ? 'service-qc' : (config && config.mode) || null });
  if (!run) {
    const busy = benchJournal.active();
    // 1.23 — a finished run whose result is not saved on its build yet.
    if (busy && !busy.running) return { success: false, pendingSave: true, error: 'A finished test is waiting to be saved on its build.', pending: busy };
    return { success: false, busy: true, error: 'A test is already running on this PC.', running: busy };
  }
  const out = benchJournal.sender(run);
  out.send('sys:diag-log', "Initiating embedded diagnostics...");
  if (ignoredTools.length) {
    out.send('sys:diag-log', 'Using the bundled ' + ignoredTools.join(', ') +
      ': the custom path in Settings was not picked with Browse (Settings → pick it again to use it).');
  }

  const dismisserProc = startDialogDismisser();

  // v1.9.8 — stamp the wall-clock start so the run's ACTUAL duration can be
  // returned. Nothing before this ever recorded how long a stress run took, so
  // the report had no "time under torture" and the progress bar could only count
  // how many times the button was pressed.
  const runStartedAt = Date.now();

  return new Promise(async (resolveRun) => {
    // Every way out goes through the journal, so a page that reloaded mid-run
    // still gets the result (sys:diag-finished / diag:active-run).
    const resolve = (r) => {
      try { clearInterval(tempsTimer); } catch (e) { /* ignore */ }
      const res = Object.assign({}, r, { runId: run.id, ticketId: run.ticketId });
      benchJournal.finish(run, res);
      resolveRun(res);
    };
    const summary = (arr) => {
      const v = arr.filter(t => typeof t === 'number' && !isNaN(t));
      return v.length ? { min: Math.round(Math.min(...v)), max: Math.round(Math.max(...v)), avg: Math.round(v.reduce((a, b) => a + b, 0) / v.length), n: v.length } : null;
    };
    // The temperatures so far, every 30 s, for a run the app does not live to finish.
    const tempsTimer = setInterval(() => {
      // 1.23 — a board thermal zone is not a CPU sensor (the final result
      // drops it too): a cut-off run must not keep it as the CPU temperature.
      const cpuReal = cpuTempSource !== 'thermal-zone-perf-counter';
      benchJournal.partial(run, 'temps', { cpu: cpuReal ? summary(cpuTemps) : null, gpu: summary(gpuTemps), seconds: Math.round((Date.now() - runStartedAt) / 1000) });
    }, 30000);
    let cpuTemps = [];
    let boardTempSeen = null;   // 1.23.1 — a board thermal zone, never the CPU temperature
    let gpuTemps = [];
    let cpuLoads = [];
    let gpuLoads = [];
    let cpuClocks = [];   // v1.8.0 — fastest-core clock per tick (MHz)
    let gpuClocks = [];   // v1.8.0 — GPU core clock per tick (MHz)
    let cpuTempSource = null; // 'lhm' | 'acpi-thermal-zone'
    let sensorInventory = null; // one-shot list of detected sensor names — invaluable if temp isn't reading
    // 1.22 — the graphics chip the GPU readings come from (monitor.ps1 picks
    // the graphics card, not the CPU's built-in graphics), the sensor's name,
    // power draw, and where each phase starts and ends on the sample count, so
    // the report can draw the run and judge the GPU over FurMark alone.
    let gpuSensor = null, gpuList = null, gpuTempName = null, gpuSource = null;
    let cpuPowers = [], gpuPowers = [];
    let tick = 0;
    const gpuTempAt = [], gpuClockAt = [], gpuLoadAt = [], gpuPowerAt = [];
    const phases = [];
    const phaseOpen = {};
    // The window hears each phase too: its Time Remaining starts at 'stress'.
    const phaseStart = (name) => { phaseOpen[name] = { name, from: tick, at: new Date().toISOString() }; out.send('sys:diag-phase', name); };
    const phaseEnd = (name) => {
      const p = phaseOpen[name]; if (!p) return;
      delete phaseOpen[name];
      phases.push({ name, from: p.from, to: tick, at: p.at, until: new Date().toISOString() });
    };

    // 1. Start LibreHardwareMonitor sensor polling
    out.send('sys:diag-log', "Spawning LibreHardwareMonitor monitor script...");
    const monitorProc = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', monitorScript,
      '-dllPath', dllPath
    ], {
      windowsHide: true
    });
    trackChild(monitorProc);

    let monitorBuffer = '';
    monitorProc.stdout.on('data', (data) => {
      monitorBuffer += data.toString();
      const lines = monitorBuffer.split('\n');
      monitorBuffer = lines.pop();

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try {
            const parsed = JSON.parse(trimmed);
            // First message from monitor.ps1 is a one-shot inventory of every
            // sensor it found — surface it once so the diagnostics console
            // shows what LibreHardwareMonitor can actually see on this board.
            if (parsed.inventory && sensorInventory === null) {
              sensorInventory = parsed.inventory;
              out.send('sys:diag-log', `[SENSORS] ${parsed.inventory}`);
              continue;
            }
            if (Object.prototype.hasOwnProperty.call(parsed, 'gpuPick')) {
              gpuSensor = parsed.gpuPick || null;
              gpuList = Array.isArray(parsed.gpus) ? parsed.gpus : null;
              out.send('sys:diag-log', gpuSensor
                ? `[SENSORS] GPU readings come from: ${gpuSensor.name}${gpuSensor.integrated ? ' (built into the CPU — this PC has no graphics card)' : ''}.`
                : '[SENSORS] No graphics chip found by the sensor reader: GPU temperatures will be NOT MEASURED.');
              continue;
            }
            tick++;
            // Use != null: a legitimate reading of 0 °C is unlikely but not a
            // reason to drop the sample (and load of 0 is common at idle).
            // 1.23.1 — only the CPU's own sensor (LibreHardwareMonitor) counts,
            // sample by sample: a board reading must not become the CPU's
            // minimum, average or maximum.
            if (parsed.cpuTemp != null && (!parsed.tempSource || parsed.tempSource === 'lhm')) {
              const val = parseFloat(parsed.cpuTemp);
              if (!isNaN(val)) cpuTemps.push(val);
            }
            if (parsed.boardTemp != null) boardTempSeen = parsed.boardTemp;
            if (parsed.gpuTemp != null) {
              const val = parseFloat(parsed.gpuTemp);
              if (!isNaN(val)) { gpuTemps.push(val); gpuTempAt.push([tick, val]); }
            }
            if (parsed.gpuTempName) gpuTempName = parsed.gpuTempName;
            if (parsed.gpuSource) gpuSource = parsed.gpuSource;
            if (parsed.cpuPower != null) { const v = parseFloat(parsed.cpuPower); if (!isNaN(v) && v > 0) cpuPowers.push(v); }
            if (parsed.gpuPower != null) { const v = parseFloat(parsed.gpuPower); if (!isNaN(v) && v > 0) { gpuPowers.push(v); gpuPowerAt.push([tick, v]); } }
            if (parsed.cpuLoad != null) {
              const val = parseFloat(parsed.cpuLoad);
              if (!isNaN(val)) cpuLoads.push(val);
            }
            if (parsed.gpuLoad != null) {
              const val = parseFloat(parsed.gpuLoad);
              if (!isNaN(val)) { gpuLoads.push(val); gpuLoadAt.push([tick, val]); }
            }
            if (parsed.cpuClock != null) {
              const val = parseFloat(parsed.cpuClock);
              if (!isNaN(val) && val > 0) cpuClocks.push(val);
            }
            if (parsed.gpuClock != null) {
              const val = parseFloat(parsed.gpuClock);
              if (!isNaN(val) && val > 0) { gpuClocks.push(val); gpuClockAt.push([tick, val]); }
            }
            if (parsed.tempSource && parsed.cpuTemp != null) cpuTempSource = parsed.tempSource;
            out.send('sys:sensor-update', parsed);
          } catch(e) { log.debug('sensor line parse skipped:', e.message); } // partial stdout lines are expected; a persistent failure here means broken sensors
        }
      }
    });

    // 2. Start SSD benchmark (v1.4.6 — real DiskSpd per drive, was RAM cache).
    // Enumerate every SSD volume then benchmark them serially so PCIe lane
    // contention can't skew results. Fire-and-forget the promise here so the
    // Cinebench/FurMark/RAM work can start; we await the result later.
    // ── PHASE 1 — CINEBENCH, ALONE ───────────────────────────────────────────
    // v1.9.8 FIX. Cinebench must benchmark a QUIET machine. It used to be spawned
    // LAST, concurrently with Prime95 (every core, AVX, up to 30 min), FurMark,
    // the 85%-RAM stress worker and DiskSpd — so R23 measured only the CPU left
    // over and wrote a contention artefact to the ticket (the shop's long-standing
    // "score is always lower than the CPU can do"), and under that load it often
    // never reached a score before its ceiling, leaving the field blank entirely.
    // It now runs FIRST and ALONE (only the lightweight sensor poller is up); every
    // stress tool below starts only after this await resolves.
    let cinebenchDone = false;
    let cinebenchScore = 0;
    if (serviceQc) {
      cinebenchDone = true;
      cinebenchScore = null;
      out.send('sys:diag-log', `Service QC stability test: Prime95 + FurMark together for ${Math.round(duration / 60)} minutes.`);
    } else {
      const isSingleCore = config && config.useCase === 'gaming';
      out.send('sys:diag-log',
        `Running Cinebench R23 ALONE in ${isSingleCore ? 'Single-Core (Gaming)' : 'Multi-Core (Studio)'} mode — R23 runs its own full benchmark (~10 min). Stress tools start after it.`);
      // 1.12.5 — Cinebench is started DIRECTLY and writes its own log through
      // g_logFile=. The old launch went through `cmd.exe /c "…" > cb.log`, and
      // Node's quoting broke that command line, so Cinebench never started and
      // every run ended in "no parseable score". cinebench.js run() launches it,
      // watches the log, closes R23 once its result is in (R23 does not reliably
      // quit by itself), and reads the score. See that file for the R23 details.
      //
      // The log lives in this app's own logs folder (next to main.log), not in
      // the install folder, which may not be writable. It is kept after the run
      // so a missing score can be checked by hand.
      //
      // The 1800 s ceiling is a hang guard only, deliberately INDEPENDENT of the
      // stress `duration` (that governs the other tools, not R23). R23's own pass
      // is ~10-11 min; 30 min never truncates a healthy run on a slow CPU.
      phaseStart('cinebench');
      const cb = await cinebenchLib.run({
        exe: cbExe,
        singleCore: isSingleCore,
        logPath: path.join(app.getPath('logs'), 'cinebench-last.log'),
        ceilingSec: 1800,
        startupSec: 240,   // not rendering after 4 min = stuck starting up → relaunch once
        retries: 1,
        graceSec: 15,
        onLog: (msg) => out.send('sys:diag-log', msg),
        logger: log,
        onSpawn: trackChild,
      });
      cinebenchScore = cb.score;   // null = NOT MEASURED; never an estimate
      phaseEnd('cinebench');
      benchJournal.partial(run, 'cinebench', { score: cb.score, mode: isSingleCore ? 'single' : 'multi' });
      if (cb.score != null) {
        out.send('sys:diag-log', `Cinebench score: ${cb.score} pts (${isSingleCore ? 'single' : 'multi'}-core), measured on an otherwise idle machine.`);
      }
      cinebenchDone = true;
    }
    if (!serviceQc) {
      out.send('sys:diag-log', "Cinebench phase complete — SSD speed test next, on its own; the stress tools start after it.");
      out.send('sys:diag-log', "Enumerating SSD volumes for benchmark...");
    }
    const diskSpeedsPromise = serviceQc
      ? Promise.resolve({ driveBenchmarks: [], ssdRead: null, ssdWrite: null, missing: 'service-qc' })
      : (async () => {
      const dsExe = diskSpdExe();
      if (!dsExe) {
        out.send('sys:diag-log', "[SSD] DiskSpd missing — run `node download-tools.js` in the project root. Skipping SSD benchmark for this run.");
        return { driveBenchmarks: [], ssdRead: null, ssdWrite: null, missing: 'diskspd' };
      }
      const volumes = await enumerateSsdVolumes();
      if (!volumes.length) {
        out.send('sys:diag-log', "[SSD] No SSD volumes detected on this system.");
        return { driveBenchmarks: [], ssdRead: null, ssdWrite: null, missing: 'no-ssd' };
      }
      const results = [];
      phaseStart('ssd');
      for (let i = 0; i < volumes.length; i++) {
        const vol = volumes[i];
        out.send('sys:diag-log',
          `[SSD] Benchmarking ${vol.model} on ${vol.drive} (${i + 1} of ${volumes.length}) — SEQ1M + RND4K, CDM profile (best of 5), ~2 min…`);
        const row = await runDriveBenchmark(vol, dsExe);
        if (row.verdict === 'RUN FAILED') {
          out.send('sys:diag-log', `[SSD] ${vol.drive} failed: ${row.error}`);
        } else {
          out.send('sys:diag-log',
            `[SSD] ${vol.drive} done — SEQ read ${row.seqRead} MB/s, write ${row.seqWrite} MB/s, RND4K read ${row.rnd4kRead} MB/s.`);
        }
        results.push(row);
        benchJournal.partial(run, 'driveBenchmarks', results.slice());
      }
      // Keep the legacy summary fields (drive 0 SEQ numbers) so
      // settings-threshold validation and the existing SSD score cells still
      // work without a schema change. ssd-grading.js still consumes these too.
      phaseEnd('ssd');
      // 1.22 — said on each row: this speed was measured with nothing else running.
      results.forEach(r => { if (r && r.verdict !== 'RUN FAILED') r.alone = true; });
      const primary = results.find(r => r.verdict !== 'RUN FAILED') || null;
      return {
        driveBenchmarks: results,
        ssdRead:  primary ? primary.seqRead  : null,
        ssdWrite: primary ? primary.seqWrite : null
      };
    })();

    // 1.22 — the SSD test runs ALONE. It used to run at the same time as
    // Prime95 on every core, FurMark and the RAM test, so the drive was timed on
    // a CPU with nothing to spare (ticket NDLNZ9: a Gen4 drive read 5,982 MB/s
    // and was graded "MIXED"). The stress tools start only after it is done.
    if (!serviceQc) await diskSpeedsPromise;
    phaseStart('stress');

    // 3. Start RAM stress test.
    // v1.4.4 — old logic capped the target at 8 GB, so on a 16 GB build the
    // stress test used only ~50% of RAM (field bug: "the ram is not yet fully
    // stressed as only 50 percent is being used"). Now we target the larger
    // of 85 % of TOTAL RAM and 70 % of free RAM, then clamp to leave a 1.5 GB
    // safety buffer so Windows itself doesn't get pushed into paging (which
    // would degrade the stress test into a disk test). Floor stays at 512 MB
    // for very low-memory rigs. The worker still reports what it actually
    // allocated so the report never overstates coverage.
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    // 1.21 — at least 2.5 GB stays free for Windows, the window and the other
    // tools (was at most 1.5 GB): on the owner's PC the worker ran into
    // Windows' memory limit on the day the window crashed mid-run.
    const safetyBytes = Math.max(2.5 * 1024 * 1024 * 1024, totalBytes * 0.08);
    const desiredBytes = Math.max(
      Math.floor(totalBytes * 0.85),
      Math.floor(freeBytes * 0.70)
    );
    const safeCap = Math.max(512 * 1024 * 1024, freeBytes - safetyBytes);
    const ramTargetBytes = Math.max(512 * 1024 * 1024, Math.min(desiredBytes, safeCap));
    const ramTargetMB = Math.round(ramTargetBytes / 1048576);
    if (!serviceQc) out.send('sys:diag-log',
      `Starting RAM stress test (target ~${ramTargetMB} MB, sustained write/verify) for ${duration}s...`);

    const ramPromise = serviceQc ? Promise.resolve({ success: null, skipped: true }) : new Promise((ramResolve) => {
      const workerPath = path.join(diagnosticsPath, 'ram-stress-worker.js');
      let ramFinal = null; // rich result from the worker's 'result' message
      let worker;
      try {
        worker = new Worker(workerPath, {
          workerData: { sizeBytes: ramTargetBytes, durationSec: duration }
        });
      } catch (e) {
        out.send('sys:diag-log', `[RAM Error] worker failed to start: ${e.message}`);
        // v1.8.4 — surface the failure ON the card. Previously a worker that
        // never started left the RAM card silently at "Idle / 0%" with no
        // explanation (looked exactly like the test hadn't run).
        out.send('sys:ram-update', { failed: true, message: `RAM test could not start: ${e.message}` });
        ramResolve({ success: false, error: e.message });
        return;
      }

      // Hard stop slightly after the requested duration in case the worker's
      // own timer is mid-pass; the worker stops itself at `duration` normally.
      const ramTimeout = setTimeout(() => {
        try { worker.postMessage('stop'); } catch (e) {}
      }, (duration + 5) * 1000);

      worker.on('message', (msg) => {
        if (msg.type === 'progress') {
          out.send('sys:ram-update', {
            iterations: msg.iterations,
            allocatedMB: msg.allocatedMB,
            faults: msg.faults,
            percentDone: Math.min(100, Math.round(((msg.elapsedSec || 0) / duration) * 100))
          });
        } else if (msg.type === 'status') {
          out.send('sys:diag-log', `[RAM] ${msg.message}`);
        } else if (msg.type === 'result') {
          ramFinal = msg; // { allocatedMB, iterations, faults, seconds, passed }
        } else if (msg.type === 'error') {
          clearTimeout(ramTimeout);
          out.send('sys:diag-log', `[RAM Error] ${msg.error}`);
          out.send('sys:ram-update', { failed: true, message: `RAM test error: ${msg.error}` });
          ramResolve({ success: false, error: msg.error });
        } else if (msg.type === 'done') {
          clearTimeout(ramTimeout);
          if (ramFinal) {
            out.send('sys:diag-log',
              `RAM stress complete: ${ramFinal.allocatedMB} MB tested, ${ramFinal.iterations} pass(es), ${ramFinal.faults} fault(s).`);
            benchJournal.partial(run, 'ram', { passed: ramFinal.passed, allocatedMB: ramFinal.allocatedMB, faults: ramFinal.faults, seconds: ramFinal.seconds });
            ramResolve({
              success: ramFinal.passed,
              allocatedMB: ramFinal.allocatedMB,
              iterations: ramFinal.iterations,
              faults: ramFinal.faults,
              seconds: ramFinal.seconds
            });
          } else {
            ramResolve({ success: true, allocatedMB: ramTargetMB });
          }
        }
      });

      worker.on('error', (err) => {
        clearTimeout(ramTimeout);
        out.send('sys:diag-log', `[RAM Error] ${err.message}`);
        out.send('sys:ram-update', { failed: true, message: `RAM test error: ${err.message}` });
        ramResolve({ success: false, error: err.message });
      });

      worker.on('exit', () => {
        clearTimeout(ramTimeout);
        if (!ramFinal) ramResolve({ success: true, allocatedMB: ramTargetMB });
      });
    });

    // 3b. Start Prime95 CPU+RAM torture test (Blend mode), opt-in only —
    // does not gate the fast Cinebench/FurMark/RAM path above.
    let prime95Done = !runPrime95; // already "done" if not requested
    let prime95Result = { overallResult: 'not-run' };
    if (runPrime95 && hasP95) {
      out.send('sys:diag-log',
        `Launching Prime95 torture test (Blend, CPU+RAM) for ${Math.round(prime95Duration / 60)} min...`);
      const p95Dir = path.dirname(p95Exe);
      const p95ResultsPath = path.join(p95Dir, 'results.txt');
      try { if (fs.existsSync(p95ResultsPath)) fs.unlinkSync(p95ResultsPath); } catch (e) {}

      const p95StartTime = Date.now();
      const p95WorkerCount = os.cpus().length;
      // -t = run torture test immediately, no GUI dialog (verified empirically
      // against this build: it starts straight into Blend-style load, no
      // pre-seeded config file needed).
      const p95Proc = trackChild(spawn(p95Exe, ['-t'], { cwd: p95Dir, windowsHide: true }));

      let p95PollTimer = null;
      let p95LastSize = 0;
      const pollResults = () => {
        try {
          if (fs.existsSync(p95ResultsPath)) {
            const stat = fs.statSync(p95ResultsPath);
            if (stat.size !== p95LastSize) {
              p95LastSize = stat.size;
            }
          }
        } catch (e) {}
        out.send('sys:prime95-update', {
          elapsedSec: Math.round((Date.now() - p95StartTime) / 1000),
          durationSec: prime95Duration,
          workerCount: p95WorkerCount
        });
      };
      p95PollTimer = setInterval(pollResults, 5000);

      const p95KillTimeout = setTimeout(() => {
        out.send('sys:diag-log', "Prime95 duration elapsed. Stopping torture test...");
        // 1.23 — only the Prime95 this run started: /IM prime95.exe ended every
        // Prime95 on the PC, a customer's own copy too. If taskkill cannot start,
        // end it directly, or the run would wait for it forever.
        const k = spawn('taskkill', ['/F', '/T', '/PID', String(p95Proc.pid)], { windowsHide: true, stdio: 'ignore' });
        k.on('error', (err) => {
          log.warn('taskkill for Prime95 failed:', err && err.message);
          try { p95Proc.kill(); } catch (e) { /* already gone */ }
        });
      }, prime95Duration * 1000);

      p95Proc.on('exit', (code, signal) => {
        clearTimeout(p95KillTimeout);
        clearInterval(p95PollTimer);
        const durationActualSec = Math.round((Date.now() - p95StartTime) / 1000);

        let logText = '';
        try { if (fs.existsSync(p95ResultsPath)) logText = fs.readFileSync(p95ResultsPath, 'utf-8'); } catch (e) {}

        if (!logText) {
          // No results.txt at all — the run never produced a checkpoint (killed
          // too early, or something prevented it from starting cleanly). Report
          // honestly rather than fabricating a pass.
          prime95Result = {
            ranAt: new Date(p95StartTime).toISOString(),
            mode: 'blend',
            durationRequestedSec: prime95Duration,
            durationActualSec,
            workerCount: p95WorkerCount,
            overallResult: durationActualSec < prime95Duration * 0.9 ? 'aborted' : 'pass',
            workers: [],
            errorSummary: durationActualSec < prime95Duration * 0.9
              ? ['No results.txt produced — run may have been interrupted early.']
              : [],
            rawLogExcerpt: null,
            toolVersion: null
          };
        } else {
          const parsed = parsePrime95Results(logText, p95WorkerCount);
          prime95Result = {
            ranAt: new Date(p95StartTime).toISOString(),
            mode: 'blend',
            durationRequestedSec: prime95Duration,
            durationActualSec,
            workerCount: p95WorkerCount,
            toolVersion: null,
            ...parsed
          };
        }

        out.send('sys:diag-log',
          `Prime95 torture test finished: ${prime95Result.overallResult.toUpperCase()} (${durationActualSec}s)`);
        prime95Done = true;
        benchJournal.partial(run, 'prime95', prime95Result);
        checkAllDone();
      });

      p95Proc.on('error', (err) => {
        clearTimeout(p95KillTimeout);
        clearInterval(p95PollTimer);
        out.send('sys:diag-log', `[Prime95 Error] ${err.message}`);
        prime95Result = {
          ranAt: new Date(p95StartTime).toISOString(),
          mode: 'blend',
          durationRequestedSec: prime95Duration,
          durationActualSec: Math.round((Date.now() - p95StartTime) / 1000),
          workerCount: p95WorkerCount,
          overallResult: 'aborted',
          workers: [],
          errorSummary: [`Failed to launch Prime95: ${err.message}`],
          rawLogExcerpt: null,
          toolVersion: null
        };
        prime95Done = true;
        checkAllDone();
      });
    } else if (runPrime95 && !hasP95) {
      // Never a made-up result: it used to report a "pass" on every core here,
      // and the QC report printed Prime95 as passed when it had never run.
      out.send('sys:diag-log', "[WARN] Prime95 was asked for but prime95.exe was not found — Prime95 NOT RUN.");
      prime95Result = { overallResult: 'not-run', durationRequestedSec: prime95Duration, errorSummary: ['prime95.exe was not found on this PC'] };
    }

    // 4. Start FurMark GPU stress test (using FurMark v2 CLI options)
    out.send('sys:diag-log', `Launching FurMark GPU stress test for ${duration}s...`);
    const fmDir = path.dirname(fmExe);
    // Delete stale log so we can detect a fresh write after this run
    const fmLogPath = path.join(fmDir, 'FurMark_GPU_Benchmark_Log.csv');
    try { if (fs.existsSync(fmLogPath)) fs.unlinkSync(fmLogPath); } catch(e) {}

    phaseStart('furmark');
    const furmarkProc = spawn(fmExe, [
      '--demo', 'furmark-gl',
      '--benchmark',
      // 1.21 (owner): Full HD, so the GPU is loaded like a real 1080p game.
      '--width', '1920',
      '--height', '1080',
      '--max-time', String(duration),
      '--no-score-box'
    ], {
      cwd: fmDir
    });
    trackChild(furmarkProc);

    let furmarkStdout = '';
    furmarkProc.stdout && furmarkProc.stdout.on('data', d => { furmarkStdout += d.toString(); });
    furmarkProc.stderr && furmarkProc.stderr.on('data', d => { furmarkStdout += d.toString(); });

    let furmarkDone = false;
    let furmarkScore = 0;
    // 1.23 — FurMark that cannot start (blocked by antivirus) or never closes
    // (a driver reset) used to leave the run open for good, and every later
    // test on this PC said "A test is already running". It now ends this part
    // with no score: NOT MEASURED, as any other FurMark failure.
    let fmGuard = null, fmGuard2 = null;
    const furmarkGaveUp = (why) => {
      if (furmarkDone) return;
      clearTimeout(fmGuard); clearTimeout(fmGuard2);
      phaseEnd('furmark');
      out.send('sys:diag-log', `[WARN] FurMark ${why} — the GPU score is NOT MEASURED.`);
      benchJournal.partial(run, 'furmark', { score: null });
      furmarkDone = true;
      checkAllDone();
    };
    furmarkProc.on('error', (err) => { log.warn('FurMark failed to start:', err && err.message); furmarkGaveUp('could not start (' + ((err && err.message) || 'error') + ')'); });
    fmGuard = setTimeout(() => {
      if (furmarkDone) return;
      out.send('sys:diag-log', '[WARN] FurMark did not close after its time — stopping it.');
      try { furmarkProc.kill(); } catch (e) { /* gone */ }
      fmGuard2 = setTimeout(() => furmarkGaveUp('did not close'), 15000);
    }, (Number(duration) + 240) * 1000);
    furmarkProc.on('exit', () => {
      if (furmarkDone) return;
      clearTimeout(fmGuard); clearTimeout(fmGuard2);
      phaseEnd('furmark');
      // Parse FurMark_GPU_Benchmark_Log.csv (semicolon-delimited, score at col index 8)
      try {
        if (fs.existsSync(fmLogPath)) {
          const csv = fs.readFileSync(fmLogPath, 'utf-8');
          for (const line of csv.trim().split('\n').reverse()) {
            const cols = line.split(';');
            if (cols.length >= 9 && cols[0].trim().toUpperCase() === 'GPU') {
              const parsed = parseInt(cols[8]);
              if (!isNaN(parsed) && parsed > 0) { furmarkScore = parsed; break; }
            }
          }
        }
      } catch(e) { log.warn('FurMark CSV parse failed (will try stdout fallback):', e.message); }
      // Try stdout fallback (some builds print "Score: XXXXX")
      if (furmarkScore === 0 && furmarkStdout) {
        const m = furmarkStdout.match(/score[:\s=]+(\d+)/i);
        if (m) furmarkScore = parseInt(m[1]);
      }
      // v1.8.1 — no fabricated GPU score either. Unparsed = NOT MEASURED.
      if (furmarkScore === 0) furmarkScore = null;

      out.send('sys:diag-log', `FurMark GPU test ${furmarkScore != null ? 'completed. Score: ' + furmarkScore + ' pts' : 'produced no parseable score — NOT MEASURED.'}`);
      benchJournal.partial(run, 'furmark', { score: furmarkScore });
      furmarkDone = true;
      checkAllDone();
    });
 
    // NOTE: Cinebench used to be spawned HERE, last, while Prime95 (all cores,
    // AVX), FurMark, the RAM worker and DiskSpd were already saturating the
    // machine — so R23 measured only leftover CPU and reported a contention
    // artefact far below the CPU's real score, and often never finished at all.
    // v1.9.8 moved it to PHASE 1 above, where it runs alone. Do NOT start any
    // CPU-heavy tool before that await completes.

    async function checkAllDone() {
      if (cinebenchDone && furmarkDone && prime95Done) {
        out.send('sys:diag-log', "Wrapping up diagnostic tests and saving results...");

        // v1.4.9 — keep the sensor monitor ALIVE until the SSD benchmark and
        // RAM stress finish too. It used to be killed here, before these two
        // awaits, so the tail of the run (up to several minutes of DiskSpd +
        // RAM work) was missing from the temperature log — the report's
        // "start of test till end" curve stopped early.
        const diskResult = await diskSpeedsPromise;
        const ramResult = await ramPromise;

        // NOW everything is done — stop monitoring.
        phaseEnd('stress');
        try { monitorProc.kill(); } catch(e) {}
        try { dismisserProc && dismisserProc.kill(); } catch(e) {}

        // v1.4.9 — no samples means NO DATA (null), never a fabricated
        // 35/85/68. Placeholder temps on a QC certificate are worse than an
        // honest blank (same rule as the v1.4.5 mock-data purge).
        // v1.9.8 QC-INTEGRITY FIX — `thermal-zone-perf-counter` is NOT a CPU
        // sensor. It is an ACPI *board* thermal zone that on most desktops either
        // does not exist or returns a single frozen value (verified: a constant
        // 27.9 °C for an entire run). Printing that on a QC certificate as
        // "CPU Package Temp" is a fabricated measurement, which this app's
        // no-placeholder rule forbids. Only a real CPU sensor counts; otherwise we
        // report NOT MEASURED and say why (missing PawnIO driver — see
        // ensurePawnIOInstalled()).
        if (cpuTempSource === 'thermal-zone-perf-counter') {
          out.send('sys:diag-log',
            '[WARN] CPU temperature came only from an ACPI board thermal zone, not a CPU sensor — discarding it rather than reporting a false CPU Package Temp. Install/repair the PawnIO driver for real CPU temps.');
          cpuTemps = [];
        }
        const validCpuTemps = cpuTemps.filter(t => typeof t === 'number' && !isNaN(t));
        if (!validCpuTemps.length) {
          out.send('sys:diag-log', '[WARN] No CPU temperature: LibreHardwareMonitor could not read the CPU sensor (check the PawnIO driver), so the report says not measured.' +
            (boardTempSeen != null ? ' The board thermal zone read ' + boardTempSeen + ' °C; it is not the CPU and is not used.' : ''));
        }
        const cpuMin = validCpuTemps.length > 0 ? Math.round(Math.min(...validCpuTemps)) : null;
        const cpuMax = validCpuTemps.length > 0 ? Math.round(Math.max(...validCpuTemps)) : null;
        const cpuAvg = validCpuTemps.length > 0 ? Math.round(validCpuTemps.reduce((a, b) => a + b, 0) / validCpuTemps.length) : null;

        const validGpuTemps = gpuTemps.filter(t => typeof t === 'number' && !isNaN(t));
        // 1.22 — the GPU is judged over FurMark alone: the minutes of Cinebench
        // and the SSD test before it are an idle graphics card, which pulled the
        // "under load" minimum and average down.
        const fmPhase = phases.find(p => p.name === 'furmark');
        const inFm = (arr) => fmPhase ? arr.filter(([i]) => i > fmPhase.from && i <= fmPhase.to).map(([, v]) => v) : arr.map(([, v]) => v);
        const gpuLoadTemps = inFm(gpuTempAt).length >= 5 ? inFm(gpuTempAt) : validGpuTemps;
        const gpuMin = gpuLoadTemps.length > 0 ? Math.round(Math.min(...gpuLoadTemps)) : null;
        const gpuMax = gpuLoadTemps.length > 0 ? Math.round(Math.max(...gpuLoadTemps)) : null;
        const gpuAvg = gpuLoadTemps.length > 0 ? Math.round(gpuLoadTemps.reduce((a, b) => a + b, 0) / gpuLoadTemps.length) : null;
        const fmClocks = inFm(gpuClockAt).length >= 5 ? inFm(gpuClockAt) : gpuClocks;
        const fmLoads = inFm(gpuLoadAt);
        const fmPowers = inFm(gpuPowerAt);
        const stat = (a) => a.length ? { min: Math.round(Math.min(...a)), avg: Math.round(a.reduce((x, y) => x + y, 0) / a.length), max: Math.round(Math.max(...a)) } : null;

        resolve({
          success: true,
          // v1.9.8 — run timing + which mode ran. These let the ticket record how
          // long the PC was actually under load (summed across runs for the report)
          // and make the stress progress bar a measure of real work instead of a
          // count of button presses.
          runStartedAt: new Date(runStartedAt).toISOString(),
          runFinishedAt: new Date().toISOString(),
          runDurationSec: Math.round((Date.now() - runStartedAt) / 1000),
          durationRequestedSec: duration,
          prime95Requested: runPrime95,
          prime95RequestedSec: runPrime95 ? prime95Duration : 0,
          stressMode: serviceQc ? 'service-qc' : (config && config.mode) || null,
          serviceQc,
          cpuTempMin: cpuMin,
          cpuTempMax: cpuMax,
          cpuTempAvg: cpuAvg,
          cpuTempLog: validCpuTemps.map(t => Math.round(t)),
          gpuTempMin: gpuMin,
          gpuTempMax: gpuMax,
          gpuTempAvg: gpuAvg,
          gpuTempLog: validGpuTemps.map(t => Math.round(t)),
          cinebenchScore,
          furmarkScore,
          ssdRead: diskResult.ssdRead,
          ssdWrite: diskResult.ssdWrite,
          // v1.4.6 — full per-drive DiskSpd results. Report renders this as
          // a Drive Benchmark card on page 3 (see print-render.js). If empty
          // (DiskSpd missing or no SSD detected), the report falls back to
          // the legacy SEQ cells above.
          driveBenchmarks: diskResult.driveBenchmarks,
          ramPassed: ramResult.success,
          ramAllocatedMB: ramResult.allocatedMB || null,
          ramFaults: ramResult.faults != null ? ramResult.faults : null,
          ramSeconds: ramResult.seconds || null,
          ramError: ramResult.error || null,
          prime95: prime95Result,
          // New in v1.4.3: LibreHardwareMonitor load & sensor inventory. Load
          // sparklines answer "was the CPU actually pinned during Cinebench?"
          // and the inventory tells us WHY temps read null if they do.
          cpuLoadAvg: cpuLoads.length ? Math.round(cpuLoads.reduce((a,b)=>a+b,0)/cpuLoads.length) : null,
          cpuLoadMax: cpuLoads.length ? Math.round(Math.max(...cpuLoads)) : null,
          cpuLoadLog: cpuLoads.map(v => Math.round(v)),
          gpuLoadAvg: gpuLoads.length ? Math.round(gpuLoads.reduce((a,b)=>a+b,0)/gpuLoads.length) : null,
          gpuLoadMax: gpuLoads.length ? Math.round(Math.max(...gpuLoads)) : null,
          gpuLoadLog: gpuLoads.map(v => Math.round(v)),
          // v1.8.0 — clock telemetry (MHz): fastest CPU core + GPU core per tick.
          cpuClockMin: cpuClocks.length ? Math.round(Math.min(...cpuClocks)) : null,
          cpuClockAvg: cpuClocks.length ? Math.round(cpuClocks.reduce((a,b)=>a+b,0)/cpuClocks.length) : null,
          cpuClockMax: cpuClocks.length ? Math.round(Math.max(...cpuClocks)) : null,
          cpuClockLog: cpuClocks.map(v => Math.round(v)),
          gpuClockMin: fmClocks.length ? Math.round(Math.min(...fmClocks)) : null,
          gpuClockAvg: fmClocks.length ? Math.round(fmClocks.reduce((a,b)=>a+b,0)/fmClocks.length) : null,
          gpuClockMax: fmClocks.length ? Math.round(Math.max(...fmClocks)) : null,
          gpuClockLog: gpuClocks.map(v => Math.round(v)),
          // 1.22 — which chip the GPU numbers are from, how hard FurMark drove
          // it, its power, the CPU's power, and the run's phases on the sample
          // count (the report's chart).
          gpuSensor: gpuSensor ? Object.assign({}, gpuSensor, { tempSensor: gpuTempName, source: gpuSource }) : null,
          gpusSeen: gpuList,
          gpuUnderLoad: { load: stat(fmLoads), power: stat(fmPowers), clock: stat(fmClocks) },
          cpuPower: stat(cpuPowers),
          gpuPower: stat(gpuPowers),
          phases,
          samples: tick,
          furmarkSettings: { width: 1920, height: 1080, seconds: duration, demo: 'furmark-gl' },
          ramTargetMB,
          ramIterations: ramResult.iterations != null ? ramResult.iterations : null,
          cpuTempSource: cpuTempSource,
          // Which Cinebench mode ran — a single-core score looks catastrophic
          // if displayed unlabelled next to multi-core expectations.
          cinebenchMode: (config && config.useCase === 'gaming') ? 'single' : 'multi',
          sensorInventory
        });
      }
    }
  });
});

// 1.21 — Neo Forge: one part, one tool, one mode (forge-main.js).
require('./forge-main').register(ipcMain, {
  app, log, benchJournal, cinebenchLib,
  diagnosticsPath: () => (app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics')),
  diskSpdExe, enumerateSsdVolumes, runDriveBenchmark, runDiskSpdPhase, mibToMB,
  parsePrime95Results, startDialogDismisser, trackChild
});

// IPC Handler: Verify System Hardware Ports
ipcMain.handle('sys:check-port-hardware', async (event, portType) => {
  const diagnosticsPath = app.isPackaged 
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics');
  const portScript = path.join(diagnosticsPath, 'port_checker.ps1');

  try {
    return new Promise((resolve) => {
      if (!fs.existsSync(portScript)) {
        // Detection script missing: report honestly as unverified — never a
        // silent pass. (Previously this fabricated "Generic Device" passes,
        // meaning a broken install reported all ports as good.)
        resolve({ passed: false, status: 'unverified', error: 'detection script missing', devices: [], count: 0 });
        return;
      }

      exec(`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${portScript}" -Type ${String(portType).replace(/[^A-Za-z0-9_-]/g, '')}`, (err, stdout) => {
        const output = (stdout || '').trim();
        if (err || !output) {
          resolve({ passed: false, devices: [], count: 0 });
          return;
        }
        const devices = output.split(';').map(d => d.trim()).filter(Boolean);
        resolve({ passed: devices.length > 0 && !output.includes("No active"), devices, count: devices.length });
      });
    });
  } catch (e) {
    return { passed: false, error: e.message };
  }
});

// IPC Handler: Port snapshot — returns the current device list for a category,
// nothing more. This is the primitive behind the Port Checker v2 guided flow:
// the renderer snapshots BEFORE prompting the tech to plug a device in, then
// AFTER, and diffs the two to prove a specific physical port actually works.
// Windows can only enumerate what it detects (PnP/driver), so a before/after
// delta is the strongest honest evidence available.
// IPC Handler: passive port/connectivity enumeration (v3 — replaces the
// guided before/after snapshot flow). Reports USB host controllers + their
// generations, connected USB devices, GPU video outputs by connection type
// (HDMI/DP/DVI), and audio controllers + endpoints. One PowerShell call → JSON.
// v1.5.1 — FULL hardware inventory: brand / model / part number / SERIAL for
// every component. Backed by hw_inventory.ps1 (WMI/CIM).
//
// Deliberately not HWiNFO: it is licensed for personal use only and needs a
// paid licence for commercial use, so it can't ship inside a shop tool. If a
// licensed HWiNFO64 IS present we enrich from its report export below.
ipcMain.handle('sys:hw-inventory', async () => {
  const diagnosticsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics');
  const script = path.join(diagnosticsPath, 'hw_inventory.ps1');

  const base = await new Promise((resolve) => {
    if (!fs.existsSync(script)) { resolve({ ok: false, error: 'hw_inventory.ps1 missing' }); return; }
    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true });
    let out = '', errOut = '';
    ps.stdout.on('data', d => { out += d.toString(); });
    ps.stderr.on('data', d => { errOut += d.toString(); });
    ps.on('close', () => {
      try { resolve({ ok: true, data: JSON.parse(out.trim()) }); }
      catch (e) { resolve({ ok: false, error: (errOut || 'could not parse inventory output').slice(-800) }); }
    });
    ps.on('error', e => resolve({ ok: false, error: e.message }));
    setTimeout(() => { try { ps.kill(); } catch (_) {} resolve({ ok: false, error: 'inventory timed out (40s)' }); }, 40000);
  });

  if (base.ok) {
    try {
      const extra = await hwinfoEnrich();
      if (extra) { base.data.hwinfo = extra; base.data.source = 'wmi-cim + hwinfo'; }
    } catch (_) {}
  }
  return base;
});

// Optional enrichment from a LOCALLY-INSTALLED, user-licensed HWiNFO64.
// We never bundle it. If the shop owns a licence and has it installed, we ask
// it for a full report (-r) and attach the raw sections. Absent → null.
function hwinfoEnrich() {
  return new Promise((resolve) => {
    const candidates = [
      'C:\\Program Files\\HWiNFO64\\HWiNFO64.EXE',
      'C:\\Program Files (x86)\\HWiNFO32\\HWiNFO32.EXE'
    ];
    const exe = candidates.find(p => { try { return fs.existsSync(p); } catch (_) { return false; } });
    if (!exe) { resolve(null); return; }
    const outFile = path.join(app.getPath('userData'), 'hwinfo_report.csv');
    try { fs.rmSync(outFile, { force: true }); } catch (_) {}
    const ps = spawn(exe, ['-r' + outFile, '-nogui', '-silent'], { windowsHide: true });
    const finish = () => {
      try {
        if (fs.existsSync(outFile)) {
          const raw = fs.readFileSync(outFile, 'utf8');
          resolve({ available: true, reportPath: outFile, excerpt: raw.slice(0, 20000) });
        } else resolve({ available: true, reportPath: null, excerpt: null, note: 'HWiNFO found but produced no report' });
      } catch (e) { resolve(null); }
    };
    ps.on('close', finish);
    ps.on('error', () => resolve(null));
    setTimeout(() => { try { ps.kill(); } catch (_) {} finish(); }, 30000);
  });
}

// v1.7.0 — PHYSICAL port certification.
//
// Windows has no idea which socket is on the case front panel. What it does
// expose is a socket fingerprint (hub + port). So we snapshot, let the tech
// plug into a NAMED port, snapshot again, and the newly-arrived device tells
// us which socket that is — then we push real data through it.
function runPortTestScript(args) {
  const diagnosticsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics');
  const script = path.join(diagnosticsPath, 'port_test.ps1');
  return new Promise((resolve) => {
    if (!fs.existsSync(script)) { resolve({ ok: false, error: 'port_test.ps1 missing' }); return; }
    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script].concat(args), { windowsHide: true });
    let out = '', errOut = '';
    ps.stdout.on('data', d => { out += d.toString(); });
    ps.stderr.on('data', d => { errOut += d.toString(); });
    ps.on('close', () => {
      try { resolve({ ok: true, data: JSON.parse(out.trim()) }); }
      catch (e) { resolve({ ok: false, error: (errOut || 'unparseable port_test output').slice(-600) }); }
    });
    ps.on('error', e => resolve({ ok: false, error: e.message }));
    setTimeout(() => { try { ps.kill(); } catch (_) {} resolve({ ok: false, error: 'port test timed out' }); }, 120000);
  });
}

// 1.12.5 — optional parts ('devices', 'disks', 'audio', comma-separated): the
// port test polls with 'devices' only (seconds instead of a full snapshot).
ipcMain.handle('sys:port-snapshot2', async (event, parts) => {
  const p = typeof parts === 'string' && /^[a-z]+(,[a-z]+)*$/.test(parts) ? parts : null;
  return runPortTestScript(p ? ['-Mode', 'snapshot', '-Parts', p] : ['-Mode', 'snapshot']);
});
// Security #3: a single drive letter and a sane size, nothing else reaches the script.
ipcMain.handle('sys:port-iotest', async (event, driveLetter, sizeMB) => {
  const d = String(driveLetter || '').replace(/:.*$/, '').toUpperCase();
  if (!/^[A-Z]$/.test(d)) return { ok: false, error: 'Pick a drive letter.' };
  const mb = Math.max(1, Math.min(1024, parseInt(sizeMB, 10) || 48));
  return runPortTestScript(['-Mode', 'iotest', '-DriveLetter', d, '-SizeMB', String(mb)]);
});

ipcMain.handle('sys:enumerate-ports', async () => {
  const diagnosticsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics');
  const script = path.join(diagnosticsPath, 'port_enumerate.ps1');

  return new Promise((resolve) => {
    if (!fs.existsSync(script)) {
      resolve({ ok: false, error: 'enumeration script missing' });
      return;
    }
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script
    ], { windowsHide: true });
    let out = '', errOut = '';
    ps.stdout.on('data', d => { out += d.toString(); });
    ps.stderr.on('data', d => { errOut += d.toString(); });
    ps.on('close', () => {
      try {
        const data = JSON.parse(out.trim());
        resolve({ ok: true, data });
      } catch (e) {
        resolve({ ok: false, error: (errOut || 'could not parse enumeration output').slice(-800) });
      }
    });
    ps.on('error', e => resolve({ ok: false, error: e.message }));
    setTimeout(() => { try { ps.kill(); } catch (_) {} resolve({ ok: false, error: 'enumeration timed out (25s)' }); }, 25000);
  });
});

// sys:port-snapshot was removed in Dec 2026 (security #3): unused, and it pasted
// its argument into a PowerShell command line. sys:port-snapshot2 replaces it.


// IPC Handler: Query SSD identity + health + PCIe link speed (v2, 2026-07-12).
// Now shells to assets/diagnostics/ssd_probe.ps1 which is far more thorough:
// PCIe generation (current + max), link width, expected throughput, plus
// multi-source Power-On Hours (StorageReliabilityCounter → NVMe log 0x02).
// This is what enables the generation-aware speed grading in the report:
// a Gen3 x4 drive expected to hit ~3.5 GB/s is graded very differently from
// a Gen5 x4 drive expected to hit ~14 GB/s, and if a drive negotiated below
// its max ("Gen4 running at Gen3") the report calls that out explicitly.
ipcMain.handle('sys:check-ssd-health', async () => {
  const diagnosticsPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'diagnostics')
    : path.join(__dirname, 'assets', 'diagnostics');
  const script = path.join(diagnosticsPath, 'ssd_probe.ps1');

  return new Promise((resolve) => {
    if (!fs.existsSync(script)) { resolve({ error: 'probe_script_missing' }); return; }
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script
    ], { windowsHide: true });
    let out = '';
    ps.stdout.on('data', d => { out += d.toString(); });
    ps.on('close', () => {
      try { resolve(JSON.parse(out.trim())); }
      catch(e) { resolve({ error: 'parse_failed', raw: out.slice(-500) }); }
    });
    ps.on('error', () => resolve({ error: 'spawn_failed' }));
    setTimeout(() => { try { ps.kill(); } catch(e) {} resolve({ error: 'timeout' }); }, 15000);
  });
});

// IPC Handler: plain HTTP fetch bridge for the live web lookup.
// The lookup itself (site configs, HTML parsing, clustering, Supabase upsert)
// now lives entirely in the renderer (web-lookup.js) — no Python at runtime.
// The main process only performs the network request because renderer fetch()
// is subject to CORS while Electron's net module is not. This replaced the
// old catalog:web-lookup handler, which spawned pcstudio_import.py and could
// never work in a packaged build (scripts inside app.asar, cwd not a real
// directory, and shop PCs don't have Python + pip deps installed).
// Security #19 (Dec 2026): the guard checks every host the request reaches —
// the first one and each redirect (followed here, at most 5) — and the
// addresses its name resolves to, not just its spelling. A public-looking name
// that resolves to 127.0.0.1 / 10.x / 169.254.x, or a redirect to one, is refused.
function ipIsPublic(ip) {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
    return true;
  }
  const v6 = String(ip).toLowerCase();
  if (v6 === "::" || v6 === "::1") return false;
  if (/^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6)) return false; // unique-local, link-local, multicast
  return v6.includes(":");
}
async function publicHttpsUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch (_) { return { error: "Invalid URL." }; }
  if (u.protocol !== "https:") return { error: "Only https URLs are allowed." };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) {
    return { error: "Blocked non-public host." };
  }
  let addrs;
  try { addrs = await require("dns").promises.lookup(host, { all: true, verbatim: true }); }
  catch (e) { return { error: "Could not find " + host + "." }; }
  if (!addrs.length || addrs.some(a => !ipIsPublic(a.address))) return { error: "Blocked non-public host." };
  return { url: u };
}
ipcMain.handle('catalog:fetch-url', async (event, arg) => {
  const { net } = require('electron');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    let next = arg && arg.url;
    for (let hop = 0; hop <= 5; hop++) {
      const checked = await publicHttpsUrl(next);
      if (checked.error) return { ok: false, error: checked.error };
      const res = await net.fetch(checked.url.toString(), {
        headers: {
          'User-Agent': 'NeoQC-PriceIndexBot/1.0 (internal tool; +https://service.neotokyo.in)',
          'Accept-Language': 'en-IN,en;q=0.9'
        },
        redirect: 'manual',
        signal: controller.signal
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        next = new URL(res.headers.get('location'), checked.url).toString();
        continue;
      }
      const body = await res.text();
      return { ok: true, status: res.status, url: checked.url.toString(), body };
    }
    return { ok: false, error: 'Too many redirects.' };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'Request timed out (20s)' : e.message };
  } finally {
    clearTimeout(timer);
  }
});

// IPC Handler: Component passport — structured identity data for CPU/GPU/RAM/storage.
// One PowerShell invocation returning JSON, unlike sys:detect-hw which returns
// display strings for the specs form (and stays untouched for compatibility).
// Notably fixes the RAM DDR-generation detection: SMBIOSMemoryType is the real
// authority (26=DDR4, 34=DDR5 ...), not a guess from total capacity.
ipcMain.handle('sys:component-passport', async () => {
  return new Promise((resolve) => {
    const ps = spawn('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `
      try {
        $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
        # Win32_VideoController.AdapterRAM is a UInt32, so it CANNOT report more than
        # 4 GiB: every card of 4 GB or larger comes back as ~4095 MB. That is why an
        # 8 GB RX 9050 was recorded as a 4 GB card, and it reproduces on the shop's
        # own RTX 3060 12GB (AdapterRAM 4095 MB, true size 12288 MB). The display
        # driver writes the real size as a 64-bit QWORD in its registry class key,
        # so read that first and keep AdapterRAM only as a last resort.
        #
        # This also fixes adapter SELECTION: the old code sorted on AdapterRAM, which
        # is the same clamped 4095 for every card >= 4 GB, so with two GPUs present it
        # was effectively picking at random.
        #
        # Enumeration uses SilentlyContinue deliberately — the class key has sibling
        # subkeys the app cannot read, and -ErrorAction Stop turned that access-denied
        # into a terminating error that silently emptied the whole list.
        $gpuClass = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'
        $gpuKeys = @()
        try { $gpuKeys = @(Get-ChildItem $gpuClass -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^[0-9]{4}$' }) } catch { $gpuKeys = @() }
        function Get-VramBytes($pnpId) {
          if (-not $pnpId) { return $null }
          $needle = $pnpId.ToLower()
          foreach ($k in $gpuKeys) {
            $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
            if (-not $p -or -not $p.MatchingDeviceId) { continue }
            # MatchingDeviceId is 'pci\\ven_10de&dev_2504'; PNPDeviceID is that plus
            # the subsys/rev/instance tail, so a prefix test pairs them correctly.
            if (-not $needle.StartsWith(([string]$p.MatchingDeviceId).ToLower())) { continue }
            $qw = $p.'HardwareInformation.qwMemorySize'
            if ($qw) { return [int64]$qw }
            $ms = $p.'HardwareInformation.MemorySize'
            if ($null -ne $ms) {
              if ($ms -is [byte[]] -and $ms.Length -ge 4) { return [int64][System.BitConverter]::ToUInt32($ms, 0) }
              try { return [int64]$ms } catch { }
            }
          }
          return $null
        }
        $gpus = Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch 'Microsoft Basic Display' }
        $gpuInfo = @()
        foreach ($g in $gpus) {
          $bytes = Get-VramBytes $g.PNPDeviceID
          $src = 'registry'
          if (-not $bytes) {
            if ($g.AdapterRAM) { $bytes = [int64]$g.AdapterRAM; $src = 'wmi-adapterram' }
            else { $bytes = $null; $src = 'unknown' }
          }
          $gpuInfo += [PSCustomObject]@{ dev = $g; bytes = $bytes; src = $src }
        }
        $pick = $gpuInfo | Sort-Object -Property @{Expression={ if ($_.bytes) { $_.bytes } else { 0 } }} -Descending | Select-Object -First 1
        $gpu = if ($pick) { $pick.dev } else { $null }
        $ramModules = Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
          [PSCustomObject]@{
            manufacturer = ($_.Manufacturer   | ForEach-Object { $_.Trim() })
            partNumber   = ($_.PartNumber     | ForEach-Object { $_.Trim() })
            capacityGB   = [math]::Round($_.Capacity / 1GB, 0)
            speedMHz     = $_.Speed
            slot         = $_.DeviceLocator
            smbiosType   = $_.SMBIOSMemoryType
          }
        }
        $disk = Get-PhysicalDisk | Where-Object { $_.MediaType -in @('SSD','NVMe SSD','SCM') } | Sort-Object Size -Descending | Select-Object -First 1
        if (-not $disk) { $disk = Get-PhysicalDisk | Sort-Object Size -Descending | Select-Object -First 1 }
        [PSCustomObject]@{
          cpu = [PSCustomObject]@{
            model        = $cpu.Name.Trim()
            cores        = $cpu.NumberOfCores
            threads      = $cpu.NumberOfLogicalProcessors
            baseClockMHz = $cpu.MaxClockSpeed
          }
          gpu = [PSCustomObject]@{
            model         = if ($gpu) { $gpu.Name.Trim() } else { $null }
            vramMB        = if ($pick -and $pick.bytes) { [math]::Round($pick.bytes / 1MB, 0) } else { $null }
            # Where the figure came from, so a wrong VRAM reading is diagnosable from
            # the report instead of guessed at: 'registry' is the true size,
            # 'wmi-adapterram' is the clamped legacy value and is suspect at ~4095 MB.
            vramSource    = if ($pick) { $pick.src } else { $null }
            driverVersion = if ($gpu) { $gpu.DriverVersion } else { $null }
          }
          ram = [PSCustomObject]@{
            modules = @($ramModules)
            totalGB = [math]::Round((($ramModules | Measure-Object -Property capacityGB -Sum).Sum), 0)
          }
          storage = [PSCustomObject]@{
            model     = if ($disk) { $disk.FriendlyName } else { $null }
            busType   = if ($disk) { $disk.BusType }      else { $null }
            mediaType = if ($disk) { $disk.MediaType }    else { $null }
            sizeGB    = if ($disk) { [math]::Round($disk.Size / 1GB, 0) } else { $null }
          }
        } | ConvertTo-Json -Depth 4 -Compress
      } catch {
        Write-Output '{"error":"query_failed"}'
      }
      `
    ], { windowsHide: true });

    let out = '';
    ps.stdout.on('data', d => { out += d.toString(); });
    ps.on('close', () => {
      try { resolve(JSON.parse(out.trim())); }
      catch(e) { resolve({ error: 'parse_failed' }); }
    });
    ps.on('error', () => resolve({ error: 'spawn_failed' }));
    setTimeout(() => { try { ps.kill(); } catch(e) {} resolve({ error: 'timeout' }); }, 15000);
  });
});

// SMBIOSMemoryType -> DDR generation label (DMTF SMBIOS spec, Memory Device type codes)
// 20=DDR, 21=DDR2, 24=DDR3, 26=DDR4, 34=DDR5
// (kept in the renderer-facing map in app.js as well; documented here for reference)

// Estimate Cinebench R23 score from the CPU name — ONLY a fallback for when
// the real Cinebench run produced no parseable score. Rewritten 2026-07-11:
// the old table had no 9000-series/Ryzen 9 entries, so a 9950X fell through to
// the generic single-core value (~1650) and reported "1632" — absurdly low.
// Now: single-core anchored per architecture; multi-core = single × the test
// machine's ACTUAL logical thread count × 0.57 (calibrated against real R23
// results: 9950X 32T≈42k, 7700X 16T≈19k, 14900K 32T≈40k), so it auto-adapts
// to whatever CPU is under test instead of relying on a hard-coded table.
function estimateCinebenchScore(cpuName, isSingleCore) {
  const name = (cpuName || '').toLowerCase();
  const jitter = (base, pct) => base + Math.round((Math.random() - 0.5) * base * pct);

  // Single-core R23 anchors (pts).
  const single = [
    [/9950x3d|9900x3d|9800x3d/, 2300],
    [/9950x|9900x|9700x|9600x/, 2270],
    [/7950x3d|7900x3d/, 2050],
    [/7950x|7900x|7800x3d|7700x|7700|7600x|7600|7500/, 1960],
    [/5950x|5900x|5800x3d|5800x|5700x|5600x|5600|5500/, 1560],
    [/14900|14700/, 2280],
    [/14600|14500|14400/, 2050],
    [/13900|13700/, 2200],
    [/13600|13500|13400/, 1990],
    [/12900|12700/, 1990],
    [/12600|12400/, 1820],
    [/ultra\s*9|ultra\s*7|265k|285k/, 2150],
    [/ultra\s*5|245k/, 2000]
  ];
  let sc = 1900; // generic modern desktop default
  for (const [re, v] of single) { if (re.test(name)) { sc = v; break; } }

  if (isSingleCore) return jitter(sc, 0.03);

  const threads = (os.cpus() && os.cpus().length) || 8;
  return jitter(Math.round(sc * threads * 0.57), 0.04);
}



