/*
  Neo Service 1.19 — the History page (owner, 30 Nov 2026: "a button to see the
  history of finished tickets in every tab").

  One full page of finished work: new PCs, repairs and warranty parts, newest
  first, with search, dates and result. Every tab's History button opens it on
  that tab's kind; a row opens the finished ticket's own page on top.

  Any element with data-history="all | build | service | rma" opens it.

  Who sees what: builds for people who can open QC or the Customers screen,
  repairs and warranty parts by their role (the server decides again). Owner's
  rule (24 Nov 2026): warranty claims whose warranty has ended are left out of
  RMA lookups, so they are hidden and counted when it was opened from RMA, and
  shown everywhere else. Reads only. window.NeoHistory = { open, close, isOpen }.
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function M() { return window.NeoQcService || null; }
  function U() { return window.NeoQcUI || null; }
  function Mods() { return window.NeoQcModules || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trim(v) { return v == null ? '' : String(v).trim(); }
  function ms(v) { var t = v ? Date.parse(v) : NaN; return isNaN(t) ? null : t; }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function errText(e) { var u = U(); return u && u.errText ? u.errText(e) : String((e && e.message) || e); }
  var DAY = 86400000;
  var MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function day(t) { if (t == null) return ''; var d = new Date(t); return d.getDate() + ' ' + MON[d.getMonth()].slice(0, 3); }

  var KINDS = [['all', 'Everything'], ['build', 'New PCs'], ['service', 'Repairs'], ['rma', 'Warranty']];
  var RANGES = [['all', 'All time'], ['7', '7 days'], ['30', '30 days'], ['year', 'This year']];
  var RESULTS = [['', 'Any result'], ['ok', 'Finished well'], ['no', 'Not fixed'], ['x', 'Cancelled']];
  // How each ending counts. Everything else is "finished well".
  var NOT_FIXED = { service: ['unrepairable', 'declined'], rma: ['rejected_returned', 'out_of_warranty', 'lost_compensated'] };
  var CANCELLED = { service: ['cancelled'], rma: ['withdrawn'] };
  var ICON = {
    build: '<rect x="5" y="3.5" width="14" height="17" rx="2.5"/><circle cx="12" cy="14" r="3"/><path d="M9 7.500h6"/>',
    service: '<path d="M14.600 6.400a4 4 0 0 0-5.300 5.200l-5.600 5.600a1.900 1.900 0 0 0 2.700 2.700l5.600-5.600a4 4 0 0 0 5.200-5.300l-2.500 2.500-2.400-.4-.4-2.400z"/>',
    rma: '<path d="M12 3.200 5 5.800v5.400c0 4.300 2.900 7.900 7 9.600 4.100-1.700 7-5.300 7-9.600V5.800z"/><path d="m9 12 2.200 2.200L15.200 10"/>',
    search: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>'
  };
  function svg(k) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[k] + '</svg>'; }
  function word(k, row) {
    if (k === 'build') return 'New PC';
    if (k === 'rma') return 'Warranty';
    return row.service_type === 'on_site' ? 'Visit' : row.service_type === 'remote' ? 'Remote help' : 'Repair';
  }

  // ── what this person may see ──────────────────────────────────────────────
  function allowed() {
    var m = Mods(), out = [];
    var can = function (x) { try { return !!(m && m.canOpen(x)); } catch (e) { return false; } };
    var role = function (x) { try { return !!(m && m.roleFor(x)); } catch (e) { return false; } };
    if (can('staff') || can('care')) out.push('build');
    if (role('service')) out.push('service');
    if (role('rma')) out.push('rma');
    return out;
  }

  // ── state ─────────────────────────────────────────────────────────────────
  var root = null, st = null, seq = 0, timer = null, lastFocus = null;
  function fresh(scope) {
    var ok = allowed();
    var kind = ok.indexOf(scope) !== -1 ? scope : ok.length === 1 ? ok[0] : 'all';
    return { scope: scope, ok: ok, kind: kind, q: '', range: 'all', result: '', feeds: {}, loading: false, error: '', hidden: 0 };
  }
  function kindsShown() { return st.kind === 'all' ? st.ok : [st.kind]; }
  function fromIso() {
    if (st.range === 'all') return null;
    var n = new Date();
    if (st.range === 'year') return new Date(n.getFullYear(), 0, 1).toISOString();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate() - Number(st.range) + 1).toISOString();
  }

  // ── rows ──────────────────────────────────────────────────────────────────
  function resultOf(k, outcome) {
    if ((NOT_FIXED[k] || []).indexOf(outcome) !== -1) return 'no';
    if ((CANCELLED[k] || []).indexOf(outcome) !== -1) return 'x';
    return 'ok';
  }
  function norm(k, r) {
    var m = M();
    if (k === 'build') {
      var sp = r.specs || {}, at = Math.min(ms(r.completedAt) || ms(r.updatedAt) || 0, Date.now());
      return { kind: k, id: r.id, at: at, who: trim(r.customerName), what: [sp.cpu, sp.gpu].filter(Boolean).join(', ') || 'Build', code: String(r.id || '').slice(-6).toUpperCase(),
        word: word(k, r), result: r.handedOverAt ? 'Handed over ' + day(ms(r.handedOverAt)) : Date.now() - at < 14 * 864e5 ? 'Finished, not handed over yet' : 'Finished', tone: r.handedOverAt ? 'ok' : Date.now() - at < 14 * 864e5 ? 'wait' : 'off',
        tech: trim(r.technician), took: ms(r.createdAt) ? at - ms(r.createdAt) : null };
    }
    if (k === 'service') {
      return { kind: k, id: r.id, at: ms(r.closed_at) || ms(r.updated_at) || 0, who: trim(r.customer_name), what: trim(r.device_label) || 'Device', code: trim(r.public_code), word: word(k, r),
        result: (m && m.OUTCOMES && m.OUTCOMES[r.outcome]) || 'Closed', tone: { ok: 'ok', no: 'bad', x: 'off' }[resultOf(k, r.outcome)], tech: trim(r.assignee),
        took: ms(r.received_at || r.created_at) && ms(r.closed_at) ? ms(r.closed_at) - ms(r.received_at || r.created_at) : null };
    }
    return { kind: k, id: r.id, at: ms(r.closed_at) || ms(r.updated_at) || 0, who: trim(r.owner_name || r.sender_name) || 'Customer', what: [m ? m.itemKindLabel(r.kind) : '', [r.brand, r.model].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      code: trim(r.public_code), word: word(k, r), result: (m && m.RMA_DISPOSITIONS && m.RMA_DISPOSITIONS[r.disposition]) || 'Closed', tone: { ok: 'ok', no: 'bad', x: 'off' }[resultOf(k, r.disposition)],
      tech: trim(r.handler_name), took: ms(r.created_at) && ms(r.closed_at) ? ms(r.closed_at) - ms(r.created_at) : null };
  }
  function buildsPage() {
    var list = [];
    try { list = (typeof appState !== 'undefined' && appState && appState.tickets) || []; } catch (e) { list = []; }
    var from = ms(fromIso()), words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter(function (t) { return t && t.status === 'completed'; }).map(function (t) {
      var r = norm('build', t);
      var ser = t.serials && typeof t.serials === 'object' ? Object.keys(t.serials).map(function (x) { return typeof t.serials[x] === 'string' ? t.serials[x] : ''; }).join(' ') : '';
      r.hay = [r.who, r.what, r.code, r.tech, t.customerPhone, ser].join(' ').toLowerCase();
      return r;
    }).filter(function (r) {
      return (from == null || r.at >= from) && (st.result === '' || st.result === 'ok') && words.every(function (w) { return r.hay.indexOf(w) !== -1; });
    });
  }

  async function load(more) {
    var d = D(), mine = ++seq;
    if (!st || !d) return;
    if (!more) { st.feeds = {}; st.hidden = 0; }
    st.loading = true; st.error = '';
    paint();
    try {
      await Promise.all(kindsShown().map(async function (k) {
        var f = st.feeds[k] || (st.feeds[k] = { rows: [], done: false, total: null });
        if (f.done) return;
        if (k === 'build') { f.rows = buildsPage(); f.total = f.rows.length; f.done = true; return; }
        var opt = { kind: k, q: st.q, from: fromIso(), offset: f.rows.length, limit: 50, result: st.result, notFixed: NOT_FIXED[k], cancelled: CANCELLED[k], hideExpired: k === 'rma' && st.scope === 'rma' };
        var r = await d.closedWork(opt);
        if (mine !== seq) return;
        f.rows = f.rows.concat(r.rows.map(function (x) { return norm(k, x); }));
        if (r.total != null) f.total = r.total;
        if (r.hidden) st.hidden = r.hidden;
        f.done = r.rows.length < opt.limit;
      }));
    } catch (e) {
      if (mine !== seq) return;
      st.error = errText(e);
    }
    if (mine !== seq) return;
    st.loading = false;
    paint();
  }
  // Newest first across the kinds. Rows older than what a kind has loaded so
  // far wait, or they would jump when its next page arrives.
  function merged() {
    var ks = kindsShown(), rows = [], horizon = -Infinity;
    ks.forEach(function (k) {
      var f = st.feeds[k];
      if (!f) return;
      rows = rows.concat(f.rows);
      if (!f.done && f.rows.length) horizon = Math.max(horizon, f.rows[f.rows.length - 1].at);
    });
    return rows.filter(function (r) { return r.at >= horizon; }).sort(function (a, b) { return b.at - a.at; });
  }

  // ── drawing ───────────────────────────────────────────────────────────────
  function tookText(t) {
    if (t == null || t < 0) return '';
    if (t < DAY) return 'same day';
    var n = Math.round(t / DAY);
    return n + (n === 1 ? ' day' : ' days');
  }
  function chips(list, cur, attr) {
    return list.map(function (x) { return '<button type="button" class="hp-chip' + (x[0] === cur ? ' on' : '') + '" data-hp-' + attr + '="' + x[0] + '" aria-pressed="' + (x[0] === cur) + '">' + esc(x[1]) + '</button>'; }).join('');
  }
  function listHtml() {
    if (st.error) return '<div class="hp-empty"><h3>Could not load the history</h3><p>' + esc(st.error) + '</p><button type="button" class="secondary-btn" data-hp="retry">Try again</button></div>';
    var rows = merged(), html = '', month = null;
    if (!rows.length) return st.loading ? '<div class="hp-empty"><p>Loading…</p></div>' : '<div class="hp-empty"><h3>Nothing here</h3><p>' + (st.q || st.range !== 'all' || st.result ? 'No finished work matches. Try fewer filters.' : 'No finished work yet.') + '</p></div>';
    rows.forEach(function (r) {
      var dt = new Date(r.at), mk = MON[dt.getMonth()] + ' ' + dt.getFullYear();
      if (mk !== month) { html += '<h3 class="hp-month">' + esc(mk) + '</h3>'; month = mk; }
      html += '<button type="button" class="hp-row" data-hp-kind="' + r.kind + '" data-hp-id="' + esc(r.id) + '">' +
        '<span class="hp-day"><b>' + dt.getDate() + '</b>' + MON[dt.getMonth()].slice(0, 3) + '</span><span class="hp-ic">' + svg(r.kind) + '</span>' +
        '<span class="hp-m"><span class="hp-who">' + esc(r.who || 'Customer') + '</span><span class="hp-what">' + esc(r.word) + ', ' + esc(r.what) + '</span></span>' +
        '<span class="hp-res tone-' + r.tone + '">' + esc(r.result) + '</span>' +
        '<span class="hp-tech">' + esc(r.tech) + (tookText(r.took) ? '<small>' + esc(tookText(r.took)) + '</small>' : '') + '</span><span class="hp-code">' + esc(r.code) + '</span></button>';
    });
    var moreLeft = kindsShown().some(function (k) { var f = st.feeds[k]; return f && !f.done; });
    if (moreLeft) html += '<div class="hp-more"><button type="button" class="secondary-btn" data-hp="more"' + (st.loading ? ' disabled' : '') + '>' + (st.loading ? 'Loading…' : 'Show more') + '</button></div>';
    return html;
  }
  function paint() {
    if (!root || !st) return;
    var total = 0, known = true;
    kindsShown().forEach(function (k) { var f = st.feeds[k]; if (f && f.total != null) total += f.total; else known = false; });
    root.querySelector('#hp-count').textContent = st.loading && !known ? 'Loading…' : known ? total + ' finished' + (st.hidden ? ', ' + st.hidden + ' more hidden (their warranty has ended)' : '') : '';
    root.querySelector('#hp-kinds').innerHTML = st.ok.length > 1 ? chips(KINDS.filter(function (k) { return k[0] === 'all' || st.ok.indexOf(k[0]) !== -1; }), st.kind, 'k') : '';
    root.querySelector('#hp-ranges').innerHTML = chips(RANGES, st.range, 'r');
    var sel = root.querySelector('#hp-result');
    if (sel.value !== st.result) sel.value = st.result;
    var host = root.querySelector('#hp-list'), html = listHtml();
    if (host.__html !== html) { host.__html = html; host.innerHTML = html; }
  }

  // ── open / close ──────────────────────────────────────────────────────────
  function ensureRoot() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'hp';
    root.className = 'hp-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'hp-title');
    root.innerHTML = '<div class="hp-sheet"><header class="hp-head"><div class="hp-head-m"><h2 id="hp-title">History</h2><p id="hp-count"></p></div>' +
      '<label class="hp-search">' + svg('search') + '<input type="search" id="hp-q" placeholder="Name, phone, code, device or serial" autocomplete="off" spellcheck="false" aria-label="Search finished work"></label>' +
      '<button type="button" class="secondary-btn sv2-small hidden" id="hp-deleted" data-hp="deleted">Deleted</button>' +
      '<button type="button" class="hp-x" data-hp="close" aria-label="Close" title="Close (Esc)">&times;</button></header>' +
      '<div class="hp-filters"><div id="hp-kinds" class="hp-chips" role="group" aria-label="Kind of work"></div><div id="hp-ranges" class="hp-chips" role="group" aria-label="When"></div>' +
      '<select id="hp-result" class="hp-select" aria-label="Result">' + RESULTS.map(function (x) { return '<option value="' + x[0] + '">' + esc(x[1]) + '</option>'; }).join('') + '</select></div>' +
      '<div id="hp-list" class="hp-list"></div></div>';
    document.body.appendChild(root);
    root.addEventListener('click', onClick);
    root.addEventListener('mousedown', function (e) { root.dataset.out = e.target === root ? '1' : ''; });
    root.addEventListener('mouseup', function (e) { if (e.target === root && root.dataset.out === '1') close(); root.dataset.out = ''; });
    root.querySelector('#hp-q').addEventListener('input', function (e) {
      clearTimeout(timer);
      var v = trim(e.target.value);
      timer = setTimeout(function () { if (st && st.q !== v) { st.q = v; load(false); } }, 280);
    });
    root.querySelector('#hp-result').addEventListener('change', function (e) { st.result = e.target.value; load(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !isOpen()) return;
      if (document.querySelector('.modal-overlay.active, .neo-confirm-overlay, .tk-overlay.open, .bs-overlay.open, .ch-overlay.open')) return;
      e.preventDefault();
      close();
    });
  }
  function isOpen() { return !!(root && root.classList.contains('open')); }
  function open(scope) {
    ensureRoot();
    st = fresh(scope || 'all');
    // 1.20: the owner's list of deleted RMA tickets
    var delBtn = root.querySelector('#hp-deleted'), dd = D();
    delBtn.classList.add('hidden');
    if (dd && dd.deleteAccess && window.NeoTicketDelete) dd.deleteAccess().then(function (a) { delBtn.classList.toggle('hidden', !(a && a.owner)); }, function () { /* no button */ });
    if (!st.ok.length) { toast('There is no finished work you can open.', 'info'); return; }
    lastFocus = document.activeElement;
    root.querySelector('#hp-q').value = '';
    root.querySelector('#hp-list').__html = null;
    root.classList.add('open');
    document.body.classList.add('hp-lock');
    load(false);
    setTimeout(function () { var q = root.querySelector('#hp-q'); if (q && isOpen()) q.focus(); }, 60);
  }
  function close() {
    if (!root) return;
    root.classList.remove('open');
    document.body.classList.remove('hp-lock');
    seq++;
    st = null;
    if (lastFocus && document.contains(lastFocus) && lastFocus.focus) lastFocus.focus();
  }
  async function openRow(kind, id) {
    var d = D();
    try {
      if (kind === 'build') { if (window.NeoBuildSummary) window.NeoBuildSummary.open(id); }
      else if (kind === 'service') { if (!d.job(id)) await d.fetchJob(id); window.NeoTicketSummary.openJob(id); }
      else { if (!d.unit(id)) await d.fetchUnit(id); window.NeoTicketSummary.openUnit(id); }
    } catch (e) { toast('Could not open it: ' + errText(e), 'error'); }
  }
  function onClick(e) {
    var t = e.target, x;
    if ((x = t.closest('[data-hp-k]'))) { st.kind = x.getAttribute('data-hp-k'); load(false); return; }
    if ((x = t.closest('[data-hp-r]'))) { st.range = x.getAttribute('data-hp-r'); load(false); return; }
    if ((x = t.closest('.hp-row'))) { openRow(x.getAttribute('data-hp-kind'), x.getAttribute('data-hp-id')); return; }
    x = t.closest('[data-hp]');
    if (!x) return;
    var a = x.getAttribute('data-hp');
    if (a === 'close') close();
    else if (a === 'retry') load(false);
    else if (a === 'more') load(true);
    else if (a === 'deleted' && window.NeoTicketDelete) window.NeoTicketDelete.openList();
  }

  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-history]') : null;
    if (b) open(b.getAttribute('data-history'));
  });

  window.NeoHistory = { open: open, close: close, isOpen: isOpen };
})();
