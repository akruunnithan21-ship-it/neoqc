/*
  probe-link.js — Neo Probe, the QC lead's side (1.24, server v2.28).

  A probe (Neo-Probe.exe on a customer's PC, probe-main.js) waits with a code.
  In a build's testing console the lead presses "Connect a probe", picks it
  from the list (each one checked against the build's parts), and from then
  on the console's hardware calls go to that PC instead of this one:

    benchInvoke(channel, arg)  (app.js) → NeoProbe.invoke → probe_send
    the probe runs the same handler → probe_done → probe_feed → the answer
    the probe's live lines and temperatures → probe_feed events →
      ipcRenderer.emitLocal → the console's own listeners (as from main.js)

  The lead's signed-in app saves the results on the build, as for a local
  run. A stress run's command is remembered per build (localStorage), so a run
  that ends while this window was reloading is still applied
  (host.onRunResult). Text from the probe is only ever set as text.

  window.NeoProbe = { active, info, handles, invoke, attachFor, detachLocal,
                      openPicker, disconnect, stopTests, cancelPort, pcName, renderStrip, onChange }
  window.NeoProbeHost (app.js) = { ticket(id), activeTicketId(), toast(m, t),
                      confirm(text, opts) → Promise<bool>, compare(hw, specs),
                      onRunResult(res, ticketId), onPortStep(step), onChange() }

  A case-port test (1.25, server v2.30) is followed step by step at both PCs,
  so unlike a stress run it does not carry on without the lead: leaving the
  build, or a reload, cancels it on the probe.
*/
(function () {
  'use strict';

  var HANDLED = ['sys:detect-hw', 'sys:hw-inventory', 'sys:check-win', 'sys:enumerate-ports', 'sys:run-diagnostics',
    'sys:check-ssd-health', 'sys:component-passport', 'diag:active-run', 'probe:stop',
    // phase 2 (1.24.1, server v2.29): Neo Forge over a probe
    'sys:forge-run', 'sys:forge-stop', 'sys:forge-drives', 'sys:qc-disks', 'sys:qc-idle-temps',
    // phase 3 (1.25, server v2.30): case ports, tested by the person at that PC
    'probe:port-test', 'probe:port-continue', 'probe:port-cancel'];
  var RUN_KEYS = ['mode', 'useCase', 'duration', 'runPrime95', 'prime95Duration', 'ticketId'];
  var FORGE_KEYS = ['testId', 'minutes', 'percent', 'vramGb', 'drive', 'ticketId'];
  var PORT_KEYS = ['portId', 'label', 'type', 'passed'];
  // the long runs: remembered across a reload and applied when they end
  var LONG = ['sys:run-diagnostics', 'sys:forge-run'];
  var POLL_MS = 1500, LOST_MS = 30000, PICK_MS = 3000;

  var ipc = null;
  try { ipc = require('electron').ipcRenderer; } catch (e) { ipc = null; }
  var D = function () { return window.NeoQcData || null; };
  var H = function () { return window.NeoProbeHost || {}; };
  var cur = null;          // { session, ticketId, afterId, pending: Map, watchRun, timer, lastSeen, failures, runStarted }
  var subs = [];
  var picker = null;       // the open "Connect a probe" dialog

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function errText(e) { var m = (e && e.message) || String(e || ''); return m.replace(/^NEO_[A-Z]+:\s*/, ''); }
  function code6(id) { return '#' + String(id || '').slice(-6).toUpperCase(); }
  function pick(o, keys) { var out = {}; o = o || {}; keys.forEach(function (k) { if (o[k] !== undefined) out[k] = o[k]; }); return out; }
  function emit(ch, payload) {
    if (ch === 'probe:port-step') { try { if (H().onPortStep) H().onPortStep(payload || {}); } catch (e) { /* ignore */ } return; }
    try { if (ipc && typeof ipc.emitLocal === 'function') ipc.emitLocal(ch, payload); else if (H().emit) H().emit(ch, payload); } catch (e) { /* a listener's own error */ }
  }
  function changed() {
    subs.forEach(function (f) { try { f(state()); } catch (e) { /* ignore */ } });
    try { if (H().onChange) H().onChange(state()); } catch (e) { /* ignore */ }
  }
  function state() {
    if (!cur) return { active: false };
    var age = cur.lastSeen ? Date.now() - cur.lastSeen : null;
    return { active: true, code: cur.session.code, device: cur.session.device || {}, ticketId: cur.ticketId,
      sessionId: cur.session.id, ageMs: age, lost: age != null && age > LOST_MS, running: runningRun() };
  }
  function runningRun() {
    if (!cur) return false;
    if (cur.watchRun) return true;
    var r = false;
    cur.pending.forEach(function (p) { if (p.channel === 'sys:run-diagnostics') r = true; });
    return r;
  }

  // ── a stress run outlives a reload ───────────────────────────────────────
  var KEY = 'neoProbeRun:';
  function place(ticketId) { return ticketId || 'free'; }
  function remember(ticketId, sessionId, cmdId, channel) { try { localStorage.setItem(KEY + place(ticketId), JSON.stringify({ sessionId: sessionId, cmdId: cmdId, channel: channel || 'sys:run-diagnostics' })); } catch (e) { /* private mode */ } }
  function remembered(ticketId) { try { return JSON.parse(localStorage.getItem(KEY + place(ticketId)) || 'null'); } catch (e) { return null; } }
  function forget(ticketId) { try { localStorage.removeItem(KEY + place(ticketId)); } catch (e) { /* ignore */ } }

  // ── a case-port test ─────────────────────────────────────────────────────
  // c.port: the test being followed here. The mark in localStorage says "a test
  // may still be on that screen" to the window that opens after a reload.
  var PORT_KEY = 'neoProbePort:';
  function markPort(c, on) {
    try { if (on) localStorage.setItem(PORT_KEY + place(c.ticketId), c.session.id); else localStorage.removeItem(PORT_KEY + place(c.ticketId)); } catch (e) { /* private mode */ }
  }
  // Tells the probe to stop asking. c.portGate: a new test waits for this to
  // arrive first, or the cancel could overtake it and end the new one.
  function sendPortCancel(c) {
    markPort(c, false);
    c.portGate = Promise.resolve().then(function () { return D().probeSend(c.session.id, 'probe:port-cancel', {}); })
      .catch(function () { /* the probe gives up by itself after a few minutes */ });
  }
  function cancelPort(c) {
    c = c && c.session ? c : cur;
    if (!c || !c.port) return;
    c.port.cancelled = true;
    c.port = null;
    c.pending.forEach(function (p, id) { if (p.channel === 'probe:port-test') { c.pending.delete(id); p.resolve({ cancelled: true }); } });
    sendPortCancel(c);
  }

  // ── commands ─────────────────────────────────────────────────────────────
  function failAs(channel, error, keepsRunning) {
    if (LONG.indexOf(channel) === -1) return null;
    var r = { success: false, error: error || 'The probe could not run the test.' };
    if (keepsRunning) r.keepsRunning = true;
    return r;
  }
  async function invoke(channel, arg) {
    if (!cur) throw new Error('No probe is connected.');
    if (HANDLED.indexOf(channel) === -1) throw new Error('A probe does not run that.');
    var c = cur;
    var args = channel === 'sys:run-diagnostics' ? pick(arg, RUN_KEYS)
      : channel === 'sys:forge-run' ? pick(arg, FORGE_KEYS)
      : channel === 'probe:port-test' ? pick(arg, PORT_KEYS)
      : channel === 'sys:qc-idle-temps' ? pick(arg, ['seconds']) : {};
    var port = null;
    if (channel === 'probe:port-test') {
      port = c.port = { cancelled: false };
      if (c.portGate) await c.portGate;
      if (port.cancelled || cur !== c) return { cancelled: true };
      markPort(c, true);
    }
    var id;
    try { id = await D().probeSend(c.session.id, channel, args); }
    catch (e) { if (port && c.port === port) { c.port = null; markPort(c, false); } throw e; }
    // cancelled (or left) while it was on its way: it may be on that screen now
    if (port && (port.cancelled || cur !== c)) { sendPortCancel(c); return { cancelled: true }; }
    if (LONG.indexOf(channel) !== -1) { remember(c.ticketId, c.session.id, id, channel); c.runStarted = Date.now(); }
    return new Promise(function (resolve, reject) {
      c.pending.set(id, { resolve: resolve, reject: reject, channel: channel, port: port });
      changed();
      kick();
    });
  }

  function settle(c, cm) {
    var id = Number(cm.id);
    var p = c.pending.get(id);
    var ok = cm.status === 'done';
    if (p) {
      c.pending.delete(id);
      if (LONG.indexOf(p.channel) !== -1) forget(c.ticketId);
      if (p.port && c.port === p.port) { c.port = null; markPort(c, false); }
      if (ok) p.resolve(cm.result);
      else if (LONG.indexOf(p.channel) !== -1) p.resolve(failAs(p.channel, cm.error));
      else p.reject(new Error(cm.error || 'The probe could not do that.'));
    } else if (c.watchRun === id) {
      // a long run that ended while this window was away or reloading
      var ch = c.watchChannel || 'sys:run-diagnostics';
      c.watchRun = null;
      forget(c.ticketId);
      var res = ok ? cm.result : failAs(ch, cm.error);
      try {
        if (ch === 'sys:forge-run') { if (H().onForgeResult) H().onForgeResult(res, c.ticketId); }
        else if (H().onRunResult) H().onRunResult(res, c.ticketId);
      } catch (e) { /* ignore */ }
    }
  }

  // LEFT: this window moved to another build or screen. The probe and its
  // test carry on; the result is applied when the build is opened again
  // (remembered run → watchRun → host.onRunResult).
  var LEFT = 'LEFT';
  var LEFT_MSG = 'The test keeps running on the probe. Open this build again to see it finish; its results are saved then.';
  function end(reason, quiet) {
    var c = cur;
    if (!c) return;
    clearTimeout(c.timer);
    cur = null;
    if (reason === LEFT) cancelPort(c); else if (c.port) { c.port.cancelled = true; markPort(c, false); }
    var why = reason === LEFT ? LEFT_MSG : reason;
    c.pending.forEach(function (p) {
      if (LONG.indexOf(p.channel) !== -1) p.resolve(failAs(p.channel, why || 'The probe was disconnected before the test finished.', reason === LEFT));
      else p.reject(new Error(why || 'The probe was disconnected.'));
    });
    c.pending.clear();
    if (!quiet && why) { try { H().toast && H().toast(why, 'warning'); } catch (e) { /* ignore */ } }
    changed();
  }

  // ── the feed: events, answers, "still there?" ────────────────────────────
  function kick() { if (cur) { clearTimeout(cur.timer); cur.timer = setTimeout(tick, 50); } }
  async function tick() {
    var c = cur;
    if (!c) return;
    var more = false;
    try {
      var ids = Array.from(c.pending.keys());
      if (c.watchRun) ids.push(c.watchRun);
      var f = await D().probeFeed(c.session.id, c.afterId, ids);
      if (cur !== c) return;
      c.failures = 0;
      if (c.afterId < 0) c.afterId = Number(f.last_event_id) || 0;   // reconnected: carry on from now
      else {
        (f.events || []).forEach(function (ev) {
          c.afterId = Math.max(c.afterId, Number(ev.id) || 0);
          (ev.items || []).forEach(function (it) { if (it && it.ch) emit(it.ch, it.payload); });
        });
        more = (f.events || []).length >= 500;
      }
      (f.commands || []).forEach(function (cm) { if (cm.status === 'done' || cm.status === 'failed') settle(c, cm); });
      if (f.last_seen_at) c.lastSeen = Date.parse(f.last_seen_at) || c.lastSeen;
      if (f.device) c.session.device = f.device;
      if (f.status === 'closed' || f.status === 'expired') {
        end(f.status === 'expired' ? 'The probe\'s session expired.' : 'The probe was closed on that PC.');
        return;
      }
    } catch (e) {
      c.failures = (c.failures || 0) + 1;
      if (/no longer exists|not connected/i.test(errText(e))) { end('The probe is not connected any more.'); return; }
    }
    if (cur !== c) return;
    changed();
    c.timer = setTimeout(tick, more ? 50 : Math.min(15000, POLL_MS * Math.pow(2, Math.min(c.failures || 0, 3))));
  }

  function attach(session, ticketId, opts) {
    if (cur && cur.session.id === session.id) return;
    end(null, true);
    cur = { session: session, ticketId: ticketId, afterId: opts && opts.resume ? -1 : 0, pending: new Map(), watchRun: null,
      timer: null, lastSeen: session.last_seen_at ? Date.parse(session.last_seen_at) : Date.now(), failures: 0 };
    var r = remembered(ticketId);
    if (r && r.sessionId === session.id && r.cmdId) { cur.watchRun = Number(r.cmdId); cur.watchChannel = r.channel || 'sys:run-diagnostics'; cur.runStarted = Date.now(); }
    // a port test this window was following before a reload: take it off that screen
    try { if (localStorage.getItem(PORT_KEY + place(ticketId)) === session.id) sendPortCancel(cur); } catch (e) { /* private mode */ }
    changed();
    kick();
  }

  // The console opened a build: pick up a probe I connected to it before
  // (after a reload, or coming back to it). Another build: let go here (the
  // probe stays connected on the server; it is picked up again on return).
  async function attachFor(ticketId) {
    if (ticketId && cur && cur.ticketId === ticketId) return;
    end(LEFT, true);   // also a probe with no build: that one belongs to My Bench
    if (!ticketId || !D() || typeof D().probeMine !== 'function') return;
    try {
      var mine = await D().probeMine();
      var s = (mine || []).find(function (x) { return x && x.ticket_id === ticketId && x.status === 'paired'; });
      if (s && H().activeTicketId && H().activeTicketId() === ticketId) attach(s, ticketId, { resume: true });
    } catch (e) { /* no server: the console works on this PC as before */ }
  }
  function detachLocal() { end(LEFT, true); }
  // 1.24.1 — My Bench: a probe I connected with no build is picked up again.
  async function attachFree() {
    if (cur && cur.ticketId === null) return;
    end(LEFT, true);
    if (!D() || typeof D().probeMine !== 'function') return;
    try {
      var mine = await D().probeMine();
      var s = (mine || []).find(function (x) { return x && !x.ticket_id && x.status === 'paired'; });
      if (s) attach(s, null, { resume: true });
    } catch (e) { /* no server: Neo Forge on My Bench tests this PC */ }
  }

  async function disconnect() {
    if (!cur) return;
    var c = cur;
    if (runningRun()) {
      var ok = H().confirm ? await H().confirm('A test is running on the probe. Disconnecting stops it and closes Neo Probe on that PC.',
        { title: 'Disconnect the probe?', okText: 'Disconnect', danger: true }) : true;
      if (!ok) return;
    }
    try { await D().probeClose(c.session.id); } catch (e) { try { H().toast && H().toast('Could not disconnect: ' + errText(e), 'error'); } catch (x) { /* ignore */ } return; }
    forget(c.ticketId);
    end(null, true);
    try { H().toast && H().toast('Probe ' + c.session.code + ' disconnected. It closes itself on that PC.', 'info'); } catch (e) { /* ignore */ }
  }
  async function stopTests() {
    if (!cur) return;
    try { await invoke('probe:stop'); H().toast && H().toast('Stopping the test on the probe…', 'info'); }
    catch (e) { H().toast && H().toast('Could not stop it: ' + errText(e), 'error'); }
  }

  // ── the strip at the top of the console ──────────────────────────────────
  var IC = {
    monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
    plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
    link: '<path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/>',
    unlink: '<path d="M15 7h2a5 5 0 0 1 0 10h-2m-6 0H7A5 5 0 0 1 7 7h2"/>',
    wifiOff: '<path d="M12 20h.01"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/><path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/><path d="M2 8.82a15 15 0 0 1 4.177-2.643"/><path d="M22 8.82a15 15 0 0 0-11.288-3.764"/><path d="m2 2 20 20"/>',
    stop: '<rect width="14" height="14" x="5" y="5" rx="2"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    chip: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    ok: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
  };
  function ic(name, cls) { return '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + IC[name] + '</svg>'; }
  function ago(ms) { if (ms == null) return ''; var s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + ' s ago' : Math.round(s / 60) + ' min ago'; }
  function hwLine(d) { d = d || {}; return [d.pc, d.cpu, d.gpu, d.ram].filter(Boolean).join(' · '); }

  // opts.free: the strip on My Bench (a probe with no build, 1.24.1); without
  // it, the testing console's strip for the open build.
  function renderStrip(host, opts) {
    if (!host) return;
    var free = !!(opts && opts.free);
    var s = state();
    var tid = H().activeTicketId ? H().activeTicketId() : null;
    var mine = s.active && (free ? s.ticketId === null : (!!s.ticketId && s.ticketId === tid));
    if (!mine) {
      var pc = '';
      try { pc = require('os').hostname(); } catch (e) { pc = ''; }
      host.innerHTML = '<div class="pb-strip">' +
        '<div class="pb-ico">' + ic('monitor') + '</div>' +
        '<div class="pb-text"><div class="pb-k">Testing on</div><div class="pb-v">This PC <small>' + esc(pc ? pc + ' · ' : '') +
          (free ? 'connect a probe to check another PC with no build' : 'the build must be on this PC') + '</small></div></div>' +
        (free
          ? '<button type="button" class="pv-btn" data-probe-connect-free>' + ic('link', 'ic-sm') + 'Connect a probe</button>'
          : '<button type="button" class="pv-btn" data-probe-connect' + (tid ? '' : ' disabled title="Pick a build first"') + '>' + ic('link', 'ic-sm') + 'Connect a probe</button>') +
      '</div>';
      return;
    }
    var lost = s.lost;
    host.innerHTML = '<div class="pb-strip is-probe' + (lost ? ' is-lost' : '') + '">' +
      '<div class="pb-ico">' + ic(lost ? 'wifiOff' : 'plug') + '</div>' +
      '<div class="pb-text"><div class="pb-k">Testing on' + (free ? ' · quick check, no build' : '') + '</div>' +
        '<div class="pb-v">Probe <span class="pb-code">' + esc(s.code) + '</span> <small>' + esc(hwLine(s.device)) + '</small></div>' +
        (lost ? '<div class="pb-hint">No answer for ' + esc(ago(s.ageMs).replace(' ago', '')) + '. Check that the PC is on and has internet. A test already running carries on there, and its results arrive when it is back.</div>' : '') +
      '</div>' +
      (lost ? '<span class="pb-pill warn"><i></i>No contact</span>' : '<span class="pb-pill ok"><i></i>Online · ' + esc(ago(s.ageMs)) + '</span>') +
      (s.running ? '<button type="button" class="pv-btn danger sm" data-probe-stop>' + ic('stop', 'ic-sm') + 'Stop the test</button>' : '') +
      '<button type="button" class="pv-btn ghost" data-probe-disconnect>' + ic('unlink', 'ic-sm') + 'Disconnect</button>' +
    '</div>';
  }

  // ── "Connect a probe" ────────────────────────────────────────────────────
  function closePicker() {
    if (!picker) return;
    clearInterval(picker.timer);
    try { picker.el.remove(); } catch (e) { /* gone */ }
    document.removeEventListener('keydown', picker.onKey);
    picker = null;
  }
  function matchHtml(device, specs) {
    var cmp = null;
    try { cmp = H().compare ? H().compare(device || {}, specs || {}) : null; } catch (e) { cmp = null; }
    if (!device || !device.cpu) return '<div class="pc-match muted">' + ic('refresh', 'ic-sm') + 'Compared with the build once its parts are read</div>';
    if (!cmp || cmp.match === null || cmp.match === undefined) return '<div class="pc-match muted">' + ic('info', 'ic-sm') + 'The build\'s parts are not filled in, so it cannot be compared</div>';
    if (cmp.match) return '<div class="pc-match ok">' + ic('ok', 'ic-sm') + 'Matches this build</div>';
    return '<div class="pc-match warn">' + ic('warn', 'ic-sm') + '<ul>' + (cmp.mismatches || []).map(function (m) {
      return '<li>' + esc(m.part) + ': this PC has ' + esc(m.here) + ', the build has ' + esc(m.build) + '</li>';
    }).join('') + '</ul></div>';
  }
  function waitedText(iso) {
    var ms = Date.now() - (Date.parse(iso || '') || Date.now());
    var s = Math.max(0, Math.round(ms / 1000));
    return 'waiting ' + (s < 60 ? s + ' s' : Math.round(s / 60) + ' min');
  }
  async function loadPicker() {
    if (!picker) return;
    var list;
    try { list = await D().probeWaiting(); }
    catch (e) { if (picker) picker.body.innerHTML = '<div class="pc-empty"><h3>Could not load the probes</h3><p>' + esc(errText(e)) + '</p></div>'; return; }
    if (!picker) return;
    var t = picker.free ? null : (H().ticket ? H().ticket(picker.ticketId) : null);
    var specs = (t && t.specs) || {};
    if (!list.length) {
      picker.body.innerHTML = '<div class="pc-empty">' +
        '<div class="pb-ico">' + ic('plug', 'ic-lg') + '</div>' +
        '<h3>No probes waiting</h3><p>Open Neo Probe from the USB stick on that PC. Its code shows up here within a few seconds.</p>' +
        '<div class="pc-steps"><div><b>Step 1</b>Plug the Neo Probe stick into the PC</div><div><b>Step 2</b>Open Start Neo Probe and press Yes</div><div><b>Step 3</b>Pick its code here and connect</div></div>' +
      '</div>';
      return;
    }
    picker.body.innerHTML = '<div class="pc-list">' + list.map(function (p) {
      var d = p.device || {};
      var cmp = null;
      if (!picker.free) { try { cmp = H().compare ? H().compare(d, specs) : null; } catch (e) { cmp = null; } }
      var good = cmp && cmp.match === true;
      return '<div class="pc-item">' +
        '<span class="pb-code">' + esc(p.code) + '</span>' +
        '<div><div class="pc-pc">' + esc(d.pc || 'A PC') + ' <small>' + ic('clock', 'ic-sm') + esc(waitedText(p.created_at)) + '</small></div>' +
          '<div class="pc-spec">' + esc([d.cpu, d.gpu, d.ram, d.storage].filter(Boolean).join(' · ') || 'Reading the PC\'s parts…') + '</div>' +
          (picker.free ? '' : matchHtml(d, specs)) + '</div>' +
        '<button type="button" class="pv-btn' + (good ? ' brand' : '') + '" data-probe-pair="' + esc(p.id) + '" data-probe-code="' + esc(p.code) + '">' + ic('link', 'ic-sm') + 'Connect</button>' +
      '</div>';
    }).join('') + '</div>';
  }
  function openPicker(ticketId, opts) {
    var free = !!(opts && opts.free);
    ticketId = free ? null : (ticketId || (H().activeTicketId ? H().activeTicketId() : null));
    if (!free && !ticketId) { H().toast && H().toast('Pick a build first.', 'warning'); return; }
    closePicker();
    var t = free ? null : (H().ticket ? H().ticket(ticketId) : null);
    var sp = (t && t.specs) || {};
    var el = document.createElement('div');
    el.className = 'pc-overlay';
    el.innerHTML = '<div class="pc-dialog" role="dialog" aria-modal="true" aria-labelledby="pc-title">' +
      '<div class="pc-head"><div><h2 id="pc-title">Connect a probe</h2><p>Pick the probe whose code is on that PC\'s screen.</p></div>' +
        '<button type="button" class="pv-btn ghost sm" data-probe-close aria-label="Close">' + ic('x') + '</button></div>' +
      (free
        ? '<div class="pc-for">' + ic('info', 'ic-sm') + '<span><b>No build:</b> a quick check. Neo Forge and the parts checks run on that PC; the results are shown, not saved.</span></div>'
        : '<div class="pc-for">' + ic('chip', 'ic-sm') + '<span>For build <b>' + esc(code6(ticketId)) + '</b>' +
          esc([t && t.customerName, sp.cpu, sp.gpu].filter(Boolean).map(function (x) { return ' · ' + x; }).join('')) + '</span></div>') +
      '<div class="pc-body"><div class="pc-empty"><p>Looking for probes…</p></div></div>' +
      '<div class="pc-foot">' + ic('refresh', 'ic-sm') + 'The list updates every few seconds. A probe that stops answering drops off it.</div>' +
    '</div>';
    document.body.appendChild(el);
    picker = { el: el, body: el.querySelector('.pc-body'), ticketId: ticketId, free: free, timer: null, busy: false,
      onKey: function (e) { if (e.key === 'Escape') closePicker(); } };
    document.addEventListener('keydown', picker.onKey);
    picker.timer = setInterval(function () { if (picker && !picker.busy) loadPicker(); }, PICK_MS);
    loadPicker();
  }
  async function pairWith(sessionId, codeText) {
    if (!picker || picker.busy) return;
    var ticketId = picker.ticketId, free = picker.free;
    picker.busy = true;
    try {
      var s = free ? await D().probePairFree(sessionId) : await D().probePair(sessionId, ticketId);
      closePicker();
      attach(s, free ? null : ticketId, { resume: false });
      H().toast && H().toast('Connected to probe ' + (s.code || codeText) + '. ' + (free ? 'Neo Forge on My Bench now tests ' : 'The tests now run on ') +
        ((s.device && s.device.pc) || 'that PC') + '.', 'success');
    } catch (e) {
      if (picker) picker.busy = false;
      H().toast && H().toast('Could not connect: ' + errText(e), 'error');
      loadPicker();
    }
  }

  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    if (t.closest('[data-probe-connect]')) { if (!t.closest('[data-probe-connect]').disabled) openPicker(); return; }
    if (t.closest('[data-probe-connect-free]')) { openPicker(null, { free: true }); return; }
    if (t.closest('[data-probe-disconnect]')) { disconnect(); return; }
    if (t.closest('[data-probe-stop]')) { stopTests(); return; }
    if (picker && t.closest('[data-probe-close]')) { closePicker(); return; }
    var pb = picker && t.closest('[data-probe-pair]');
    if (pb) { pairWith(pb.getAttribute('data-probe-pair'), pb.getAttribute('data-probe-code')); return; }
    if (picker && t === picker.el) closePicker();   // a click on the dimmed backdrop
  });

  window.NeoProbe = {
    active: function () { return !!cur; },
    info: state,
    handles: function (ch) { return HANDLED.indexOf(ch) !== -1; },
    invoke: invoke,
    attachFor: attachFor,
    attachFree: attachFree,
    detachLocal: detachLocal,
    openPicker: openPicker,
    disconnect: disconnect,
    stopTests: stopTests,
    cancelPort: function () { cancelPort(cur); },
    pcName: function () { return cur && cur.session.device && cur.session.device.pc ? String(cur.session.device.pc) : null; },
    renderStrip: renderStrip,
    onChange: function (f) { if (typeof f === 'function') subs.push(f); },
    _test: { attach: attach, tick: tick, end: end, state: state }
  };
})();
