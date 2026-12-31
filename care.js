/*
  Neo Service — the Customer desk (owner, 28 Nov 2026: an edition for the
  customer success head, the contact point between the customer and the shop).

  One screen: a call list on the left (who to contact, loudest first, and why),
  and on the right everything the shop holds for the chosen customer — builds,
  service tickets and RMA parts — step by step, with what to say.

  The rules live in care-model.js (pure, tested). This file draws them, opens
  the dialogs, and writes through NeoQcData only:
    - logContact (server v2.15)       what the customer was told
    - addNote / rmaNote               a question for the workshop
    - updateJob promised_at           the date given to the customer
    - ticket_queries (builds)         a question for the build's technician
  Builds are view-only here. window.NeoCare = { ensureLoaded, select }.
*/
(function () {
  'use strict';

  var K = window.NeoCareModel;
  function D() { return window.NeoQcData || null; }
  function M() { return window.NeoQcService || null; }
  function C() { return window.NeoQcCatalog || null; }
  function U() { return window.NeoQcUI || null; }
  function Mods() { return window.NeoQcModules || null; }
  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trim(v) { return v == null ? '' : String(v).trim(); }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function errText(e) {
    var u = U();
    if (u && typeof u.errText === 'function') return u.errText(e);
    return String((e && e.message) || e).replace(/^NEO_[A-Z]+:\s*/, '');
  }
  function me() { var d = D(); return (d && d.me && d.me()) || null; }
  function fmtPhone(p) { var u = U(); return u && u.fmtPhone ? u.fmtPhone(p) : p; }
  function inr(n) { var v = Number(n); return isFinite(v) ? '₹' + v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : ''; }
  function builds() {
    try { return (typeof appState !== 'undefined' && appState && Array.isArray(appState.tickets)) ? appState.tickets : []; } catch (e) { return []; }
  }

  // ── state ─────────────────────────────────────────────────────────────────
  var view = 'due', query = '';
  var selKey = null;                 // the chosen customer
  var selWork = {};                  // customer key -> the chosen piece of work
  var tabs = {};                     // case key -> 'since' | 'all' | 'steps'
  var data = { cases: [], customers: [], counts: {} };
  var loadedOnce = false;
  var stories = {};                  // case key -> { sig, events, quotes, payments, questions, state }
  var suppressWa = false;            // our own WhatsApp dialog asks "sent?" itself

  var VIEWS = [['due', 'To contact'], ['ready', 'Ready'], ['late', 'Late'], ['answer', 'Waiting'], ['nodate', 'No date'], ['open', 'All']];
  var EMPTY = {
    due: ['Everyone has been told', 'Nobody needs a call right now.'], ready: ['Nothing to collect', 'Nothing is ready and waiting.'],
    late: ['Nothing is late', 'Every date we gave still stands.'], answer: ['No answers pending', 'We are not waiting for any customer.'],
    nodate: ['Every ticket has a date', ''], open: ['No open work', '']
  };
  var ICON = {
    build: '<rect x="5" y="3.5" width="14" height="17" rx="2.5"/><circle cx="12" cy="14" r="3"/><path d="M9 7.5h6"/>',
    service: '<path d="M14.6 6.4a4 4 0 0 0-5.3 5.2l-5.6 5.6a1.9 1.9 0 0 0 2.7 2.7l5.6-5.6a4 4 0 0 0 5.2-5.3l-2.5 2.5-2.4-.4-.4-2.4z"/>',
    rma: '<path d="M12 3.2 5 5.8v5.4c0 4.3 2.9 7.9 7 9.6 4.1-1.7 7-5.3 7-9.6V5.8z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
    copy: '<rect x="9" y="9" width="10.5" height="10.5" rx="2.5"/><path d="M15 9V7a2.5 2.5 0 0 0-2.5-2.5H7A2.5 2.5 0 0 0 4.5 7v5.5A2.5 2.5 0 0 0 7 15h2"/>',
    wa: '<path d="M20.5 11.6a8.4 8.4 0 0 1-12.4 7.4L3.5 20.5l1.5-4.4a8.4 8.4 0 1 1 15.5-4.5z"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>'
  };
  function svg(k, cls) { return '<svg class="' + (cls || 'cd-ic') + '" viewBox="0 0 24 24" aria-hidden="true">' + ICON[k] + '</svg>'; }

  function logState() { var d = D(); return d && d.contactLogState ? d.contactLogState() : 'off'; }
  function canLog() { return logState() === 'on'; }

  function rebuild() {
    var d = D(), m = M();
    if (!K || !d || !m) return;
    var jobs = d.jobs ? d.jobs() || [] : [];
    var items = [];
    if (d.itemsOf) jobs.forEach(function (j) { items = items.concat(d.itemsOf(j.id) || []); });
    var units = d.units ? d.units() || [] : [];
    var intakes = [];
    if (d.intake) units.forEach(function (u) { var i = u.intake_id ? d.intake(u.intake_id) : null; if (i) intakes.push(i); });
    var bv = window.NeoBuildSummary && window.NeoBuildSummary.view;
    data = K.build({
      M: m, C: C(), now: Date.now(), jobs: jobs, items: items, units: units, intakes: intakes,
      vendors: d.vendors ? d.vendors() : [], builds: builds(), contacts: d.contacts ? d.contacts() : [], questions: d.allQuestions ? d.allQuestions() : [],
      buildView: bv ? function (t) { try { return bv(t); } catch (e) { return null; } } : null,
      rule: logState() === 'off' ? Object.assign({}, K.RULE, { noLog: true }) : K.RULE
    });
    var mods = Mods();
    if (window.NeoQcShell && window.NeoQcShell.setRailAlert && mods && mods.edition && mods.edition() === 'care') {
      window.NeoQcShell.setRailAlert('care', data.counts.due > 0);
    }
  }
  function caseByKey(k) {
    for (var i = 0; i < data.cases.length; i++) if (K.refKey(data.cases[i].kind, data.cases[i].id) === k) return data.cases[i];
    return null;
  }
  function keyOf(c) { return K.refKey(c.kind, c.id); }
  function customerOf(c) {
    for (var i = 0; i < data.customers.length; i++) if (data.customers[i].cases.indexOf(c) !== -1) return data.customers[i];
    return null;
  }
  function current() {
    for (var i = 0; i < data.customers.length; i++) if (data.customers[i].key === selKey) return data.customers[i];
    return null;
  }
  // The piece of work on screen: the one picked, else the loudest.
  function workOf(g) {
    var k = selWork[g.key];
    for (var i = 0; i < g.cases.length; i++) if (keyOf(g.cases[i]) === k) return g.cases[i];
    return leadCase(g);
  }

  // ── drawing ───────────────────────────────────────────────────────────────
  function setHtml(host, html) {
    if (!host || host.__html === html) return false;
    host.__html = html;
    host.innerHTML = html;
    return true;
  }
  function frame() {
    var root = el('cd-root');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    root.innerHTML = '<div id="cd-banner"></div>' +
      '<div class="cd-grid">' +
        '<aside class="cd-pane" aria-label="Customers"><div id="cd-views" class="cd-views" role="group" aria-label="Show"></div>' +
          '<div id="cd-list" class="cd-list" role="listbox" aria-label="Customers"></div></aside>' +
        '<section id="cd-page" class="cd-page" aria-label="Customer"></section>' +
      '</div>';
  }
  function render() {
    if (!el('care-screen')) return;
    frame();
    renderTop();
    renderList();
    renderPage();
  }
  function renderTop() {
    var p = me();
    var h = new Date().getHours();
    var hello = el('cd-hello'), st = el('cd-stat');
    var name = p && p.full_name ? trim(p.full_name).split(/\s+/)[0] : '';
    if (hello) hello.textContent = (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + (name ? ', ' + name : '');
    var due = K.filter(data.customers, 'due', '', '');
    if (st) {
      st.textContent = !loadedOnce ? 'Loading the shop’s work…'
        : due.length ? (due.length === 1 ? '1 customer to contact: ' : due.length + ' customers to contact. Start with ') + sorted(due)[0].name + '.'
        : 'Everyone has been told. ' + data.counts.open + (data.counts.open === 1 ? ' job is open.' : ' jobs are open.');
    }
    var d = D(), u = U(), banner = '';
    if (d && d.isDemo && d.isDemo() && u && u.demoBanner) banner += u.demoBanner();
    if (loadedOnce && logState() === 'off') {
      banner += '<div class="cd-note"><strong>Calls cannot be saved yet.</strong> The contact log is not on the server, so this list shows what is ready, late or waiting, but not who was told.</div>';
    }
    setHtml(el('cd-banner'), banner);
    setHtml(el('cd-views'), VIEWS.map(function (v) {
      var n = K.filter(data.customers, v[0], '', '').length;
      var on = view === v[0] && !query;
      return '<button type="button" class="cd-view v-' + v[0] + (on ? ' on' : '') + (n ? '' : ' zero') + '" data-cd-view="' + v[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(v[1]) + '<b>' + (loadedOnce ? n : '') + '</b></button>';
    }).join(''));
  }

  function bucketIndex(c) { for (var i = 0; i < K.BUCKETS.length; i++) if (K.BUCKETS[i][0] === K.bucketOf(c)) return i; return K.BUCKETS.length; }
  // The call list in the order it is worked: heading by heading, loudest first.
  function sorted(list) {
    if (view !== 'due' || query) return list;
    return list.slice().sort(function (a, b) { return bucketIndex(leadCase(a)) - bucketIndex(leadCase(b)) || b.score - a.score || a.name.localeCompare(b.name); });
  }
  function visible() { return sorted(K.filter(data.customers, view, '', query)); }
  // The piece of work a row is there for.
  function leadCase(g) {
    if (query) {
      // A code or a serial opens the very job it belongs to.
      var w = query.toLowerCase().split(/\s+/).filter(Boolean);
      return g.cases.filter(function (c) { return w.every(function (x) { return c.code.toLowerCase() === x; }); })[0] ||
        g.cases.filter(function (c) { return w.every(function (x) { return c.hay.indexOf(x) !== -1; }); })[0] || g.cases[0];
    }
    var test = { due: function (c) { return c.due; }, ready: function (c) { return c.open && c.ready; }, late: function (c) { return c.open && c.late; },
                 answer: function (c) { return c.open && c.answer; }, nodate: function (c) { return c.noPromise; } }[view] || function (c) { return c.open; };
    return g.cases.filter(test)[0] || g.cases[0];
  }
  function rowLine(c, now) {
    if (!query) {
      if (view === 'late' && c.late) return ['red', (c.promiseKind === 'promised' ? 'Promised ' : c.promiseKind === 'collect' ? 'To collect by ' : 'Expected back ') + K.fmtDate(c.promised, now)];
      if (view === 'answer' && c.answer) return ['amber', 'Waiting for ' + c.answer];
      if (view === 'ready' && c.ready) return ['green', 'Ready for ' + K.fmtAgo(now - (c.since || now)) + (c.toldThis ? ', told' : ', not told')];
      if (view === 'nodate') return ['muted', c.stageLabel + (c.who ? ', with ' + c.who : '')];
    }
    if (c.due) return [c.noAnswerAt ? 'muted' : c.reasons[0].tone, c.noAnswerAt ? 'No answer ' + K.fmtAgo(now - c.noAnswerAt) + ' ago' : c.reasons[0].text];
    if (!c.open) return ['muted', c.closedWord || 'Closed'];
    return ['muted', c.stageLabel];
  }
  function initials(n) {
    var u = U();                                  // 1.23: the app's one rule
    if (u && u.initials) return u.initials(n);
    var p = trim(n).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    return ((p[0] || '?').charAt(0) + (p.length > 1 ? p[p.length - 1].charAt(0) : '')).toUpperCase();
  }
  function rowHtml(g, now) {
    var c = leadCase(g);
    var line = rowLine(c, now);
    var more = g.openCases.length - (c.open ? 1 : 0);
    var on = g.key === selKey;
    return '<button type="button" role="option" aria-selected="' + (on ? 'true' : 'false') + '" class="cd-row' + (on ? ' sel' : '') + '" data-cd-cust="' + esc(g.key) + '">' +
      '<span class="cd-av tone-' + line[0] + '" aria-hidden="true">' + esc(initials(g.name)) + '</span>' +
      '<span class="cd-row-m"><span class="cd-row-n">' + esc(g.name) + '</span>' +
        '<span class="cd-row-w">' + svg(c.kind) + '<span>' + esc(K.kindWord(c)) + ', ' + esc(K.shortWhat(c)) + '</span>' + (more > 0 ? '<b>+' + more + '</b>' : '') + '</span>' +
        '<span class="cd-row-r tone-' + line[0] + '">' + esc(line[1]) + '</span></span></button>';
  }
  function renderList() {
    var now = Date.now();
    var list = visible();
    // Keep the chosen customer while they are known; else the first in the list.
    if (!selKey || !data.customers.some(function (g) { return g.key === selKey; })) selKey = list.length ? list[0].key : null;
    var html = '', last = null;
    list.forEach(function (g) {
      if (view === 'due' && !query) {
        var b = K.bucketOf(leadCase(g));
        if (b !== last) {
          last = b;
          var n = list.filter(function (x) { return K.bucketOf(leadCase(x)) === b; }).length;
          html += '<h3 class="cd-group g-' + b + '" role="presentation">' + esc((K.BUCKETS.filter(function (x) { return x[0] === b; })[0] || ['', ''])[1]) + '<span>' + n + '</span></h3>';
        }
      }
      html += rowHtml(g, now);
    });
    if (!html) {
      var ph = query.replace(/\D/g, '');
      html = !loadedOnce ? '<div class="cd-empty"><p>Loading…</p></div>'
        : query
          ? '<div class="cd-empty"><h3>No match</h3><p>Nothing open matches “' + esc(query) + '”.</p>' +
            (ph.length >= 10 && window.NeoCustomerHistory ? '<button type="button" class="secondary-btn" data-cd="past" data-phone="' + esc(query) + '">Look in past tickets</button>'
              : '<p>Type the full phone number to look in past tickets.</p>') + '</div>'
          : '<div class="cd-empty">' + svg('check', 'cd-done') + '<h3>' + esc(EMPTY[view][0]) + '</h3>' + (EMPTY[view][1] ? '<p>' + esc(EMPTY[view][1]) + '</p>' : '') + '</div>';
    }
    setHtml(el('cd-list'), html);
  }

  // ── the customer's page ───────────────────────────────────────────────────
  function stepBar(c, times, now) {
    return '<ol class="cd-journey" aria-label="Where this is" style="--n:' + c.steps.length + '">' + c.steps.map(function (s, i) {
      var dot = s.state === 'done' ? svg('check', 'cd-tick') : s.state === 'failed' ? '✕' : s.state === 'skipped' ? '–' : String(i + 1);
      var t = times && times[i];
      var day = t && t.at != null ? K.fmtDate(t.at, now).replace(/^\w+ /, '') : '';
      var sub = s.state === 'failed' ? s.sub || '' : s.state === 'now' ? s.sub || (day ? 'since ' + day : '') : s.state === 'done' ? day : '';
      return '<li class="is-' + s.state + '"' + (s.state === 'now' ? ' aria-current="step"' : '') + ' title="' + esc(s.full || s.label) + '">' +
        '<span class="cd-dot" aria-hidden="true">' + dot + '</span><span class="cd-jl">' + esc(s.label) + '</span>' + (sub ? '<span class="cd-js">' + esc(sub) + '</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }
  function cell(k, v, sub, tone) {
    return '<div class="cd-cell' + (tone ? ' ' + tone : '') + '"><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>' + (sub ? '<dd class="cd-sub">' + esc(sub) + '</dd>' : '') + '</div>';   // 1.23: a dd, not a span (a dl holds dt/dd only)
  }
  function fact(k, v, html) {
    return v || html ? '<div class="cd-fact"><dt>' + esc(k) + '</dt><dd>' + (html || esc(v)) + '</dd></div>' : '';
  }
  function dayName(t, now) {
    var d0 = function (x) { var d = new Date(x); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    var n = Math.round((d0(now) - d0(t)) / 86400000);
    return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : K.fmtDate(t, now);
  }
  function feedHtml(list, now) {
    var out = '', day = null;
    list.slice(0, 80).forEach(function (x) {
      var dn = dayName(x.at, now);
      if (dn !== day) { out += (day ? '</ol>' : '') + '<h4 class="cd-day-h">' + esc(dn) + '</h4><ol class="cd-feed">'; day = dn; }
      var main = [x.title, x.type === 'step' ? x.text : ''].filter(Boolean);
      out += '<li class="cd-ev t-' + x.type + '"><span class="cd-ev-t">' + esc(K.fmtTime(x.at)) + '</span><div class="cd-ev-c">' +
        '<div class="cd-ev-h">' + (main[0] ? '<strong>' + esc(main[0]) + '</strong>' : '') + (main[1] ? ' ' + esc(main[1]) : '') + '</div>' +
        (x.type !== 'step' && x.text ? '<div class="cd-ev-b">' + esc(x.text) + '</div>' : '') +
        (x.who || x.next ? '<div class="cd-ev-m">' + esc([x.who, x.next ? 'next update ' + K.fmtDate(x.next, now) : ''].filter(Boolean).join(', ')) + '</div>' : '') + '</div></li>';
    });
    return out + (day ? '</ol>' : '');
  }
  function stepTable(c, times, now) {
    return '<table class="cd-table"><thead><tr><th>Step</th><th>Reached</th><th>By</th><th>Took</th></tr></thead><tbody>' + c.steps.map(function (s, i) {
      var t = times[i] || {};
      var done = s.state === 'done' || s.state === 'now' || s.state === 'failed';
      return '<tr class="is-' + s.state + '"><td>' + esc(s.full || s.label) + '</td>' +
        '<td>' + (t.at != null ? esc(K.fmtWhen(t.at, now)) : done ? 'Not recorded' : '') + '</td><td>' + esc(t.by || '') + '</td>' +
        '<td>' + (t.took != null ? esc(K.fmtAgo(t.took)) + (s.state === 'now' ? ' so far' : '') : '') + '</td></tr>';
    }).join('') + '</tbody></table>';
  }

  function workHtml(c, now) {
    var k = keyOf(c);
    var st = stories[k] || null;
    var evs = st && st.events ? st.events : [];
    var times = K.stepTimes(c, evs, now);
    var feed = K.feed(c, evs, M(), now);
    var since = K.sinceTold(feed, c);
    var when = K.whenLine(c, now);
    var logOff = !canLog();

    // 1. what to say
    var why = c.reasons.length
      ? '<p class="cd-why tone-' + c.reasons[0].tone + '">' + esc(c.reasons[0].text) + (c.reasons.length > 1 ? '<span>' + esc(c.reasons.slice(1).map(function (r) { return r.text; }).join('. ')) + '</span>' : '') + '</p>'
      : c.open && c.late ? '<p class="cd-why tone-amber">Late, and they know</p>'
      : c.open ? '<p class="cd-why tone-green">Up to date' + (c.nextUpdate != null && c.nextUpdate > now ? '. Next update agreed for ' + esc(K.fmtDate(c.nextUpdate, now)) : '') + '</p>' : '';
    var needDate = c.noPromise && c.kind === 'service' && canDate();
    // 1.23 — a finished build whose QC report did not pass: check before
    // telling the customer it passed every check.
    var qcHold = '';
    if (c.kind === 'build' && c.finished && window.NeoBuildSummary && typeof window.NeoBuildSummary.qcResult === 'function') {
      var qr = null;
      try { qr = window.NeoBuildSummary.qcResult(c.id); } catch (e) { qr = null; }
      if (qr && (qr.tone === 'bad' || qr.tone === 'warn')) {
        qcHold = '<p class="cd-why tone-red">Check with QC first: the QC report says ' + (qr.tone === 'bad' ? 'QC failed' : 'a re-test is needed') +
          (qr.sub ? '<span>' + esc(qr.sub) + '. Open the build to see what.</span>' : '') + '</p>';
      }
    }
    var say = '<div class="cd-say' + (c.open ? '' : ' closed') + '">' + qcHold + why +
      '<div class="cd-say-row"><p class="cd-say-t">' + esc(c.say) + '</p>' +
        '<button type="button" class="cd-iconbtn" data-cd="copy" data-k="' + esc(k) + '" title="Copy this sentence" aria-label="Copy this sentence">' + svg('copy') + '</button></div>' +
      (when ? '<p class="cd-say-w' + (c.late ? ' late' : '') + '">' + esc(when) + '</p>' : '') +
      (c.open && c.openedAt != null ? '<p class="cd-say-w">WhatsApp was opened ' + esc(K.fmtAgo(now - c.openedAt)) + ' ago. Nobody has said it was sent.' +
        (logOff ? '' : ' <button type="button" class="cd-link" data-cd="log" data-ch="whatsapp" data-k="' + esc(k) + '">It was sent, log it</button>') + '</p>' : '') +
      (c.open ? '<div class="cd-acts">' +
        '<button type="button" class="primary-pink-btn" data-cd="wa" data-k="' + esc(k) + '"' + (c.phoneNorm ? '' : ' disabled title="There is no valid mobile number on this ticket"') + '>' + svg('wa') + 'Send on WhatsApp</button>' +
        '<button type="button" class="secondary-btn" data-cd="log" data-k="' + esc(k) + '"' + (logOff ? ' disabled title="' + (logState() === 'off' ? 'The contact log is not on the server yet' : 'Loading the contact log') + '"' : '') + '>Log a call</button>' +
        (needDate ? '<button type="button" class="secondary-btn" data-cd="date" data-k="' + esc(k) + '">Set a date</button>'
          : c.kind === 'build' && c.finished && window.NeoCareBits && window.NeoCareBits.canHandOver() ? '<button type="button" class="secondary-btn" data-cd="handed" data-k="' + esc(k) + '">Mark handed over</button>'
          : c.kind === 'service' && c.open && !c.ready && canDate() ? '<button type="button" class="cd-quiet" data-cd="date" data-k="' + esc(k) + '">' + (c.promised != null ? 'Change the date' : 'Set a date') + '</button>' : '') +
      '</div>' : '') + '</div>';

    // 2. the four answers people ask for
    var lt = c.toldVia || c.lastTold;
    var cells = !c.open ? '' : '<dl class="cd-cells">' +
      cell('With', c.who || c.whoEmpty, c.since ? K.fmtAgo(now - c.since) + ' at this step' + (c.stepRisk === 2 ? ', over its time' : '') : '', !c.who ? 'warn' : c.stepRisk === 2 ? 'bad' : '') +
      (c.ready ? cell('Ready', K.fmtAgo(now - (c.since || now)) + ' ago', K.fmtDate(c.since, now), 'ok')
        : c.promised == null && c.visit == null && !c.noPromise ? cell('Came in', K.fmtAgo(now - (c.cameIn || now)) + ' ago', K.fmtDate(c.cameIn, now))
        : cell(c.promiseKind === 'collect' ? 'Collect by' : c.promiseKind === 'expected' ? 'Expected back' : 'Promised', c.promised != null ? K.fmtDate(c.promised, now) : c.visit != null ? K.fmtDate(c.visit, now) : 'No date yet',
            c.late ? K.daysOver(c.promised, now) + (K.daysOver(c.promised, now) === 1 ? ' day' : ' days') + ' over' : c.visit != null && c.promised == null ? K.fmtTime(c.visit) : '', c.late ? 'bad' : c.noPromise ? 'warn' : '')) +
      cell('Last told', lt ? K.fmtAgo(now - K.ms(lt.at)) + ' ago' : logState() === 'on' ? 'Never' : 'Not known', lt ? [lt.by_name, lt.stage_label].filter(Boolean).join(', ') : '', lt || logState() !== 'on' ? '' : 'warn') +
      cell('Next update', c.nextUpdate != null ? K.fmtDate(c.nextUpdate, now) : 'Not agreed', c.nextUpdate != null && c.nextUpdate <= now ? 'due now' : '', c.nextUpdate != null && c.nextUpdate <= now ? 'bad' : '') +
    '</dl>';

    // 3. what happened
    var tab = tabs[k] || (c.lastTold && since.length ? 'since' : 'all');
    if (tab === 'since' && !c.lastTold) tab = 'all';
    var body;
    if (st && st.state === 'error') body = '<p class="cd-muted">Could not load this: ' + esc(st.error) + ' <button type="button" class="cd-link" data-cd="retry" data-k="' + esc(k) + '">Try again</button></p>';
    else if ((!st || st.state === 'loading') && c.kind !== 'build') body = '<p class="cd-muted">Loading…</p>';
    else if (tab === 'steps') body = stepTable(c, times, now);
    else if (tab === 'since') body = feedHtml(since, now) || '<p class="cd-muted">Nothing has moved since you last told them.</p>';
    else body = feedHtml(feed, now) || '<p class="cd-muted">Nothing recorded yet.</p>';
    var tb = function (id, label) { return '<button type="button" class="cd-tab' + (tab === id ? ' on' : '') + '" data-cd-tab="' + id + '" data-k="' + esc(k) + '" aria-pressed="' + (tab === id ? 'true' : 'false') + '">' + label + '</button>'; };
    var story = '<section class="cd-card cd-story"><div class="cd-card-h"><h3>What happened</h3><div class="cd-tabs" role="group" aria-label="Show">' +
      (c.lastTold ? tb('since', 'Since you told them') : '') + tb('all', 'Everything') + tb('steps', 'Step by step') + '</div></div>' + body + '</section>';

    // 4. the details, and a question for the workshop
    var q = st && st.quotes && st.quotes[0], m = M(), paid = 0;
    if (st && st.payments) st.payments.forEach(function (p) { paid += Number(p.amount) || 0; });
    var details = fact('Where it is', c.staff || c.stageLabel) + fact('They said', c.asked) +
      fact('We found', c.kind === 'service' ? trim(c.row.diagnosis) : c.kind === 'rma' ? trim(c.row.our_finding) : '') +
      fact('Work done', c.kind === 'service' ? trim(c.row.work_done) : '') +
      (q ? fact('Quote', inr(q.total) + ', ' + String((m.QUOTE_STATUSES && m.QUOTE_STATUSES[q.status]) || q.status).toLowerCase()) : '') +
      (c.kind === 'service' && c.row.bill_total != null ? fact('Bill', inr(c.row.bill_total) + ', ' + inr(paid) + ' paid') : '') +
      fact('Sent through', c.via) + fact('Warranty till', c.kind === 'rma' && c.row.warranty_until ? K.fmtDate(K.ms(c.row.warranty_until), now) : '') +
      (c.linkedJob ? fact('Repair ticket', '', '<button type="button" class="cd-link" data-cd="open-job" data-id="' + esc(c.linkedJob) + '">' + esc(c.linkedCode || 'Open') + '</button>') : '') +
      (c.unitCodes.length ? fact('Warranty parts', c.unitCodes.join(', ')) : '') + fact('Came in', K.fmtWhen(c.cameIn, now)) + fact('Full name', K.shortWhat(c) !== c.what ? c.what : '');
    var qs = c.questions || [];
    var ask = !c.open ? '' : '<section class="cd-card"><div class="cd-card-h"><h3><label for="ask-' + esc(k) + '">Ask the workshop</label></h3></div>' +
      (qs.length ? '<ul class="cd-qa">' + qs.map(function (x) {
        return '<li><span class="cd-qa-q">' + esc(x.question) + '</span><span class="cd-qa-a' + (x.answer ? '' : ' wait') + '">' + esc(x.answer || (x.status === 'closed' ? 'Closed without a reply' : 'No reply yet')) + '</span></li>';
      }).join('') + '</ul>' : '') +
      '<div class="cd-ask-r"><input type="text" id="ask-' + esc(k) + '" data-keep maxlength="500" placeholder="' + (c.kind === 'build' ? 'Will it be ready by Friday evening?' : 'Is their data safe?') + '" autocomplete="off">' +
      '<button type="button" class="secondary-btn" data-cd="ask" data-k="' + esc(k) + '">Ask</button></div>' +
      '<p class="cd-muted">' + (c.kind !== 'build' && D().questionLogState && D().questionLogState() === 'off' ? 'Saved on the ticket for staff only.' : 'It shows on the ticket for the workshop, and the reply comes back to your list.') + '</p></section>';
    var links = '<div class="cd-links"><button type="button" class="cd-quiet" data-cd="open" data-k="' + esc(k) + '">' + (c.kind === 'build' ? 'See the full build' : 'Open the full ticket') + '</button>' +
      (c.code ? '<button type="button" class="cd-quiet" data-cd="link" data-k="' + esc(k) + '">Copy tracking link</button>' : '') + '</div>';

    return '<div class="cd-work" data-case="' + esc(k) + '">' + stepBar(c, times, now) + say + cells +
      '<div class="cd-cols">' + story + '<div class="cd-side">' + '<section class="cd-card"><div class="cd-card-h"><h3>Details</h3><span class="cd-code">' + esc(c.code) + '</span></div><dl class="cd-facts">' + details + '</dl>' + links + '</section>' + ask + '</div></div></div>';
  }

  function pageHtml() {
    var g = current();
    if (!g) return '<div class="cd-blank"><p>' + (loadedOnce ? 'Choose a customer, or search for who is calling.' : 'Loading…') + '</p></div>';
    var now = Date.now();
    var c = workOf(g);
    var head = '<header class="cd-cust"><span class="cd-av lg" aria-hidden="true">' + esc(initials(g.name)) + '</span><div class="cd-cust-m">' +
      '<h2 class="cd-name">' + esc(g.name) + '</h2>' +
      (g.phone ? '<button type="button" class="cd-phone" data-cd="copy-phone" data-phone="' + esc(g.phone) + '" title="Copy the number">' + esc(fmtPhone(g.phone)) + svg('copy') + '</button>'
               : '<span class="cd-nophone">No mobile number on record</span>') + '</div>' +
      (g.phone && window.NeoCustomerHistory ? '<button type="button" class="cd-quiet" data-cd="history">Past visits</button>' : '') + '</header>';
    var list = g.openCases.concat(g.cases.filter(function (x) { return !x.open; }));
    var pick = list.length < 2 ? '' : '<div class="cd-picks" role="tablist" aria-label="Their work">' + list.map(function (x) {
      var on = x === c;
      var tone = !x.open ? 'muted' : x.due ? x.reasons[0].tone : 'green';
      return '<button type="button" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" class="cd-pick' + (on ? ' on' : '') + (x.open ? '' : ' closed') + '" data-cd-work="' + esc(keyOf(x)) + '">' +
        svg(x.kind) + '<span class="cd-pick-m"><span class="cd-pick-k">' + esc(K.kindWord(x)) + '</span><span class="cd-pick-t">' + esc(K.shortWhat(x)) + '</span>' +
        '<span class="cd-pick-s tone-' + tone + '">' + esc(x.open ? x.ready ? 'Ready' : x.late ? 'Late' : x.stageLabel.split(':')[0] : x.closedWord || 'Closed') + '</span></span></button>';
    }).join('') + '</div>' ;
    var N = window.NeoCustomerNotes;               // notes on the person (customer-notes.js)
    return head + (N ? N.card(g.phone) : '') + pick + (list.length < 2 ? '<div class="cd-one">' + svg(c.kind) + '<span>' + esc(K.kindWord(c)) + ', ' + esc(K.shortWhat(c)) + '</span></div>' : '') + workHtml(c, now);
  }
  // A repaint keeps a question being typed, and where the cursor is in it.
  function renderPage() {
    var host = el('cd-page');
    if (!host) return;
    var keep = {}, focus = null;
    host.querySelectorAll('[data-keep]').forEach(function (i) {
      if (i.value) keep[i.id] = i.value;
      if (document.activeElement === i) focus = { id: i.id, s: i.selectionStart, e: i.selectionEnd };
    });
    if (setHtml(host, pageHtml())) {
      Object.keys(keep).forEach(function (id) { var i = el(id); if (i) i.value = keep[id]; });
      if (focus) { var f = el(focus.id); if (f) { f.focus(); try { f.setSelectionRange(focus.s, focus.e); } catch (e) { /* fine */ } } }
    }
    var g = current();
    if (g && g.phone && window.NeoCustomerNotes) window.NeoCustomerNotes.load(g.phone, function () { if (active()) renderPage(); });
    if (g) loadStory(workOf(g), false);
  }

  // ── the story of an open case (read when it opens, and when it changes) ───
  function storySig(c) { return [c.stageKey, (c.questions || []).length, c.asking, c.row.updated_at || c.row.updatedAt || '', (c.contacts || []).length].join('|'); }
  async function loadStory(c, force) {
    var k = keyOf(c), sig = storySig(c), st = stories[k];
    if (st && !force && st.sig === sig) return;
    var d = D();
    var mine = stories[k] = { sig: sig, state: 'loading', events: st ? st.events : null, quotes: st ? st.quotes : null, payments: st ? st.payments : null, questions: st ? st.questions : null };
    if (st && st.events) mine.state = 'ok';        // refresh behind what is shown
    try {
      if (c.kind === 'service') {
        mine.events = await d.events(c.id);
        try { mine.quotes = await d.quotes(c.id); } catch (e) { mine.quotes = d.cachedQuotes ? d.cachedQuotes(c.id) : []; }
        if (c.row.bill_total != null) { try { mine.payments = await d.payments(c.id); } catch (e) { mine.payments = []; } }
      } else if (c.kind === 'rma') {
        mine.events = await d.rmaEvents(c.id);
      } else {
        mine.events = [];
      }
      mine.state = 'ok';
    } catch (e) {
      mine.state = 'error';
      mine.error = errText(e);
    }
    if (stories[k] === mine && active()) renderPage();
  }
  // ── actions ───────────────────────────────────────────────────────────────
  function canDate() { var m = Mods(); return !!(m && m.hasRole && m.hasRole('service', 'desk')); }
  function field(label, inner, hint) {
    return '<div class="cd-f"><div class="cd-f-l">' + esc(label) + '</div>' + inner + (hint ? '<div class="cd-muted">' + esc(hint) + '</div>' : '') + '</div>';
  }
  function dayInput(days) {
    var t = new Date(Date.now() + days * 86400000);
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  }
  // The next update is due on the morning of that day (10:00); for today, in
  // two hours.
  function nextIso(day) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
    if (!m) return null;
    var t = new Date(+m[1], +m[2] - 1, +m[3], 10, 0, 0).getTime();
    if (t <= Date.now()) t = Date.now() + 2 * 3600000;
    return new Date(t).toISOString();
  }
  function logDialog(cases, opts) {
    opts = opts || {};
    var u = U(), d = D();
    if (!u || !d || !cases.length) return;
    var multi = cases.length > 1;
    var chips = function (name, list, sel) { return u.chips(name, list.map(function (x) { return { value: x[0], label: x[1] }; }), [sel], { label: name, required: true }); };
    var body = (multi ? field('What did you talk about?', cases.map(function (c) {
        return '<label class="cd-check"><input type="checkbox" data-cover="' + esc(keyOf(c)) + '"' + (c === opts.main ? ' checked' : '') + '> ' + svg(c.kind) + '<span>' + esc(K.kindWord(c)) + ', ' + esc(K.shortWhat(c)) + '</span><span class="cd-code">' + esc(c.code) + '</span></label>';
      }).join('')) : '') +
      field('How did you contact them?', chips('channel', [['call', 'Phone call'], ['whatsapp', 'WhatsApp'], ['in_person', 'In person'], ['sms', 'SMS'], ['email', 'Email']], opts.channel || 'call')) +
      field('How did it go?', chips('outcome', [['told', 'Told them'], ['asked', 'They contacted us'], ['no_answer', 'No answer']], 'told')) +
      field('What did you tell them?', '<textarea id="cd-log-body" rows="4" maxlength="1000">' + esc((opts.main || cases[0]).say) + '</textarea>', 'Staff see this. The customer does not.') +
      field('When will you update them next?', '<div class="cd-days">' + [['', 'Not promised'], [dayInput(1), 'Tomorrow'], [dayInput(2), 'In 2 days'], [dayInput(7), 'In a week']].map(function (x, i) {
        return '<button type="button" class="cd-day' + (i === 0 ? ' on' : '') + '" data-day="' + x[0] + '">' + esc(x[1]) + '</button>';
      }).join('') + '<input type="date" id="cd-log-next" min="' + dayInput(0) + '" max="' + dayInput(89) + '" aria-label="Another day"></div>', 'They come back to the top of your list on that morning.');
    u.dialog({
      title: 'Log a call', sub: (customerOf(cases[0]) || {}).name || '', body: body, okText: 'Save',
      onOpen: function (root) {
        // Nothing was said when nobody answered.
        var said = root.querySelector('#cd-log-body').closest('.cd-f');
        root.addEventListener('click', function () { setTimeout(function () { said.classList.toggle('hidden', u.readChips(root, 'outcome') === 'no_answer'); }, 0); });
        root.querySelectorAll('[data-day]').forEach(function (b) {
          b.addEventListener('click', function () {
            root.querySelector('#cd-log-next').value = b.getAttribute('data-day');
            root.querySelectorAll('[data-day]').forEach(function (x) { x.classList.toggle('on', x === b); });
          });
        });
        root.querySelector('#cd-log-next').addEventListener('input', function (e) {
          root.querySelectorAll('[data-day]').forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-day') === e.target.value); });
        });
      },
      onOk: async function (root) {
        var ch = u.readChips(root, 'channel'), out = u.readChips(root, 'outcome');
        if (!ch) return 'Say how you contacted them.';
        if (!out) return 'Say how it went.';
        var picked = multi ? cases.filter(function (c) { var b = root.querySelector('[data-cover="' + CSS.escape(keyOf(c)) + '"]'); return b && b.checked; }) : cases;
        if (!picked.length) return 'Tick what the call covered.';
        var text = trim(root.querySelector('#cd-log-body').value);
        if (out !== 'no_answer' && !text) return 'Write what was said.';
        var next = nextIso(root.querySelector('#cd-log-next').value);
        var left = [];
        for (var i = 0; i < picked.length; i++) {
          var c = picked[i];
          try {
            await d.logContact({ kind: c.kind, refId: c.id, channel: ch, outcome: out, stageKey: c.stageKey, stageLabel: c.stageLabel,
              body: out === 'no_answer' ? '' : text, nextUpdateAt: next, requestId: reqId(c) });
          } catch (e) { left.push(c.code + ': ' + errText(e)); }
        }
        if (left.length) return (picked.length > left.length ? 'Some were saved. ' : '') + 'Not saved — ' + left.join('; ');
        toast(picked.length > 1 ? picked.length + ' contacts logged.' : 'Contact logged.', 'success');
      }
    });
    // One id per item for the life of this dialog, so pressing Save again
    // after a slow line never logs the same call twice.
    var ids = {};
    function reqId(c) { var k = keyOf(c); if (!ids[k]) ids[k] = d.newRequestId ? d.newRequestId() : undefined; return ids[k]; }
  }
  async function waDialog(c) {
    var u = U(), d = D();
    if (!u) return;
    var quote = null;
    if (c.kind === 'service' && c.stageKey === 'quoted') {
      try { quote = (await d.quotes(c.id)).filter(function (q) { return q.status === 'sent'; })[0] || null; } catch (e) { quote = null; }
    }
    var text = K.message(c, C(), Date.now(), quote);
    var sent = null;
    var ok = await u.dialog({
      title: 'WhatsApp update', sub: c.customer + ' · ' + fmtPhone(c.phoneNorm), okText: 'Open WhatsApp', wide: true,
      body: (c.late ? '<p class="cd-note">The date we gave has passed. Get a new one from the workshop before you send this.</p>' : '') +
        field('Message', '<textarea id="cd-wa" rows="9" maxlength="1500">' + esc(text) + '</textarea>', 'Opens WhatsApp with this text. Nothing is sent until you press send there.'),
      onOk: async function (root) {
        sent = trim(root.querySelector('#cd-wa').value);
        if (!sent) return 'Write the message first.';
        suppressWa = true;
        var done;
        try { done = u.waOpen(c.phoneNorm, sent); } finally { suppressWa = false; }
        if (done === false) return 'WhatsApp cannot open that number.';
      }
    });
    if (!ok || !canLog()) return;
    var yes = await u.confirm('Was the message sent? Only a sent message is logged as told.', { title: 'Sent on WhatsApp?', okText: 'Yes, log it', cancelText: 'Not sent' });
    if (!yes) return;
    try {
      await d.logContact({ kind: c.kind, refId: c.id, channel: 'whatsapp', outcome: 'told', stageKey: c.stageKey, stageLabel: c.stageLabel, body: sent.slice(0, 1000) });
      toast('Logged: told on WhatsApp.', 'success');
    } catch (e) { toast('Could not log it: ' + errText(e), 'error'); }
  }
  function dateDialog(c) {
    var u = U(), d = D();
    var cur = c.promised != null ? u.toDayInput(c.row.promised_at) : '';
    u.dialog({
      title: c.promised != null ? 'Change the promised date' : 'Set the promised date', sub: c.code + ' · ' + c.what, okText: 'Save the date',
      body: field('We promise it by', '<input type="date" id="cd-date" value="' + esc(cur) + '" min="' + dayInput(0) + '">', 'Agree it with ' + (c.who || 'the workshop') + ' first. The customer sees this date on their tracking page.'),
      onOk: async function (root) {
        var v = root.querySelector('#cd-date').value;
        if (!v) return 'Choose a day.';
        await d.updateJob(c.id, { promised_at: v });
        toast('Promised date saved.', 'success');
      }
    });
  }
  async function ask(c, btn) {
    var i = el('ask-' + keyOf(c));
    var text = trim(i && i.value);
    if (!text) { if (i) i.focus(); return; }
    btn.disabled = true;
    try {
      var d = D();
      var how = await d.askQuestion({ kind: c.kind, refId: c.id, text: text });
      if (i) i.value = '';
      toast(how === 'noted' ? 'Saved on the ticket for the workshop.' : 'Sent to the workshop. The reply comes back to your list.', 'success');
      loadStory(c, true);
    } catch (e) { toast('Could not send it: ' + errText(e), 'error'); }
    btn.disabled = false;
  }
  async function copy(text, said) {
    var u = U();
    var ok = false;
    try { ok = u && u.copyText ? await u.copyText(text) : false; } catch (e) { ok = false; }
    toast(ok === false ? text : said, ok === false ? 'info' : 'success');
  }
  function openFull(c) {
    if (c.kind === 'build') { if (window.NeoBuildSummary) window.NeoBuildSummary.open(c.id); }
    else if (!window.NeoTicketSummary) return;
    else if (c.kind === 'service') window.NeoTicketSummary.openJob(c.id);
    else window.NeoTicketSummary.openUnit(c.id);
  }
  function select(key) {
    selKey = key;
    renderList();
    renderPage();
    var p = el('cd-page');
    if (p) p.scrollTop = 0;
    var sel = document.querySelector('#cd-list .cd-row.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  function onClick(e) {
    var t = e.target;
    var v = t.closest('[data-cd-view]');
    if (v) {
      view = v.getAttribute('data-cd-view');
      selWork = {};
      if (query) { query = ''; el('cd-q').value = ''; }
      var l = visible();
      selKey = l.length ? l[0].key : selKey;
      render();
      return;
    }
    var cu = t.closest('[data-cd-cust]');
    if (cu) { select(cu.getAttribute('data-cd-cust')); return; }
    var wk = t.closest('[data-cd-work]');
    if (wk) { selWork[selKey] = wk.getAttribute('data-cd-work'); renderPage(); el('cd-page').scrollTop = 0; return; }
    var tb = t.closest('[data-cd-tab]');
    if (tb) { tabs[tb.getAttribute('data-k')] = tb.getAttribute('data-cd-tab'); renderPage(); return; }
    var nt = t.closest('[data-cn]');
    if (nt) {
      var who = current(), N = window.NeoCustomerNotes, what = nt.getAttribute('data-cn');
      if (!who || !N) return;
      if (what === 'add') N.add(who.phone, who.name, renderPage);
      else if (what === 'remove') N.remove(who.phone, Number(nt.getAttribute('data-id')), renderPage);
      else if (what === 'all') window.NeoCustomerHistory.open(who.phone, who.name, 'note');
      return;
    }
    var a = t.closest('[data-cd]');
    if (!a || a.disabled) return;
    var act = a.getAttribute('data-cd');
    var c = a.getAttribute('data-k') ? caseByKey(a.getAttribute('data-k')) : null;
    var g = current();
    if (act === 'past') { window.NeoCustomerHistory.open(a.getAttribute('data-phone')); return; }
    if (act === 'copy-phone') { copy('+' + a.getAttribute('data-phone'), 'Number copied.'); return; }
    if (act === 'history' && g) { window.NeoCustomerHistory.open(g.phone, g.name); return; }
    if (act === 'open-job') { if (window.NeoTicketSummary) window.NeoTicketSummary.openJob(a.getAttribute('data-id')); return; }
    if (!c) return;
    if (act === 'wa') waDialog(c);
    else if (act === 'log') { var all = (customerOf(c) || { openCases: [c] }).openCases; logDialog(all.indexOf(c) === -1 ? [c] : [c].concat(all.filter(function (x) { return x !== c; })), { main: c, channel: a.getAttribute('data-ch') || '' }); }
    else if (act === 'copy') copy(c.say, 'Copied what to say.');
    else if (act === 'date') dateDialog(c);
    else if (act === 'ask') ask(c, a);
    else if (act === 'handed') window.NeoCareBits.handOver(c.row, true);
    else if (act === 'open') openFull(c);
    else if (act === 'retry') loadStory(c, true);
    else if (act === 'link') { var cat = C(); copy(cat && cat.trackLink && (!cat.canTrackByLink || cat.canTrackByLink(c.code)) ? cat.trackLink(c.code) : c.code, 'Tracking link copied.'); }
  }
  function overlayOpen() {
    return !!document.querySelector('.modal-overlay.active, .neo-confirm-overlay, .tk-overlay.open, .bs-overlay.open, .ch-overlay.open');
  }
  function onKey(e) {
    if (!active() || overlayOpen()) return;
    var inField = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '');
    var q = el('cd-q');
    if (e.key === '/' && !inField) { e.preventDefault(); q.focus(); q.select(); return; }
    if (e.target && e.target.id && e.target.id.indexOf('ask-') === 0 && e.key === 'Enter') {
      var b = e.target.parentNode.querySelector('[data-cd="ask"]');
      if (b && !b.disabled) b.click();
      return;
    }
    if (e.target === q || (!inField && e.target.closest && e.target.closest('#cd-list'))) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        var l = visible();
        if (!l.length) return;
        e.preventDefault();
        var i = -1;
        l.forEach(function (g, n) { if (g.key === selKey) i = n; });
        i = Math.max(0, Math.min(l.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
        select(l[i].key);
      } else if (e.key === 'Escape' && e.target === q && q.value) { q.value = ''; query = ''; render(); }
    }
  }

  // ── WhatsApp opened anywhere in the app ───────────────────────────────────
  // Not proof it was sent, and logged as exactly that. The ticket is the one
  // whose code is in the message.
  function onWaOpened(e) {
    var x = (e && e.detail) || {};
    var d = D();
    if (suppressWa || !d || !canLog() || (d.isDemo && d.isDemo())) return;
    rebuild();
    var c = null;
    if (x.build) c = caseByKey(K.refKey('build', x.build));
    else {
      var m = /(^|\n)Code:\s*([A-Za-z0-9-]{4,20})/.exec(x.text || '');
      if (m) c = data.cases.filter(function (y) { return y.code.toUpperCase() === m[2].toUpperCase(); })[0] || null;
    }
    if (!c) return;
    d.logContact({ kind: c.kind, refId: c.id, channel: 'whatsapp', outcome: 'opened', stageKey: c.stageKey, stageLabel: c.stageLabel })
      .catch(function (err) { console.warn('[care] WhatsApp not logged:', err && err.message); });
  }

  // ── wiring ────────────────────────────────────────────────────────────────
  function active() { var s = el('care-screen'); return !!(s && s.classList.contains('active')); }
  var pending = null;
  function schedule() {
    if (pending) return;
    pending = setTimeout(function () { pending = null; rebuild(); if (active()) render(); }, 80);
  }
  var bound = false;
  function bind() {
    if (bound) return;
    var root = el('care-screen');
    if (!root) return;
    bound = true;
    root.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    el('cd-q').addEventListener('input', function (e) {
      query = trim(e.target.value);
      selWork = {};
      var l = visible();
      if (query && l.length && !l.some(function (g) { return g.key === selKey; })) selKey = l[0].key;
      render();
    });
    var d = D();
    ['jobs', 'items', 'units', 'intakes', 'vendors', 'contacts', 'questions', 'access'].forEach(function (ev) { try { d.on(ev, schedule); } catch (e) { console.warn('[care] cannot listen for ' + ev); } });
    window.addEventListener('neo-builds-changed', schedule);
    window.addEventListener('neo-customer-notes', function () { if (active()) renderPage(); });
    // Waits age by the clock, not by events.
    setInterval(function () { if (active()) { rebuild(); render(); } }, 60000);
  }
  var lastUser = null;
  async function ensureLoaded() {
    if (!K || !D()) return;
    var p = me();
    var uid = p ? p.id || p.email : null;
    // A different person on this PC starts clean.
    if (uid !== lastUser) { lastUser = uid; view = 'due'; query = ''; selKey = null; selWork = {}; tabs = {}; stories = {}; loadedOnce = false; var q = el('cd-q'); if (q) q.value = ''; }
    bind();
    rebuild();
    render();
    try { await D().ensureLoaded(); } catch (e) { toast('Could not load the shop’s work: ' + errText(e), 'error'); }
    loadedOnce = true;
    rebuild();
    render();
  }

  window.addEventListener('neo-wa-opened', onWaOpened);
  window.NeoCare = { ensureLoaded: ensureLoaded, select: select, _data: function () { return data; } };
})();
