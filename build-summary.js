/*
  Neo Service 1.16 — the build summary page (QC → New builds).

  Owner, 25 Nov 2026: "make the qc page redesign too with clicking on the
  ticket opens up a fullscreen summary with the edit button on the top right".
  A click on a build card opens this read-only page; Edit opens the full
  ticket form (app.js openTicketModal), where every change is made. Modelled
  on the Service / RMA summary (ticket-summary.js): header with Edit top
  right, the status band (steps, now, deadline), details on the left and
  status, flags and activity on the right.

  1.23 (owner, 7 Dec 2026: "nicer, with detailed and less cluttered status
  and details"):
    • the status band says everything about where the build stands in one
      place: the now line, the steps, and five facts at a glance (technician,
      deadline or finish, build time, QC result, stress test);
    • the QC result is the printed report's own (print-render.js verdict()),
      so the summary never says "passed" while the report says "failed",
      with what to fix and how;
    • the test tiles show the QC limit each reading is held to;
    • the checks show only what is still open (every check on request);
    • the activity folds repeats ("× 5") and shows the latest first.

  The steps come from the ticket's own fields, the same ones the board and
  the auto-complete in renderDashboard() read:
    Booked → Parts → Assembly → QC checks → Stress test → Done
  status 'awaiting' = Parts, 'building' = Assembly, 'waiting_qc' = QC checks,
  'qc_testing' = QC checks until all 11 are ticked, then Stress test until it
  is signed off, then Done; 'completed' = every step done.

  Reads appState.tickets only; writes nothing.
  window.NeoBuildSummary = { open(ticketId), close(), isOpen(), view(t) }.
*/
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fn(name) { return typeof window[name] === 'function' ? window[name] : null; }
  function allTickets() {
    try { return (typeof appState !== 'undefined' && appState && Array.isArray(appState.tickets)) ? appState.tickets : []; }
    catch (e) { return []; }
  }
  function settings() {
    try { return (typeof appState !== 'undefined' && appState && appState.settings) || {}; } catch (e) { return {}; }
  }
  function findTicket(id) {
    var list = allTickets();
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
    return null;
  }

  // ── dates ───────────────────────────────────────────────────────────────
  // Every time here is a moment, shown in this PC's time (1.19: the deadline
  // too; it used to be read as UTC, so 6:00 pm showed as 12:30).
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function ms(v) { if (!v) return null; var t = Date.parse(v); return isNaN(t) ? null : t; }
  function hm(h, m) { return (h % 12 || 12) + ':' + (m < 10 ? '0' : '') + m + (h < 12 ? ' am' : ' pm'); }
  function fmtDate(v) {
    var t = ms(v); if (t == null) return '';
    var d = new Date(t);
    return d.getDate() + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear();
  }
  function fmtDay(v) {
    var t = ms(v); if (t == null) return '';
    var d = new Date(t);
    return d.getDate() + ' ' + MON[d.getMonth()];
  }
  function fmtWhen(v) {
    var t = ms(v); if (t == null) return '';
    var d = new Date(t);
    return d.getDate() + ' ' + MON[d.getMonth()] + ', ' + hm(d.getHours(), d.getMinutes());
  }
  function fmtTime(v) {
    var t = ms(v); if (t == null) return '';
    var d = new Date(t);
    return hm(d.getHours(), d.getMinutes());
  }
  function fmtDeadline(v) { return fmtWhen(v); }
  function fmtDur(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    if (!s) return '';
    var h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    if (h) return h + ' h' + (m ? ' ' + m + ' min' : '');
    return Math.max(1, m) + ' min';
  }
  // "3 days", "5 h", "40 min": how long, in the largest unit that fits.
  function fmtSpan(msLen) {
    var m = Math.round(Math.abs(msLen) / 60000);
    if (m < 60) return Math.max(1, m) + ' min';
    var h = Math.round(m / 60);
    if (h < 48) return h + ' h';
    var d = Math.round(h / 24);
    return d + ' days';
  }
  function num(v) { var n = Number(v); return isFinite(n) && n !== 0 ? n : null; }
  function int(v) { var n = num(v); return n == null ? '' : Math.round(n).toLocaleString('en-IN'); }
  function showPhone(p) {
    var n = String(p || '').replace(/\D/g, '');
    if (n.length === 12 && n.indexOf('91') === 0) return '+91 ' + n.slice(2, 7) + ' ' + n.slice(7);
    if (n.length === 10) return n.slice(0, 5) + ' ' + n.slice(5);
    return p || '';
  }
  function first(s) { return String(s || '').trim().split(/\s+/)[0] || ''; }
  function sentence(s) { s = String(s || '').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  // ── the ticket's own numbers (same rules as app.js) ─────────────────────
  var BUILD_CHECKS = [
    ['cpuRamSsd', 'CPU, RAM and SSD seated'],
    ['moboCase', 'Motherboard in the case'],
    ['cooler', 'Cooler installed'],
    ['cables', 'Cable management'],
    ['posted', 'Posted to BIOS']
  ];
  var QC_GROUPS = [
    ['Physical', [['physCabinet', 'Cabinet scratch-free'], ['physMobo', 'Socket and pins OK'], ['physRam', 'RAM checked and clean'], ['physScrews', 'All screws secured']]],
    ['Software', [['softWindows', 'Windows activated'], ['softDrivers', 'Drivers installed'], ['softBios', 'BIOS up to date']]],
    ['Ports', [['portUsb', 'USB ports'], ['portVideo', 'HDMI and DP outputs'], ['portAudio', 'Audio in and out'], ['portWifi', 'Wi-Fi antenna']]]
  ];
  function countChecks(obj, keys) {
    var n = 0; obj = obj || {};
    keys.forEach(function (k) { if (obj[k]) n++; });
    return n;
  }
  var QC_KEYS = [];
  QC_GROUPS.forEach(function (g) { g[1].forEach(function (c) { QC_KEYS.push(c[0]); }); });
  var BUILD_KEYS = BUILD_CHECKS.map(function (c) { return c[0]; });

  function qcPct(t) { var f = fn('calculateQcPercentage'); return f ? Math.round(f(t) || 0) : Math.round(countChecks(t.qcChecks, QC_KEYS) / QC_KEYS.length * 100); }
  function statusLabel(s) { var f = fn('getStatusLabelText'); return f ? f(s) : s; }
  function risk(t) {
    if (!t || t.status === 'completed') return '';
    var f = fn('deadlineRisk'); return f ? f(t.deadline) : '';
  }
  function countdown(t) { var f = fn('deadlineCountdown'); return f ? f(t.deadline) : ''; }
  function techInfo(t) {
    var f = fn('buildTechInfo');
    if (f) { try { return f(t); } catch (e) { /* plain */ } }
    return t.technician ? { label: t.technician, tone: 'ok' } : { label: 'No technician yet', tone: 'warn' };
  }
  function isQueued(t) { var f = fn('isQueuedBuildTicket'); try { return f ? !!f(t) : false; } catch (e) { return false; } }
  function awaitingList(t) {
    var f = fn('parseAwaitingComponents');
    if (!t.missingComponentsToggle) return [];
    try { return f ? f(t.missingComponents) || [] : []; } catch (e) { return []; }
  }
  function damagedList(t) {
    var l = t.damagedComponents || (t.specs && t.specs.__damaged);
    return Array.isArray(l) ? l : [];
  }
  // Editing a build needs the QC screen (modules.js). No registry (the dev
  // harness, an old build): as before.
  function canEdit() {
    var m = window.NeoQcModules;
    if (!m || typeof m.canOpen !== 'function') return true;
    try { return m.canOpen('staff'); } catch (e) { return true; }
  }
  // 1.19: a finished build is handed over (QC, or customer success).
  function handBtn(t) {
    var B = window.NeoCareBits;
    if (!B || t.status !== 'completed') return '';
    if (t.handedOverAt) return B.canUndo() ? '<button type="button" class="secondary-btn" data-bs="unhand">Undo handed over</button>' : '';
    return B.canHandOver() ? '<button type="button" class="primary-pink-btn bs-hand" data-bs="hand">Mark handed over</button>' : '';
  }
  function staffName(email) {
    var d = window.NeoQcData; var n = '';
    try { n = d && d.nameOf ? d.nameOf(email) : ''; } catch (e) { n = ''; }
    if (n && String(n).indexOf('@') === -1) return n;
    // No name on file: the part before the @, as words ("anu.k" → "Anu K").
    return String(email || '').split('@')[0].split(/[._-]+/).filter(Boolean).map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' ');
  }
  // A person as the page shows them: a name stays a name, an email becomes
  // the staff member's name (or the part before the @).
  function personName(s) { s = String(s || '').trim(); return s.indexOf('@') !== -1 ? staffName(s) : s; }
  function queryCount(id) {
    try { return (typeof ticketQueryCounts !== 'undefined' && ticketQueryCounts && ticketQueryCounts[id]) || 0; } catch (e) { return 0; }
  }
  function code(t) {
    var f = fn('buildTrackCode');
    return f ? f(t) : String(t.id || '').slice(-6).toUpperCase();
  }
  function events(t) { return (t.diagnostics && Array.isArray(t.diagnostics.eventLog)) ? t.diagnostics.eventLog : []; }
  // Who signed the stress test off: the newest sign-off line in the log.
  function signedOffBy(t) {
    var by = '', at = 0;
    events(t).forEach(function (e) {
      if (!e || !/signed off/i.test(String(e.event || ''))) return;
      var w = ms(e.timestamp) || 0;
      if (w >= at) { at = w; by = e.user || ''; }
    });
    return by;
  }

  // ── the QC result: the printed report's verdict ─────────────────────────
  // The report (print-render.js) decides pass, fail and re-test; this page
  // shows the same, worked out without printing. Cached per ticket version:
  // the board repaints the page on every change anywhere.
  function anyResults(t) {
    var d = t.diagnostics || {};
    return !!(t.stressRuns || num(d.cpuTempMax) != null || num(d.cinebench) != null || num(d.furmark) != null ||
      num(d.ssdRead) != null || d.ramStress != null || d.ramTest || (d.prime95 && d.prime95.overallResult) ||
      (Array.isArray(d.casePorts) && d.casePorts.length));
  }
  var vMemo = { key: '', v: null };
  function qcVerdict(t) {
    var R = window.NeoQcPrintRender;
    if (!R || typeof R.verdict !== 'function' || !anyResults(t)) return null;
    var st = settings();
    var key = [t.id, t.updatedAt || '', t.status, t.stressRuns || 0, events(t).length, countChecks(t.qcChecks, QC_KEYS),
      JSON.stringify(t.reportOverrides || null), st.cpuMaxTemp, st.gpuMaxTemp, st.minCinebench, st.minFurmark, st.minSsdRead, st.minSsdWrite].join('|');
    if (vMemo.key === key) return vMemo.v;
    var eff = t;
    var e = fn('reportEffectiveTicket');
    if (e) { try { eff = e(t); } catch (x) { eff = t; } }
    var v = null;
    try { v = R.verdict(eff, st); } catch (x) { v = null; }
    vMemo = { key: key, v: v };
    return v;
  }
  // The report's items as this page shows them. The QC checklist line is
  // left to the Checks section; while the build is still in QC a reading
  // that was never taken is "not run yet" (level 'todo'), not a re-test.
  function pageItems(t, v) {
    var open = t.status !== 'completed' && !t.stressSignedOff;
    return ((v && v.items) || []).filter(function (i) { return i.test !== 'QC checklist'; }).map(function (i) {
      if (open && i.level === 'retest' && /^No .*recorded\.?$/i.test(String(i.found || ''))) return { level: 'todo', test: i.test, found: 'Not run yet.', fix: i.fix };
      return i;
    });
  }
  // The verdict in the page's words: { tone, label, sub, n, items }.
  function verdictWords(t, v) {
    if (!v) return { tone: 'muted', label: 'Not tested yet', sub: 'Runs on the bench after the QC checks', n: {}, items: [] };
    var items = pageItems(t, v);
    var n = { fail: 0, retest: 0, check: 0, todo: 0 };
    items.forEach(function (i) { if (n[i.level] != null) n[i.level]++; });
    var out = { n: n, items: items };
    if (v.stamp === 'QC FAILED') { out.tone = 'bad'; out.label = 'QC failed'; out.sub = n.fail ? [n.fail + ' to fix', n.retest ? n.retest + ' to re-test' : ''].filter(Boolean).join(' · ') : 'A test did not pass'; }
    else if (n.retest) { out.tone = 'warn'; out.label = 'Re-test needed'; out.sub = plural(n.retest, 'reading') + ' to take again'; }
    else if (n.todo || v.stamp === 'PENDING') { out.tone = 'muted'; out.label = 'Tests not finished'; out.sub = n.todo ? plural(n.todo, 'test') + ' still to run' : 'Some results are still missing'; }
    else { out.tone = 'ok'; out.label = 'QC approved'; out.sub = n.check ? plural(n.check, 'note') + ' to look at' : 'Every test passed'; }
    return out;
  }
  function names(items, level) { return items.filter(function (i) { return i.level === level; }).map(function (i) { return i.test; }).join(', '); }

  // ── the steps ───────────────────────────────────────────────────────────
  var STEPS = [
    { key: 'booked', label: 'Booked' },
    { key: 'parts', label: 'Parts' },
    { key: 'assembly', label: 'Assembly' },
    { key: 'qc', label: 'QC checks' },
    { key: 'stress', label: 'Stress test' },
    { key: 'done', label: 'Done' }
  ];
  function stepsFor(t) {
    var qp = qcPct(t);
    var signed = !!t.stressSignedOff;
    var cur;
    if (t.status === 'completed') cur = STEPS.length;
    else if (t.status === 'awaiting') cur = 1;
    else if (t.status === 'building') cur = 2;
    else if (t.status === 'waiting_qc') cur = 3;
    else if (t.status === 'qc_testing') cur = qp < 100 ? 3 : (!signed ? 4 : 5);
    else cur = 0;
    var bN = countChecks(t.buildChecks, BUILD_KEYS), qN = countChecks(t.qcChecks, QC_KEYS);
    var runs = t.stressRuns || 0;
    var v = (t.specs && t.specs.__verify) || {};
    var aw = awaitingList(t);
    var subs = STEPS.map(function (st, i) {
      var state = i < cur ? 'done' : i === cur ? 'now' : 'todo';
      switch (st.key) {
        case 'booked': return fmtDate(t.createdAt);
        case 'parts':
          if (state === 'now') return aw.length ? 'Waiting on ' + aw.length + ' part' + (aw.length === 1 ? '' : 's') : 'Waiting on parts';
          return state === 'done' ? (t.missingComponentsToggle ? 'Some still due' : 'All in') : '';
        case 'assembly':
          if (state === 'done') return v.buildFinishedAt ? fmtDate(v.buildFinishedAt) : bN + ' of 5 checks';
          return state === 'now' || bN ? bN + ' of 5 checks' : '';
        case 'qc':
          if (state === 'now' && t.status === 'waiting_qc' && !qN) return 'Waiting for QC';
          return state !== 'todo' || qN ? qN + ' of ' + QC_KEYS.length : '';
        case 'stress':
          if (signed) return 'Signed off';
          return runs ? runs + ' run' + (runs === 1 ? '' : 's') : (state === 'now' ? 'Not run yet' : '');
        case 'done': return t.status === 'completed' ? fmtDate(t.completedAt) : '';
      }
      return '';
    });
    var states = STEPS.map(function (st, i) { return i < cur ? 'done' : i === cur ? 'now' : 'todo'; });
    return { cur: cur, states: states, subs: subs };
  }

  function nowSentence(t) {
    var qp = qcPct(t);
    var bN = countChecks(t.buildChecks, BUILD_KEYS), qN = countChecks(t.qcChecks, QC_KEYS);
    var tech = first(t.technician);
    var runs = t.stressRuns || 0;
    switch (t.status) {
      case 'completed': return { tone: 'ok', text: 'Passed QC and finished' + (t.completedAt ? ' on ' + fmtDate(t.completedAt) : '') };
      case 'awaiting': {
        var aw = awaitingList(t);
        var f = fn('formatMissingComponentsHuman');
        return { tone: 'wait', text: 'Waiting for parts' + (aw.length && f ? ': ' + f(t.missingComponents) : '') };
      }
      case 'building':
        if (isQueued(t)) return { tone: 'wait', text: 'In the build queue, waiting for a technician' };
        return { tone: 'shop', text: (tech ? 'Being assembled by ' + tech : 'Assembly, nobody assigned yet') + ' · ' + bN + ' of 5 build checks done' };
      case 'waiting_qc': return { tone: 'shop', text: 'Built' + (tech ? ' by ' + tech : '') + ', waiting for QC' };
      case 'qc_testing':
        if (qp < 100) return { tone: 'shop', text: 'QC checks in progress · ' + qN + ' of ' + QC_KEYS.length + ' done' + (runs ? ' · ' + runs + ' stress run' + (runs === 1 ? '' : 's') : '') };
        if (!t.stressSignedOff) return { tone: 'shop', text: runs ? 'Stress tested ' + runs + ' time' + (runs === 1 ? '' : 's') + ', waiting for the sign-off' : 'QC checks done, waiting for the stress test' };
        return { tone: 'ok', text: 'Every check done, ready to close' };
    }
    return { tone: 'shop', text: statusLabel(t.status) };
  }

  // The now line on this page: the sentence above, corrected by the report.
  // A build closed as passed whose report says otherwise says so plainly.
  function reportSays(vw) { return vw.tone === 'bad' ? 'QC failed' : 'a re-test is needed'; }
  function nowLine(t, vw) {
    var now = nowSentence(t);
    var items = vw.items || [];
    var bits = [];
    if (names(items, 'fail')) bits.push('To fix: ' + names(items, 'fail'));
    if (names(items, 'retest')) bits.push('To test again: ' + names(items, 'retest'));
    if (t.status === 'completed' && (vw.tone === 'bad' || vw.tone === 'warn')) {
      return { tone: 'bad', text: 'Closed on ' + fmtDate(t.completedAt) + ', but the QC report says ' + reportSays(vw), sub: bits.join(' · ') };
    }
    if (vw.tone === 'bad') return { tone: 'bad', text: now.text, sub: 'The QC report says QC failed. ' + bits.join(' · ') };
    if (vw.tone === 'warn') return { tone: 'wait', text: now.text, sub: bits.join(' · ') };
    if (names(items, 'todo') && t.status === 'qc_testing') return { tone: now.tone, text: now.text, sub: 'Still to run: ' + names(items, 'todo') };
    return { tone: now.tone, text: now.text, sub: '' };
  }

  // ── building blocks ─────────────────────────────────────────────────────
  function stepBar(s) {
    return '<ol class="sv2-steps rma-steps bs-steps" aria-label="Where this build is">' + STEPS.map(function (st, i) {
      var state = s.states[i];
      var dot = state === 'done' ? '✓' : String(i + 1);
      var sub = s.subs[i] || '';
      return '<li class="sv2-step is-' + state + '"' + (state === 'now' ? ' aria-current="step"' : '') + '>' +
        '<span class="sv2-step-dot" aria-hidden="true">' + dot + '</span>' +
        '<span class="sv2-step-t"><span class="sv2-step-l">' + esc(st.label) + '</span>' +
        (sub ? '<span class="sv2-step-s">' + esc(sub) + '</span>' : '') + '</span></li>';
    }).join('') + '</ol>';
  }
  function section(title, body, cls, extra) {
    return body ? '<section class="bs-sec' + (cls ? ' ' + cls : '') + '"><header class="bs-sec-h"><h3 class="bs-h">' + esc(title) + '</h3>' + (extra || '') + '</header>' + body + '</section>' : '';
  }
  function facts(rows) {
    var list = rows.filter(function (r) { return r && r[1] != null && String(r[1]).trim() !== ''; });
    if (!list.length) return '';
    return '<dl class="bs-facts">' + list.map(function (r) {
      return '<div class="bs-fact' + (r[2] ? ' ' + r[2] : '') + '"><dt>' + esc(r[0]) + '</dt><dd>' + (r[3] ? r[1] : esc(r[1])) + '</dd></div>';
    }).join('') + '</dl>';
  }
  function flagsHtml(list) {
    if (!list.length) return '<p class="bs-muted bs-calm"><span class="bs-calm-m" aria-hidden="true">✓</span>Nothing to watch out for.</p>';
    return '<ul class="bs-flags">' + list.map(function (f) {
      return '<li class="bs-flag bs-flag-' + esc(f[0]) + '"><span class="bs-flag-dot" aria-hidden="true"></span><span>' +
        '<strong>' + esc(f[1]) + '</strong>' + (f[2] ? '<span class="bs-flag-s">' + esc(f[2]) + '</span>' : '') + '</span></li>';
    }).join('') + '</ul>';
  }
  var ICON = {
    cpu: '<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M9.5 2.5v3M14.5 2.5v3M9.5 18.5v3M14.5 18.5v3M2.5 9.5h3M2.5 14.5h3M18.5 9.5h3M18.5 14.5h3"/>',
    gpu: '<rect x="2.5" y="6" width="19" height="11" rx="2"/><circle cx="9" cy="11.5" r="3"/><path d="M15 9.5h3.5M15 13.5h3.5M5 17v2.5"/>',
    mobo: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><rect x="7" y="7" width="5" height="5" rx="1"/><path d="M15 7v10M18 7v10M7 15.5h5"/>',
    ram: '<rect x="2.5" y="7" width="19" height="9" rx="1.5"/><path d="M6 10v3M10 10v3M14 10v3M18 10v3M5 16v2.5M19 16v2.5"/>',
    storage: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="16.5" cy="12" r="1.2"/><path d="M6.5 9h6M6.5 12h6M6.5 15h4"/>',
    psu: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="10" cy="12" r="4"/><path d="M10 9.5V12M17 9h1.5M17 12h1.5M17 15h1.5"/>',
    cooler: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="1.6"/><path d="M12 10.4c0-3 1.2-5 3.4-5.4M13.6 12c3 0 5 1.2 5.4 3.4M12 13.6c0 3-1.2 5-3.4 5.4M10.4 12c-3 0-5-1.2-5.4-3.4"/>',
    case: '<rect x="6" y="2.5" width="12" height="19" rx="2"/><circle cx="12" cy="15.5" r="2.5"/><path d="M9 6h6M9 8.5h6"/>',
    // the glance strip
    person: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c.8-3.8 3.8-6 7.5-6s6.7 2.2 7.5 6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L4 16.7 7.3 20l5.3-5.3a4 4 0 0 0 5.1-5.4l-2.4 2.4-2.6-.7-.7-2.6Z"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6Z"/><path d="m8.8 12 2.2 2.2 4.2-4.4"/>',
    flame: '<path d="M12 21c-3.6 0-6-2.4-6-5.6 0-3.3 2.5-5 3.4-8.4.9 1.3 1.6 2.4 1.6 3.9 1.4-1 2.5-3.3 2.4-5.9 2.7 2 4.6 5.6 4.6 9.6 0 3.6-2.4 6.4-6 6.4Z"/>'
  };
  function svgIcon(k) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICON[k] || '') + '</svg>'; }

  // ── the glance strip (the status band's facts) ──────────────────────────
  function cell(icon, k, v, sub, tone) {
    return '<div class="bs-cell' + (tone ? ' is-' + tone : '') + '">' +
      '<span class="bs-cell-ic">' + svgIcon(icon) + '</span>' +
      '<span class="bs-cell-t"><span class="bs-cell-k">' + esc(k) + '</span>' +
        '<span class="bs-cell-v">' + esc(v) + '</span>' +
        (sub ? '<span class="bs-cell-s">' + esc(sub) + '</span>' : '') + '</span></div>';
  }
  function techCell(t) {
    var tech = techInfo(t);
    var ft = fn('ticketIsAssigned');
    var assigned = false;
    try { assigned = ft ? !!ft(t) : !!t.technician; } catch (e) { assigned = !!t.technician; }
    if (t.technician && (assigned || t.status === 'completed')) {
      var how = t.assignedVia === 'claim' ? 'Claimed' : 'Assigned';
      return cell('person', 'Technician', t.technician, t.assignedAt ? how + ' ' + fmtDay(t.assignedAt) : '', '');
    }
    if (t.status === 'completed') return cell('person', 'Technician', 'Not recorded', '', 'muted');
    return cell('person', 'Technician', tech.label, isQueued(t) ? 'In the build queue' : 'Assign one in Edit', tech.tone === 'warn' || tech.tone === 'late' ? 'warn' : 'muted');
  }
  function timeCell(t) {
    if (t.status === 'completed') {
      var done = ms(t.completedAt), due = ms(t.deadline);
      var sub = '', tone = '';
      if (done != null && due != null) {
        if (done <= due) { sub = 'On time · due ' + fmtDay(t.deadline); tone = 'ok'; }
        else { sub = fmtSpan(done - due) + ' after the deadline'; tone = 'warn'; }
      }
      return cell('clock', 'Finished', t.completedAt ? fmtWhen(t.completedAt) : 'Yes', sub, tone);
    }
    if (!t.deadline) return cell('clock', 'Deadline', 'Not set', 'Set one in Edit', 'muted');
    var r = risk(t);
    return cell('clock', 'Due', fmtDeadline(t.deadline), countdown(t) || '', r === 'overdue' ? 'bad' : r === 'soon' ? 'warn' : '');
  }
  var BUILD_TIME_MAX_MS = 16 * 3600 * 1000;
  function buildTimeCell(t) {
    var v = (t.specs && t.specs.__verify) || {};
    var started = ms(v.buildStartedAt), finished = ms(v.buildFinishedAt);
    if (started && !finished) {
      var late = ['waiting_qc', 'qc_testing', 'completed'].indexOf(t.status) !== -1;
      return cell('wrench', 'Build time', v.buildPausedAt ? 'Timer paused' : 'Timer running', 'Started ' + fmtWhen(v.buildStartedAt), late ? 'warn' : '');
    }
    if (started && finished) {
      var dur = Number(v.buildDurationMs) || (finished - started);
      if (dur > BUILD_TIME_MAX_MS) return cell('wrench', 'Build time', 'Not reliable', 'The timer ran ' + fmtSpan(dur) + ' (left on)', 'warn');
      return cell('wrench', 'Build time', fmtDur(dur / 1000) || 'Under a minute', 'Built ' + fmtDay(v.buildFinishedAt) + (t.technician ? ' · ' + first(t.technician) : ''), '');
    }
    var bN = countChecks(t.buildChecks, BUILD_KEYS);
    if (t.status === 'awaiting' || (t.status === 'building' && !bN)) return cell('wrench', 'Build time', 'Not started', '', 'muted');
    return cell('wrench', 'Build time', 'Not timed', 'The build timer was not used', 'muted');
  }
  function qcCell(vw) {
    return cell('shield', 'QC result', vw.label, vw.sub, vw.tone === 'muted' ? 'muted' : vw.tone);
  }
  function stressCell(t) {
    var runs = t.stressRuns || 0;
    if (t.stressSignedOff) {
      var by = first(personName(signedOffBy(t)));
      return cell('flame', 'Stress test', 'Signed off', [t.stressSignedOffAt ? fmtDay(t.stressSignedOffAt) : '', by ? 'by ' + by : '', runs ? plural(runs, 'run') : ''].filter(Boolean).join(' · '), 'ok');
    }
    if (runs) return cell('flame', 'Stress test', plural(runs, 'run') + (t.stressTotalSec ? ' · ' + fmtDur(t.stressTotalSec) : ''), 'Not signed off yet', '');
    return cell('flame', 'Stress test', 'Not run yet', '', 'muted');
  }

  // ── the parts list ──────────────────────────────────────────────────────
  var PARTS = [
    // key, label, serials key, damage / awaiting category, icon
    ['cpu', 'Processor', 'cpu', 'cpu', 'cpu'],
    ['gpu', 'Graphics card', 'gpu', 'gpu', 'gpu'],
    ['mobo', 'Motherboard', 'motherboard', 'motherboard', 'mobo'],
    ['ram', 'Memory', 'ram', 'ram', 'ram'],
    ['storage', 'Storage', 'ssd', 'storage', 'storage'],
    ['psu', 'Power supply', 'psu', 'psu', 'psu'],
    ['cooler', 'Cooler', 'cooler', 'cooler', 'cooler'],
    ['case', 'Case', 'cabinet', 'case', 'case']
  ];
  var PART_NAME = { cpu: 'CPU', gpu: 'GPU', ram: 'RAM', storage: 'Storage', psu: 'PSU', motherboard: 'Motherboard', cooler: 'Cooler', case: 'Case', other: 'Other' };
  var VERIFY_KEY = { cpu: 'cpu', gpu: 'gpu', mobo: 'motherboard', ram: 'ram', storage: 'storage', psu: 'psu', cooler: 'cooler', case: 'case' };
  function partsHtml(t) {
    var sp = t.specs || {};
    var ser = t.serials || {};
    var comps = (sp.__verify && sp.__verify.components) || {};
    var supplied = t.customerSupplied || sp.__customerSupplied || [];
    var dmg = damagedList(t), aw = awaitingList(t);
    var rows = PARTS.map(function (p) {
      var name = sp[p[0]] || '';
      if (p[0] === 'cooler') {
        var ct = sp.coolerType || '';
        name = ct === 'stock' || (!ct && !sp.coolerModel) ? (ct === 'stock' ? 'Stock cooler' : '') : [sp.coolerModel, ct === 'aio' ? 'AIO liquid' : ct === 'air' ? 'Air' : ''].filter(Boolean).join(' · ');
      }
      if (p[0] === 'ram' && sp.ramSticks && sp.ramStickGB && window.NeoRamSpec && typeof window.NeoRamSpec.text === 'function') {
        try { name = [name, window.NeoRamSpec.text(sp.ramSticks, sp.ramStickGB)].filter(Boolean).join(' · '); } catch (e) { /* name only */ }
      }
      var serial = ser[p[2]] || (comps[VERIFY_KEY[p[0]]] && comps[VERIFY_KEY[p[0]]].scan) || '';
      var d = dmg.filter(function (x) { return x && x.category === p[3]; });
      var a = aw.filter(function (x) { return x && x.category === p[3]; });
      if (!name && !serial && !d.length && !a.length) return '';
      var chips = '';
      if (d.length) chips += '<span class="bs-chip bs-chip-bad">' + (d[0].condition === 'doa' ? 'DOA' : 'Damaged') + '</span>';
      if (a.length) chips += '<span class="bs-chip bs-chip-warn">Awaiting</span>';
      if (supplied.indexOf && supplied.indexOf(p[0] === 'mobo' ? 'motherboard' : p[0]) !== -1) chips += '<span class="bs-chip">Customer’s own</span>';
      var note = d.length && d[0].note ? d[0].note : a.length && a[0].note ? a[0].note : '';
      return '<li class="bs-part' + (d.length ? ' is-bad' : a.length ? ' is-wait' : '') + '">' +
        '<span class="bs-part-ic">' + svgIcon(p[4]) + '</span>' +
        '<span class="bs-part-main"><span class="bs-part-k">' + esc(p[1]) + '</span>' +
          '<span class="bs-part-l">' + (name ? esc(name) : '<span class="bs-muted">Not set</span>') + '</span>' +
          (note ? '<span class="bs-part-note">' + esc(note) + '</span>' : '') +
          (serial ? '<span class="bs-serial" title="Serial number"><span class="bs-vh">Serial </span>' + esc(serial) + '</span>' : '') + '</span>' +
        (chips ? '<span class="bs-part-side">' + chips + '</span>' : '') +
      '</li>';
    }).join('');
    var other = aw.filter(function (x) { return x && x.category === 'other'; }).concat(dmg.filter(function (x) { return x && x.category === 'other'; }));
    if (other.length) {
      rows += other.map(function (x) {
        return '<li class="bs-part is-wait"><span class="bs-part-ic">' + svgIcon('case') + '</span><span class="bs-part-main"><span class="bs-part-k">Other</span>' +
          '<span class="bs-part-l">' + esc(x.note || 'Unspecified part') + '</span></span><span class="bs-part-side"><span class="bs-chip bs-chip-warn">' + (x.condition ? 'Damaged' : 'Awaiting') + '</span></span></li>';
      }).join('');
    }
    return rows ? '<ul class="bs-parts">' + rows + '</ul>' : '<p class="bs-muted">No parts on this ticket yet. Add them in Edit.</p>';
  }

  // ── the checks: what is still open, the rest on request ─────────────────
  var showAllChecks = false, showAllActivity = false;
  function checkList(obj, list) {
    obj = obj || {};
    return '<ul class="bs-checks">' + list.map(function (c) {
      var on = !!obj[c[0]];
      return '<li class="bs-check' + (on ? ' on' : '') + '"><span class="bs-check-m" aria-hidden="true">' + (on ? '✓' : '') + '</span>' +
        '<span>' + esc(c[1]) + '</span><span class="bs-vh">' + (on ? ' (done)' : ' (not done)') + '</span></li>';
    }).join('') + '</ul>';
  }
  function meter(label, n, of) {
    var pct = of ? Math.round(n / of * 100) : 0;
    return '<div class="bs-meter' + (pct >= 100 ? ' is-done' : '') + '"><div class="bs-meter-h"><span>' + esc(label) + '</span><b>' + n + ' / ' + of + '</b></div>' +
      '<div class="bs-track"><i style="width:' + pct + '%"></i></div></div>';
  }
  function checksHtml(t) {
    var bN = countChecks(t.buildChecks, BUILD_KEYS), qN = countChecks(t.qcChecks, QC_KEYS);
    var q = t.qcChecks || {};
    var wifi = [q.wifiSpeed != null ? q.wifiSpeed + ' Mbps' : '', q.wifiRange != null ? q.wifiRange + '% signal' : ''].filter(Boolean).join(' · ');
    var groups = [['Assembly', t.buildChecks, BUILD_CHECKS]].concat(QC_GROUPS.map(function (g) { return [g[0], t.qcChecks, g[1]]; }));
    var total = BUILD_KEYS.length + QC_KEYS.length, done = bN + qN;
    var meters = '<div class="bs-meters">' + meter('Assembly', bN, BUILD_KEYS.length) + meter('QC', qN, QC_KEYS.length) + '</div>';
    var body;
    if (showAllChecks) {
      body = '<div class="bs-check-cols">' + groups.map(function (g) {
        var n = countChecks(g[1], g[2].map(function (c) { return c[0]; }));
        return '<div class="bs-check-col"><div class="bs-check-g"><span>' + esc(g[0]) + '</span><b' + (n === g[2].length ? ' class="ok"' : '') + '>' + n + '/' + g[2].length + '</b></div>' +
          checkList(g[1], g[2]) + (g[0] === 'Ports' && wifi ? '<p class="bs-muted bs-wifi">Wi-Fi: ' + esc(wifi) + '</p>' : '') + '</div>';
      }).join('') + '</div>';
    } else if (done === total) {
      body = '<p class="bs-all-done"><span class="bs-calm-m" aria-hidden="true">✓</span>Every check is ticked' + (wifi ? ' · Wi-Fi ' + esc(wifi) : '') + '.</p>';
    } else {
      // Only the open ones, by group; a finished group is one short line.
      body = '<div class="bs-open">' + groups.map(function (g) {
        var obj = g[1] || {};
        var open = g[2].filter(function (c) { return !obj[c[0]]; });
        var n = g[2].length - open.length;
        if (!open.length) return '<div class="bs-open-g is-done"><span class="bs-open-k">' + esc(g[0]) + '</span><span class="bs-open-ok">✓ All ' + g[2].length + ' done</span></div>';
        return '<div class="bs-open-g"><span class="bs-open-k">' + esc(g[0]) + ' <b>' + n + '/' + g[2].length + '</b></span>' +
          '<span class="bs-open-list">' + open.map(function (c) { return '<span class="bs-todo">' + esc(c[1]) + '</span>'; }).join('') + '</span></div>';
      }).join('') + '</div>';
    }
    return meters + body +
      '<button type="button" class="bs-more" data-bs="checks" aria-expanded="' + (showAllChecks ? 'true' : 'false') + '">' +
        (showAllChecks ? 'Show only what is open' : 'Show every check') + '</button>';
  }

  // ── the QC result and the test results ──────────────────────────────────
  var LV = { fail: ['Fix', 'bad'], retest: ['Re-test', 'warn'], todo: ['Not run', 'muted'], check: ['Check', 'info'] };
  function qcItemsHtml(vw) {
    var items = vw.items || [];
    if (!items.length) {
      return vw.tone === 'ok' ? '<p class="bs-qc-clear"><span class="bs-calm-m" aria-hidden="true">✓</span>Every test passed. Nothing to fix.</p>' : '';
    }
    var order = { fail: 0, retest: 1, todo: 2, check: 3 };
    items = items.slice().sort(function (a, b) { return (order[a.level] || 0) - (order[b.level] || 0); });
    return '<ul class="bs-qc-items">' + items.map(function (i) {
      var lv = LV[i.level] || ['Note', 'info'];
      return '<li class="bs-qc-i is-' + lv[1] + '"><span class="bs-lv bs-lv-' + lv[1] + '">' + esc(lv[0]) + '</span>' +
        '<span class="bs-qc-t"><strong>' + esc(i.test) + '</strong><span class="bs-qc-found">' + esc(i.found) + '</span>' +
        (i.fix ? '<span class="bs-qc-fix"><b>How:</b> ' + esc(i.fix) + '</span>' : '') + '</span></li>';
    }).join('') + '</ul>';
  }
  // tone from a pass flag: true ok, false bad, null none
  function toneOf(p) { return p === true ? 'ok' : p === false ? 'bad' : ''; }
  // A temperature against its limit: the bar fills to the limit.
  function tempBar(v, limit, tone) {
    if (v == null || !limit) return '';
    var pct = Math.max(4, Math.min(100, Math.round(v / limit * 100)));
    return '<span class="bs-tbar is-' + (tone || 'ok') + '" aria-hidden="true"><i style="width:' + pct + '%"></i></span>';
  }
  function tile(k, v, unit, sub, tone, extra) {
    return '<div class="bs-tile' + (tone ? ' is-' + tone : '') + '"><span class="bs-tile-k">' + esc(k) + '</span>' +
      '<span class="bs-tile-v">' + (v === '' || v == null ? '<span class="bs-tile-none">—</span>' : esc(v) + (unit ? '<small>' + esc(unit) + '</small>' : '')) + '</span>' +
      (extra || '') +
      (sub ? '<span class="bs-tile-s">' + esc(sub) + '</span>' : '') + '</div>';
  }
  function over(v, min) { return v != null && min ? Math.round((v / min - 1) * 100) : null; }
  function tilesHtml(t, v) {
    var d = t.diagnostics || {};
    var T = (v && v.tests) || {};
    var tiles = [];
    var c = T.cpuTemp || { max: num(d.cpuTempMax), avg: num(d.cpuTempAvg), min: num(d.cpuTempMin), limit: Number(settings().cpuMaxTemp) || 85, pass: null };
    if (c.max != null || c.avg != null) {
      var cTone = c.pass === false ? 'bad' : c.max != null && c.limit && c.max >= c.limit - 5 ? 'warn' : c.pass ? 'ok' : '';
      tiles.push(tile('CPU temperature', c.max != null ? Math.round(c.max) : '', '°C max',
        ['limit ' + c.limit + ' °C', c.avg != null ? 'avg ' + Math.round(c.avg) : '', c.min != null ? 'idle ' + Math.round(c.min) : ''].filter(Boolean).join(' · '),
        cTone, tempBar(c.max, c.limit, cTone)));
    }
    var g = T.gpuTemp;
    if (g && g.wrong) {
      var chip = (v.gpuCheck && v.gpuCheck.chip) || 'the CPU’s graphics';
      tiles.push(tile('GPU temperature', 'Re-test', '', 'Read from ' + chip + ' (inside the CPU), not the graphics card', 'warn'));
    } else {
      if (!g) g = { max: num(d.gpuTempMax), avg: num(d.gpuTempAvg), min: num(d.gpuTempMin), limit: Number(settings().gpuMaxTemp) || 80, pass: null };
      if (g.max != null || g.avg != null) {
        var gTone = g.pass === false ? 'bad' : g.max != null && g.limit && g.max >= g.limit - 5 ? 'warn' : g.pass ? 'ok' : '';
        tiles.push(tile('GPU temperature', g.max != null ? Math.round(g.max) : '', '°C max',
          ['limit ' + g.limit + ' °C', g.avg != null ? 'avg ' + Math.round(g.avg) : '', g.min != null ? 'idle ' + Math.round(g.min) : ''].filter(Boolean).join(' · '),
          gTone, tempBar(g.max, g.limit, gTone)));
      }
    }
    var cb = T.cinebench || { value: num(d.cinebench), min: null, mode: d.cinebenchMode, pass: null };
    if (cb.value != null) {
      var cbo = over(cb.value, cb.min);
      tiles.push(tile('Cinebench R23', int(cb.value), 'pts', [cb.mode === 'single' ? 'Single core' : 'Multi core', cb.min ? 'min ' + int(cb.min) : '', cbo != null && cbo >= 0 ? '+' + cbo + '%' : ''].filter(Boolean).join(' · '), toneOf(cb.pass)));
    }
    var fm = T.furmark || { value: num(d.furmark), min: null, pass: null };
    if (fm.value != null) {
      tiles.push(tile('FurMark', int(fm.value), 'pts', ['GPU stress score', fm.min ? 'min ' + int(fm.min) : ''].filter(Boolean).join(' · '), toneOf(fm.pass)));
    }
    var s = T.ssd || { read: num(d.ssdRead), write: num(d.ssdWrite), pass: null };
    if (s.read != null || s.write != null) {
      var gr = s.grade;
      var sTone = s.pass === false ? 'bad' : gr && gr.level === 'below' ? 'warn' : gr && gr.level === 'slight' ? 'warn' : toneOf(s.pass);
      tiles.push(tile('SSD speed', s.read != null ? int(s.read) : '—', 'MB/s read',
        [s.write != null ? int(s.write) + ' MB/s write' : '', gr && gr.label ? sentence(gr.label) : (s.minRead ? 'min ' + int(s.minRead) : '')].filter(Boolean).join(' · '), sTone));
    }
    var ram = T.ram;
    var rt = ram && ram.test;
    if (rt && (rt.allocatedMB != null || rt.error)) {
      tiles.push(tile('RAM test', rt.error ? 'Could not run' : rt.passed ? 'Passed' : 'Failed', '',
        rt.error ? String(rt.error) : [int(rt.allocatedMB) + ' MB checked', rt.passes != null ? plural(rt.passes, 'pass', 'passes') : '', plural(rt.faults || 0, 'error')].filter(Boolean).join(' · '), rt.error || !rt.passed ? 'bad' : 'ok'));
    } else if (d.ramStress) {
      var rOk = String(d.ramStress).toLowerCase() === 'passed';
      tiles.push(tile('RAM test', rOk ? 'Passed' : 'Failed', '', d.ramDetail || '', rOk ? 'ok' : 'bad'));
    }
    var p = d.prime95;
    if (p && p.overallResult && p.overallResult !== 'not-run') {
      var errs = (p.workers || []).reduce(function (sum, w) { return sum + (w.errors || 0); }, 0);
      var pTone = p.overallResult === 'pass' ? 'ok' : p.overallResult === 'aborted' ? 'warn' : 'bad';
      tiles.push(tile('Prime95 Blend', p.overallResult === 'pass' ? 'Passed' : p.overallResult === 'aborted' ? 'Stopped' : 'Failed', '',
        [fmtDur(p.durationActualSec), (p.workerCount || (p.workers || []).length) ? (p.workerCount || p.workers.length) + ' workers' : '', plural(errs, 'error')].filter(Boolean).join(' · '), pTone));
    }
    var h = d.ssdHealth;
    if (h && !h.error && (h.lifeRemaining != null || h.healthStatus)) {
      var hs = String(h.healthStatus || '').toLowerCase();
      var hTone = (hs.indexOf('unhealthy') !== -1 || hs.indexOf('fail') !== -1 || (h.lifeRemaining != null && h.lifeRemaining < 10)) ? 'bad'
        : (hs.indexOf('warn') !== -1 || (h.lifeRemaining != null && h.lifeRemaining < 30)) ? 'warn' : 'ok';
      tiles.push(tile('Drive health', h.lifeRemaining != null ? h.lifeRemaining : (h.healthStatus || ''), h.lifeRemaining != null ? '% life' : '', h.model || '', hTone));
    }
    var win = t.specs && t.specs.windowsActivationState;
    if (win) {
      var wOk = !/not/i.test(win);
      tiles.push(tile('Windows', wOk ? 'Activated' : 'Not activated', '', wOk ? '' : 'Activate before handover', wOk ? 'ok' : 'warn'));
    }
    return tiles.length ? '<div class="bs-tiles">' + tiles.join('') + '</div>' : '';
  }
  function resultsHtml(t, v, vw) {
    var tiles = tilesHtml(t, v);
    if (!v && !tiles) return '<p class="bs-muted">Not tested yet. The result appears here after the diagnostics run on the bench.</p>';
    var br = (t.diagnostics && t.diagnostics.benchRun) || null;
    var runLine = br && (br.by || br.pc || br.finishedAt)
      ? '<p class="bs-run">Last bench run ' + esc([br.finishedAt ? fmtWhen(br.finishedAt) : '', br.by ? 'by ' + br.by : '', br.pc ? 'on ' + br.pc : '', br.app ? 'Neo Service ' + br.app : ''].filter(Boolean).join(' · ')) + '</p>'
      : '';
    return (v ? qcItemsHtml(vw) : '') + tiles + runLine;
  }
  function verdictChip(vw) {
    return '<span class="bs-verdict is-' + esc(vw.tone) + '">' + esc(vw.label) + '</span>';
  }

  // ── the activity (diagnostics.eventLog), repeats folded ─────────────────
  var ACT_SHOWN = 6;
  function activityHtml(t) {
    var evs = events(t).slice();
    if (!evs.length) return '<p class="bs-muted">Nothing recorded yet. Changes made in Edit appear here.</p>';
    evs.sort(function (a, b) { return (ms(b && b.timestamp) || 0) - (ms(a && a.timestamp) || 0); });
    // The same line by the same person, one after another: one row with a count.
    var rows = [];
    evs.forEach(function (e) {
      var text = String((e && e.event) || ''), who = (e && e.user) || 'System';
      var last = rows[rows.length - 1];
      if (last && last.text === text && last.who === who) { last.n++; last.oldest = e && e.timestamp; return; }
      rows.push({ text: text, who: who, at: e && e.timestamp, oldest: null, n: 1 });
    });
    var list = showAllActivity ? rows.slice(0, 120) : rows.slice(0, ACT_SHOWN);
    var html = '<ol class="bs-tl">' + list.map(function (r, i) {
      var when = fmtWhen(r.at);
      if (r.n > 1 && r.oldest) when = (fmtDay(r.oldest) === fmtDay(r.at) ? fmtDay(r.at) + ', ' + fmtTime(r.oldest) + ' – ' + fmtTime(r.at) : fmtWhen(r.oldest) + ' – ' + fmtWhen(r.at));
      return '<li class="bs-tl-i' + (i === 0 ? ' is-latest' : '') + '"><span class="bs-tl-body">' + esc(r.text) +
        (r.n > 1 ? ' <span class="bs-tl-n">× ' + r.n + '</span>' : '') + '</span>' +
        '<span class="bs-tl-meta">' + esc([personName(r.who), when].filter(Boolean).join(' · ')) + '</span></li>';
    }).join('') + '</ol>';
    if (rows.length > ACT_SHOWN) {
      html += '<button type="button" class="bs-more" data-bs="activity" aria-expanded="' + (showAllActivity ? 'true' : 'false') + '">' +
        (showAllActivity ? 'Show the latest ' + ACT_SHOWN : 'Show all ' + rows.length) + '</button>';
    }
    return html;
  }

  // ── the page ────────────────────────────────────────────────────────────
  var IMPORTANCE = { light: 'Light', medium: 'Medium', important: 'Important', high_value: 'High value', exceptional: 'Exceptional' };
  var NOW_MARK = { ok: '✓', wait: '…', shop: '›', bad: '!' };
  function page(t) {
    var s = stepsFor(t);
    var r = risk(t);
    var tech = techInfo(t);
    var b = (t.specs && t.specs.__build) || {};
    var imp = b.importance && b.importance !== 'light' ? b.importance : '';
    var dmg = damagedList(t);
    var d = t.diagnostics || {};
    var vf = (t.specs && t.specs.__verify) || {};
    var qcount = queryCount(t.id);
    var v = qcVerdict(t);
    var vw = verdictWords(t, v);
    var now = nowLine(t, vw);

    var chips = '<span class="bs-chip bs-stage s-' + esc(t.status || 'pending') + '">' + esc(statusLabel(t.status)) + '</span>' +
      (imp ? '<span class="bs-chip bs-imp">' + esc(IMPORTANCE[imp] || imp) + ' build</span>' : '');
    var sub = [
      t.customerPhone ? esc(showPhone(t.customerPhone)) : '',
      esc([(t.specs && t.specs.cpu) || '', (t.specs && t.specs.gpu) || ''].filter(Boolean).join(' · '))
    ].filter(Boolean).join('<span class="bs-dot" aria-hidden="true">·</span>');

    var head = '<header class="bs-head">' +
      '<div class="bs-head-main">' +
        '<div class="bs-kicker"><span class="bs-code">#' + esc(code(t)) + '</span><span>' + (t.type === 'build' || !t.type ? 'New build' : 'Repair') + '</span>' + chips + '</div>' +
        '<h2 id="bs-title" class="bs-title">' + esc(t.customerName || 'Customer') + '</h2>' +
        (sub ? '<div class="bs-sub">' + sub + '</div>' : '') +
      '</div>' +
      '<div class="bs-head-acts">' +
        handBtn(t) +
        // 1.18: the Customer desk opens builds to read; only QC may edit them.
        (!canEdit() ? '<span class="bs-chip">View only</span>' : '<button type="button" class="' + (handBtn(t).indexOf('primary-pink-btn') === -1 ? 'primary-pink-btn' : 'secondary-btn') + ' bs-edit" data-bs="edit"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/></svg>Edit</button>') +
        '<button type="button" class="bs-x" data-bs="close" aria-label="Close" title="Close (Esc)">&times;</button>' +
      '</div>' +
    '</header>';

    // The status band: the now line, the steps, and the facts at a glance.
    var band = '<div class="bs-status">' +
      '<div class="bs-now is-' + esc(now.tone) + '">' +
        '<span class="bs-now-m" aria-hidden="true">' + (NOW_MARK[now.tone] || '›') + '</span>' +
        '<span class="bs-now-txt"><span class="bs-now-k">Now</span><span class="bs-now-t">' + esc(now.text) + '</span>' +
          (now.sub ? '<span class="bs-now-s">' + esc(now.sub) + '</span>' : '') + '</span>' +
      '</div>' +
      stepBar(s) +
      '<div class="bs-glance">' + techCell(t) + timeCell(t) + buildTimeCell(t) + qcCell(vw) + stressCell(t) + '</div>' +
    '</div>';

    // What matters now comes first: a tested build leads with its QC result,
    // a build still being put together with its parts.
    var tested = !!v || !!tilesHtml(t, null);
    var qcSec = section('QC result', resultsHtml(t, v, vw), 'bs-sec-results', verdictChip(vw));
    var partsSec = section('The build', partsHtml(t), 'bs-sec-parts');
    var bN = countChecks(t.buildChecks, BUILD_KEYS), qN = countChecks(t.qcChecks, QC_KEYS);
    var checksSec = section('Checks', checksHtml(t), 'bs-sec-checks', '<span class="bs-sec-n">' + (bN + qN) + ' of ' + (BUILD_KEYS.length + QC_KEYS.length) + ' done</span>');
    var main = tested ? qcSec + partsSec + checksSec : partsSec + checksSec + qcSec;

    // Flags, loudest first. (The QC result's own items are in its section.)
    var flags = [];
    if (t.status === 'completed' && (vw.tone === 'bad' || vw.tone === 'warn')) flags.push(['red', 'Closed, but the QC report says ' + reportSays(vw), vw.sub]);
    if (r === 'overdue') flags.push(['red', 'Past the deadline', (countdown(t) || '') + ' · was due ' + fmtDeadline(t.deadline)]);
    else if (r === 'soon') flags.push(['amber', 'Due within 24 hours', fmtDeadline(t.deadline)]);
    if (dmg.length) flags.push(['red', dmg.length + ' damaged or DOA part' + (dmg.length === 1 ? '' : 's'), dmg.map(function (x) { return (PART_NAME[x.category] || String(x.category || 'Part')) + (x.note ? ': ' + x.note : ''); }).join(' · ')]);
    if (t.status !== 'completed' && vw.tone === 'bad') flags.push(['red', 'QC failed on the bench', vw.sub]);
    if (vf.buildStartedAt && !vf.buildFinishedAt && ['waiting_qc', 'qc_testing', 'completed'].indexOf(t.status) !== -1) flags.push(['amber', 'Build timer still running', 'Started ' + fmtWhen(vf.buildStartedAt) + ' · stop it in Edit']);
    if (t.missingComponentsToggle) {
      var fm = fn('formatMissingComponentsHuman');
      flags.push(['amber', 'Waiting on parts', fm ? fm(t.missingComponents) : '']);
    }
    if (qcount) flags.push(['amber', qcount + ' question' + (qcount === 1 ? '' : 's') + ' waiting for a reply', 'Answer in the Customer box']);
    if (t.status !== 'completed' && isQueued(t)) flags.push(['blue', 'In the build queue', 'Nobody has claimed it yet']);
    else if (t.status !== 'completed' && tech.tone === 'warn') flags.push(['amber', tech.label, '']);
    if (t.status === 'qc_testing' && qcPct(t) >= 100 && !t.stressSignedOff) flags.push(['blue', 'Stress test sign-off pending', (t.stressRuns || 0) + ' run' + ((t.stressRuns || 0) === 1 ? '' : 's') + ' so far']);
    if (t.status === 'completed' && !t.handedOverAt) flags.push(['blue', 'Not handed over yet', 'Mark it when the customer has the PC']);

    var br = d.benchRun || null;
    var details = facts([
      ['Booked', fmtWhen(t.createdAt)],
      ['Sales', personName(b.salesExec)],
      ['Priority', imp ? IMPORTANCE[imp] || imp : ''],
      ['Tested on', br && br.pc ? br.pc + (br.by ? ' · ' + br.by : '') : ''],
      ['Handed over', t.status === 'completed' ? (t.handedOverAt ? fmtWhen(t.handedOverAt) + (t.handedOverBy ? ' by ' + staffName(t.handedOverBy) : '') : 'Not yet') : '', t.handedOverAt ? 'bs-good' : ''],
      ['Last change', fmtWhen(t.updatedAt)]
    ]);
    var rail =
      section('Flags', flagsHtml(flags), 'bs-card bs-card-flags' + (flags.some(function (f) { return f[0] === 'red'; }) ? ' is-loud' : ''), flags.length ? '<span class="bs-sec-n">' + flags.length + '</span>' : '') +
      section('Details', details, 'bs-card') +
      (window.NeoCareBits ? section('Customer', window.NeoCareBits.box('build', t.id), 'bs-card') : '') +
      section('Activity', activityHtml(t), 'bs-card bs-card-tl');

    return head + band + '<div class="bs-grid"><div class="bs-main">' + main + '</div><aside class="bs-rail">' + rail + '</aside></div>';
  }

  // ── open / close ────────────────────────────────────────────────────────
  var root = null, curId = null, lastFocus = null, repaintTimer = 0;

  function otherDialogOpen() {
    return !!document.querySelector('.modal-overlay.active, .neo-confirm-overlay, .tk-overlay.open:not(#bs-summary), .ops-dialog[open]');
  }
  function ensureRoot() {
    if (root) return root;
    root = document.createElement('div');
    root.id = 'bs-summary';
    root.className = 'bs-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'bs-title');
    root.innerHTML = '<div class="bs-sheet" tabindex="-1"><div class="bs-page" id="bs-page"></div></div>';
    document.body.appendChild(root);
    root.addEventListener('click', onClick);
    root.addEventListener('mousedown', function (e) { if (e.target === root) root.dataset.downOut = '1'; else delete root.dataset.downOut; });
    root.addEventListener('mouseup', function (e) {
      if (e.target === root && root.dataset.downOut === '1') close();
      delete root.dataset.downOut;
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !isOpen()) return;
      if (otherDialogOpen()) return;          // a dialog on top closes first
      e.preventDefault();
      close();
    });
    // The board re-renders whenever a ticket changes (save, realtime, sync):
    // repaint the open page from the same data.
    // (A timer, not requestAnimationFrame: that pauses while the window is hidden.)
    window.addEventListener('neo-builds-changed', function () { if (isOpen() && !document.querySelector('#bs-page [data-cb-text]:focus')) paint(false); });
    var grid = document.getElementById('tickets-grid');
    if (grid && typeof MutationObserver === 'function') {
      new MutationObserver(function () {
        if (!isOpen() || repaintTimer) return;
        repaintTimer = setTimeout(function () { repaintTimer = 0; if (isOpen()) paint(false); }, 30);
      }).observe(grid, { childList: true });
    }
    return root;
  }
  function isOpen() { return !!(root && root.classList.contains('open')); }
  function paint(fresh) {
    var pg = root.querySelector('#bs-page');
    var t = curId ? findTicket(curId) : null;
    var sheet = root.querySelector('.bs-sheet');
    var keepScroll = fresh ? 0 : (sheet ? sheet.scrollTop : 0);
    if (!t) {
      pg.innerHTML = '<div class="bs-gone"><p>This build is no longer in the list.</p><button type="button" class="secondary-btn" data-bs="close">Close</button></div>';
      return;
    }
    pg.innerHTML = page(t);
    if (sheet) sheet.scrollTop = keepScroll;
  }
  function open(id) {
    if (!id) return;
    ensureRoot();
    if (!isOpen()) lastFocus = document.activeElement;
    if (id !== curId) { showAllChecks = false; showAllActivity = false; }
    curId = id;
    if (typeof window.closeTicketPeek === 'function') { try { window.closeTicketPeek(); } catch (e) { /* none open */ } }
    paint(true);
    root.classList.add('open');
    document.body.classList.add('bs-lock');
    // Every build opens at the top (scrollTop is ignored while it is hidden).
    var sh = root.querySelector('.bs-sheet');
    if (sh) sh.scrollTop = 0;
    // Focus the sheet itself: Esc and the arrow keys work at once, and Tab
    // goes to Edit first.
    try { root.querySelector('.bs-sheet').focus({ preventScroll: true }); } catch (e) { /* focus is a nicety */ }
  }
  function close() {
    if (!root) return;
    var id = curId;
    root.classList.remove('open');
    document.body.classList.remove('bs-lock');
    curId = null;
    // Back to the card that opened the page (the board may have re-rendered
    // it meanwhile: then the new card for the same build).
    var f = lastFocus; lastFocus = null;
    if (f && !document.contains(f) && id && window.CSS && CSS.escape) f = document.querySelector('#tickets-grid [data-ticket="' + CSS.escape(id) + '"]');
    if (f && document.contains(f) && typeof f.focus === 'function') { try { f.focus({ preventScroll: true }); } catch (e) { /* gone */ } }
  }
  function onClick(e) {
    var a = e.target.closest('[data-bs]');
    if (!a) return;
    var act = a.getAttribute('data-bs');
    if (act === 'close') { close(); return; }
    if (act === 'checks' || act === 'activity') {
      if (act === 'checks') showAllChecks = !showAllChecks; else showAllActivity = !showAllActivity;
      paint(false);
      var again = root.querySelector('[data-bs="' + act + '"]');
      if (again) { try { again.focus({ preventScroll: true }); } catch (x) { /* focus is a nicety */ } }
      return;
    }
    if (act === 'hand' || act === 'unhand') {
      var bt = curId ? findTicket(curId) : null;
      if (bt && window.NeoCareBits) window.NeoCareBits.handOver(bt, act === 'hand');
      return;
    }
    if (act === 'edit') {
      if (!canEdit()) return;
      var id = curId;
      lastFocus = null;
      close();
      if (id && typeof window.openTicketModal === 'function') window.openTicketModal(id);
    }
  }

  // The Customer desk reads the same steps and sentence, so a build never says
  // one thing here and another there.
  function view(t) {
    var s = stepsFor(t);
    return { cur: s.cur, states: s.states, subs: s.subs, labels: STEPS.map(function (x) { return x.label; }), now: nowSentence(t).text };
  }
  // 1.23 — the QC report's verdict in words, for the Customers screen: a
  // build closed as passed whose report failed must not be told "it passed".
  function qcResult(id) {
    var t = findTicket(id);
    if (!t) return null;
    var w = verdictWords(t, qcVerdict(t));
    return { tone: w.tone, label: w.label, sub: w.sub };
  }
  window.NeoBuildSummary = { open: open, close: close, isOpen: isOpen, view: view, qcResult: qcResult };
})();
