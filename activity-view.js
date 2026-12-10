/*
  Neo Service 1.22 — the activity log, the owner's view.

  Owner, 4 Dec 2026: "make it sure that i get the complete logs of what is
  happening and which pc the neo service software is being installed in,
  logged in time, and what they are doing".

  Where: the account menu → "Activity log" (owner only, tier 5), after the
  owner tools password (NeoOwnerTools.unlock: the same 15 minutes).
  What:  three tabs —
    Activity  every event, newest first, by day: time, PC, person, what;
              filters for PC, person, build code, kind, day and words.
    PCs       every PC Neo Service has run on: its name, Windows user,
              version, who used it last, first and last seen.
    Crashes   why the app stopped on a PC (crash-watch.js, 1.21).
  Reads server v2.20 (app_activity_list / app_activity_pcs /
  app_crash_reports_list). window.NeoActivityView = { open }.
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function prof() { try { return typeof currentProfile !== 'undefined' ? currentProfile : null; } catch (e) { return null; } }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function errText(e) {
    var m = String((e && e.message) || e || '');
    if (/app_activity|app_crash|function|schema cache|PGRST202/i.test(m) && !/NEO_/.test(m)) return 'The activity log needs server update v2.20. Until it is applied, each PC keeps its events and sends them once it is.';
    return m.replace(/^NEO_[A-Z]+:\s*/, '');
  }

  var KINDS = [
    ['', 'Everything'], ['sign-in', 'Sign-ins'], ['sign-out', 'Sign-outs'], ['app-start', 'App started'], ['app-quit', 'App closed'],
    ['ticket-open', 'Builds opened'], ['ticket-save', 'Builds saved'], ['ticket', 'Build events'], ['bench', 'Stress tests'],
    ['forge', 'Neo Forge'], ['port', 'Port tests'], ['report', 'Reports'], ['timer-left', 'Timer left on'], ['screen', 'Screens']
  ];
  var KIND_LABEL = {};
  KINDS.forEach(function (k) { if (k[0]) KIND_LABEL[k[0]] = k[1]; });

  var host = null, tab = 'activity', pcs = null, rows = null, crashes = null, limit = 300, busy = false;
  var filter = { device_id: '', who: '', ticket_id: '', kind: '', day: '', q: '' };

  function when(iso, withDate) {
    try {
      var d = new Date(iso);
      return withDate ? d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
        : d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) { return String(iso || ''); }
  }
  function ago(iso) {
    var s = (Date.now() - Date.parse(iso)) / 1000;
    if (!isFinite(s)) return '';
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
  }
  function dayKey(iso) { try { return new Date(iso).toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' }); } catch (e) { return ''; } }
  function pcName(id) { var p = (pcs || []).filter(function (x) { return x.device_id === id; })[0]; return p ? (p.pc || id) : id; }

  function shell() {
    return '<div class="own-sheet av-sheet" role="dialog" aria-modal="true" aria-label="Activity log">' +
      '<header class="own-head"><div><div class="own-eyebrow">Owner · activity log</div><h2 class="own-title">Who did what, on which PC</h2></div>' +
      '<div class="own-head-acts"><div class="av-tabs" role="tablist">' +
        ['activity', 'pcs', 'crashes'].map(function (k) {
          return '<button type="button" role="tab" class="av-tab" data-tab="' + k + '">' + ({ activity: 'Activity', pcs: 'PCs', crashes: 'Crashes' })[k] + '</button>';
        }).join('') +
      '</div><button type="button" class="secondary-btn av-refresh">Refresh</button><button type="button" class="own-x" aria-label="Close">×</button></div></header>' +
      '<div class="av-filters"></div><div class="own-body av-body"></div>' +
      '<footer class="own-foot av-foot"></footer></div>';
  }

  function filtersHtml() {
    if (tab !== 'activity') return '';
    var pcOpts = '<option value="">Every PC</option>' + (pcs || []).map(function (p) {
      return '<option value="' + esc(p.device_id) + '"' + (filter.device_id === p.device_id ? ' selected' : '') + '>' + esc(p.pc || p.device_id) + (p.windows_user ? ' (' + esc(p.windows_user) + ')' : '') + '</option>';
    }).join('');
    return '<div class="av-frow">' +
      '<label><span>PC</span><select class="settings-select" data-f="device_id">' + pcOpts + '</select></label>' +
      '<label><span>Person</span><input class="settings-input" data-f="who" type="search" placeholder="Name or email" value="' + esc(filter.who) + '"></label>' +
      '<label><span>Build</span><input class="settings-input" data-f="ticket_id" type="search" placeholder="e.g. NDLNZ9" value="' + esc(filter.ticket_id) + '"></label>' +
      '<label><span>What</span><select class="settings-select" data-f="kind">' + KINDS.map(function (k) {
        return '<option value="' + k[0] + '"' + (filter.kind === k[0] ? ' selected' : '') + '>' + esc(k[1]) + '</option>';
      }).join('') + '</select></label>' +
      '<label><span>Day</span><input class="settings-input" data-f="day" type="date" value="' + esc(filter.day) + '"></label>' +
      '<label class="av-grow"><span>Words</span><input class="settings-input" data-f="q" type="search" placeholder="Search what happened" value="' + esc(filter.q) + '"></label>' +
      '</div>';
  }

  function activityHtml() {
    if (rows === null) return '<div class="av-empty">Loading…</div>';
    if (rows.error) return '<div class="av-empty av-err">' + esc(rows.error) + '</div>';
    if (!rows.length) return '<div class="av-empty">Nothing matches.</div>';
    var out = '', lastDay = null;
    rows.forEach(function (r, i) {
      var dk = dayKey(r.at);
      if (dk !== lastDay) { out += '<div class="av-day">' + esc(dk) + '</div>'; lastDay = dk; }
      var who = r.who_name || r.who_email || 'not signed in';
      var sentOther = r.sent_by && r.who_email && r.sent_by !== r.who_email;
      out += '<div class="av-row k-' + esc(r.kind) + '" data-i="' + i + '">' +
        '<span class="av-t">' + esc(when(r.at)) + '</span>' +
        '<span class="av-pc" title="' + esc((r.windows_user ? 'Windows user ' + r.windows_user + ' · ' : '') + 'Neo Service ' + (r.version || '?')) + '">' + esc(r.pc || pcName(r.device_id)) + '</span>' +
        '<span class="av-who">' + esc(who) + (sentOther ? ' <em title="sent by ' + esc(r.sent_by) + '">*</em>' : '') + '</span>' +
        '<span class="av-k">' + esc(KIND_LABEL[r.kind] || r.kind) + '</span>' +
        '<span class="av-s">' + esc(r.summary || '') + '</span>' +
        (r.ticket_id ? '<button type="button" class="av-code" data-code="' + esc(r.ticket_id) + '">#' + esc(String(r.ticket_id).slice(-6).toUpperCase()) + '</button>' : '<span></span>') +
        '</div>' +
        '<div class="av-detail hidden" data-d="' + i + '">' + esc(JSON.stringify({ pc: r.pc, windows_user: r.windows_user, version: r.version, who: r.who_email, sent_by: r.sent_by, build: r.ticket_id, detail: r.detail }, null, 2)) + '</div>';
    });
    if (rows.length >= limit) out += '<button type="button" class="secondary-btn av-more">Show more</button>';
    return out;
  }

  function pcsHtml() {
    if (pcs === null) return '<div class="av-empty">Loading…</div>';
    if (pcs.error) return '<div class="av-empty av-err">' + esc(pcs.error) + '</div>';
    if (!pcs.length) return '<div class="av-empty">No PC has sent anything yet.</div>';
    return '<table class="av-table"><thead><tr><th>PC</th><th>Windows user</th><th>Version</th><th>Used last by</th><th>Last seen</th><th>First seen</th><th>Sign-ins</th><th>Events</th></tr></thead><tbody>' +
      pcs.map(function (p) {
        return '<tr class="av-pcrow" data-dev="' + esc(p.device_id) + '"><td><b>' + esc(p.pc || '—') + '</b><div class="av-sub">' + esc(p.last_action || '') + '</div></td><td>' + esc(p.windows_user || '—') + '</td><td>' + esc(p.version || '—') + '</td>' +
          '<td>' + esc(p.last_person || '—') + '</td><td>' + esc(when(p.last_seen, true)) + '<div class="av-sub">' + esc(ago(p.last_seen)) + '</div></td><td>' + esc(when(p.first_seen, true)) + '</td>' +
          '<td>' + esc(p.sign_ins) + '</td><td>' + esc(p.events) + '</td></tr>';
      }).join('') + '</tbody></table><p class="av-note">Click a PC to see its activity.</p>';
  }

  function crashesHtml() {
    if (crashes === null) return '<div class="av-empty">Loading…</div>';
    if (crashes.error) return '<div class="av-empty av-err">' + esc(crashes.error) + '</div>';
    if (!crashes.length) return '<div class="av-empty">No crash has been reported.</div>';
    var KIND = { 'app-stopped': 'App stopped without closing', 'window-crashed': 'Window crashed', 'graphics-process-crashed': 'Graphics process crashed', 'helper-process-crashed': 'Helper process crashed', 'window-froze': 'Window froze' };
    return crashes.map(function (c, i) {
      var ev = Array.isArray(c.windows_events) ? c.windows_events : [];
      return '<div class="av-crash"><div class="av-crash-h"><b>' + esc(KIND[c.kind] || c.kind) + '</b><span>' + esc(when(c.at, true)) + ' · ' + esc(c.pc || '?') + ' · ' + esc(c.version || '') +
        (c.reported_by ? ' · sent by ' + esc(c.reported_by) : '') + '</span></div>' +
        (c.reason ? '<div class="av-sub">Reason: ' + esc(c.reason) + '</div>' : '') +
        (c.activity ? '<div class="av-sub">Doing: ' + esc(c.activity) + '</div>' : '') +
        (c.memory && c.memory.freeMB != null ? '<div class="av-sub">Free memory: ' + esc(c.memory.freeMB) + ' MB of ' + esc(c.memory.totalMB || '?') + ' MB</div>' : '') +
        (ev.length ? '<details><summary>' + ev.length + ' Windows event' + (ev.length === 1 ? '' : 's') + ' around it</summary><ul>' + ev.slice(0, 12).map(function (w) {
          return '<li>' + esc(((w.at || w.time) ? when(w.at || w.time, true) + ' · ' : '') + (w.source || '') + ' ' + (w.id || '') + ': ' + String(w.text || '').slice(0, 300)) + '</li>';
        }).join('') + '</ul></details>' : '') + '</div>';
    }).join('');
  }

  function paint() {
    if (!host) return;
    Array.prototype.forEach.call(host.querySelectorAll('.av-tab'), function (b) { b.classList.toggle('on', b.getAttribute('data-tab') === tab); b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === tab)); });
    // 1.23 — the filter boxes are drawn again: keep the one being typed in
    // focused, with its caret where it was.
    var fa = document.activeElement, fk = fa && host.contains(fa) && fa.getAttribute && fa.getAttribute('data-f'), sel = null;
    if (fk) { try { sel = [fa.selectionStart, fa.selectionEnd]; } catch (e) { sel = null; } }
    host.querySelector('.av-filters').innerHTML = filtersHtml();
    if (fk) {
      var again = host.querySelector('[data-f="' + fk + '"]');
      if (again) { try { again.focus({ preventScroll: true }); if (sel && sel[0] != null && again.setSelectionRange) again.setSelectionRange(sel[0], sel[1]); } catch (e) { /* focus is a nicety */ } }
    }
    host.querySelector('.av-body').innerHTML = tab === 'activity' ? activityHtml() : tab === 'pcs' ? pcsHtml() : crashesHtml();
    var foot = host.querySelector('.av-foot');
    var shown = tab === 'activity' && Array.isArray(rows) ? rows.length + ' event' + (rows.length === 1 ? '' : 's') + ' shown. ' : '';
    foot.innerHTML = esc(shown + 'Each PC sends its events every 30 seconds while someone is signed in; a PC that is off sends them next time. * = sent by a different person than the one shown.') +
      ' <span class="av-wait"></span>';
    if (window.NeoActivity && typeof window.NeoActivity.pending === 'function') {
      window.NeoActivity.pending().then(function (n) {
        var w = host && host.querySelector('.av-wait');
        if (w) w.textContent = n ? 'This PC has ' + n + ' waiting to send.' : '';
      }).catch(function () {});
    }
  }

  function serverFilter() {
    var f = { limit: limit };
    if (filter.device_id) f.device_id = filter.device_id;
    if (filter.who) f.who = filter.who;
    if (filter.ticket_id) f.ticket_id = filter.ticket_id.replace(/^#/, '').trim().toLowerCase();
    if (filter.kind) f.kind = filter.kind;
    if (filter.q) f.q = filter.q;
    if (filter.day) {
      var d0 = new Date(filter.day + 'T00:00:00');
      if (!isNaN(d0)) { f.since = d0.toISOString(); f.until = new Date(d0.getTime() + 86400000).toISOString(); }
    }
    return f;
  }

  var loadAgain = null;
  async function load(what) {
    var d = D();
    if (!d) return;
    // 1.23 — a filter picked while the list is loading is loaded right after
    // (it used to be dropped, leaving the list unfiltered under the filter).
    if (busy) { loadAgain = loadAgain === 'all' || what === 'all' ? 'all' : (what || loadAgain || 'activity'); return; }
    busy = true;
    try {
      // Send this PC's own waiting events first, so they show too.
      if (window.NeoActivity) { try { await window.NeoActivity.flush(); } catch (e) { /* shown below if the server is missing */ } }
      if (what === 'pcs' || what === 'all' || pcs === null) {
        try { pcs = await d.activityPcs(); if (!Array.isArray(pcs)) pcs = []; } catch (e) { pcs = { error: errText(e) }; }
      }
      if (tab === 'activity' || what === 'all') {
        rows = null; paint();
        try { rows = await d.activityList(serverFilter()); if (!Array.isArray(rows)) rows = []; } catch (e) { rows = []; rows.error = errText(e); }
      }
      if (tab === 'crashes') {
        crashes = null; paint();
        try { crashes = await d.crashReportsList(200); if (!Array.isArray(crashes)) crashes = []; } catch (e) { crashes = { error: errText(e) }; }
      }
    } finally { busy = false; }
    paint();
    if (loadAgain && host) { var w = loadAgain; loadAgain = null; load(w); }
  }

  var typing = null;
  function wire() {
    host.addEventListener('click', function (e) {
      if (e.target === host || e.target.closest('.own-x')) { close(); return; }
      var t = e.target.closest('.av-tab');
      if (t) { tab = t.getAttribute('data-tab'); paint(); load(tab); return; }
      if (e.target.closest('.av-refresh')) { load('all'); return; }
      if (e.target.closest('.av-more')) { limit = Math.min(2000, limit + 500); load('activity'); return; }
      var code = e.target.closest('.av-code');
      if (code) { filter.ticket_id = String(code.getAttribute('data-code')).slice(-6).toUpperCase(); limit = 300; paint(); load('activity'); return; }
      var pr = e.target.closest('.av-pcrow');
      if (pr) { filter.device_id = pr.getAttribute('data-dev'); tab = 'activity'; limit = 300; paint(); load('activity'); return; }
      var row = e.target.closest('.av-row');
      if (row) { var dd = host.querySelector('[data-d="' + row.getAttribute('data-i') + '"]'); if (dd) dd.classList.toggle('hidden'); }
    });
    var onF = function (e) {
      var k = e.target.getAttribute && e.target.getAttribute('data-f');
      if (!k) return;
      filter[k] = e.target.value;
      limit = 300;
      clearTimeout(typing);
      typing = setTimeout(function () { load('activity'); }, e.type === 'change' ? 0 : 450);
    };
    host.addEventListener('input', onF);
    host.addEventListener('change', onF);
    host.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  }

  function close() { if (host) { host.remove(); host = null; } }

  async function open(opts) {
    var p = prof();
    if (!p || Number(p.tier) < 5) { toast('The activity log is for the owner.', 'warning'); return false; }
    if (window.NeoOwnerTools && typeof window.NeoOwnerTools.unlock === 'function') {
      if (!(await window.NeoOwnerTools.unlock())) return false;
    }
    close();
    tab = (opts && opts.tab) || 'activity';
    if (opts && opts.ticketId) filter.ticket_id = String(opts.ticketId).slice(-6).toUpperCase();
    rows = null; crashes = null; pcs = null; limit = 300;
    host = document.createElement('div');
    host.className = 'own-overlay av-overlay';
    host.innerHTML = shell();
    document.body.appendChild(host);
    wire();
    paint();
    load('all');
    return true;
  }

  var css = document.createElement('style');
  css.textContent =
    '.av-sheet{width:min(1180px,100%);height:min(880px,calc(100vh - 40px))}' +
    '.av-tabs{display:flex;gap:4px;padding:3px;border-radius:12px;background:var(--nt-sunken)}' +
    '.av-tab{border:0;background:none;padding:7px 14px;border-radius:9px;font:inherit;font-size:.82rem;font-weight:700;color:var(--text-muted);cursor:pointer}' +
    '.av-tab.on{background:var(--nt-surface);color:var(--text-dark);box-shadow:0 1px 3px rgba(0,0,0,.08)}' +
    '.av-filters:empty{display:none}.av-filters{padding:12px 22px;border-bottom:1px solid var(--nt-hairline)}' +
    '.av-frow{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end}.av-frow label{display:flex;flex-direction:column;gap:4px;font-size:.72rem;font-weight:700;color:var(--text-muted);min-width:130px}' +
    '.av-frow .av-grow{flex:1 1 200px}.av-frow input,.av-frow select{width:100%;box-sizing:border-box}' +
    '.av-body{padding:10px 22px 18px}.av-empty{padding:40px 10px;text-align:center;color:var(--text-muted)}.av-err{color:var(--nt-warning-text)}' +
    '.av-day{position:sticky;top:-10px;z-index:1;margin:12px 0 4px;padding:6px 2px;font-size:.72rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--text-muted);background:var(--glass-bg);backdrop-filter:blur(8px)}' +
    '.av-row{display:grid;grid-template-columns:86px 130px 150px 112px minmax(0,1fr) 72px;gap:10px;align-items:center;padding:7px 10px;border-radius:10px;font-size:.8rem;cursor:pointer}' +
    '.av-row:hover{background:var(--nt-brand-tint)}.av-row+.av-row{border-top:1px solid var(--nt-hairline)}' +
    '.av-t{font-family:"JetBrains Mono",monospace;font-size:.74rem;color:var(--text-muted)}.av-pc{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.av-who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.av-who em{color:var(--nt-warning-text);font-style:normal;font-weight:800}' +
    '.av-k{justify-self:start;padding:2px 8px;border-radius:999px;font-size:.68rem;font-weight:800;background:var(--nt-sunken);color:var(--text-muted);white-space:nowrap}' +
    '.k-sign-in .av-k,.k-sign-out .av-k{background:var(--nt-info-tint);color:var(--nt-info-text)}.k-bench .av-k,.k-forge .av-k,.k-port .av-k{background:var(--nt-brand-tint);color:var(--nt-brand)}' +
    '.k-report .av-k,.k-ticket-save .av-k{background:var(--nt-success-tint);color:var(--nt-success-text)}.k-timer-left .av-k{background:var(--nt-warning-tint);color:var(--nt-warning-text)}' +
    '.av-s{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-dark)}.av-row:hover .av-s{white-space:normal}' +
    '.av-code{justify-self:end;border:1px solid var(--nt-hairline);background:var(--nt-surface);border-radius:8px;padding:2px 7px;font:inherit;font-size:.72rem;font-weight:700;color:var(--nt-brand);cursor:pointer}' +
    '.av-detail{margin:2px 0 8px 96px;padding:8px 12px;border-radius:10px;background:var(--nt-sunken);font-family:"JetBrains Mono",monospace;font-size:.72rem;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--text-dark)}' +
    '.av-more{display:block;margin:14px auto 0;padding:8px 18px;border-radius:10px}' +
    '.av-table{width:100%;border-collapse:collapse;font-size:.82rem}.av-table th{text-align:left;font-size:.68rem;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted);padding:8px;border-bottom:1px solid var(--nt-hairline)}' +
    '.av-table td{padding:9px 8px;border-bottom:1px solid var(--nt-hairline);vertical-align:top}.av-pcrow{cursor:pointer}.av-pcrow:hover td{background:var(--nt-brand-tint)}' +
    '.av-sub{font-size:.72rem;color:var(--text-muted);margin-top:2px}.av-note{font-size:.76rem;color:var(--text-muted)}' +
    '.av-crash{padding:12px 14px;margin-bottom:8px;border-radius:12px;border:1px solid var(--nt-hairline);background:var(--nt-surface)}' +
    '.av-crash-h{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:.86rem}.av-crash-h span{color:var(--text-muted);font-size:.78rem}' +
    '.av-crash details{margin-top:6px;font-size:.76rem}.av-crash ul{margin:6px 0 0;padding-left:18px;color:var(--text-muted)}';
  document.head.appendChild(css);

  window.NeoActivityView = { open: open, close: close };   // close: at sign-out (1.23)
})();
