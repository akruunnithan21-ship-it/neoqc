/*
  Neo Service — the ticket summary page (owner's brief §7, 24 Nov 2026).

  A click on a Service ticket or an RMA part opens this read-only page first:
  nearly full screen, the details on the left, and the status, the flags and
  the notes on the right. A separate Edit button opens the full panel, where
  every change is made.

  How the status is shown (the same three lines on every ticket, in this order):
    1. the step bar: where it is, with done / now / later steps;
    2. one plain sentence saying whose turn it is and what we are waiting for,
       with how long it has been there and whether that is late;
    3. the next step: the one thing to do now (done in the full panel).

  Reads only from NeoQcData and NeoQcService. Writes only notes (addNote /
  rmaNote), with their photos (server v2.12: a note carries the ids of the
  photos uploaded for it). window.NeoTicketSummary = { openJob, openUnit,
  close, isOpen }.
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function M() { return window.NeoQcService || null; }
  function C() { return window.NeoQcCatalog || null; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function ms(v) { if (!v) return null; var t = Date.parse(v); return isNaN(t) ? null : t; }
  // 1.23 — a date with no time ("2031-01-10", a warranty end or a promise) is
  // good for that whole day here; Date.parse reads it as 5:30 am IST.
  function dayEndMs(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '').trim());
    return m ? new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999).getTime() : ms(v);
  }
  function fmtDate(v) {
    var t = ms(v);
    if (t == null) return '';
    var d = new Date(t);
    return d.getDate() + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear();
  }
  // "19 Dec" this year, "19 Dec 2027" otherwise.
  function fmtShort(v) {
    var t = ms(v);
    if (t == null) return '';
    var d = new Date(t);
    return d.getDate() + ' ' + MON[d.getMonth()] + (d.getFullYear() === new Date().getFullYear() ? '' : ' ' + d.getFullYear());
  }
  function fmtTime(d) {
    var h = d.getHours(), m = d.getMinutes();
    return (h % 12 || 12) + ':' + (m < 10 ? '0' : '') + m + (h < 12 ? ' am' : ' pm');
  }
  function fmtDateTime(v) {
    var t = ms(v);
    if (t == null) return '';
    var d = new Date(t);
    return d.getDate() + ' ' + MON[d.getMonth()] + ', ' + fmtTime(d);
  }
  function fmtDays(days) {
    if (days == null || isNaN(days)) return '';
    if (days < 1 / 24) return 'under an hour';
    if (days < 1) { var h = Math.round(days * 24); return h + ' hour' + (h === 1 ? '' : 's'); }
    var n = Math.floor(days);
    return n + ' day' + (n === 1 ? '' : 's');
  }
  function showPhone(p) {
    var n = String(p || '').replace(/\D/g, '');
    if (n.length === 12 && n.indexOf('91') === 0) return '+91 ' + n.slice(2, 7) + ' ' + n.slice(7);
    if (n.length === 10) return n.slice(0, 5) + ' ' + n.slice(5);
    return p || '';
  }
  function lbl(map, k) { return (map && k != null && map[k]) || ''; }
  function inr(n) {
    var v = Number(n);
    if (!isFinite(v)) return '';
    return '₹' + v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }

  // ── the page ────────────────────────────────────────────────────────────
  var root = null;
  var cur = null;          // { kind: 'job' | 'unit', id }
  var seq = 0;

  function ensureRoot() {
    if (root) return root;
    root = document.createElement('div');
    root.id = 'tk-summary';
    root.className = 'tk-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'tk-title');
    root.innerHTML = '<div class="tk-sheet"><div class="tk-page" id="tk-page"></div></div>';
    document.body.appendChild(root);
    root.addEventListener('click', onClick);
    root.addEventListener('mousedown', function (e) { if (e.target === root) root.dataset.downOut = '1'; else delete root.dataset.downOut; });
    root.addEventListener('mouseup', function (e) {
      if (e.target === root && root.dataset.downOut === '1' && !noteDirty()) close();
      delete root.dataset.downOut;
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !isOpen()) return;
      // A dialog opened on top of the page closes first.
      // (ops-ui dialogs and the photo lightbox are .modal-overlay.active)
      if (document.querySelector('.modal-overlay.active')) return;
      if (noteDirty()) return;
      close();
    });
    var d = D();
    if (d && typeof d.on === 'function') {
      var again = function () { if (isOpen()) paint(false); };
      d.on('jobs', again);
      d.on('units', again);
      // The Customer box redraws itself (care-bits.js): repainting the page for it
      // would drop an answer being typed.
    }
    return root;
  }
  function isOpen() { return !!(root && root.classList.contains('open')); }
  function close() {
    if (!root) return;
    dropTray();
    viewFor = '';
    root.classList.remove('open');
    document.body.classList.remove('tk-lock');
    cur = null;
  }
  function noteDirty() {
    var t = root && root.querySelector('#tk-note');
    return !!(t && String(t.value || '').trim()) || trayCount() > 0;
  }

  // The note's photo tray lives as long as the page shows the same ticket:
  // a repaint moves its host into the new page instead of dropping the files.
  var noteTray = null, noteTrayFor = null, pendingIds = null;
  function trayCount() { try { return noteTray ? noteTray.count() || 0 : 0; } catch (e) { return 0; } }
  function dropTray() {
    if (noteTray) { try { noteTray.destroy(); } catch (e) { /* gone */ } }
    noteTray = null; noteTrayFor = null; pendingIds = null;
  }
  function mountTray() {
    var host = root.querySelector('.tk-note-tray');
    var T = window.NeoQcPhotoTray;
    if (!host || !T || typeof T.create !== 'function') return;
    try {
      noteTray = T.create(host, { roles: ['note'], defaultRole: 'note', allowPdf: false, minPhotos: 0, label: 'Photos for this note (optional)' });
      noteTrayFor = cur ? cur.kind + ':' + cur.id : null;
    } catch (e) { noteTray = null; }
  }

  function openJob(id) {
    ensureRoot();
    dropTray();
    resetView('job', id);
    cur = { kind: 'job', id: id };
    paint(true);
    root.classList.add('open');
    document.body.classList.add('tk-lock');
    var sheet = root.querySelector('.tk-sheet');
    if (sheet) sheet.scrollTop = 0;
  }
  function openUnit(id) {
    ensureRoot();
    dropTray();
    resetView('unit', id);
    cur = { kind: 'unit', id: id };
    paint(true);
    root.classList.add('open');
    document.body.classList.add('tk-lock');
    var sheet = root.querySelector('.tk-sheet');
    if (sheet) sheet.scrollTop = 0;
  }

  // A different ticket opens with the history short and the photo drop shut.
  var viewFor = '';
  function resetView(kind, id) {
    if (viewFor === kind + ':' + id) return;
    viewFor = kind + ':' + id;
    trayOpen = false; histAll = false; lastHist = null;
  }

  // Repaint keeps a note being typed (realtime updates arrive while writing).
  function paint(fresh) {
    if (!cur) return;
    var page = root.querySelector('#tk-page');
    var keep = fresh ? '' : String((root.querySelector('#tk-note') || {}).value || '');
    var keepVis = fresh ? false : !!(root.querySelector('#tk-note-visible') || {}).checked;
    var html = cur.kind === 'job' ? jobPage(cur.id) : unitPage(cur.id);
    if (!html) {
      page.innerHTML = '<div class="tk-gone"><p>This ticket is no longer in the list.</p><button type="button" class="secondary-btn" data-tk="close">Close</button></div>';
      return;
    }
    var oldHost = !fresh && noteTray ? root.querySelector('.tk-note-tray') : null;
    page.innerHTML = html;
    if (oldHost) {
      var newHost = root.querySelector('.tk-note-tray');
      if (newHost) newHost.parentNode.replaceChild(oldHost, newHost);
    } else {
      mountTray();
    }
    var note = root.querySelector('#tk-note');
    if (note && keep) note.value = keep;
    var vis = root.querySelector('#tk-note-visible');
    if (vis) vis.checked = keepVis;
    loadAsync(++seq);
  }

  // ── shared pieces ───────────────────────────────────────────────────────
  function stepBar(steps, states, subs, aria) {
    return '<ol class="sv2-steps rma-steps tk-steps" aria-label="' + esc(aria) + '">' + steps.map(function (st, i) {
      var state = states[i];
      var dot = state === 'done' ? '✓' : state === 'failed' ? '✕' : state === 'skipped' ? '–' : String(i + 1);
      var sub = subs[i] || '';
      return '<li class="sv2-step is-' + state + '"' + (state === 'now' ? ' aria-current="step"' : '') +
        (st.full ? ' title="' + esc(st.full) + '"' : '') + '>' +
        '<span class="sv2-step-dot" aria-hidden="true">' + dot + '</span>' +
        '<span class="sv2-step-t"><span class="sv2-step-l">' + esc(st.label) + '</span>' +
        (sub ? '<span class="sv2-step-s">' + esc(sub) + '</span>' : '') + '</span></li>';
    }).join('') + '</ol>';
  }
  // 1.19: what the customer was told and is asking (care-bits.js).
  function customerBox(kind, id) { return window.NeoCareBits ? section('Customer', window.NeoCareBits.box(kind, id), 'tk-card') : ''; }

  // 1.23 (owner, 7 Dec 2026: "nicer, with detailed and less cluttered status
  // and details"): the status band says where the ticket stands in one place
  // — whose turn it is, the steps, and five facts at a glance — so the right
  // rail no longer repeats them. Same layout as the build summary.
  var BALL_TONE = { customer: 'wait', shop: 'shop', third_party: 'third', nobody: 'muted' };
  var NOW_MARK = { ok: '✓', wait: '…', shop: '›', third: '⇄', muted: '–', bad: '!' };
  function nowBlock(ball, sentence, days, risk, closed) {
    var tone = closed ? 'ok' : (BALL_TONE[ball] || 'shop');
    var sub = days != null && !closed
      ? fmtDays(days) + ' at this step' + (risk === 2 ? ' · late' : risk === 1 ? ' · due soon' : '') : '';
    return '<div class="tk-now is-' + tone + '">' +
      '<span class="tk-now-m" aria-hidden="true">' + (NOW_MARK[tone] || '›') + '</span>' +
      '<span class="tk-now-txt"><span class="tk-now-k">Now</span><span class="tk-now-t">' + esc(sentence) + '</span>' +
        (sub ? '<span class="tk-now-s' + (risk === 2 ? ' late' : risk === 1 ? ' soon' : '') + '">' + esc(sub) + '</span>' : '') + '</span>' +
    '</div>';
  }
  var ICON = {
    person: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c.8-3.8 3.8-6 7.5-6s6.7 2.2 7.5 6"/>',
    inbox: '<path d="M3.5 13.5 6 5.5h12l2.5 8v5h-17Z"/><path d="M3.5 13.5h5l1 2h5l1-2h5"/>',
    timer: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 1.5M9.5 2.5h5"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    rupee: '<path d="M7 4.5h10M7 8.5h10M7 4.5h3.5a4 4 0 0 1 0 8H7l7.5 7"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6Z"/><path d="m8.8 12 2.2 2.2 4.2-4.4"/>',
    building: '<path d="M4.5 20.5v-14l7.5-3.5 7.5 3.5v14"/><path d="M3 20.5h18M9 9.5h1M14 9.5h1M9 13h1M14 13h1M10.5 20.5v-3.5h3v3.5"/>'
  };
  function cell(icon, k, v, sub, tone) {
    return '<div class="tk-cell' + (tone ? ' is-' + tone : '') + '">' +
      '<span class="tk-cell-ic"><svg viewBox="0 0 24 24" aria-hidden="true">' + (ICON[icon] || '') + '</svg></span>' +
      '<span class="tk-cell-t"><span class="tk-cell-k">' + esc(k) + '</span>' +
        '<span class="tk-cell-v">' + esc(v) + '</span>' +
        (sub ? '<span class="tk-cell-s">' + esc(sub) + '</span>' : '') + '</span></div>';
  }
  function stepCell(days, risk, closed, label) {
    if (closed) return cell('timer', 'At this step', 'Closed', '', 'muted');
    if (days == null) return cell('timer', 'At this step', '—', label || '', 'muted');
    return cell('timer', 'At this step', fmtDays(days), risk === 2 ? 'Late: over the time this step should take' : risk === 1 ? 'Due soon' : label || 'On track',
      risk === 2 ? 'bad' : risk === 1 ? 'warn' : '');
  }
  // 1.27: a ticket the customer raised on the website has no staff name on it.
  function webStrip(kind, row) { return window.NeoWebRequest ? window.NeoWebRequest.strip(kind, row) : ''; }
  function byWho(row, name) { return name || (row.web_state ? 'the customer, on the website' : ''); }
  function cameCell(at, by) {
    var t = ms(at);
    var ago = t != null ? fmtDays(Math.max(0, (Date.now() - t) / 86400000)) + ' ago' : '';
    return cell('inbox', 'Came in', fmtDate(at) || '—', [by ? 'by ' + by : '', ago].filter(Boolean).join(' · '), '');
  }
  function section(title, body, cls, extra) {
    return body ? '<section class="tk-sec' + (cls ? ' ' + cls : '') + '"><header class="tk-sec-h"><h3 class="tk-h">' + esc(title) + '</h3>' + (extra || '') + '</header>' + body + '</section>' : '';
  }
  function facts(rows) {
    var list = rows.filter(function (r) { return r && r[1] != null && String(r[1]).trim() !== ''; });
    if (!list.length) return '';
    return '<dl class="tk-facts">' + list.map(function (r) {
      return '<div class="tk-fact' + (r[2] ? ' ' + r[2] : '') + '"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
    }).join('') + '</dl>';
  }
  function flagsHtml(list) {
    if (!list.length) return '<p class="tk-muted tk-calm"><span class="tk-calm-m" aria-hidden="true">✓</span>Nothing to watch out for.</p>';
    return '<ul class="tk-flags">' + list.map(function (f) {
      return '<li class="tk-flag tk-flag-' + esc(f[0]) + '"><span class="tk-flag-dot" aria-hidden="true"></span><span>' +
        '<strong>' + esc(f[1]) + '</strong>' + (f[2] ? '<span class="tk-flag-s">' + esc(f[2]) + '</span>' : '') + '</span></li>';
    }).join('') + '</ul>';
  }
  // 1.23: the photo drop opens on request (or when it already holds photos).
  var trayOpen = false, histAll = false;
  var HIST_SHOWN = 8;
  function notesBox() {
    var open = trayOpen || trayCount() > 0;
    return '<div class="tk-note-add">' +
      '<label class="tk-vh" for="tk-note">Add a note</label>' +
      '<textarea id="tk-note" rows="2" placeholder="Add a note for the team…"></textarea>' +
      '<div class="tk-note-row">' +
        '<label class="sv-check tk-note-vis"><input type="checkbox" id="tk-note-visible"> The customer can see this note</label>' +
        '<button type="button" class="tk-ghost" data-tk="photos" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="Add photos to the note" title="Add photos to the note">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="13.5" rx="2.5"/><circle cx="12" cy="12.8" r="3.4"/><path d="M8.5 6 10 3.8h4L15.5 6"/></svg></button>' +
        '<button type="button" class="primary-pink-btn tk-small" data-tk="add-note">Add note</button>' +
      '</div>' +
      '<p class="tk-muted tk-note-hint">Internal unless you tick the box: a ticked note shows on the customer’s tracking page.</p>' +
      '<div class="tk-note-photobox' + (open ? ' open' : '') + '">' +
        '<div class="tk-note-tray"></div>' +
        '<p class="tk-muted tk-note-hint">Photos go with the note: whoever can read the note sees them.</p>' +
      '</div>' +
      '<div id="tk-note-status" class="sv-status"></div>' +
    '</div>' +
    '<div id="tk-notes" class="tk-notes"><p class="tk-muted">Loading notes…</p></div>';
  }
  function head(code, kicker, title, sub, chips, phone, histName) {
    return '<header class="tk-head">' +
      '<div class="tk-head-main">' +
        '<div class="tk-kicker"><span class="tk-code">' + esc(code) + '</span>' + (kicker ? ' · ' + esc(kicker) : '') + (chips || '') + '</div>' +
        '<h2 id="tk-title" class="tk-title">' + esc(title) + '</h2>' +
        (sub ? '<div class="tk-sub">' + sub + '</div>' : '') +
      '</div>' +
      '<div class="tk-head-acts">' +
        // 1.17 (brief §6): everything for this customer, on its own page.
        (phone && window.NeoCustomerHistory ? '<button type="button" class="secondary-btn tk-hist-btn" data-tk="history" data-phone="' + esc(phone) + '" data-name="' + esc(histName || '') + '">Customer history</button>' : '') +
        '<button type="button" class="secondary-btn tk-link-btn" data-tk="copy-link" title="Copy the customer’s tracking link">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4L12 5.6"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>Tracking link</button>' +
        '<button type="button" class="primary-pink-btn tk-edit" data-tk="edit"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/></svg>Edit</button>' +
        '<button type="button" class="tk-x" data-tk="close" aria-label="Close" title="Close (Esc)">&times;</button>' +
      '</div>' +
    '</header>';
  }

  // ── a Service ticket ────────────────────────────────────────────────────
  function jobPage(id) {
    var d = D(), m = M();
    var job = d && d.job ? d.job(id) : null;
    if (!job || !m) return '';
    var now = Date.now();
    var units = d.unitsOfJob ? d.unitsOfJob(job.id) || [] : [];
    var vById = {};
    (d.vendors ? d.vendors() : []).forEach(function (v) { vById[String(v.id)] = v; });
    var tv = { ball: m.ballOf(job.stage), risk: m.serviceRisk(job, now), sentence: m.waitingSentence(job) };
    try { if (typeof m.ticketWithUnits === 'function') tv = m.ticketWithUnits(job, units, vById, now); } catch (e) { /* plain view */ }
    var s = m.stepsFor(job);
    var closed = job.stage === 'closed';
    var states = s.steps.map(function (st, i) { return closed || i < s.current ? 'done' : i === s.current ? 'now' : 'todo'; });
    var subs = s.steps.map(function (st, i) {
      if (i === s.current && !closed && st.stages.length > 1) return m.staffLabel(job.stage);
      return '';
    });
    var items = d.itemsOf ? d.itemsOf(job.id) || [] : [];
    var type = m.typeOf ? m.typeOf(job) : (job.service_type || 'in_store');
    var cat = job.category === 'other' && job.category_other ? job.category_other : m.categoryLabel(job.category);
    var pri = job.priority && job.priority !== 'normal' ? '<span class="tk-chip tk-pri-' + esc(job.priority) + '">' + esc(lbl(m.PRIORITIES && (function () {
      var o = {}; Object.keys(m.PRIORITIES).forEach(function (k) { o[k] = m.PRIORITIES[k].label; }); return o; })(), job.priority)) + ' priority</span>' : '';
    // 1.23 — under the customer's name: the device first (as on an RMA), then the phone.
    var sub = [job.device_label ? '<strong class="tk-sub-part">' + esc(job.device_label) + '</strong>' : '', job.customer_phone ? esc(showPhone(job.customer_phone)) : ''].filter(Boolean).join(' · ');

    // Main column
    var problem = facts([
      ['The customer said', job.reported_fault],
      ['Our diagnosis', job.diagnosis, 'tk-strong'],
      ['Work done', job.work_done, 'tk-strong'],
      ['Outcome', closed && m.OUTCOMES ? lbl(m.OUTCOMES, job.outcome) : '']
    ]);
    var itemRows = items.map(function (it) {
      var bits = [it.serial ? 'Serial ' + it.serial : '', it.condition_remarks || '', (it.accessories || []).length ? 'Came with ' + it.accessories.join(', ') : '',
                  it.purchase_source ? lbl(m.PURCHASE_SOURCES, it.purchase_source) : ''].filter(Boolean);
      return '<li class="tk-item"><span class="tk-item-k">' + esc(m.itemKindLabel(it.kind)) + (it.is_primary ? ' · main' : '') + '</span>' +
        '<span class="tk-item-l">' + esc(it.label || '') + '</span>' +
        (bits.length ? '<span class="tk-item-s">' + esc(bits.join(' · ')) + '</span>' : '') + '</li>';
    }).join('');
    var unitRows = units.map(function (u) {
      var rs = typeof m.rmaStepsFor === 'function' ? m.rmaStepsFor(u) : null;
      var step = rs ? 'Step ' + (rs.current + 1) + ' of ' + rs.steps.length + ': ' + rs.steps[rs.current].label + (rs.sub ? ' · ' + rs.sub : '') : m.RMA_STAGES[u.stage] ? m.RMA_STAGES[u.stage].staff : u.stage;
      return '<li class="tk-unit"><button type="button" class="tk-unit-btn" data-tk-unit="' + esc(u.id) + '">' +
        '<span class="tk-code">' + esc(u.public_code || '') + '</span>' +
        '<span class="tk-unit-l">' + esc([m.itemKindLabel(u.kind), [u.brand, u.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ')) + '</span>' +
        '<span class="tk-unit-s' + (rs && rs.failed >= 0 ? ' bad' : '') + '">' + esc(rs && rs.failed >= 0 ? rs.why + ' · ' + step : step) + '</span>' +
        (u.holds_ticket && u.stage !== 'closed' ? '<span class="tk-chip">Holds this ticket</span>' : '') +
        '</button></li>';
    }).join('');
    var q = d.cachedQuotes ? d.cachedQuotes(job.id)[0] : null;
    var pays = d.cachedPayments ? d.cachedPayments(job.id) : [];
    var paid = pays.reduce(function (a, p) { return a + (Number(p.amount) || 0); }, 0);
    var money = facts([
      ['Quote', q ? (lbl(m.QUOTE_STATUSES, q.status) || q.status) + (q.total != null ? ' · ' + inr(q.total) : '') : ''],
      ['Bill', job.bill_total != null ? inr(job.bill_total) : ''],
      ['Paid', pays.length ? inr(paid) + ' (' + pays.length + ' payment' + (pays.length === 1 ? '' : 's') + ')' : '']
    ]);
    // 1.16 (v2.13): the ticket's QC test, when the customer asked for one.
    var qc = typeof d.qcOfJob === 'function' ? d.qcOfJob(job.id) : null;
    // 1.27: what the desk needs before calling someone who wrote to us on the
    // website: where to come, when it suits them, and the photos they sent.
    var web = job.web_state ? (type === 'on_site' ? facts([
      ['Where', [job.site_address, job.site_area].filter(Boolean).join(', ')],
      ['When it suits them', job.window_note]
    ]) : '') + '<div id="tk-photos" class="tk-photos"><p class="tk-muted">Loading…</p></div>' : '';
    var main = section('The problem', problem) + section('Sent from the website', web) +
      (qc ? section('QC test', qcHtml(qc), 'tk-qc') : '') +
      section(items.length === 1 ? 'The device' : 'Devices and parts', items.length ? '<ul class="tk-items">' + itemRows + '</ul>' : '') +
      section('Warranty parts (RMA)', units.length ? '<ul class="tk-units">' + unitRows + '</ul>' : '') +
      section('Quote and payment', money) +
      section('History', '<div id="tk-history" class="tk-history"><p class="tk-muted">Loading the history…</p></div>');

    // Right rail
    var flags = [];
    if (job.priority === 'urgent' || job.priority === 'high') flags.push(['red', (job.priority === 'urgent' ? 'Urgent' : 'High priority'), job.priority_reason || '']);
    if (tv.risk === 2) flags.push(['red', 'Late at this step', 'Over the time this step should take']);
    if (job.promised_at && !closed && job.stage !== 'ready') flags.push([dayEndMs(job.promised_at) < now ? 'red' : 'amber', 'Promised for ' + fmtDate(job.promised_at), '']);
    var held = units.filter(function (u) { return u.holds_ticket && u.stage !== 'closed'; });
    if (held.length) flags.push(['blue', 'Waiting on ' + held.length + ' warranty part' + (held.length === 1 ? '' : 's'), held.map(function (u) { return u.public_code; }).join(', ')]);
    if (job.has_customer_data || job.data_consent) flags.push(['amber', 'Customer data', m.dataConsentLabel(job.data_consent)]);
    if (job.has_device_password) flags.push(['blue', 'Device password on file', 'Shown in Edit, to those allowed']);
    if (job.powers_on === false) flags.push(['amber', 'Does not power on', '']);
    if (qc && (qc.status === 'queued' || qc.status === 'testing')) flags.push(['blue', 'In QC', qc.status === 'testing' ? 'Being tested on the bench' : 'Waiting for the bench']);
    if (qc && qc.status === 'passed') flags.push(['green', 'QC passed', fmtDate(qc.finished_at)]);
    if (qc && qc.status === 'failed') flags.push(['red', 'QC did not pass', fmtDate(qc.finished_at)]);
    if (q && q.status === 'sent') flags.push(['amber', 'Quote waiting for the customer', '']);
    if (job.bill_total != null && paid < Number(job.bill_total) && job.stage === 'ready') flags.push(['amber', 'Not fully paid', inr(Number(job.bill_total) - paid) + ' due']);
    // The facts at a glance (they used to be the Status card on the right).
    var days = m.daysInStage(job, now);
    var promised = dayEndMs(job.promised_at);
    var due = closed
      ? cell('calendar', 'Closed', fmtDateTime(job.closed_at) || 'Yes', m.OUTCOMES ? lbl(m.OUTCOMES, job.outcome) : '', 'ok')
      : promised != null
        ? cell('calendar', 'Promised for', fmtDate(job.promised_at), job.stage === 'ready' ? 'Ready for the customer' : promised < now ? 'Past the promised date' : fmtDays((promised - now) / 86400000) + ' left',
            job.stage === 'ready' ? 'ok' : promised < now ? 'bad' : (promised - now) < 86400000 ? 'warn' : '')
        : cell('calendar', 'Promised for', 'No date given', 'Set one in Edit', 'muted');
    var moneyCell;
    if (job.bill_total != null) {
      var left = Number(job.bill_total) - paid;
      moneyCell = cell('rupee', 'Bill', inr(job.bill_total), left <= 0 ? 'Paid in full' : (paid ? inr(paid) + ' paid · ' : '') + inr(left) + ' due', left <= 0 ? 'ok' : job.stage === 'ready' ? 'warn' : '');
    } else if (q) {
      moneyCell = cell('rupee', 'Quote', q.total != null ? inr(q.total) : (lbl(m.QUOTE_STATUSES, q.status) || q.status), lbl(m.QUOTE_STATUSES, q.status) || q.status, q.status === 'sent' ? 'warn' : q.status === 'approved' ? 'ok' : '');
    } else {
      moneyCell = cell('rupee', 'Quote and bill', 'None yet', pays.length ? inr(paid) + ' paid in advance' : '', 'muted');
    }
    var glance = '<div class="tk-glance">' +
      cell('person', 'Technician', job.assignee || 'Nobody yet', job.assignee ? '' : (closed ? '' : 'Assign one on the ticket'), job.assignee ? '' : closed ? 'muted' : 'warn') +
      cameCell(job.received_at || job.created_at, byWho(job, job.created_by_name)) +
      stepCell(days, tv.risk, closed, m.staffLabel(job.stage)) +
      due + moneyCell +
    '</div>';
    var rail = section('Flags', flagsHtml(flags), 'tk-card tk-card-flags' + (flags.some(function (f) { return f[0] === 'red'; }) ? ' is-loud' : ''), flags.length ? '<span class="tk-sec-n">' + flags.length + '</span>' : '') +
      customerBox('service', job.id) + section('Notes', notesBox(), 'tk-card');

    return head(job.public_code || '', [m.typeLabel(type), cat].filter(Boolean).join(' · '), job.customer_name || 'Customer', sub, pri, job.customer_phone, job.customer_name) + webStrip('service', job) +
      '<div class="tk-status">' + nowBlock(tv.ball, tv.sentence, days, tv.risk, closed) +
        stepBar(s.steps, states, subs, 'Where this ticket is') + glance + '</div>' +
      '<div class="tk-grid"><div class="tk-main">' + main + '</div><aside class="tk-rail">' + rail + '</aside></div>';
  }

  // The QC test block: where it stands, the customer's goals with what the
  // bench measured, the stability run, the charge.
  var QC_STATE = { queued: 'Waiting for the bench', testing: 'Being tested', passed: 'Passed', failed: 'Did not pass', cancelled: 'Cancelled' };
  function qcHtml(q) {
    var res = q.results || {};
    var gres = Array.isArray(res.goals) ? res.goals : [];
    var goals = Array.isArray(q.goals) ? q.goals : [];
    var stab = res.stability || null;
    var tone = q.status === 'passed' ? 'ok' : q.status === 'failed' ? 'bad' : q.status === 'cancelled' ? 'muted' : 'wait';
    var who = q.status === 'testing' && q.tested_by_name ? ' · ' + q.tested_by_name
      : (q.status === 'passed' || q.status === 'failed') && q.tested_by_name ? ' · ' + q.tested_by_name + ', ' + fmtDateTime(q.finished_at) : '';
    var rows = goals.map(function (g, i) {
      var r = gres[i] || null;
      var what = g.kind === 'game'
        ? g.name + (g.settings ? ' · ' + g.settings : '') + ' — target ' + g.target_fps + ' fps'
        : g.app + ' · ' + g.task + (g.max_minutes ? ' — within ' + g.max_minutes + ' min' : '');
      var got = !r ? '' : g.kind === 'game'
        ? (r.avg_fps != null ? r.avg_fps + ' fps average' + (r.low1_fps != null ? ', 1% low ' + r.low1_fps : '') : '')
        : (r.minutes != null ? 'finished in ' + r.minutes + ' min' : (r.passed ? 'finished' : 'failed'));
      return '<li class="tk-qc-goal' + (r ? (r.passed ? ' ok' : ' bad') : '') + '">' +
        '<span class="tk-qc-mark" aria-hidden="true">' + (r ? (r.passed ? '✓' : '✕') : '•') + '</span>' +
        '<span><span class="tk-qc-k">' + (g.kind === 'game' ? 'Game' : 'Work') + '</span> ' + esc(what) +
        (got ? '<span class="tk-qc-got">' + esc(got) + '</span>' : '') + '</span></li>';
    }).join('');
    return '<div class="tk-qc-state tk-qc-' + tone + '">' + esc(QC_STATE[q.status] || q.status) + esc(who) + '</div>' +
      (q.summary ? '<p class="tk-qc-summary">' + esc(q.summary) + '</p>' : '') +
      (rows ? '<ul class="tk-qc-goals">' + rows + '</ul>' : '<p class="tk-muted">No goals: health and stability only.</p>') +
      facts([
        ['Stability test', (q.stability_minutes || 15) + ' minutes' + (stab ? ' · CPU ' + stab.cpu_max_c + ' °C, GPU ' + stab.gpu_max_c + ' °C' + (stab.whea ? ', ' + stab.whea + ' hardware errors' : ', no hardware errors') : '')],
        ['In the customer’s words', q.customer_words || ''],
        ['Charge', q.charge === 'paid' ? 'Paid · ' + inr(q.amount) : 'Free'],
        ['Sent', fmtDateTime(q.requested_at) + (q.requested_by_name ? ' by ' + q.requested_by_name : '')],
        ['Cancelled', q.status === 'cancelled' ? (q.cancel_reason || 'Yes') : '']
      ]) +
      // 1.16: the bench test (qc-bench.js) for an open QC job; the report for a finished one.
      (!window.NeoQcBench ? ''
        : (q.status === 'queued' || q.status === 'testing')
          ? '<div class="tk-qc-acts"><button type="button" class="secondary-btn" data-tk="qc-bench" data-qc="' + esc(q.id) + '">' + (q.status === 'testing' ? 'Open the bench test' : 'Start the bench test') + '</button></div>'
          : (q.status === 'passed' || q.status === 'failed') && res && Object.keys(res).length
            ? '<div class="tk-qc-acts"><button type="button" class="secondary-btn" data-tk="qc-report" data-qc="' + esc(q.id) + '">Print the QC report</button></div>' : '');
  }

  // ── an RMA part ─────────────────────────────────────────────────────────
  function unitPage(id) {
    var d = D(), m = M();
    var u = d && d.unit ? d.unit(id) : null;
    if (!u || !m) return '';
    var now = Date.now();
    var v = d.vendor ? d.vendor(u.vendor_id) : null;
    var it = d.intake ? d.intake(u.intake_id) : null;
    var job = u.service_job_id && d.job ? d.job(u.service_job_id) : null;
    var rs = m.rmaStepsFor(u);
    var subs = rs.steps.map(function (st, i) {
      var state = rs.states[i];
      if (state === 'failed') return rs.why;
      if (state === 'now') return rs.sub;
      if (state !== 'done') return '';
      switch (i) {
        case 0: return fmtDate(u.created_at);
        case 1: return fmtDate(u.checked_at);
        case 2: return u.warranty_until ? 'Valid till ' + fmtDate(u.warranty_until) : fmtDate(u.verified_at);
        case 3: return fmtDate(u.submitted_at);
        case 4: return u.vendor_rma_no ? 'No. ' + u.vendor_rma_no : fmtDate(u.vendor_accepted_at);
        case 5: return fmtDate(u.vendor_ready_at);
        case 6: return u.vendor_result ? lbl(m.RMA_VENDOR_RESULTS, u.vendor_result) : '';
        case 7: return fmtDate(u.closed_at);
      }
      return '';
    });
    var party = (u.brand && String(u.brand).trim()) || (v && (v.public_name || v.name)) || '';
    var sentence = m.rmaWaitingSentence(Object.assign({}, u, { waiting_party: party || null }), v) || m.rmaStaffLabel(u.stage);
    var risk = m.rmaRisk(u, now, v);
    var owner = u.owner_phone ? (u.owner_name || 'End customer') : (it && it.sender_name) || 'Customer';
    var phone = u.owner_phone || (it && it.sender_phone) || '';
    var partName = [m.itemKindLabel(u.kind), [u.brand, u.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    // 1.23 — the customer's name is the title (as on a Service ticket); the
    // part comes first on the line under it. Shop stock has no customer.
    var title = u.owner_name || (it && it.sender_name) || (job && job.customer_name) ||
      ((it && it.source) === 'stock' || u.source === 'stock' ? 'Shop stock' : owner);
    var sub = ['<strong class="tk-sub-part">' + esc(partName || 'Part') + '</strong>', phone ? esc(showPhone(phone)) : '', job ? 'from ticket <button type="button" class="tk-link" data-tk-job="' + esc(job.id) + '">' + esc(job.public_code || '') + '</button>' : ''].filter(Boolean).join(' · ');

    var part = facts([
      ['Serial', u.serial],
      // 1.20 (v2.18)
      ['Serial photo', u.serial_method ? (u.serial_method === 'none' ? 'No serial number on it' + (u.serial_note ? ': ' + u.serial_note : '') : ((window.NeoSerialBox && window.NeoSerialBox.HOW[u.serial_method]) || 'Confirmed') + (u.serial_by_name ? ' by ' + u.serial_by_name : '') + (u.serial_cross_at ? ', cross-checked by ' + (u.serial_cross_name || u.serial_cross_by) : '')) : u.serial_rule && u.stage !== 'closed' ? 'Needed' : ''],
      ['Given by', it && it.handed_by ? it.handed_by + (it.handed_at ? ', ' + fmtDateTime(it.handed_at) : '') + (it.handed_to ? ' (to ' + it.handed_to + ')' : '') : ''],
      ['The complaint', u.fault],
      ['Arrival notes', it && it.notes],
      ['Our check', u.check_result ? lbl(m.RMA_CHECK_RESULTS, u.check_result) + (u.checked_by ? ' · ' + u.checked_by : '') + (u.checked_at ? ', ' + fmtDate(u.checked_at) : '') : ''],
      ['What we found', u.our_finding, 'tk-strong'],
      ['Data on the drive', u.data_handling ? lbl(m.DATA_HANDLING, u.data_handling) : (u.kind === 'ssd' || u.kind === 'hdd') ? 'Not recorded yet' : '']
    ]);
    var warranty = facts([
      ['Bought', lbl(m.PURCHASE_SOURCES, u.purchase_source) + (u.invoice_no ? ' · invoice ' + u.invoice_no : '') + (u.purchase_date ? ' · ' + fmtDate(u.purchase_date) : '')],
      ['Warranty valid till', u.warranty_until ? fmtDate(u.warranty_until) : ''],
      ['Verified', u.verified_at ? (u.verify_problem ? lbl(m.RMA_VERIFY_PROBLEMS, u.verify_problem) : 'Eligible') + (u.verified_by ? ' · ' + u.verified_by : '') + ', ' + fmtDate(u.verified_at) : '']
    ]);
    var centre = facts([
      ['Service centre', v ? (v.name || v.public_name) : ''],
      ['Submitted', u.submitted_at ? fmtDate(u.submitted_at) + (u.submitted_by ? ' by ' + u.submitted_by : '') : ''],
      ['RMA / job no.', u.vendor_rma_no],
      ['Accepted', u.vendor_accepted_at ? fmtDate(u.vendor_accepted_at) + (u.vendor_progress ? ' · ' + lbl(m.RMA_VENDOR_PROGRESS, u.vendor_progress) : '') : ''],
      ['Expected back', u.expected_back_at && u.stage === 'with_vendor' ? fmtDate(u.expected_back_at) : ''],
      ['Ready at the centre', u.vendor_ready_at ? fmtDate(u.vendor_ready_at) + ' · ' + lbl(m.RMA_READY_VIA, u.vendor_ready_via) : ''],
      ['Result', u.vendor_result ? lbl(m.RMA_VENDOR_RESULTS, u.vendor_result) + (u.vendor_reason ? ' — ' + u.vendor_reason : '') : '', u.vendor_result === 'rejected' ? 'tk-bad' : ''],
      ['Replacement serial', u.replacement_serial]
    ]);
    var back = facts([
      ['How it goes back', u.return_confirmed === false ? 'Not decided yet' : lbl(m.RETURN_METHODS, u.return_method)],
      ['Return address', u.return_method === 'courier' ? u.return_address : ''],
      ['Returned by', [u.return_courier, u.return_awb].filter(Boolean).join(' · ')],
      ['Outcome', u.stage === 'closed' ? lbl(m.RMA_DISPOSITIONS, u.disposition) : '']
    ]);
    var main = section('The part', part) + section('Warranty', warranty) + section('At the service centre', centre) +
      section('Back to the customer', back) +
      section('Photos and documents', '<div id="tk-photos" class="tk-photos"><p class="tk-muted">Loading…</p></div>') +
      section('History', '<div id="tk-history" class="tk-history"><p class="tk-muted">Loading the history…</p></div>');

    var flags = [];
    if (rs.failed >= 0) flags.push(['red', rs.why, 'The claim stopped at “' + rs.steps[rs.failed].label + '”']);
    if (risk === 2) flags.push(['red', 'Late at this step', u.stage === 'with_vendor' && u.vendor_ready_at && u.vendor_ready_via === 'collect' ? 'Not collected within ' + (m.RMA_COLLECT_DAYS || 2) + ' days' : '']);
    if (u.holds_ticket && u.stage !== 'closed') flags.push(['blue', 'The service ticket waits for this part', job ? job.public_code : '']);
    if (window.NeoSerialBox && window.NeoSerialBox.missing(u)) flags.push(['amber', 'Serial photo needed', 'Before it goes to the service centre']);
    var feeOpen = u.fee_status && ['n_a', 'paid', 'waived'].indexOf(u.fee_status) === -1;
    if (feeOpen) flags.push(['amber', 'Handling fee ' + (lbl(m.FEE_STATUSES, u.fee_status) || u.fee_status).toLowerCase(), u.handling_fee != null ? inr(u.handling_fee) : '']);
    if ((u.kind === 'ssd' || u.kind === 'hdd') && !u.data_handling) flags.push(['amber', 'Drive data not recorded', 'Needed before it goes to the centre']);
    if (u.return_confirmed === false && u.stage !== 'closed') flags.push(['blue', 'Return method not decided', 'Asked when the part is back']);
    if (u.purchase_source === 'elsewhere') flags.push(['blue', 'Bought elsewhere', 'Invoice and handling fee needed']);
    var rail = section('Flags', flagsHtml(flags), 'tk-card tk-card-flags' + (flags.some(function (f) { return f[0] === 'red'; }) ? ' is-loud' : ''), flags.length ? '<span class="tk-sec-n">' + flags.length + '</span>' : '') +
      customerBox('rma', u.id) + section('Notes', notesBox(), 'tk-card');

    // At the centre the stage stays "with vendor" across steps 4-6: count the
    // days from when the current step began, not from the stage.
    var since = u.stage === 'with_vendor' ? (ms(u.vendor_ready_at) || ms(u.vendor_accepted_at) || ms(u.submitted_at) || ms(u.stage_since)) : null;
    var days = since != null ? Math.max(0, (now - since) / 86400000) : m.daysInStage(u, now);
    var closedU = u.stage === 'closed';
    var exp = dayEndMs(u.expected_back_at);
    var centreCell = v || u.submitted_at
      ? cell('building', 'Service centre', v ? (v.name || v.public_name) : 'Not chosen',
          [u.vendor_rma_no ? 'No. ' + u.vendor_rma_no : '', exp != null && u.stage === 'with_vendor' && !u.vendor_ready_at ? 'back by ' + fmtShort(u.expected_back_at) : ''].filter(Boolean).join(' · '),
          exp != null && u.stage === 'with_vendor' && !u.vendor_ready_at && exp < now ? 'bad' : '')
      : cell('building', 'Service centre', 'Not sent yet', '', 'muted');
    var wu = dayEndMs(u.warranty_until);
    var warrantyCell = u.verify_problem
      ? cell('shield', 'Warranty', lbl(m.RMA_VERIFY_PROBLEMS, u.verify_problem) || 'Problem', u.verified_by ? 'Checked by ' + u.verified_by : '', 'bad')
      : wu != null
        ? cell('shield', 'Warranty', 'Valid till ' + fmtDate(u.warranty_until), u.verified_at ? 'Verified ' + fmtShort(u.verified_at) : 'Not verified yet', wu < now ? 'bad' : u.verified_at ? 'ok' : '')
        : cell('shield', 'Warranty', 'Not checked yet', '', 'muted');
    var glance = '<div class="tk-glance">' +
      cell('person', 'Handled by', u.handler_name || 'Nobody yet', '', u.handler_name ? '' : closedU ? 'muted' : 'warn') +
      cameCell(it && it.received_at || u.created_at, byWho(u, it && it.created_by_name)) +
      stepCell(days, risk, closedU, rs.steps[rs.current] ? rs.steps[rs.current].full : '') +
      centreCell + warrantyCell +
    '</div>';
    return head(u.public_code || '', 'Warranty claim', title, sub, '', u.owner_phone || (it && it.sender_phone) || '', u.owner_name || (it && it.sender_name) || '') + webStrip('rma', u) +
      '<div class="tk-status">' + nowBlock(m.rmaBallOf(u), sentence, days, risk, closedU) +
        stepBar(rs.steps, rs.states, subs, 'Where this RMA is') + glance + '</div>' +
      '<div class="tk-grid"><div class="tk-main">' + main + '</div><aside class="tk-rail">' + rail + '</aside></div>';
  }

  // ── history, notes and photos (read when the page opens) ────────────────
  async function loadAsync(mySeq) {
    var d = D();
    if (!d || !cur) return;
    var at = cur;
    var evs = [];
    try { evs = at.kind === 'job' ? await d.events(at.id) : await d.rmaEvents(at.id); } catch (e) { evs = null; }
    if (mySeq !== seq || cur !== at) return;
    var hist = root.querySelector('#tk-history');
    var notes = root.querySelector('#tk-notes');
    if (evs === null) {
      if (hist) hist.innerHTML = '<p class="tk-muted">Could not load the history.</p>';
      if (notes) notes.innerHTML = '<p class="tk-muted">Could not load the notes.</p>';
    } else {
      evs = evs.slice().sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
      var noteRows = evs.filter(function (e) { return e.kind === 'note'; });
      var wantPhotos = noteRows.some(function (e) { return e.meta && Array.isArray(e.meta.media_ids) && e.meta.media_ids.length; });
      var byId = {};
      if (wantPhotos) {
        var mrows = [];
        try { mrows = await d.media(at.kind === 'job' ? { jobId: at.id, includeUnits: false } : { caseId: at.id }); } catch (e) { mrows = []; }
        if (mySeq !== seq || cur !== at) return;
        (mrows || []).forEach(function (r) { if (r && r.id != null) byId[String(r.id)] = r; });
      }
      noteShots = {};
      if (notes) {
        notes.innerHTML = noteRows.length ? noteRows.map(function (e) {
          var ids = (e.meta && Array.isArray(e.meta.media_ids)) ? e.meta.media_ids : [];
          var shots = ids.map(function (id) { return byId[String(id)]; }).filter(Boolean);
          noteShots[String(e.id)] = shots;
          return '<article class="tk-note' + (e.customer_visible ? ' is-public' : '') + '">' +
            '<div class="tk-note-meta"><strong>' + esc(e.actor_name || 'Staff') + '</strong> · ' + esc(fmtDateTime(e.at)) +
              (e.customer_visible ? ' <span class="tk-chip tk-chip-public">Customer sees this</span>' : ' <span class="tk-chip">Internal</span>') + '</div>' +
            '<div class="tk-note-body">' + esc(e.body || '') + '</div>' +
            (shots.length ? '<div class="tk-note-photos">' + shots.map(function (r, i) {
              return r.url && !r.is_heic
                ? '<button type="button" class="tk-note-shot" data-tk-shot="' + esc(String(e.id)) + ':' + i + '" aria-label="Open photo ' + (i + 1) + '"><img src="' + esc(r.url) + '" alt="" loading="lazy"></button>'
                : '<span class="tk-note-shot tk-note-shot-x">Photo</span>';
            }).join('') + '</div>' : (ids.length ? '<p class="tk-muted">' + ids.length + ' photo' + (ids.length === 1 ? '' : 's') + ' (not loaded)</p>' : '')) +
          '</article>';
        }).join('') : '<p class="tk-muted">No notes yet.</p>';
      }
      if (hist) {
        // 1.23: the same line by the same person, one after another, is one
        // row with a count; the latest few first, the rest on request.
        var rows = [];
        evs.filter(function (e) { return e.kind !== 'note'; }).slice(0, 120).forEach(function (e) {
          var body = e.body || (e.to_stage ? (at.kind === 'job' ? M().staffLabel(e.to_stage) : M().rmaStaffLabel(e.to_stage)) : e.kind);
          var last = rows[rows.length - 1];
          if (last && last.body === body && last.who === (e.actor_name || '') && last.pub === !!e.customer_visible) { last.n++; last.oldest = e.at; return; }
          rows.push({ body: body, who: e.actor_name || '', pub: !!e.customer_visible, at: e.at, oldest: null, n: 1 });
        });
        lastHist = { at: at, rows: rows };
        drawHist(hist, rows);
      }
    }
    var ph = root.querySelector('#tk-photos');
    if (ph) {
      var rowsM = [];
      try { rowsM = await d.media(at.kind === 'job' ? { jobId: at.id, includeUnits: false } : { caseId: at.id }); } catch (e) { rowsM = null; }
      if (mySeq !== seq || cur !== at) return;
      noteShots.photos = [];
      if (rowsM === null) { ph.innerHTML = '<p class="tk-muted">Could not load the photos.</p>'; return; }
      var M2 = M();
      ph.innerHTML = rowsM.length ? rowsM.map(function (r) {
        var role = at.kind === 'job' && r.role === 'other' ? 'Photo' : lbl(M2.MEDIA_ROLES, r.display_role || r.role) || 'Photo';
        var pic = r.url && !r.is_pdf && !r.is_heic;
        if (pic) noteShots.photos.push(r);
        return '<figure class="tk-photo">' + (pic ? '<button type="button" class="tk-photo-open" data-tk-shot="photos:' + (noteShots.photos.length - 1) + '" aria-label="Open: ' + esc(role) + '"><img src="' + esc(r.url) + '" alt="' + esc(role) + '" loading="lazy"></button>' :
          '<div class="tk-photo-doc">' + (r.is_pdf ? 'PDF' : 'File') + '</div>') +
          '<figcaption>' + esc(role) + '</figcaption></figure>';
      }).join('') : '<p class="tk-muted">' + (at.kind === 'job' ? 'No photos came with it.' : 'No photos or documents yet. Add them in Edit → Photos.') + '</p>';
    }
  }

  var lastHist = null;
  function drawHist(hist, rows) {
    var shown = histAll ? rows : rows.slice(0, HIST_SHOWN);
    hist.innerHTML = rows.length ? '<ol class="tk-tl">' + shown.map(function (r) {
      return '<li class="tk-tl-i' + (r.pub ? ' is-public' : '') + '"><span class="tk-tl-when">' + esc(fmtDateTime(r.at)) + '</span>' +
        '<span class="tk-tl-body">' + esc(r.body) + (r.n > 1 ? ' <span class="tk-tl-n">× ' + r.n + (r.oldest ? ', since ' + esc(fmtDateTime(r.oldest)) : '') + '</span>' : '') + '</span>' +
        '<span class="tk-tl-who">' + esc(r.who) + (r.pub ? (r.who ? ' · ' : '') + 'customer sees this' : '') + '</span></li>';
    }).join('') + '</ol>' +
      (rows.length > HIST_SHOWN ? '<button type="button" class="tk-more" data-tk="hist-more" aria-expanded="' + (histAll ? 'true' : 'false') + '">' +
        (histAll ? 'Show the latest ' + HIST_SHOWN : 'Show all ' + rows.length) + '</button>' : '')
      : '<p class="tk-muted">Nothing recorded yet.</p>';
  }

  function errText(e) {
    var msg = String((e && e.message) || e).replace(/^NEO_[A-Z]+:\s*/, '');
    return /DEMO_READONLY/.test(msg) ? 'Demo data is read-only.' : msg;
  }
  // Photos first (each upload returns its row), then the note with their ids.
  // A failed note keeps the uploaded ids, so pressing again does not upload
  // the same photos twice.
  async function addNote() {
    var d = D();
    var at = cur;
    var ta = root.querySelector('#tk-note');
    var body = String((ta || {}).value || '').trim();
    var vis = !!(root.querySelector('#tk-note-visible') || {}).checked;
    var st = root.querySelector('#tk-note-status');
    var say = function (m, k) { if (st && cur === at) { st.textContent = m; st.className = 'sv-status' + (k ? ' ' + k : ''); } };
    if (!body) { say('Write the note first.', 'err'); return; }
    var btn = root.querySelector('[data-tk="add-note"]');
    if (btn) btn.disabled = true;
    try {
      var ids = (pendingIds && noteTrayFor === at.kind + ':' + at.id) ? pendingIds.slice() : [];
      if (trayCount() > 0) {
        say('Uploading the photos…', '');
        var r = await window.NeoQcPhotoTray.uploadAll(noteTray, at.kind === 'job' ? { jobId: at.id } : { caseId: at.id }, function () {});
        (r && r.rows || []).forEach(function (row) { if (row && row.id != null) ids.push(row.id); });
        pendingIds = ids.slice();
        if (r && r.failed && r.failed.length) {
          say(r.failed.length + ' photo' + (r.failed.length === 1 ? '' : 's') + ' did not upload (' + r.failed[0].error + '). Press Add note to try again.', 'err');
          return;
        }
      }
      if (at.kind === 'job') await d.addNote(at.id, body, vis, ids);
      else await d.rmaNote(at.id, body, vis, ids);
      pendingIds = null;
      if (cur !== at) return;
      if (ta) ta.value = '';
      say('Note added.' + (ids.length ? ' With ' + ids.length + ' photo' + (ids.length === 1 ? '' : 's') + '.' : ''), 'ok');
      loadAsync(++seq);
    } catch (e) {
      say('Could not add the note: ' + errText(e), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  var noteShots = {};
  function onClick(e) {
    var t = e.target;
    var sh = t.closest('[data-tk-shot]');
    if (sh) {
      var key = String(sh.getAttribute('data-tk-shot')).split(':');
      var list = noteShots[key[0]] || [];
      var U = window.NeoQcUI;
      if (U && typeof U.lightbox === 'function') {
        U.lightbox(list.map(function (r) { return { url: r.url, title: key[0] !== 'photos' ? 'With a note' : (r.role !== 'other' && lbl(M().MEDIA_ROLES, r.display_role || r.role)) || 'Photo', sub: r.uploaded_name || '' }; }), Number(key[1]) || 0);
      }
      return;
    }
    var u = t.closest('[data-tk-unit]');
    if (u) { openUnit(u.getAttribute('data-tk-unit')); return; }
    var j = t.closest('[data-tk-job]');
    if (j) { openJob(j.getAttribute('data-tk-job')); return; }
    var a = t.closest('[data-tk]');
    if (!a) return;
    var act = a.getAttribute('data-tk');
    if (act === 'close') { close(); return; }
    if (act === 'history') {
      var ph = a.getAttribute('data-phone'), nm = a.getAttribute('data-name');
      close();
      if (window.NeoCustomerHistory) window.NeoCustomerHistory.open(ph, nm);
      return;
    }
    if (act === 'qc-report' || act === 'qc-bench') {
      var qid = a.getAttribute('data-qc');
      if (window.NeoQcBench && qid) {
        if (act === 'qc-report') window.NeoQcBench.printReport(qid, 'print');
        else { close(); window.NeoQcBench.open(qid); }
      }
      return;
    }
    if (act === 'add-note') { addNote(); return; }
    if (act === 'photos') {
      // Photos already in the drop keep it open.
      trayOpen = trayCount() > 0 ? true : !trayOpen;
      var box = root.querySelector('.tk-note-photobox');
      if (box) box.classList.toggle('open', trayOpen);
      a.setAttribute('aria-expanded', trayOpen ? 'true' : 'false');
      return;
    }
    if (act === 'hist-more') {
      histAll = !histAll;
      // Redrawn from the rows already read: the server is not asked again.
      var hb = root.querySelector('#tk-history');
      if (hb && lastHist && cur === lastHist.at) drawHist(hb, lastHist.rows);
      var again = root.querySelector('[data-tk="hist-more"]');
      if (again) { try { again.focus({ preventScroll: true }); } catch (x) { /* focus is a nicety */ } }
      return;
    }
    if (act === 'edit') {
      var at = cur;
      close();
      if (at && at.kind === 'job' && window.NeoQcServiceUI) window.NeoQcServiceUI.openJob(at.id);
      if (at && at.kind === 'unit' && window.NeoQcRmaUI) window.NeoQcRmaUI.openUnit(at.id);
      return;
    }
    if (act === 'copy-link') {
      var d = D();
      var row = cur && (cur.kind === 'job' ? d.job(cur.id) : d.unit(cur.id));
      var code = row && row.public_code;
      var c = C();
      var link = code ? ((c && typeof c.trackLink === 'function') ? c.trackLink(code) : code) : '';
      if (!link) return;
      try { navigator.clipboard.writeText(link).then(function () { toast('Tracking link copied.', 'success'); }, function () { toast(link, 'info'); }); }
      catch (err) { toast(link, 'info'); }
    }
  }

  window.NeoTicketSummary = { openJob: openJob, openUnit: openUnit, close: close, isOpen: isOpen };
})();
