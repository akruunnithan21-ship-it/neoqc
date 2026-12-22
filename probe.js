/*
  probe.js — Neo Probe's window (probe.html, 1.24). Draws what main.js sends
  (probe:state): the code while waiting, the build and the step while the QC
  lead runs tests, the last console lines, and Stop and close. Text only, via
  textContent: nothing from the server or the tests is ever parsed as HTML.
*/
(function () {
  'use strict';
  var P = window.neoProbe;
  var $ = function (id) { return document.getElementById(id); };
  var STEPS = { cinebench: ['Cinebench R23', 1], ssd: ['SSD speed', 2], furmark: ['Stress test', 3], stress: ['Stress test', 3] };
  var runningSince = null, lastView = null;

  // light or dark, as the PC is set
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var applyTheme = function () { document.body.classList.toggle('dark-mode', !!(mq && mq.matches)); };
  applyTheme();
  if (mq && mq.addEventListener) mq.addEventListener('change', applyTheme);

  function text(id, v) { var el = $(id); if (el) el.textContent = v == null ? '' : String(v); }
  function show(id, on) { var el = $(id); if (el) el.classList.toggle('hidden', !on); }
  function mmss(ms) { var s = Math.max(0, Math.round(ms / 1000)); var m = Math.floor(s / 60); return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }

  // 1.25 — one case port, step by step: unplug, plug in, the verdict.
  function renderPort(p) {
    show('pt-card', !!p);
    show('pv-port-banner', !!p && p.kind !== 'done');   // no steps left to follow
    if (!p) return;
    var done = p.kind === 'done', looking = !done && !p.needsContinue;
    text('pt-eyebrow', p.label + (done ? ' · done' : ' · step ' + p.n + ' of ' + p.of));
    text('pt-title', done ? p.label + (p.passed ? ' works' : ' did not pass') : p.title);
    text('pt-text', done ? (p.passed && p.writeMBps ? 'Wrote test data to the drive and read it back intact.' : p.detail) : p.text);
    show('pt-ok', done && p.passed);
    show('pt-bad', done && !p.passed);
    show('pt-stats', done && !!p.passed && !!p.writeMBps);
    text('pt-write', p.writeMBps + ' MB/s');
    text('pt-read', p.readMBps + ' MB/s');
    text('pt-socket', p.socket || '--');
    Array.prototype.forEach.call($('pt-steps').children, function (el, i) {
      el.className = i >= (p.of || 3) ? 'hidden' : done ? (p.passed ? 'ok' : 'bad') : i + 1 < p.n ? 'ok' : i + 1 === p.n ? 'on' : '';
    });
    show('pt-look', looking);
    text('pt-look-t', p.kind === 'plug' ? 'Looking for it…' : 'Working…');
    show('pt-go', !!p.needsContinue);
    $('pt-go').disabled = false;
    text('pt-hint', p.needsContinue ? 'The QC lead can also press Continue from their desk.'
      : done ? 'Unplug it. The QC lead starts the next port from their desk.' : '');
    tickPort();
  }
  function tickPort() {
    var p = lastView && lastView.state && lastView.state.port;
    text('pt-left', p && p.until ? Math.max(0, Math.round((p.until - Date.now()) / 1000)) + ' s left' : '');
  }

  function render(v) {
    if (!v) return;
    lastView = v;
    var s = v.state || { status: 'starting' };
    var live = v.live || {};
    // A port test needs the person at the PC, so it is not "don't touch it".
    var jobs = (Array.isArray(s.running) ? s.running : []).filter(function (c) { return c !== 'probe:port-test'; });
    var running = jobs.length > 0;
    if (running && !runningSince) runningSince = Date.now();
    if (!running) runningSince = null;

    // the code, split in two halves that are easy to read out
    var code = String(s.code || '');
    var codeEl = $('pv-code');
    if (codeEl) {
      codeEl.textContent = '';
      [code ? code.slice(0, 3) : '···', code ? code.slice(3) : '···'].forEach(function (part) {
        var sp = document.createElement('span'); sp.textContent = part; codeEl.appendChild(sp);
      });
    }
    text('pv-pc', v.pc || 'This PC');
    text('pv-pc-sub', v.device ? '· ' + [v.device.cpu, v.device.gpu, v.device.ram].filter(Boolean).join(' · ') : (v.version ? '· Neo Probe ' + v.version : ''));

    var paired = s.status === 'paired';
    var closed = s.status === 'closed';
    // an old verdict makes way for the next check on this PC
    var port = paired && !(running && s.port && s.port.kind === 'done') ? s.port : null;
    renderPort(port);
    show('pv-code-card', !paired && !closed);
    show('pv-run-card', paired && !port);
    show('pv-status', !port || !!s.error);   // a lost connection still shows
    show('pv-log', !port);
    show('pv-banner', paired && running);

    if (paired) {
      // 1.24.1 — a probe connected with no build: a quick check of this PC
      text('pv-build', s.ticketId ? 'Build #' + String(s.ticketId).slice(-6).toUpperCase() : 'Quick check · no build');
      var who = String(s.pairedBy || 'the QC lead').split(' ')[0];
      text('pv-build-sub', 'Connected by ' + who + ' from the QC desk · code ' + code);
      var step = STEPS[String(live.phase || '')];
      var onDiag = running && s.running.indexOf('sys:run-diagnostics') !== -1;
      var onForge = running && s.running.indexOf('sys:forge-run') !== -1;
      if (onForge) {
        text('pv-step', 'Neo Forge test');
        $('pv-bar-fill').style.width = '50%';
      } else if (onDiag && step) {
        text('pv-step', step[0] + ' · step ' + step[1] + ' of 3');
        $('pv-bar-fill').style.width = Math.round(step[1] / 3 * 100) + '%';
      } else if (running) {
        text('pv-step', onDiag ? 'Starting the stability test' : 'Checking the PC');
        $('pv-bar-fill').style.width = onDiag ? '4%' : '0';
      } else {
        text('pv-step', 'Ready for the next test');
        $('pv-bar-fill').style.width = '0';
      }
      text('pv-time', runningSince ? mmss(Date.now() - runningSince) : '');
      text('pv-cpu', live.cpu != null ? live.cpu + ' °C' : '--');
      text('pv-gpu', live.gpu != null ? live.gpu + ' °C' : '--');
    }

    var st = $('pv-status');
    st.classList.toggle('is-error', !!s.error);
    st.classList.toggle('is-done', closed);
    if (closed) {
      text('pv-status-h', 'Closed');
      text('pv-status-p', 'Neo Probe is cleaning up and will close in a moment.');
    } else if (s.error) {
      text('pv-status-h', 'No connection to the server');
      text('pv-status-p', 'Check that this PC has internet. Neo Probe keeps trying by itself.');
    } else if (s.status === 'waiting') {
      text('pv-status-h', 'Waiting for the QC lead to connect');
      text('pv-status-p', 'Tell them this code. They pick this PC from the list on their own screen, and the tests start from there.');
    } else if (paired) {
      text('pv-status-h', running ? 'Testing' : 'Connected');
      text('pv-status-p', running ? 'The QC lead is running the tests from their desk and sees all of this live.' : 'Waiting for the QC lead to start a test.');
    } else {
      text('pv-status-h', 'Starting…');
      text('pv-status-p', 'Getting a code from the Neo Tokyo server.');
    }
    text('pv-foot-p', running ? 'The QC lead sees all of this live and can stop it from their desk.' : 'Closing removes everything Neo Probe put on this PC.');
    $('pv-quit').disabled = closed;

    var log = $('pv-log');
    log.textContent = '';
    (v.lines || []).slice(-6).forEach(function (l) { var d = document.createElement('div'); d.textContent = l; log.appendChild(d); });
  }

  $('pt-go').addEventListener('click', function () {
    $('pt-go').disabled = true;   // one press; the next step redraws the card
    if (P && P.next) P.next();
  });
  $('pv-quit').addEventListener('click', function () {
    var s = lastView && lastView.state;
    var running = s && Array.isArray(s.running) && s.running.length > 0;
    if (running && !window.confirm('A test is running. Stop it and close Neo Probe?')) return;
    $('pv-quit').disabled = true;
    if (P) P.quit();
  });

  if (P) {
    P.onState(render);
    P.get().then(render, function () { /* the first state comes with onState */ });
  }
  // the step timer ticks between updates
  setInterval(function () { if (runningSince) text('pv-time', mmss(Date.now() - runningSince)); tickPort(); }, 1000);
})();
