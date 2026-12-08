/*
  Neo Service 1.21 — notes and an overview timeline on the build ticket
  (owner, 4 Dec 2026: "in that page itself, add an option to add notes and an
  overview timeline diagram of that ticket").

  A section near the top of the build ticket (#build-journal):

    The journey — eight milestones from Created to Handed over, each with its
    date and who, the one in progress marked, the rest waiting. Built from the
    build itself: created / assigned / parts / assembly (start and finish
    times, steps ticked) / QC checks / stress runs and sign-off / finished /
    handed over.

    The activity — one list, oldest first: the build's event log, every stress
    run, every Neo Forge result, the assignment history (work_events_for) and
    the notes.

    Notes — anyone signed in adds one (server v2.20, build_notes); the writer
    can take it back within 15 minutes. A build that has not reached the cloud
    yet says so instead.

  Reads the build through window.NeoBenchHost.ticket(id) (app.js) and the
  server through NeoQcData (buildNotes, addBuildNote, deleteBuildNote,
  workEvents). window.NeoBuildJournal = { open(id), refresh() }
*/
(function () {
  'use strict';

  function H() { return window.NeoBenchHost || null; }
  function D() { return window.NeoQcData || null; }
  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(m, t) { var h = H(); if (h && h.toast) h.toast(m, t || 'info'); }
  function errText(e) {
    var m = (e && e.message) || String(e || '');
    return m.replace(/^NEO_[A-Z]+:\s*/, '');
  }
  function ms(v) { var t = v ? Date.parse(v) : NaN; return isNaN(t) ? null : t; }
  function day(v) {
    var t = ms(v); if (t == null) return '';
    return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }
  function clock(v) {
    var t = ms(v); if (t == null) return '';
    return new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  }
  function stamp(v) { var d = day(v); return d ? d + ', ' + clock(v) : ''; }
  function dur(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? h + ' h ' + (m ? m + ' min' : '') : m + ' min';
  }
  function first(name) { return String(name || '').trim().split(/\s+/)[0] || ''; }

  var BUILD_KEYS = ['cpuRamSsd', 'moboCase', 'cooler', 'cables', 'posted'];
  var QC_KEYS = ['physCabinet', 'physMobo', 'physRam', 'physScrews', 'softWindows', 'softDrivers', 'softBios', 'portUsb', 'portVideo', 'portAudio', 'portWifi'];

  var state = { id: null, notes: null, notesErr: null, events: null, seq: 0, open: true, busy: false };

  function ticket() { var h = H(); return h && state.id ? h.ticket(state.id) : null; }
  function count(obj, keys) { obj = obj || {}; return keys.filter(function (k) { return !!obj[k]; }).length; }

  // ── the journey ────────────────────────────────────────────────────────────
  function milestones(t) {
    var v = (t.specs && t.specs.__verify) || {};
    var proc = (t.specs && t.specs.__procurement) || {};
    var ev = (t.diagnostics && Array.isArray(t.diagnostics.eventLog)) ? t.diagnostics.eventLog : [];
    var createdBy = (ev.find(function (e) { return /Ticket created/i.test(e.event || ''); }) || {}).user;
    var b = count(t.buildChecks, BUILD_KEYS), q = count(t.qcChecks, QC_KEYS);
    var done = t.status === 'completed';
    var runs = t.stressRuns || 0;
    var lastRun = (t.stressLog || []).slice(-1)[0];
    var M = [
      { key: 'created', name: 'Created', state: 'done', at: t.createdAt, who: createdBy ? first(createdBy) : '' },
      { key: 'assigned', name: 'Assigned', state: t.technician ? 'done' : 'now', at: t.assignedAt, who: t.technician ? first(t.technician) : 'No technician yet' },
      { key: 'parts', name: 'Parts', state: t.missingComponentsToggle ? 'now' : 'done', at: proc.receivedAt || null,
        who: t.missingComponentsToggle ? 'Waiting for parts' : (proc.received ? 'All received' : 'In hand') },
      { key: 'assembly', name: 'Assembly', state: (v.buildFinishedAt || b === 5) ? 'done' : (v.buildStartedAt || b ? 'now' : 'wait'),
        at: v.buildFinishedAt || v.buildStartedAt || null, who: b + ' of 5 steps' + (v.buildStartedAt && v.buildFinishedAt ? ' · ' + dur((ms(v.buildFinishedAt) - ms(v.buildStartedAt) - (v.buildPausedMs || 0)) / 1000) : '') },
      { key: 'qc', name: 'QC checks', state: q === QC_KEYS.length ? 'done' : (q ? 'now' : 'wait'), at: null, who: q + ' of ' + QC_KEYS.length + ' checks' },
      { key: 'stress', name: 'Stress test', state: t.stressSignedOff ? 'done' : (runs ? 'now' : 'wait'), at: t.stressSignedOffAt || (lastRun && lastRun.finishedAt) || null,
        who: runs ? runs + ' run' + (runs === 1 ? '' : 's') + (t.stressTotalSec ? ' · ' + dur(t.stressTotalSec) : '') + (t.stressSignedOff ? ' · signed off' : '') : 'Not run yet' },
      { key: 'ready', name: 'Finished', state: done ? 'done' : 'wait', at: t.completedAt, who: done ? 'Ready for the customer' : '' },
      { key: 'handed', name: 'Handed over', state: t.handedOverAt ? 'done' : 'wait', at: t.handedOverAt, who: t.handedOverBy ? first(t.handedOverBy) : '' }
    ];
    // Only the first unfinished step is "in progress"; later ones wait.
    var seenNow = false;
    M.forEach(function (m) {
      if (m.state === 'done') return;
      if (!seenNow && m.state === 'now') { seenNow = true; return; }
      if (seenNow && m.state === 'now') m.state = 'wait';
    });
    if (!seenNow) { var nx = M.find(function (m) { return m.state !== 'done'; }); if (nx) nx.state = 'now'; }
    return M;
  }

  function journeyHtml(t) {
    var M = milestones(t);
    var doneN = M.filter(function (m) { return m.state === 'done'; }).length;
    return '<ol class="bj-journey" aria-label="Build journey: ' + doneN + ' of ' + M.length + ' steps done">' +
      M.map(function (m, i) {
        return '<li class="bj-step is-' + m.state + '">' +
          '<span class="bj-dot" aria-hidden="true">' + (m.state === 'done' ? '✓' : (i + 1)) + '</span>' +
          '<span class="bj-name">' + esc(m.name) + '</span>' +
          '<span class="bj-when">' + esc(m.at ? stamp(m.at) : (m.state === 'now' ? 'In progress' : '')) + '</span>' +
          '<span class="bj-who">' + esc(m.who || '') + '</span>' +
        '</li>';
      }).join('') + '</ol>';
  }

  // ── the activity ───────────────────────────────────────────────────────────
  function activity(t) {
    var out = [];
    var d = t.diagnostics || {};
    (Array.isArray(d.eventLog) ? d.eventLog : []).forEach(function (e) {
      if (!e || !e.timestamp) return;
      out.push({ at: e.timestamp, kind: 'event', text: e.event, who: e.user });
    });
    (t.stressLog || []).forEach(function (r) {
      if (!r || !(r.finishedAt || r.startedAt)) return;
      out.push({ at: r.finishedAt || r.startedAt, kind: 'stress', text: 'Stress run' + (r.mode ? ' · ' + r.mode : '') + (r.durationSec ? ', ' + dur(r.durationSec) + ' under load' : '') + (r.interrupted ? ' (cut off)' : '') });
    });
    (Array.isArray(d.forgeTests) ? d.forgeTests : []).forEach(function (r) {
      out.push({ at: r.finishedAt, kind: 'forge', text: 'Neo Forge · ' + (r.label || r.testId) + ': ' + (r.summary || r.verdict), verdict: r.verdict });
    });
    (state.events || []).forEach(function (e) {
      out.push({ at: e.at, kind: 'assign', text: e.body || e.kind, who: e.actor_name });
    });
    (state.notes || []).forEach(function (n) {
      out.push({ at: n.at, kind: 'note', text: n.body, who: n.author_name || n.author_email, note: n });
    });
    out = out.filter(function (x) { return ms(x.at) != null; });
    out.sort(function (a, b) { return ms(a.at) - ms(b.at); });
    return out;
  }
  var ICON = { event: '•', stress: '🔥', forge: '⚒', assign: '👤', note: '🗒' };

  function feedHtml(t) {
    var list = activity(t);
    if (!list.length) return '<p class="bj-empty">Nothing has happened on this build yet.</p>';
    var lastDay = '';
    return '<ol class="bj-feed">' + list.map(function (x) {
      var dd = day(x.at), head = '';
      if (dd !== lastDay) { lastDay = dd; head = '<li class="bj-day">' + esc(dd) + '</li>'; }
      var del = x.note && x.note.can_delete ? '<button type="button" class="bj-del" data-bj-del="' + esc(x.note.id) + '" title="Take this note back">Take back</button>' : '';
      // 1.23 — who can read the note.
      var tag = x.note ? (x.note.customer_visible
        ? ' <span class="bj-tag is-public">Customer sees this</span>'
        : ' <span class="bj-tag">Internal</span>') : '';
      return head + '<li class="bj-item is-' + x.kind + (x.verdict ? ' v-' + esc(x.verdict) : '') + '">' +
        '<span class="bj-ico" aria-hidden="true">' + ICON[x.kind] + '</span>' +
        '<div class="bj-body"><p>' + esc(x.text) + '</p><small>' + esc(clock(x.at)) + (x.who ? ' · ' + esc(x.who) : '') + tag + '</small></div>' + del +
      '</li>';
    }).join('') + '</ol>';
  }

  function notesBoxHtml(t) {
    var cloud = !!(t && t.cloudSynced);
    if (!t) return '';
    if (!cloud) return '<div class="bj-note-box is-off"><p>Save the build first: notes are added once it has reached the cloud.</p></div>';
    if (state.notesErr) return '<div class="bj-note-box is-off"><p>' + esc(state.notesErr) + '</p></div>';
    return '<div class="bj-note-box">' +
      '<label class="bj-label" for="bj-note-text">Add a note</label>' +
      '<textarea id="bj-note-text" rows="2" maxlength="2000" placeholder="What happened, what to watch for, what the customer said…"></textarea>' +
      // 1.23 — internal unless ticked; ticked notes show on the customer's tracking page.
      '<label class="sv-check bj-vis"><input type="checkbox" id="bj-note-visible"' + (state.draftVisible && state.draftId === state.id ? ' checked' : '') + '> The customer can see this note</label>' +
      '<div class="bj-note-row"><span class="bj-hint">Notes are internal unless you tick the box: a ticked note shows on the customer’s tracking page. You can take a note back for 15 minutes.</span>' +
      '<button type="button" class="primary-pink-btn bj-add" data-bj-add' + (state.busy ? ' disabled' : '') + '>Add note</button></div>' +
    '</div>';
  }

  function render() {
    var root = el('build-journal');
    if (!root) return;
    // Typing a note is not an edit of the build: the ticket must not ask
    // "discard your changes?" because of it.
    if (!root.dataset.bjGuard) {
      root.dataset.bjGuard = '1';
      ['input', 'change'].forEach(function (n) { root.addEventListener(n, function (e) {
        // 1.23 — the note being typed survives the box being drawn again.
        if (e.target && e.target.id === 'bj-note-text') { state.draft = e.target.value; state.draftId = state.id; }
        if (e.target && e.target.id === 'bj-note-visible') { state.draftVisible = !!e.target.checked; state.draftId = state.id; }
        e.stopPropagation();
      }); });
    }
    var oldBox = el('bj-note-text');
    var hadFocus = !!(oldBox && document.activeElement === oldBox);
    var caret = hadFocus ? [oldBox.selectionStart, oldBox.selectionEnd] : null;
    var t = ticket();
    if (!t) { root.classList.add('hidden'); return; }
    root.classList.remove('hidden');
    var nNotes = (state.notes || []).length;
    root.innerHTML =
      '<div class="bj-head"><h3>🧭 Timeline &amp; notes</h3>' +
        '<span class="bj-count">' + (nNotes ? nNotes + ' note' + (nNotes === 1 ? '' : 's') : 'No notes yet') + '</span>' +
        '<button type="button" class="bj-toggle" data-bj-toggle aria-expanded="' + state.open + '">' + (state.open ? 'Hide' : 'Show') + '</button></div>' +
      journeyHtml(t) +
      (state.open ? '<div class="bj-cols"><div class="bj-col"><div class="bj-col-title">Activity</div>' + feedHtml(t) + '</div>' +
        '<div class="bj-col bj-col-notes"><div class="bj-col-title">Notes</div>' + notesBoxHtml(t) + '</div></div>' : '');
    var feed = root.querySelector('.bj-feed');
    if (feed) feed.scrollTop = feed.scrollHeight;
    var box = el('bj-note-text');
    if (box && state.draft && state.draftId === state.id) box.value = state.draft;
    if (box && hadFocus) { try { box.focus({ preventScroll: true }); if (caret) box.setSelectionRange(caret[0], caret[1]); } catch (e) { /* focus is a nicety */ } }
  }

  async function load() {
    var seq = ++state.seq;
    var t = ticket(), d = D();
    state.notes = null; state.notesErr = null; state.events = null;
    render();
    if (!t || !d || !t.cloudSynced) return;
    try {
      var n = typeof d.buildNotes === 'function' ? await d.buildNotes(t.id) : [];
      if (seq !== state.seq) return;
      state.notes = n;
    } catch (e) {
      if (seq !== state.seq) return;
      state.notes = [];
      state.notesErr = /PGRST202|does not exist|build_notes/i.test(String(e && e.message))
        ? 'Notes need the server update that comes with Neo Service 1.21.'
        : 'Notes could not be loaded: ' + errText(e);
    }
    try {
      var ev = typeof d.workEvents === 'function' ? await d.workEvents('build', t.id) : [];
      if (seq !== state.seq) return;
      state.events = ev;
    } catch (e) { state.events = []; }
    render();
  }

  async function addNote() {
    var box = el('bj-note-text');
    var body = box ? box.value.trim() : '';
    var t = ticket(), d = D();
    if (!body) { if (box) box.focus(); return; }
    if (!t || !d) return;
    var forId = state.id;
    var visBox = el('bj-note-visible');
    var visible = !!(visBox && visBox.checked);
    state.busy = true; render();
    try {
      var n = await d.addBuildNote(t.id, body, visible);
      // 1.23 — another build opened meanwhile: the note is saved on its own
      // build, and must not show in this one's list.
      if (state.id === forId) state.notes = (state.notes || []).concat([n]);
      if (state.draftId === forId) { state.draft = ''; state.draftVisible = false; state.draftId = null; }
      toast(visible ? 'Note added. The customer will see it on their tracking page.' : 'Note added as an internal note.', 'success');
    } catch (e) {
      toast('The note was not added: ' + errText(e), 'error');
      state.busy = false; render();
      return;
    }
    state.busy = false;
    var b3 = el('bj-note-text'); if (b3 && state.id === forId) b3.value = '';
    var v3 = el('bj-note-visible'); if (v3 && state.id === forId) v3.checked = false;
    render();
  }

  async function delNote(id) {
    var d = D();
    if (!d) return;
    try {
      await d.deleteBuildNote(id);
      state.notes = (state.notes || []).filter(function (n) { return String(n.id) !== String(id); });
      render();
    } catch (e) { toast('The note was not taken back: ' + errText(e), 'error'); }
  }

  document.addEventListener('click', function (e) {
    var root = el('build-journal');
    if (!root || !root.contains(e.target)) return;
    if (e.target.closest('[data-bj-add]')) { e.preventDefault(); addNote(); return; }
    var del = e.target.closest('[data-bj-del]');
    if (del) { e.preventDefault(); delNote(del.getAttribute('data-bj-del')); return; }
    if (e.target.closest('[data-bj-toggle]')) { e.preventDefault(); state.open = !state.open; render(); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.target && e.target.id === 'bj-note-text' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); addNote(); }
  });

  window.NeoBuildJournal = {
    open: function (id) { state.id = id || null; state.busy = false; load(); },
    refresh: function () { render(); }
  };
})();
