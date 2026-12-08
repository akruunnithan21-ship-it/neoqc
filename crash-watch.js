/*
  Neo Service 1.21 — when the app falls over, write down why
  (owner, 4 Dec 2026: "even if it does, i want the completed checks saved and
  if not it should log it so that we can find the issues").

  What it catches, each one a crash record in userData/crash-reports.json and a
  line in main.log:
    - the window's page crashed or was killed (render-process-gone);
    - the graphics or another helper process died (child-process-gone);
    - the whole app stopped without closing normally (found at the next start:
      session.json still says "running" — a crash, a forced close, Windows
      ending it, or the PC losing power);
    - the window froze (logged, with how long).
  Every record says what the app was doing (the screen, and the bench run if
  one was going), the memory left on the PC, and — a few seconds later — the
  Windows events around that moment: application crashes, display-driver
  resets (event 4101), low-memory warnings (2004), hardware errors (WHEA) and
  sudden power loss (Kernel-Power 41). Chromium also writes its own crash dump
  to the Crashpad folder (never uploaded anywhere).

  The page sends the records to the server once someone is signed in
  (app_crash_report, server v2.20), so the shop can read them without visiting
  the PC; crash:sent marks them.

  createCrashWatch({ app, log, crashReporter, getActivity }) → { start,
    watchWindow, markClean, setScreen, record, pending, markSent }
*/
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

module.exports = function createCrashWatch(opts) {
  const app = opts.app;
  const log = opts.log || console;
  const getActivity = opts.getActivity || (() => null);
  const userData = () => app.getPath('userData');
  const sessionFile = () => path.join(userData(), 'session.json');
  const reportsFile = () => path.join(userData(), 'crash-reports.json');
  let session = null;
  let screen = null;
  let frozenAt = 0;
  let consoleBudget = { minute: 0, n: 0 };

  function readJson(f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return dflt; } }
  function writeJson(f, v) {
    try { const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(v, null, 1)); fs.renameSync(tmp, f); } catch (e) { /* the disk may be full: nothing better to do */ }
  }
  function activity() {
    const bench = (() => { try { return getActivity(); } catch (e) { return null; } })();
    return [screen ? 'Screen: ' + screen : null, bench].filter(Boolean).join(' · ') || null;
  }
  function memory() {
    return { freeMB: Math.round(os.freemem() / 1048576), totalMB: Math.round(os.totalmem() / 1048576) };
  }

  function readReports() { const r = readJson(reportsFile(), []); return Array.isArray(r) ? r : []; }
  function saveReport(rec) {
    const all = readReports();
    const i = all.findIndex(x => x.id === rec.id);
    if (i === -1) all.push(rec); else all[i] = rec;
    while (all.length > 50) all.shift();
    writeJson(reportsFile(), all);
  }

  // Windows' own record of the minutes around the problem.
  function windowsEvents(atIso, cb) {
    if (process.platform !== 'win32') return cb([]);
    const at = Date.parse(atIso) || Date.now();
    const from = new Date(at - 15 * 60000).toISOString();
    const to = new Date(at + 5 * 60000).toISOString();
    const ps = [
      "$ErrorActionPreference='SilentlyContinue'",
      `$a=[datetime]::Parse('${from}').ToLocalTime(); $b=[datetime]::Parse('${to}').ToLocalTime()`,
      "$ev=@()",
      "$ev+=Get-WinEvent -FilterHashtable @{LogName='Application'; StartTime=$a; EndTime=$b} | Where-Object { $_.ProviderName -in @('Application Error','Application Hang','Windows Error Reporting') -and $_.Message -match 'Neo Service|electron|Cinebench|FurMark|prime95|nvlddmkm|atidxx|amdkmdag|igdumd' }",
      "$ev+=Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=$a; EndTime=$b} | Where-Object { $_.Id -in @(41,4101,2004,6008,1001) -or $_.ProviderName -match 'WHEA|Display|nvlddmkm|amdkmdag|Resource-Exhaustion' }",
      "$ev | Sort-Object TimeCreated | Select-Object -First 14 | ForEach-Object { [pscustomobject]@{ at=$_.TimeCreated.ToUniversalTime().ToString('o'); id=$_.Id; source=$_.ProviderName; text=(($_.Message -split [char]10)[0..2] -join ' ').Trim() } } | ConvertTo-Json -Compress"
    ].join('; ');
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
        { windowsHide: true, timeout: 45000, maxBuffer: 1 << 20 }, (err, out) => {
          let list = [];
          try { const j = JSON.parse(String(out || '').trim() || '[]'); list = Array.isArray(j) ? j : [j]; } catch (e) { list = []; }
          cb(list.map(e => ({ at: e.at, id: e.id, source: e.source, text: String(e.text || '').slice(0, 300) })));
        });
    } catch (e) { cb([]); }
  }

  function crashDumpsSince(sinceIso) {
    try {
      const d = path.join(app.getPath('crashDumps'), 'reports');
      const since = Date.parse(sinceIso) || 0;
      return fs.readdirSync(d).filter(n => /\.dmp$/i.test(n))
        .map(n => ({ n, t: fs.statSync(path.join(d, n)).mtimeMs })).filter(x => x.t >= since).map(x => x.n).slice(-5);
    } catch (e) { return []; }
  }

  function record(r) {
    const rec = Object.assign({
      id: 'cr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      at: new Date().toISOString(),
      version: app.getVersion(),
      pc: os.hostname(),
      windows: os.release(),
      activity: activity(),
      memory: memory(),
      uptimeMin: Math.round(process.uptime() / 60),
      sent: false
    }, r || {});
    // 1.23 — when this record was written (rec.at can be the last heartbeat
    // of a run that ended long ago): the app waits for Windows' events from here.
    rec.recordedAt = new Date().toISOString();
    saveReport(rec);
    try { log.error(`[crash] ${rec.kind}${rec.reason ? ' (' + rec.reason + (rec.exitCode != null ? ', exit ' + rec.exitCode : '') + ')' : ''} at ${rec.at} — ${rec.activity || 'no activity recorded'} — ${rec.memory ? rec.memory.freeMB + ' MB free of ' + rec.memory.totalMB : ''}`); } catch (e) { /* ignore */ }
    windowsEvents(rec.at, (events) => {
      rec.windowsEvents = events;
      // Already sent without them: keep it marked sent (the server keeps the first copy).
      const stored = readReports().find(x => x.id === rec.id);
      if (stored && stored.sent) rec.sent = true;
      saveReport(rec);
      if (events.length) {
        try { events.forEach(e => log.error(`[crash] Windows ${e.source} ${e.id} at ${e.at}: ${e.text}`)); } catch (x) { /* ignore */ }
      }
    });
    return rec;
  }

  function start() {
    try { if (opts.crashReporter) opts.crashReporter.start({ uploadToServer: false, compress: true }); } catch (e) { /* not fatal */ }
    const prev = readJson(sessionFile(), null);
    if (prev && prev.clean === false && prev.pid !== process.pid) {
      record({
        kind: 'app-stopped',
        at: prev.beatAt || prev.startedAt,
        version: prev.version || app.getVersion(),
        activity: prev.activity || null,
        detail: 'Neo Service stopped without closing normally: it crashed, was ended from Task Manager or by Windows, or the PC lost power or restarted.',
        dumps: crashDumpsSince(prev.startedAt)
      });
    }
    session = { pid: process.pid, version: app.getVersion(), startedAt: new Date().toISOString(), beatAt: null, clean: false, activity: null };
    writeJson(sessionFile(), session);
    setInterval(() => { session.beatAt = new Date().toISOString(); session.activity = activity(); writeJson(sessionFile(), session); }, 30000).unref();

    app.on('child-process-gone', (e, d) => {
      if (!d || d.reason === 'clean-exit') return;
      const kind = d.type === 'GPU' ? 'graphics-process-crashed' : 'helper-process-crashed';
      record({ kind, reason: d.reason, exitCode: d.exitCode, detail: [d.type, d.serviceName, d.name].filter(Boolean).join(' / ') });
    });
  }

  function watchWindow(win) {
    const wc = win.webContents;
    wc.on('render-process-gone', (e, d) => {
      if (d && d.reason === 'clean-exit') return;
      record({ kind: 'window-crashed', reason: d && d.reason, exitCode: d && d.exitCode,
        detail: 'The window\'s page stopped; Neo Service reloaded it.', dumps: crashDumpsSince(new Date(Date.now() - 120000).toISOString()) });
    });
    wc.on('unresponsive', () => { frozenAt = Date.now(); try { log.warn(`[crash] the window stopped responding — ${activity() || ''}`); } catch (e) { /* ignore */ } });
    wc.on('responsive', () => {
      if (!frozenAt) return;
      const s = Math.round((Date.now() - frozenAt) / 1000);
      frozenAt = 0;
      try { log.warn(`[crash] the window responds again after ${s}s`); } catch (e) { /* ignore */ }
      if (s >= 30) record({ kind: 'window-froze', reason: 'unresponsive', detail: `The window did not respond for ${s} seconds.` });
    });
    // The page's own errors used to go only to the console nobody sees in the
    // installed app; errors and warnings now reach main.log (30 a minute).
    wc.on('console-message', (details) => {
      const d = details || {};
      if (d.level !== 'error' && d.level !== 'warning') return;
      const minute = Math.floor(Date.now() / 60000);
      if (consoleBudget.minute !== minute) consoleBudget = { minute, n: 0 };
      if (++consoleBudget.n > 30) return;
      try { (d.level === 'error' ? log.error : log.warn)(`[page] ${String(d.message || '').slice(0, 500)} (${path.basename(String(d.sourceId || ''))}:${d.lineNumber || ''})`); } catch (e) { /* ignore */ }
    });
  }

  function markClean() {
    if (!session) return;
    session.clean = true;
    session.beatAt = new Date().toISOString();
    writeJson(sessionFile(), session);
  }
  function setScreen(s) { screen = s ? String(s).slice(0, 120) : null; }
  function pending() { return readReports().filter(r => !r.sent); }
  function markSent(ids) {
    const set = new Set(Array.isArray(ids) ? ids : []);
    if (!set.size) return;
    const all = readReports();
    all.forEach(r => { if (set.has(r.id)) r.sent = true; });
    writeJson(reportsFile(), all);
  }

  return { start, watchWindow, markClean, setScreen, record, pending, markSent };
};
