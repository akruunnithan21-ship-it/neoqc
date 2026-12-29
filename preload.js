/*
  preload.js — the ONLY way the Neo Service window reaches the main process
  (security list #3, Dec 2026).

  The main window runs with contextIsolation, sandbox and no Node. This script
  runs before the page, in its own isolated world, and gives the page one
  object, window.neoBridge:
    invoke(channel, ...args) → Promise    ask the main process for something
    send(channel, ...args)                tell it something (no answer)
    on(channel, listener) → off()         hear what it tells the page; the
                                          listener gets (event, ...args) like
                                          ipcRenderer, the event being {}
    appVersion, hostname, packaged        known at start-up
    setZoomFactor(z), getZoomFactor()     the Settings zoom
  Each direction has its own allowlist below. A channel that is not listed is
  refused here, before it reaches main.js. To add a channel: add its handler in
  main.js (or the module it registers), then its name here, in one list only.

  bridge-require.js (the page's first script) builds the familiar
  require('electron') pieces on top of this object, so most screens did not
  have to change.

  Sandboxed preloads may require only 'electron' (contextBridge, ipcRenderer,
  webFrame, webUtils, …) and a few built-ins: no fs, no path, no child_process.
*/
'use strict';

const { contextBridge, ipcRenderer, webFrame } = require('electron');

// Page → main, with an answer (ipcMain.handle).
const INVOKE = new Set([
  'activity:count', 'activity:take',
  'app:about', 'app:device', 'app:get-version', 'app:open-logs', 'app:relaunch',
  'asset:read',
  'catalog:fetch-url', 'catalog:read-cache', 'catalog:write-cache',
  'crash:pending',
  'customer-view:open',
  'db:health', 'db:read', 'db:write',
  'diag:active-run',
  'invoice:ocr-images', 'invoice:parse-pdf', 'invoice:pick',
  'serial:ocr',
  'server:address',
  'stick:cancel', 'stick:make', 'stick:status',
  'sys:check-ssd-health', 'sys:check-win', 'sys:clipboard-write', 'sys:component-passport',
  'sys:detect-hw', 'sys:enumerate-ports', 'sys:hw-inventory',
  'sys:forge-drives', 'sys:forge-run', 'sys:forge-stop',
  'sys:port-iotest', 'sys:port-snapshot2',
  'sys:print', 'sys:print-pdf', 'pdf:open',
  'sys:qc-app-crashes', 'sys:qc-disks', 'sys:qc-fps-capture', 'sys:qc-idle-temps',
  'sys:qc-processes', 'sys:qc-whea',
  'sys:run-diagnostics',
  'tools:pick-exe',
  'update:check-now'
]);

// Page → main, no answer (ipcMain.on).
const SEND = new Set([
  'activity:add', 'activity:sent',
  'crash:screen', 'crash:sent',
  'diag:ack-run',
  'update:check', 'update:download', 'update:install',
  'win:close', 'win:maximize', 'win:minimize',
  'web:open', 'web:hello', 'web:save-look', 'web:signed-out'  // the website's modules in this window (web-main.js)
]);

// Main → page (webContents.send).
const EVENTS = new Set([
  'update:status',
  'sys:diag-log', 'sys:diag-finished', 'sys:sensor-update', 'sys:ram-update', 'sys:prime95-update',
  'invoice:ocr-progress',
  'sys:diag-phase',          // 1.23: the Testing console's countdown waits for the stress phase
  'forge:log',
  'server:moved',            // the shared database address changed: restart to follow
  'stick:plugged', 'stick:progress',  // 1.26: making a Neo Probe stick
  'web:opened',              // the ERP is showing: its loading screen can go
  'web:look', 'web:problem', // the person's saved theme and colour; why a website module did not open
  'web:modules',             // the ERP modules this person has, for the module switcher
  'web:closed'               // a website module was left: which screen to show
]);

function allowed(list, channel, what) {
  if (typeof channel !== 'string' || !list.has(channel)) {
    throw new Error('Neo bridge: the page may not ' + what + ' "' + String(channel) + '".');
  }
}

// main.js passes these with webPreferences.additionalArguments.
function startArg(name) {
  const prefix = '--neo-' + name + '=';
  const a = (process.argv || []).find((x) => typeof x === 'string' && x.indexOf(prefix) === 0);
  try { return a ? decodeURIComponent(a.slice(prefix.length)) : ''; } catch (e) { return ''; }
}

const bridge = {
  invoke(channel, ...args) {
    allowed(INVOKE, channel, 'ask for');
    return ipcRenderer.invoke(channel, ...args);
  },
  send(channel, ...args) {
    allowed(SEND, channel, 'send');
    ipcRenderer.send(channel, ...args);
  },
  on(channel, listener) {
    allowed(EVENTS, channel, 'listen to');
    if (typeof listener !== 'function') throw new Error('Neo bridge: on() needs a function.');
    const wrapped = (_event, ...args) => listener({}, ...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
  appVersion: startArg('version'),
  hostname: startArg('host'),
  packaged: startArg('packaged') === '1',
  setZoomFactor(z) {
    const n = Number(z);
    if (n >= 0.5 && n <= 2) webFrame.setZoomFactor(n);
  },
  getZoomFactor() { return webFrame.getZoomFactor(); }
};

if (process.contextIsolated) contextBridge.exposeInMainWorld('neoBridge', bridge);
else window.neoBridge = bridge;
