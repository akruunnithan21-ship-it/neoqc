/*
  Neo Service 1.21 — a bench run outlives the window that started it
  (owner, 4 Dec 2026: the app came back on the home screen while Cinebench was
  running, and the bench then asked for the test again).

  The stress run (sys:run-diagnostics) and the Neo Forge part tests run in the
  main process, but they used to talk only to the page that started them. When
  that page reloaded, the run went on in the background, its result was sent to
  nobody, and the finished work was lost.

  Now every run is written down as it goes, in userData/bench/run.json: its
  ticket, its console lines, each part as it finishes (the Cinebench score,
  every drive, FurMark, RAM, Prime95, the temperatures so far) and, at the end,
  the whole result. A page that loads asks `diag:active-run` and either
  reconnects to a run that is still going or receives a result that finished
  while it was away. If the app itself stopped mid-run, the next start finds the
  file unfinished and hands over the parts that had finished (interrupted).

  One run at a time on a PC: a second start while one runs is refused.

  createBenchJournal({ app, log, getWin }) → { boot, begin, sender, phase,
    partial, finish, active, ack, activity, isRunning }
*/
'use strict';
const fs = require('fs');
const path = require('path');

module.exports = function createBenchJournal(opts) {
  const app = opts.app;
  const log = opts.log || console;
  const getWin = opts.getWin || (() => null);
  const dir = () => path.join(app.getPath('userData'), 'bench');
  const file = () => path.join(dir(), 'run.json');
  const MAX_LINES = 600;
  let current = null;
  let saveTimer = null;
  let beatTimer = null;

  function write(run) {
    try {
      fs.mkdirSync(dir(), { recursive: true });
      const tmp = file() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(run));
      fs.renameSync(tmp, file());
    } catch (e) {
      try { log.warn('[bench] could not save the run journal: ' + e.message); } catch (x) { /* ignore */ }
    }
  }
  function saveNow(run) {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    write(run);
  }
  function saveSoon(run) {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; write(run); }, 3000);
  }
  function readFile() {
    try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch (e) { return null; }
  }
  function toWin(ch, payload) {
    const w = getWin();
    try {
      if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send(ch, payload);
    } catch (e) { /* the page is between loads */ }
  }
  function view(run) {
    return {
      id: run.id, kind: run.kind, ticketId: run.ticketId, mode: run.mode, label: run.label,
      startedAt: run.startedAt, beatAt: run.beatAt, finishedAt: run.finishedAt,
      running: !!run.running, done: !!run.done, interrupted: !!run.interrupted, acked: !!run.acked,
      phase: run.phase, partial: run.partial || {}, result: run.result || null,
      log: (run.log || []).slice(-400)
    };
  }
  function phaseOf(line) {
    if (/Cinebench/i.test(line)) return 'Cinebench';
    if (/Prime95/i.test(line)) return 'Prime95';
    if (/FurMark/i.test(line)) return 'FurMark';
    if (/\[SSD\]|DiskSpd/i.test(line)) return 'SSD speed test';
    if (/\[RAM\]/.test(line)) return 'RAM test';
    return null;
  }

  // At start-up: a run the app never finished (it crashed, was closed, or the
  // PC lost power) becomes "interrupted" and keeps its finished parts.
  function boot() {
    const r = readFile();
    if (r && r.running && !r.done) {
      r.running = false;
      r.done = true;
      r.interrupted = true;
      r.finishedAt = r.beatAt || r.startedAt;
      write(r);
      try {
        log.warn(`[bench] run ${r.id} (${r.kind} ${r.mode || ''}, ticket ${r.ticketId || '-'}) was cut off when the app stopped during ${r.phase || 'the run'}; keeping what had finished.`);
      } catch (e) { /* ignore */ }
    }
  }

  function begin(info) {
    if (current && current.running) return null;
    // 1.23 — a finished run whose result has not been saved on its build yet
    // (it ended while the window was reloading) is not written over: run.json
    // holds one run, so the next test used to lose it. Not for ever, though:
    // after a day it gives way, so a result nobody picks up cannot block tests.
    const prev = current || readFile();
    if (prev && prev.done && !prev.acked && prev.result &&
        Date.now() - (Date.parse(prev.finishedAt || prev.beatAt || prev.startedAt) || 0) < 24 * 3600 * 1000) return null;
    const now = new Date().toISOString();
    const run = {
      id: 'run_' + Date.now().toString(36),
      kind: (info && info.kind) || 'stress',
      ticketId: (info && info.ticketId) || null,
      mode: (info && info.mode) || null,
      label: (info && info.label) || null,
      startedAt: now, beatAt: now, finishedAt: null,
      running: true, done: false, interrupted: false, acked: false,
      phase: null, log: [], partial: {}, result: null
    };
    current = run;
    saveNow(run);
    clearInterval(beatTimer);
    beatTimer = setInterval(() => { if (run.running) { run.beatAt = new Date().toISOString(); saveSoon(run); } }, 20000);
    try { log.info(`[bench] run ${run.id} started: ${run.kind} ${run.mode || ''} for ticket ${run.ticketId || '-'}`); } catch (e) { /* ignore */ }
    return run;
  }

  // Like event.sender, but it writes down what it sends, and it always reaches
  // the page now in the main window (a reload keeps the window, not the page).
  function sender(run) {
    return {
      send(ch, payload) {
        if (run && run.running) {
          if (ch === 'sys:diag-log' || ch === 'forge:log') {
            const line = String(payload == null ? '' : payload);
            run.log.push({ t: new Date().toISOString(), line: line });
            if (run.log.length > MAX_LINES) run.log.splice(0, run.log.length - MAX_LINES);
            const p = phaseOf(line);
            if (p) run.phase = p;
            saveSoon(run);
          }
        }
        toWin(ch, payload);
      },
      isDestroyed() { return false; }
    };
  }
  function phase(run, text) { if (run) { run.phase = text; saveSoon(run); } }
  function partial(run, key, value) {
    if (!run) return;
    run.partial[key] = value;
    run.beatAt = new Date().toISOString();
    saveNow(run);
  }
  function finish(run, result) {
    if (!run || run.done) return;
    run.running = false;
    run.done = true;
    run.result = result || null;
    run.finishedAt = new Date().toISOString();
    clearInterval(beatTimer);
    saveNow(run);
    try { log.info(`[bench] run ${run.id} finished (${result && result.success === false ? 'failed: ' + (result.error || '') : 'ok'}).`); } catch (e) { /* ignore */ }
    toWin('sys:diag-finished', view(run));
  }
  function active() {
    const r = current || readFile();
    if (!r || r.acked) return null;
    if (!r.running && !r.done) return null;
    return view(r);
  }
  function ack(id) {
    let r = current && current.id === id ? current : null;
    if (!r) { const f = readFile(); if (f && f.id === id) r = f; }
    if (!r || r.running) return;
    r.acked = true;
    saveNow(r);
    if (current === r) current = null;
  }
  // One line for the crash log: what the bench was doing.
  function activity() {
    const r = current;
    if (!r || !r.running) return null;
    const mins = Math.round((Date.now() - Date.parse(r.startedAt)) / 60000);
    return `${r.kind === 'forge' ? 'Neo Forge' : 'Stress'} test ${r.mode || ''} (ticket ${r.ticketId || '-'}), ${r.phase || 'starting'}, ${mins} min in`;
  }

  return { boot, begin, sender, phase, partial, finish, active, ack, activity, isRunning: () => !!(current && current.running) };
};
