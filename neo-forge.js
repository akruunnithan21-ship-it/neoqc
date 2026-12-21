/*
  Neo Service 1.21 — Neo Forge on the bench: test one part at a time
  (owner, 4 Dec 2026). The main-process side is forge-main.js.

  A card under "Stress & Benchmark" on the testing console (#neo-forge). Tabs
  for CPU, GPU, RAM, SSD and the whole PC; each tab lists the tests for that
  part with what they show and their options (minutes, size, drive). One test
  runs at a time on a PC; while it runs the card shows the time, the live
  temperatures, its console and a Stop button.

  Every finished test is saved on the build (diagnostics.forgeTests, newest
  last, at most 60) with a line on the build's event log, and listed under the
  tests. A test still running when the window reloads is picked up again
  (bench-journal.js → app.js checkActiveBenchRun → NeoForge.reattach).

  Talks to the app only through window.NeoBenchHost (app.js): ticket(id),
  activeTicketId(), save(ticket, line), samePc(id), toast(msg, type).

  window.NeoForge = { render(), reattach(run), onFinished(run) }
*/
(function () {
  'use strict';

  var ipc = null;
  try { ipc = require('electron').ipcRenderer; } catch (e) { ipc = null; }
  function H() { return window.NeoBenchHost || null; }
  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(m, t) { var h = H(); if (h && h.toast) h.toast(m, t || 'info'); }

  var MIN = function (list, dflt) { return { key: 'minutes', label: 'Time', values: list.map(function (m) { return [m, m + ' min']; }), dflt: dflt }; };
  var PARTS = [
    { id: 'cpu', name: 'CPU', icon: '<svg class="nf-ic" viewBox="0 0 24 24" aria-hidden="true"><rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/></svg>' },
    { id: 'gpu', name: 'GPU', icon: '<svg class="nf-ic" viewBox="0 0 24 24" aria-hidden="true"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg>' },
    { id: 'ram', name: 'RAM', icon: '<svg class="nf-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19v-3"/><path d="M10 19v-3"/><path d="M14 19v-3"/><path d="M18 19v-3"/><path d="M8 11V9"/><path d="M16 11V9"/><path d="M12 11V9"/><path d="M2 15h20"/><path d="M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.837V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.1a2 2 0 0 0 0-3.837Z"/></svg>' },
    { id: 'ssd', name: 'SSD', icon: '<svg class="nf-ic" viewBox="0 0 24 24" aria-hidden="true"><line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/></svg>' },
    { id: 'sys', name: 'Whole PC', icon: '<svg class="nf-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>' }   // 1.24: line icons, no emojis (owner, 17 Dec)
  ];
  var TESTS = [
    { id: 'cpu-cb-multi', part: 'cpu', name: 'Cinebench R23 · all cores', what: 'One full pass, about 10 minutes. The score shows whether the CPU performs as it should.', opts: [] },
    { id: 'cpu-cb-single', part: 'cpu', name: 'Cinebench R23 · one core', what: 'Single-core speed, about 10 minutes. Games and everyday apps lean on this.', opts: [] },
    { id: 'cpu-p95-smallest', part: 'cpu', name: 'Prime95 · Smallest FFTs', what: 'The cores and their small caches flat out. Finds an unstable CPU or overclock.', opts: [MIN([5, 10, 15, 30, 60], 10)] },
    { id: 'cpu-p95-small', part: 'cpu', name: 'Prime95 · Small FFTs', what: 'The most heat and power a CPU can make. Tests the CPU and its cooler together.', opts: [MIN([5, 10, 15, 30, 60], 15)] },
    { id: 'cpu-p95-blend', part: 'cpu', name: 'Prime95 · Blend', what: 'CPU and RAM together, like a long heavy workload.', opts: [MIN([10, 15, 30, 60], 15)] },
    { id: 'gpu-fm-gl', part: 'gpu', name: 'FurMark donut · OpenGL', what: 'The classic GPU burn at 1920×1080: heat, fans and power delivery.', opts: [MIN([2, 5, 10, 15, 30, 60], 10)] },
    { id: 'gpu-fm-vk', part: 'gpu', name: 'FurMark donut · Vulkan', what: 'The same load through Vulkan, the graphics API most new games use.', opts: [MIN([2, 5, 10, 15, 30, 60], 10)] },
    { id: 'gpu-fm-knot', part: 'gpu', name: 'FurMark knot · OpenGL', what: 'A different shape and load pattern: catches artefacts the donut can miss.', opts: [MIN([2, 5, 10, 15, 30], 5)] },
    { id: 'gpu-fm-knot-vk', part: 'gpu', name: 'FurMark knot · Vulkan', what: 'The knot through Vulkan.', opts: [MIN([2, 5, 10, 15, 30], 5)] },
    { id: 'gpu-vram', part: 'gpu', name: 'Video memory test', what: 'Fills the card’s memory and checks it. Pick the card’s size or a little less.',
      opts: [{ key: 'vramGb', label: 'Memory', values: [2, 4, 6, 8, 10, 12, 16, 20, 24].map(function (g) { return [g, g + ' GB']; }), dflt: 8 }, MIN([2, 5, 10], 5)] },
    { id: 'ram-neo', part: 'ram', name: 'Neo RAM sweep', what: 'Writes a pattern over most of the RAM and reads it back. Any mismatch is a faulty or unstable stick.',
      opts: [{ key: 'percent', label: 'Size', values: [[50, '50% of RAM'], [65, '65% of RAM'], [80, '80% of RAM']], dflt: 80 }, MIN([5, 10, 15, 30, 60], 15)] },
    { id: 'ram-p95-large', part: 'ram', name: 'Prime95 · Large FFTs', what: 'Heavy traffic between the CPU and RAM. Finds a weak memory controller or an unstable XMP / EXPO profile.', opts: [MIN([10, 15, 30, 60], 15)] },
    { id: 'ssd-health', part: 'ssd', quick: true, name: 'Health check', what: 'Wear, temperature and errors from every drive’s own record (SMART). Takes a few seconds.', opts: [] },
    { id: 'ssd-speed', part: 'ssd', name: 'Speed test · every SSD', what: 'Sequential and random read and write, CrystalDiskMark profile. About 2 minutes per drive.', opts: [] },
    { id: 'ssd-sustain', part: 'ssd', name: 'Sustained write', what: 'Writes without a break, measured every 30 seconds. A big drop means the cache ran out or the drive is overheating.',
      opts: [{ key: 'drive', label: 'Drive', values: [], dflt: '' }, MIN([2, 5, 10, 15], 5)] },
    { id: 'sys-idle', part: 'sys', quick: true, name: 'Idle temperatures', what: 'CPU and GPU at rest for 20 seconds. High idle temperatures point to the cooler’s mounting or paste.', opts: [] },
    { id: 'sys-inferno', part: 'sys', name: 'Neo Inferno', what: 'Prime95 Small FFTs and FurMark at the same time: the most heat the cooling and the power supply will ever see.', opts: [MIN([5, 10, 15, 30], 10)] }
  ];
  var VERDICT = {
    pass: ['Passed', 'ok'], measured: ['Measured', 'info'], warn: ['Check', 'warn'], fail: ['Failed', 'bad'], stopped: ['Stopped', 'muted']
  };

  var tab = 'cpu';
  var live = null;          // { runId, testId, name, startedAt, minutes, here }
  var liveTimer = null;
  var drives = null;
  var showAll = false;
  // 1.23.3 — tests run with no build picked (Neo Forge from My Bench): their
  // results are this PC's, kept on screen until the window closes and never
  // saved to a build or the QC report.
  var loose = [];

  function host() { return el('neo-forge'); }
  // 1.23.3 — on My Bench (app.js placeNeoForge) the card tests this PC: the
  // console's build picker may still hold the last build, so it is ignored.
  function onBench() { var r = host(); return !!(r && r.closest && r.closest('#client-welcome-screen')); }
  function ticketId() { if (onBench()) return null; var h = H(); return h && h.activeTicketId ? h.activeTicketId() : null; }
  // 1.24.1 — Neo Forge over a probe (probe-link.js). A probe connected for this
  // card's place (the console's build, or My Bench with no build) runs the
  // tests on its PC; otherwise this PC, as before.
  function probe() {
    var P = window.NeoProbe;
    if (!P || !P.active()) return null;
    var want = onBench() ? null : ticketId();
    return (P.info().ticketId || null) === (want || null) ? P : null;
  }
  function bench(ch, arg) {
    var P = probe();
    if (P && P.handles(ch)) return P.invoke(ch, arg);
    return arg === undefined ? ipc.invoke(ch) : ipc.invoke(ch, arg);
  }
  var probeKey = 'local';
  function syncProbe() {   // the drive list belongs to the PC being tested
    var P = probe(), k = P ? String(P.info().sessionId) : 'local';
    if (k !== probeKey) { probeKey = k; drives = null; }
    return P;
  }
  function ticket() { var h = H(), id = ticketId(); return h && id ? h.ticket(id) : null; }
  function results(t) { return (t && t.diagnostics && Array.isArray(t.diagnostics.forgeTests)) ? t.diagnostics.forgeTests : []; }
  function testById(id) { for (var i = 0; i < TESTS.length; i++) if (TESTS[i].id === id) return TESTS[i]; return null; }
  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function mmss(s) { s = Math.max(0, Math.round(s)); var m = Math.floor(s / 60); return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }

  function optHtml(t, o) {
    var vals = o.values;
    if (o.key === 'drive') {
      vals = (drives || []).map(function (d) { return [d.drive, d.drive + ' · ' + (d.model || 'SSD')]; });
      if (!vals.length) vals = [['', drives ? 'No SSD found' : 'Finding drives…']];
    }
    return '<label class="nf-opt"><span>' + esc(o.label) + '</span><select data-opt="' + esc(o.key) + '" aria-label="' + esc(t.name + ' — ' + o.label) + '">' +
      vals.map(function (v) { return '<option value="' + esc(v[0]) + '"' + (String(v[0]) === String(o.dflt) ? ' selected' : '') + '>' + esc(v[1]) + '</option>'; }).join('') +
      '</select></label>';
  }
  function lastOf(id, list) {
    for (var i = list.length - 1; i >= 0; i--) if (list[i].testId === id) return list[i];
    return null;
  }
  function chip(v) { var x = VERDICT[v] || [v, 'muted']; return '<span class="nf-chip is-' + x[1] + '">' + esc(x[0]) + '</span>'; }

  function render() {
    var root = host();
    if (!root) return;
    var t = ticket();
    var list = t ? results(t) : loose;
    var busy = !!live;
    var P = syncProbe();
    var where = P ? 'the probe\u2019s PC (' + (P.pcName() || P.info().code) + ')' : 'this PC';
    var tests = TESTS.filter(function (x) { return x.part === tab; });
    var html = '' +
      '<div class="nf-head">' +
        '<div><span class="bc-eyebrow">Neo Forge</span><h4 class="nf-title">Test one part at a time</h4>' +
        '<p class="nf-sub">One tool, one mode, one part — for chasing a doubt the full stress run can’t pin down.</p></div>' +
        '<span class="nf-count">' + (!t ? (list.length ? list.length + ' shown · not saved' : (P ? 'Probe ' + esc(P.info().code) : 'No build picked')) : list.length ? list.length + ' result' + (list.length === 1 ? '' : 's') + ' on this build' : 'No results yet') + '</span>' +
      '</div>' +
      // 1.23.3 — with no build picked the tests still run, on this PC only.
      (!t ? '<p class="nf-pick">' + (onBench()
        ? 'Tests ' + esc(where) + '. The results show below and are not saved to a build. To save them on a build, open its card above and use Neo Forge there.'
        : 'No build picked: the tests run on ' + esc(where) + ' and the results show below only. Pick a build at the top to save them on it.') + '</p>' : '') +
      (t && P ? '<p class="nf-pick">Runs on ' + esc(where) + ', over the probe. Results are saved on this build.</p>' : '') +
      '<div class="nf-tabs" role="tablist" aria-label="Part to test">' +
        PARTS.map(function (p) {
          var n = list.filter(function (r) { return r.part === p.id; }).length;
          return '<button type="button" role="tab" class="nf-tab' + (p.id === tab ? ' is-on' : '') + '" aria-selected="' + (p.id === tab) + '" data-nf-tab="' + p.id + '">' +
            '<span aria-hidden="true">' + p.icon + '</span>' + esc(p.name) + (n ? '<em>' + n + '</em>' : '') + '</button>';
        }).join('') +
      '</div>' +
      '<div class="nf-list" role="tabpanel">' +
        tests.map(function (x) {
          var last = lastOf(x.id, list);
          return '<div class="nf-test" data-nf-test="' + x.id + '">' +
            '<div class="nf-test-main"><div class="nf-test-name">' + esc(x.name) + (x.quick ? ' <span class="nf-quick">quick</span>' : '') + '</div>' +
              '<div class="nf-test-what">' + esc(x.what) + '</div>' +
              (last ? '<div class="nf-test-last">' + chip(last.verdict) + ' <span>' + esc(last.summary || '') + '</span> <time>' + esc(when(last.finishedAt)) + '</time></div>' : '') +
            '</div>' +
            '<div class="nf-test-side">' + x.opts.map(function (o) { return optHtml(x, o); }).join('') +
              '<button type="button" class="nf-run" data-nf-run="' + x.id + '"' + (busy ? ' disabled' : '') + '>' + (x.quick ? 'Check' : 'Run') + '</button>' +
            '</div>' +
          '</div>';
        }).join('') +
      '</div>' +
      '<div class="nf-live' + (live ? '' : ' hidden') + '" id="nf-live" aria-live="polite">' + liveHtml() + '</div>' +
      resultsHtml(list, t ? 'Results on this build' : 'Not saved to a build');
    root.innerHTML = html;
    if (tab === 'ssd' && drives === null) loadDrives();
  }

  function liveHtml() {
    if (!live) return '';
    var secs = (Date.now() - Date.parse(live.startedAt)) / 1000;
    var total = live.minutes ? live.minutes * 60 : null;
    var pct = total ? Math.min(100, Math.round(secs / total * 100)) : null;
    return '<div class="nf-live-head"><span class="nf-live-dot" aria-hidden="true"></span><b>' + esc(live.name) + '</b>' +
      '<span class="nf-live-time" id="nf-live-time">' + mmss(secs) + (total ? ' / ' + mmss(total) : '') + '</span>' +
      '<button type="button" class="nf-stop" data-nf-stop>Stop</button></div>' +
      '<div class="nf-bar' + (pct == null ? ' is-open' : '') + '"><i id="nf-bar" style="width:' + (pct == null ? 100 : pct) + '%"></i></div>' +
      '<div class="nf-live-temps" id="nf-live-temps">' + esc(live.temps || 'Temperatures appear in a few seconds…') + '</div>' +
      '<div class="nf-log" id="nf-log">' + (live.lines || []).map(function (l) { return '<div>' + esc(l) + '</div>'; }).join('') + '</div>';
  }

  function resultsHtml(list, head) {
    if (!list.length) return '';
    var rows = list.slice().reverse();
    var shown = showAll ? rows : rows.slice(0, 6);
    return '<div class="nf-results"><div class="nf-results-head">' + esc(head || 'Results on this build') + '</div>' +
      shown.map(function (r) {
        var temps = [];
        if (r.temps && r.temps.cpu) temps.push('CPU max ' + r.temps.cpu.max + '°C');
        if (r.temps && r.temps.gpu) temps.push('GPU max ' + r.temps.gpu.max + '°C');
        return '<div class="nf-res">' + chip(r.verdict) +
          '<div class="nf-res-main"><b>' + esc(r.label || r.testId) + '</b><span>' + esc(r.summary || '') + '</span>' +
          (temps.length ? '<small>' + esc(temps.join(' · ')) + '</small>' : '') + '</div>' +
          '<time>' + esc(when(r.finishedAt)) + '</time></div>';
      }).join('') +
      (rows.length > 6 ? '<button type="button" class="nf-more" data-nf-more>' + (showAll ? 'Show fewer' : 'Show all ' + rows.length) + '</button>' : '') +
      '</div>';
  }

  var drivesLoading = false;
  function loadDrives() {
    if (drivesLoading) return;
    if (!ipc) { drives = []; return; }
    drivesLoading = true;
    bench('sys:forge-drives').then(function (r) { drives = (r && r.drives) || []; drivesLoading = false; render(); },
      function () { drives = []; drivesLoading = false; render(); });
  }

  function readOpts(testId) {
    var row = document.querySelector('[data-nf-test="' + testId + '"]');
    var o = {};
    if (!row) return o;
    Array.prototype.forEach.call(row.querySelectorAll('select[data-opt]'), function (s) { o[s.getAttribute('data-opt')] = s.value; });
    return o;
  }

  function startLive(info) {
    live = { runId: info.runId || null, testId: info.testId, name: info.name, startedAt: info.startedAt || new Date().toISOString(),
      minutes: info.minutes || null, lines: (info.lines || []).slice(-80), temps: null, here: !!info.here };
    clearInterval(liveTimer);
    liveTimer = setInterval(function () {
      if (!live) { clearInterval(liveTimer); return; }
      var tEl = el('nf-live-time'), bar = el('nf-bar');
      var secs = (Date.now() - Date.parse(live.startedAt)) / 1000;
      var total = live.minutes ? live.minutes * 60 : null;
      if (tEl) tEl.textContent = mmss(secs) + (total ? ' / ' + mmss(total) : '');
      if (bar && total) bar.style.width = Math.min(100, Math.round(secs / total * 100)) + '%';
    }, 1000);
    render();
    var lg = el('nf-log'); if (lg) lg.scrollTop = lg.scrollHeight;
  }
  function endLive() { live = null; clearInterval(liveTimer); liveTimer = null; }

  async function saveResult(res) {
    if (res && !res.ticketId) {   // no build: this PC's list only
      if (!(res.runId && loose.some(function (r) { return r.runId === res.runId; }))) {
        loose.push({ runId: res.runId || null, testId: res.testId, part: res.part, label: res.label, verdict: res.verdict,
          summary: res.summary, temps: res.temps || null, startedAt: res.startedAt, finishedAt: res.finishedAt || new Date().toISOString() });
        if (loose.length > 30) loose.splice(0, loose.length - 30);
      }
      return true;
    }
    var h = H();
    var t = h && res && res.ticketId ? h.ticket(res.ticketId) : null;
    if (!t) return false;
    if (!t.diagnostics) t.diagnostics = {};
    var list = Array.isArray(t.diagnostics.forgeTests) ? t.diagnostics.forgeTests : (t.diagnostics.forgeTests = []);
    if (res.runId && list.some(function (r) { return r.runId === res.runId; })) return true;   // already saved
    list.push({
      runId: res.runId || null, testId: res.testId, part: res.part, label: res.label, verdict: res.verdict,
      summary: res.summary, score: res.score != null ? res.score : null, unit: res.unit || null,
      minutes: res.minutes || null, startedAt: res.startedAt, finishedAt: res.finishedAt || new Date().toISOString(),
      durationSec: res.durationSec || null, temps: res.temps || null, clocks: res.clocks || null, detail: res.detail || null,
      // 1.22 — who ran it, on which PC, and which graphics chip the GPU readings came from.
      by: h.who ? h.who() : null, pc: h.pc ? h.pc() : null, gpuSensor: res.gpuSensor || null
    });
    if (list.length > 60) list.splice(0, list.length - 60);
    await h.save(t, 'Neo Forge · ' + res.label + ': ' + (VERDICT[res.verdict] ? VERDICT[res.verdict][0] : res.verdict) + ' — ' + res.summary);
    return true;
  }

  async function runTest(testId) {
    var x = testById(testId);
    var h = H();
    var tid = ticketId() || null;   // null = no build picked: this PC only (1.23.3)
    if (!x || !h || live) return;
    if (x.quick) return runQuick(x, tid);
    if (tid && h.samePc) {
      var go = await h.samePc(tid);
      if (!go) return;
    }
    var o = readOpts(testId);
    var minutes = o.minutes ? Number(o.minutes) : null;
    startLive({ testId: testId, name: x.name, minutes: minutes, here: true });
    var res = null;
    try {
      res = await bench('sys:forge-run', Object.assign({ testId: testId, ticketId: tid }, o));
    } catch (e) { res = { success: false, error: e.message }; }
    endLive();
    // the console moved away while the probe runs it: it carries on there
    if (res && res.keepsRunning) { toast(res.error, 'info'); render(); return; }
    if (res && res.busy) { toast('A test is already running on this PC. Neo Service reconnected to it.', 'warning'); render(); checkRunning(); return; }
    if (!res || !res.success) { toast('Neo Forge could not run that test: ' + ((res && res.error) || 'unknown error'), 'error'); render(); return; }
    try { await saveResult(res); } catch (e) { toast('The result could not be saved: ' + e.message, 'error'); }
    if (res.runId) { try { ipc.send('diag:ack-run', res.runId); } catch (e) { /* ignore */ } }
    toast(x.name + ': ' + res.summary, res.verdict === 'fail' ? 'error' : res.verdict === 'warn' ? 'warning' : 'success', 9000);
    render();
  }

  async function runQuick(x, tid) {
    var btn = document.querySelector('[data-nf-run="' + x.id + '"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
    var started = new Date().toISOString(), res;
    try {
      if (x.id === 'ssd-health') {
        var r = await bench('sys:qc-disks');
        var disks = (r && r.disks) || [];
        if (!r || r.ok === false || !disks.length) res = { verdict: 'fail', summary: (r && r.error) || 'No drive reported its health.' };
        else {
          var bad = disks.filter(function (d) { return d.level === 'bad'; }), warn = disks.filter(function (d) { return d.level === 'warn'; });
          res = { verdict: bad.length ? 'fail' : warn.length ? 'warn' : 'pass',
            summary: disks.map(function (d) { return (d.model || 'Drive') + ': ' + (d.health || '?') + (d.wear != null ? ', ' + d.wear + '% worn' : '') + (d.tempC != null ? ', ' + d.tempC + '°C' : ''); }).join(' · '),
            detail: { disks: disks } };
        }
      } else if (x.id === 'sys-idle') {
        var i = await bench('sys:qc-idle-temps', { seconds: 20 });
        if (!i || i.ok === false) res = { verdict: 'fail', summary: (i && i.error) || 'The temperatures could not be read.' };
        else {
          var hot = (i.cpuC != null && i.cpuC >= 60) || (i.gpuC != null && i.gpuC >= 60);
          if (i.cpuC == null && i.gpuC == null) res = { verdict: 'fail', summary: 'No temperature sensor could be read. Neo Service needs to run as administrator for the sensors.' };
          else res = { verdict: hot ? 'warn' : 'measured', summary: 'At rest: CPU ' + (i.cpuC != null ? i.cpuC + '°C' : 'not read') + ', GPU ' + (i.gpuC != null ? i.gpuC + '°C' : 'not read') + (hot ? ' — high for an idle PC.' : '.'),
            temps: { cpu: i.cpuC != null ? { min: i.cpuC, max: i.cpuC, avg: i.cpuC } : null, gpu: i.gpuC != null ? { min: i.gpuC, max: i.gpuC, avg: i.gpuC } : null } };
        }
      }
    } catch (e) { res = { verdict: 'fail', summary: e.message }; }
    res = Object.assign({ ticketId: tid, testId: x.id, part: x.part, label: x.name, startedAt: started, finishedAt: new Date().toISOString(), runId: 'q_' + Date.now().toString(36) }, res);
    try { await saveResult(res); } catch (e) { toast('The result could not be saved: ' + e.message, 'error'); }
    toast(x.name + ': ' + res.summary, res.verdict === 'fail' ? 'error' : res.verdict === 'warn' ? 'warning' : 'success', 8000);
    render();
  }

  // A test that was running before the window reloaded.
  function reattach(run) {
    if (!run) return;
    if (run.running) {
      if (live && live.runId === run.id) return;
      var x = testById(run.mode) || { name: run.label || 'Neo Forge test' };
      startLive({ runId: run.id, testId: run.mode, name: x.name + ' (reconnected)', startedAt: run.startedAt,
        minutes: null, lines: (run.log || []).map(function (l) { return l.line; }) });
      return;
    }
    onFinished(run);
  }
  async function onFinished(run) {
    if (live && live.here && (!live.runId || live.runId === run.id)) return;   // the page that started it saves it
    endLive();
    var res = run.result || null;
    if (run.interrupted || !res) {
      res = { runId: run.id, ticketId: run.ticketId, testId: run.mode, part: (testById(run.mode) || {}).part, label: run.label,
        verdict: 'stopped', summary: 'Cut off when Neo Service stopped' + (run.phase ? ' (' + run.phase + ')' : '') + '.',
        startedAt: run.startedAt, finishedAt: run.finishedAt, temps: run.partial && run.partial.temps ? run.partial.temps : null };
    }
    var saved = false;
    try { saved = await saveResult(res); } catch (e) { saved = false; }
    try { if (ipc) ipc.send('diag:ack-run', run.id); } catch (e) { /* ignore */ }
    if (saved) toast('Neo Forge · ' + (res.label || '') + ' finished while the window was reloading: ' + (res.summary || ''), res.verdict === 'fail' ? 'error' : 'info', 9000);
    render();
  }
  function checkRunning() {
    if (!ipc || probe()) return;   // over a probe, probe-link.js follows its run
    ipc.invoke('diag:active-run').then(function (run) { if (run && run.kind === 'forge') reattach(run); }, function () {});
  }

  // ── events ─────────────────────────────────────────────────────────────────
  document.addEventListener('click', function (e) {
    var root = host();
    if (!root || !root.contains(e.target)) return;
    var tb = e.target.closest('[data-nf-tab]');
    if (tb) { tab = tb.getAttribute('data-nf-tab'); render(); return; }
    var rb = e.target.closest('[data-nf-run]');
    if (rb && !rb.disabled) { runTest(rb.getAttribute('data-nf-run')); return; }
    if (e.target.closest('[data-nf-stop]')) {
      if (ipc) bench('sys:forge-stop');
      var lg = el('nf-log'); if (lg) { var d = document.createElement('div'); d.textContent = 'Stopping…'; lg.appendChild(d); }
      return;
    }
    if (e.target.closest('[data-nf-more]')) { showAll = !showAll; render(); }
  });
  document.addEventListener('keydown', function (e) {
    var root = host();
    if (!root || !root.contains(e.target) || !e.target.matches('[data-nf-tab]')) return;
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    var i = PARTS.findIndex(function (p) { return p.id === tab; });
    tab = PARTS[(i + (e.key === 'ArrowRight' ? 1 : PARTS.length - 1)) % PARTS.length].id;
    render();
    var b = document.querySelector('[data-nf-tab="' + tab + '"]'); if (b) b.focus();
    e.preventDefault();
  });
  if (ipc) {
    ipc.on('forge:log', function (ev, line) {
      if (!live) return;
      live.lines.push(String(line));
      if (live.lines.length > 200) live.lines.splice(0, live.lines.length - 200);
      var lg = el('nf-log');
      if (lg) { var d = document.createElement('div'); d.textContent = String(line); lg.appendChild(d); lg.scrollTop = lg.scrollHeight; }
    });
    ipc.on('sys:sensor-update', function (ev, p) {
      if (!live || !p) return;
      var parts = [];
      if (p.cpuTemp != null) parts.push('CPU ' + Math.round(p.cpuTemp) + '°C' + (p.cpuLoad != null ? ' · ' + Math.round(p.cpuLoad) + '%' : ''));
      if (p.gpuTemp != null) parts.push('GPU ' + Math.round(p.gpuTemp) + '°C' + (p.gpuLoad != null ? ' · ' + Math.round(p.gpuLoad) + '%' : ''));
      if (!parts.length) return;
      live.temps = parts.join('   ');
      var tEl = el('nf-live-temps'); if (tEl) tEl.textContent = live.temps;
    });
  }

  // 1.24.1 — a Neo Forge test that finished on a probe while this window was
  // away or reloading (probe-link.js remembers it, app.js hands it here).
  async function applyRemote(res) {
    if (!res) return;
    var saved = false;
    try { saved = await saveResult(res); } catch (e) { saved = false; }
    if (saved) toast('Neo Forge · ' + (res.label || '') + ' finished on the probe: ' + (res.summary || ''), res.verdict === 'fail' ? 'error' : 'info');
    render();
  }
  window.NeoForge = { render: render, reattach: reattach, onFinished: onFinished, applyRemote: applyRemote, TESTS: TESTS };
  // 1.23.2 — draw the card once at start-up too, so Neo Forge is on the bench
  // before a build is picked (app.js draws it again on every pick).
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { try { render(); } catch (e) { /* drawn on the next pick */ } });
  else { try { render(); } catch (e) { /* drawn on the next pick */ } }
})();
