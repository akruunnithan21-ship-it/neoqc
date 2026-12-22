/*
  probe-main.js — Neo Probe, phase 1 (owner, 12 and 21 Dec 2026).

  "currently the qc lead has to manually go to the customer pc and install the
  neo service app and login to test the bench … is there any other way …"

  The same app, started as Neo-Probe.exe (the portable build renamed) or with
  --probe, runs on a customer's PC with no install and no sign-in. This file is
  its engine:

    1. hello  — tell the server this PC is here (PC name + a hardware line);
                get back a 6-character code to show on screen and a secret
                token (kept in memory only, never on disk).
    2. poll   — every few seconds: "still here"; the server answers with the
                session's status (waiting / paired / closed) and any commands
                the QC lead's app queued for this PC.
    3. run    — each command is one of the bench's own ipcMain handlers in
                main.js (allowlisted below), run in-process exactly as the
                lead's own PC would run it; the answer goes back with
                probe_done.
    4. events — what the handlers send while they run (console lines,
                temperatures, the phase) is batched every 1.5 s and posted
                with probe_post; the lead's app replays it to its console.
    5. close  — the lead disconnects, the session expires, or someone presses
                Stop and close on this PC: stop every test tool, say goodbye,
                and let main.js clean up and quit.

  The server only relays (sql/service-v2.28.sql). This PC can never read or
  write a ticket: its token only reaches its own session. The lead's signed-in
  app saves the results on the build, as it does for a local run.

  No Electron in here, so the tests drive it with fakes (tests/probe-main.test.js).
*/
'use strict';

// The bench handlers the lead's app may run here. Kept the same on the server
// (probe_send) so neither side alone decides it.
const ALLOWED = [
  'sys:detect-hw', 'sys:hw-inventory', 'sys:check-win', 'sys:enumerate-ports',
  'sys:run-diagnostics', 'sys:check-ssd-health', 'sys:component-passport',
  'diag:active-run', 'probe:stop',
  // phase 2 (1.24.1, server v2.29): Neo Forge over a probe, and its quick checks
  'sys:forge-run', 'sys:forge-stop', 'sys:forge-drives', 'sys:qc-disks', 'sys:qc-idle-temps',
  // phase 3 (1.25, server v2.30): a case port tested by the person at this PC,
  // with the steps on this screen (shared/port-cert.js)
  'probe:port-test', 'probe:port-continue', 'probe:port-cancel'
];
// What the handlers send while they run, forwarded to the lead. Not
// sys:diag-finished: the command's own answer is what the lead's app applies.
const EVENT_CHANNELS = ['sys:diag-log', 'sys:diag-phase', 'sys:ram-update', 'sys:sensor-update', 'forge:log', 'probe:port-step'];

const portCert = require('./shared/port-cert.js');
// Tests that plugging things in (or testing a port) would disturb.
const LONG = ['sys:run-diagnostics', 'sys:forge-run'];

const STRESS_MODES = ['throttle', 'stability', 'extreme', 'admin', 'quick'];
const clampInt = (v, lo, hi, dflt) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

// Only what a stress run needs, from the lead's app. Never its Settings (the
// server keys, custom tool paths), never a Service-QC run on a build.
function scrubArgs(channel, args) {
  const a = (args && typeof args === 'object') ? args : {};
  const ticket = typeof a.ticketId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(a.ticketId) ? a.ticketId : null;
  // Neo Forge: one test, its own options (forge-main.js refuses an unknown test).
  if (channel === 'sys:forge-run') {
    const out = { testId: /^[a-z0-9-]{3,40}$/.test(String(a.testId || '')) ? String(a.testId) : '', ticketId: ticket };
    if (a.minutes != null) out.minutes = clampInt(a.minutes, 1, 600, 10);
    if (a.percent != null) out.percent = clampInt(a.percent, 25, 90, 80);
    if (a.vramGb != null) out.vramGb = clampInt(a.vramGb, 1, 48, 4);
    if (a.drive != null && /^[A-Za-z]:?$/.test(String(a.drive))) out.drive = String(a.drive).slice(0, 1).toUpperCase() + ':';
    return out;
  }
  if (channel === 'sys:qc-idle-temps') return { seconds: clampInt(a.seconds, 5, 120, 20) };
  // A case port: its name and kind, and the sockets that already passed (one
  // socket must not pass as two ports). Plain short text; it is shown here.
  if (channel === 'probe:port-test') {
    const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
    return {
      portId: /^[A-Za-z0-9_-]{1,40}$/.test(String(a.portId || '')) ? String(a.portId) : '',
      label: text(a.label, 60) || 'the port',
      type: Object.prototype.hasOwnProperty.call(portCert.TYPES, String(a.type)) ? String(a.type) : '',
      passed: (Array.isArray(a.passed) ? a.passed : []).slice(0, 20).map(x => ({ label: text(x && x.label, 60), socketKey: text(x && x.socketKey, 200) })).filter(x => x.socketKey)
    };
  }
  if (channel !== 'sys:run-diagnostics') return undefined;   // the others take no arguments
  const mode = STRESS_MODES.indexOf(String(a.mode || '')) !== -1 ? String(a.mode) : 'stability';
  const ticketId = ticket;
  return {
    mode,
    useCase: a.useCase === 'gaming' ? 'gaming' : 'studio',
    duration: clampInt(a.duration, 30, 172800, 600),
    runPrime95: !!a.runPrime95,
    prime95Duration: clampInt(a.prime95Duration, 60, 172800, 1200),
    ticketId
  };
}

// A result has to fit the server's 4 MB cap. A long run's temperature logs are
// the only big part: thin every long array (keeping its first and last point)
// until it fits. Nothing is made up — only fewer real samples are sent.
function thin(arr, n) {
  if (arr.length <= n) return arr;
  const out = [], step = (arr.length - 1) / (n - 1);
  for (let i = 0; i < n; i++) out.push(arr[Math.round(i * step)]);
  return out;
}
function fitResult(value, maxBytes) {
  const max = maxBytes || 3.5 * 1024 * 1024;
  const size = (v) => { try { return Buffer.byteLength(JSON.stringify(v === undefined ? null : v)); } catch (e) { return Infinity; } };
  if (size(value) <= max) return value;
  const walk = (v, n) => Array.isArray(v) ? thin(v, n).map(x => walk(x, n))
    : (v && typeof v === 'object') ? Object.keys(v).reduce((o, k) => { o[k] = walk(v[k], n); return o; }, {})
    : v;
  for (const n of [4000, 2000, 1000, 400]) {
    const t = walk(value, n);
    if (size(t) <= max) return Object.assign({}, t, { probeThinned: n });
  }
  return { success: false, error: 'The result was too large to send from the probe.' };
}

// The server's REST endpoint for one function, with the app's public key.
function makeRpc(opts) {
  const url = String(opts.url || '').replace(/\/+$/, '');
  const key = opts.key;
  const doFetch = opts.fetch || ((typeof fetch === 'function') ? fetch : null);
  const timeoutMs = opts.timeoutMs || 20000;
  return async function rpc(fn, body) {
    if (!doFetch) throw new Error('No network client.');
    const r = await doFetch(url + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(timeoutMs) : undefined
    });
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch (e) { j = null; }
    if (!r.ok) {
      const msg = (j && (j.message || j.hint || j.details)) || ('HTTP ' + r.status);
      const err = new Error(msg);
      err.status = r.status;
      err.gate = /NEO_(GATE|DENIED)/.test(msg);
      throw err;
    }
    return j;
  };
}

/*
  deps:
    rpc(fn, body)      → Promise<json>  (makeRpc above, or a fake in tests)
    handlers           Map channel → (event, ...args) handler (main.js keeps it)
    device()           → Promise<{ pc, cpu, gpu, ram, storage, os, app }>
    stopAll()          kill every test tool (main.js killLiveChildren)
    ackRun(runId)      tell the bench journal a finished run was handed over
    onState(state)     the probe window shows this (code, status, build, lead)
    onLine(text)       a console line for the probe window
    snapshot(parts)    port_test.ps1 -Mode snapshot → its data, or null
    iotest(letter, mb) port_test.ps1 -Mode iotest → { ok, data, error }
    onAttention()      a person is needed at this PC: bring the window forward
    onClosed(reason)   main.js cleans up and quits
    log                electron-log or console
    timing             { waitingMs, pairedMs, flushMs, maxBackoffMs } (tests use small ones)
*/
function createProbe(deps) {
  const t = Object.assign({ waitingMs: 3000, pairedMs: 1500, flushMs: 1500, maxBackoffMs: 15000, doneRetries: 8, continueMs: 5 * 60000 }, deps.timing || {});
  const log = deps.log || console;
  const st = { status: 'starting', code: null, sessionId: null, ticketId: null, pairedBy: null, error: null, running: [], port: null };
  let token = null;
  let pollTimer = null, flushTimer = null;
  let failures = 0, closed = false, flushing = false;
  const queue = [];
  const running = new Map();   // command id → channel

  const state = () => Object.assign({}, st, { running: Array.from(running.values()) });
  const show = (patch) => { Object.assign(st, patch || {}); try { deps.onState && deps.onState(state()); } catch (e) { /* the window is gone */ } };
  const line = (text) => { try { deps.onLine && deps.onLine(String(text)); } catch (e) { /* ignore */ } };

  // ── events → the lead ────────────────────────────────────────────────────
  function emit(ch, payload) {
    if (EVENT_CHANNELS.indexOf(ch) === -1) return;
    if (ch === 'sys:diag-log' || ch === 'forge:log') line(payload);
    // The probe window shows the step and the temperatures too.
    try { if (deps.onEvent) deps.onEvent(ch, payload); } catch (e) { /* the window is gone */ }
    if (!token || closed) return;
    let p = payload;
    if (typeof p === 'string' && p.length > 4000) p = p.slice(0, 4000) + '…';
    try { if (Buffer.byteLength(JSON.stringify(p === undefined ? null : p)) > 64 * 1024) return; } catch (e) { return; }
    // Temperatures arrive every second: only the newest one waits in the queue.
    if (ch === 'sys:sensor-update') {
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].ch === ch) { queue.splice(i, 1); break; }
    }
    queue.push({ ch, payload: p, at: Date.now() });
    if (queue.length > 3000) queue.splice(0, queue.length - 3000);   // a long outage: keep the newest
    if (!flushTimer) flushTimer = setTimeout(flush, t.flushMs);
  }

  async function flush() {
    flushTimer = null;
    if (flushing || !token || !queue.length) return;
    flushing = true;
    const batch = [];
    let bytes = 0;
    while (queue.length && bytes < 200 * 1024) {
      const item = queue.shift();
      bytes += Buffer.byteLength(JSON.stringify(item));
      batch.push(item);
    }
    try {
      await deps.rpc('probe_post', { p_token: token, p_items: batch });
    } catch (e) {
      queue.unshift.apply(queue, batch);   // try again with the next flush
      log.warn('[probe] could not send events: ' + e.message);
    } finally {
      flushing = false;
      if (queue.length && !closed && !flushTimer) flushTimer = setTimeout(flush, t.flushMs);
    }
  }

  // ── a case port, tested by the person at this PC (phase 3) ───────────────
  let port = null;      // the test on this screen: { args, go(bool), cancelled }
  function endPort(why) {
    const p = port;
    if (!p) return false;
    p.cancelled = true;
    p.why = why || null;
    port = null;
    p.go(false);
    show({ port: null });
    return true;
  }
  // Continue, pressed here or at the lead's desk. Only while it is asked for.
  function portContinue() {
    if (!port || !port.waiting) return false;
    port.waiting = false;
    port.go(true);
    return true;
  }
  async function portTest(args) {
    if (!args.type) throw new Error('That is not a kind of port this probe can test.');
    if (Array.from(running.values()).some(ch => LONG.indexOf(ch) !== -1)) {
      throw new Error('A test is running on that PC. Test the ports when it has finished.');
    }
    endPort('Another port test was started.');
    const p = { args, cancelled: false, waiting: false, why: null, go: () => {} };
    port = p;
    const live = () => port === p && !p.cancelled && !closed;
    let timer = null;
    let res;
    try { res = await portCert.run({
      port: args, passed: args.passed, live,
      snapshot: deps.snapshot, iotest: deps.iotest,
      sleep: deps.sleep, now: deps.now, plugMs: t.plugMs, letterMs: t.letterMs, pollMs: t.portPollMs,
      waitContinue: () => new Promise((resolve) => {
        p.waiting = true;
        p.go = (ok) => { clearTimeout(timer); p.waiting = false; p.go = () => {}; resolve(ok); };
        timer = setTimeout(() => { p.why = 'Nobody pressed Continue for ' + Math.round(t.continueMs / 60000) + ' minutes.'; p.go(false); }, t.continueMs);
      }),
      step: (s) => {
        const d = portCert.describe(s);
        line('Port test · ' + args.label + ': ' + d.title);
        emit('probe:port-step', Object.assign({ portId: args.portId }, s));
        show({ port: Object.assign({ until: s.leftMs ? Date.now() + s.leftMs : null }, s, d) });
        if (s.needsContinue || s.kind === 'plug') { try { if (deps.onAttention) deps.onAttention(); } catch (e) { /* no window */ } }
      }
    }); } catch (e) {   // a script broke: no verdict, and nothing left on screen
      if (port === p) { port = null; show({ port: null }); }
      throw e;
    } finally { clearTimeout(timer); }
    if (res.cancelled) {
      if (port === p) { port = null; show({ port: null }); }
      line('Port test · ' + args.label + ': ' + (p.why || 'cancelled') );
      return { portId: args.portId, cancelled: true, error: p.why || 'The port test was cancelled.' };
    }
    port = null;
    line('Port test · ' + args.label + ': ' + (res.passed ? 'works. ' : 'failed. ') + res.detail);
    // The verdict stays on screen until the next thing is asked of this PC.
    show({ port: { kind: 'done', of: portCert.isData(args.type) ? 3 : 2, label: args.label, passed: res.passed, detail: res.detail, writeMBps: res.writeMBps || null,
      readMBps: res.readMBps || null, socket: res.location ? portCert.socketName(res.location) : null } });
    return Object.assign({ portId: args.portId }, res);
  }

  // ── commands from the lead ───────────────────────────────────────────────
  const fakeEvent = { sender: { send: (ch, p) => emit(ch, p), isDestroyed: () => false, id: -1 }, senderFrame: null, probe: true };

  async function sendDone(id, result, error) {
    for (let i = 0; i <= t.doneRetries; i++) {
      if (closed && i > 0) return false;
      try { await deps.rpc('probe_done', { p_token: token, p_command_id: id, p_result: result === undefined ? null : result, p_error: error || null }); return true; }
      catch (e) {
        if (e.gate) { log.warn('[probe] answer refused: ' + e.message); return false; }
        await new Promise(r => setTimeout(r, Math.min(t.maxBackoffMs, 500 * Math.pow(2, i))));
      }
    }
    return false;
  }

  async function runCommand(cmd) {
    const id = cmd && cmd.id;
    const channel = cmd && String(cmd.channel || '');
    if (id == null || running.has(id)) return;
    if (ALLOWED.indexOf(channel) === -1) { await sendDone(id, null, 'That is not something a probe runs.'); return; }
    if (channel === 'probe:stop') {
      line('Stopping every test on this PC (asked by the QC lead).');
      endPort('The QC lead stopped every test on this PC.');
      try { deps.stopAll && deps.stopAll(); } catch (e) { /* already stopped */ }
      await sendDone(id, { ok: true }, null);
      return;
    }
    if (channel === 'probe:port-continue') { await sendDone(id, { ok: portContinue() }, null); return; }
    if (channel === 'probe:port-cancel') { await sendDone(id, { ok: endPort('Cancelled by the QC lead.') }, null); return; }
    // A stress or Neo Forge test needs this PC left alone: a port test ends.
    if (LONG.indexOf(channel) !== -1) { endPort('Another test was started on this PC.'); show({ port: null }); }
    const fn = channel === 'probe:port-test' ? (ev, a) => portTest(a) : deps.handlers && deps.handlers.get(channel);
    if (typeof fn !== 'function') { await sendDone(id, null, 'This probe cannot run ' + channel + '.'); return; }
    running.set(id, channel);
    show();
    let result, error = null;
    try {
      const args = scrubArgs(channel, cmd.args);
      result = args === undefined ? await fn(fakeEvent) : await fn(fakeEvent, args);
    } catch (e) {
      error = (e && e.message) || String(e);
    }
    running.delete(id);
    show();
    const sent = await sendDone(id, error ? null : fitResult(result), error);
    // The bench journal holds a finished run until it is handed over: once the
    // lead has it, let the journal go (or the next run would be refused).
    if (sent && (channel === 'sys:run-diagnostics' || channel === 'sys:forge-run') && result && result.runId && deps.ackRun) {
      try { deps.ackRun(result.runId); } catch (e) { /* ignore */ }
    }
  }

  // ── the session loop ─────────────────────────────────────────────────────
  function next(ms) {
    if (closed) return;
    clearTimeout(pollTimer);
    pollTimer = setTimeout(tick, ms);
  }
  function backoffMs() { return Math.min(t.maxBackoffMs, 1000 * Math.pow(2, Math.min(failures, 6))); }

  async function tick() {
    if (closed) return;
    try {
      if (!token) {
        show({ status: 'starting', error: null });
        const dev = await deps.device();
        const r = await deps.rpc('probe_hello', { p_device: dev });
        if (!r || !r.token || !r.code) throw new Error('The server gave no code.');
        token = r.token;
        show({ status: 'waiting', code: r.code, sessionId: r.session_id || null, error: null });
        log.info('[probe] waiting, code ' + r.code);
        failures = 0;
        return next(t.waitingMs);
      }
      const r = await deps.rpc('probe_poll', { p_token: token }) || {};
      failures = 0;
      if (r.status === 'closed' || r.status === 'expired') {
        return close(r.status === 'expired' ? 'The session expired.' : 'The QC lead disconnected.', { bye: false });
      }
      if (r.status === 'paired' && (st.status !== 'paired' || st.ticketId !== (r.ticket_id || null))) {
        log.info('[probe] paired with build ' + (r.ticket_id || '?') + ' by ' + (r.paired_by || '?'));
        line('Connected. The QC lead ' + (r.paired_by || '') + ' is running the tests from their desk.');
      }
      show({ status: r.status || st.status, ticketId: r.ticket_id || null, pairedBy: r.paired_by || null, error: null });
      (Array.isArray(r.commands) ? r.commands : []).forEach(c => { runCommand(c).catch(e => log.warn('[probe] command failed: ' + e.message)); });
      return next(st.status === 'paired' ? t.pairedMs : t.waitingMs);
    } catch (e) {
      if (e && e.gate && token) {
        // The server no longer knows this token (expired or closed): start over
        // only if nothing was paired; a paired session that is gone is the end.
        if (st.status === 'paired') return close('The server ended this session.', { bye: false });
        token = null;
      }
      failures++;
      show({ error: 'No connection to the server. Trying again…' });
      log.warn('[probe] ' + (e && e.message));
      return next(backoffMs());
    }
  }

  async function close(reason, opts) {
    if (closed) return;
    endPort('Neo Probe closed.');
    closed = true;
    clearTimeout(pollTimer);
    clearTimeout(flushTimer);
    show({ status: 'closed', error: null });
    line(reason || 'Closing.');
    try { deps.stopAll && deps.stopAll(); } catch (e) { /* ignore */ }
    if (token && queue.length) { try { await deps.rpc('probe_post', { p_token: token, p_items: queue.splice(0, 200) }); } catch (e) { /* best effort */ } }
    if (token && (!opts || opts.bye !== false)) { try { await deps.rpc('probe_bye', { p_token: token }); } catch (e) { /* best effort */ } }
    token = null;
    try { deps.onClosed && deps.onClosed(reason || ''); } catch (e) { /* ignore */ }
  }

  return {
    start() { if (!closed && !pollTimer) next(0); },
    emit,
    portContinue,
    close: (reason) => close(reason || 'Closed on this PC.', { bye: true }),
    state
  };
}

module.exports = { createProbe, makeRpc, scrubArgs, fitResult, ALLOWED, EVENT_CHANNELS };
