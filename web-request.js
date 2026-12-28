/*
  Neo Service 1.27 — tickets a customer raised on service.neotokyo.in (owner,
  26 Dec 2026; server: sql/service-v2.31.sql).

  Such a ticket is an ordinary ticket with web_state = 'new' until someone has
  spoken to the customer. While it is new:
    · its card has the "Website" tag and a pink edge (service.js, rma.js);
    · the ticket's two pages carry the strip "Raised on the website, 2 minutes
      ago" with I've confirmed it / WhatsApp / Not a real request
      (ticket-summary.js, service.js, rma.js);
    · the desk and the leads get a notice when it arrives, and one at sign-in
      for the ones that came while the app was shut.
  Once the ticket moves on, or is answered, all of that goes away by itself.

  window.NeoWebRequest = { isNew, isWeb, cardClass, tag, strip }.
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function U() { return window.NeoQcUI || null; }
  function Mods() { return window.NeoQcModules || null; }
  function C() { return window.NeoQcCatalog || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(m, t, ms, opts) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info', ms, opts); }
  function errText(e) { var u = U(); return u && u.errText ? u.errText(e) : String((e && e.message) || e); }

  var GLOBE = '<svg class="web-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a13.5 13.5 0 0 1 0 18 13.5 13.5 0 0 1 0-18z"/></svg>';

  // ── what a ticket is ──────────────────────────────────────────────────────
  // Raised on the website, and nobody has spoken to the customer yet. Work
  // that has started says the same thing as an answer, so only 'logged' counts.
  function isNew(row) { return !!row && row.web_state === 'new' && row.stage === 'logged'; }
  function isWeb(row) { return !!row && !!row.web_state; }
  function cardClass(row) { return isNew(row) ? ' is-web' : ''; }
  function tag(row) {
    return isNew(row) ? '<span class="web-tag" title="Raised on the website. Nobody has confirmed it with the customer yet.">' + GLOBE + 'Website</span>' : '';
  }

  function roleFor(kind) { var m = Mods(); try { return m && m.roleFor ? m.roleFor(kind) : null; } catch (e) { return null; } }
  // The server's rule: any role in that module may answer it.
  function mayAnswer(kind) { return !!roleFor(kind); }
  // The desk talks to customers and hands out the work (leads too): they get
  // the notice and the WhatsApp button, a technician does not.
  function talks(kind) { var r = roleFor(kind); return r === 'desk' || r === 'lead'; }

  function ago(iso, now) {
    var t = Date.parse(iso || '');
    if (isNaN(t)) return '';
    var m = Math.floor(Math.max(0, now - t) / 60000);
    if (m < 1) return 'just now';
    var n = m, w = 'minute';
    if (m >= 1440) { n = Math.floor(m / 1440); w = 'day'; } else if (m >= 60) { n = Math.floor(m / 60); w = 'hour'; }
    return n + ' ' + w + (n === 1 ? '' : 's') + ' ago';
  }

  // ── the strip on the ticket's pages ───────────────────────────────────────
  var busy = {};                 // "kind:id" → true while an answer is on its way
  function strip(kind, row) {
    if (!isNew(row)) return '';
    var key = kind + ':' + row.id, off = busy[key] ? ' disabled' : '';
    var btn = function (act, cls, label) {
      return '<button type="button" class="' + cls + '" data-web="' + act + '" data-web-kind="' + esc(kind) + '" data-web-id="' + esc(row.id) + '"' + off + '>' + label + '</button>';
    };
    return '<div class="web-strip" role="note"><span class="web-strip-ic">' + GLOBE + '</span>' +
      '<div class="web-strip-t"><b>Raised on the website, ' + esc(ago(row.created_at, Date.now())) + '</b>' +
      '<p>Nobody has spoken to this customer yet. Confirm the details, then carry on as usual.</p></div>' +
      (mayAnswer(kind) ? '<div class="web-act">' + btn('yes', 'primary-pink-btn', 'I’ve confirmed it') +
        (talks(kind) ? btn('wa', 'secondary-btn', 'WhatsApp') : '') +
        btn('no', 'secondary-btn', 'Not a real request') + '</div>' : '') + '</div>';
  }

  function rowOf(kind, id) { var d = D(); return !d ? null : kind === 'rma' ? d.unit(id) : d.job(id); }
  // An RMA part's sender is on its arrival, not on the part.
  function personOf(kind, row) {
    var d = D(), it = kind === 'rma' && d && d.intake ? d.intake(row.intake_id) : null;
    return kind === 'rma' ? { name: row.owner_name || (it && it.sender_name) || '', phone: row.owner_phone || (it && it.sender_phone) || '' }
                          : { name: row.customer_name || '', phone: row.customer_phone || '' };
  }

  function whatsapp(kind, row) {
    var u = U(), c = C(), who = personOf(kind, row);
    var T = c && c.WA_TEMPLATES;
    if (!u || typeof u.waOpen !== 'function' || !T || typeof T.web_hello !== 'function') { toast('WhatsApp cannot be opened from here.', 'error'); return; }
    var text = T.web_hello(kind === 'rma' ? Object.assign({}, row, { owner_name: who.name }) : row, kind);
    if (!u.waOpen(who.phone, text)) toast('There is no valid mobile number on this ticket.', 'warning');
  }

  async function answer(kind, row, real) {
    var d = D(), key = kind + ':' + row.id;
    if (busy[key]) return;
    if (!real) {
      var sure = typeof window.showConfirm !== 'function' ? true : await window.showConfirm(
        (row.public_code || 'This ticket') + ' will be closed. The customer’s page will say we could not confirm the request, and to call us if they still need help.',
        { title: 'Not a real request?', okText: 'Close the ticket', cancelText: 'Keep it', danger: true });
      if (!sure || busy[key]) return;
    }
    busy[key] = true;
    lock(key, true);
    try {
      await d.settleWebRequest(kind, row.id, real);
      toast(real ? 'Confirmed. The customer can see that on their page.' : (row.public_code || 'The ticket') + ' was closed as not a real request.', 'success');
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      delete busy[key];
      lock(key, false);
    }
  }
  function lock(key, on) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-web]'), function (b) {
      if (b.getAttribute('data-web-kind') + ':' + b.getAttribute('data-web-id') === key) b.disabled = on;
    });
  }

  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-web]') : null;
    if (!b || b.disabled) return;
    var kind = b.getAttribute('data-web-kind'), row = rowOf(kind, b.getAttribute('data-web-id')), act = b.getAttribute('data-web');
    if (!row) { toast('That ticket is no longer in the list.', 'warning'); return; }
    if (act === 'wa') whatsapp(kind, row); else answer(kind, row, act === 'yes');
  });

  // ── the notice ────────────────────────────────────────────────────────────
  // told: requests this person has already been shown. The first look after a
  // sign-in gathers everything still waiting into one notice.
  var told = {}, first = true, forWho = '', timer = null, tries = 0;

  function waiting() {
    var d = D(), out = [];
    [['service', d.jobs()], ['rma', d.units()]].forEach(function (x) {
      if (!talks(x[0])) return;
      (x[1] || []).forEach(function (r) { if (isNew(r)) out.push({ kind: x[0], row: r }); });
    });
    return out.sort(function (a, b) { return (Date.parse(b.row.created_at) || 0) - (Date.parse(a.row.created_at) || 0); });
  }
  function clip(s, n) { s = String(s || '').split('\n')[0].trim(); return s.length > n ? s.slice(0, n - 1).trim() + '…' : s; }
  function whatOf(x) {
    var S = window.NeoQcService, r = x.row;
    var thing = x.kind === 'rma' ? [r.brand, r.model].filter(Boolean).join(' ') || (S && S.itemKindLabel ? S.itemKindLabel(r.kind) : 'Part') : r.device_label || 'Service request';
    var fault = clip(x.kind === 'rma' ? r.fault : r.reported_fault, 60);
    return clip(thing, 60) + (fault ? ': ' + fault : '');
  }
  function openIt(x) {
    var t = window.NeoTicketSummary;
    if (!t) return;
    if (x.kind === 'rma') t.openUnit(x.row.id); else t.openJob(x.row.id);
  }
  function goTo(kind) { if (typeof window.switchScreen === 'function') window.switchScreen(kind); }

  function look() {
    timer = null;
    var d = D(), me = d && typeof d.me === 'function' ? d.me() : null;
    var who = me ? String(me.id || me.email || '') : '';
    if (who !== forWho) { told = {}; first = true; forWho = who; }
    if (!who || !d.isLoaded() || (typeof d.isDemo === 'function' && d.isDemo())) return;
    var all = waiting(), fresh = all.filter(function (x) { return !told[x.kind + ':' + x.row.id]; });
    // The part can arrive a moment before the arrival that names its sender.
    if (!first && tries < 4 && fresh.some(function (x) { return !personOf(x.kind, x.row).name; })) { tries++; later(700); return; }
    tries = 0;
    fresh.forEach(function (x) { told[x.kind + ':' + x.row.id] = 1; });
    var start = first;
    first = false;
    if (!fresh.length) return;
    var one = fresh.length === 1, x = fresh[0];
    var kinds = fresh.map(function (f) { return f.kind; });
    var place = kinds.indexOf('service') === -1 ? 'rma' : 'service';
    toast(one ? (personOf(x.kind, x.row).name || 'A customer') + ', ' + whatOf(x)
              : fresh.length + ' customers are waiting for us to call them. Their tickets have the Website tag.',
      'info', start ? 20000 : 45000,
      { iconSvg: GLOBE, title: start ? 'Waiting from the website' : 'New from the website',
        action: { label: 'Open', fn: function () { if (one) openIt(x); else goTo(place); } } });
  }
  function later(ms) { if (!timer) timer = setTimeout(look, ms || 900); }

  function boot() {
    var d = D();
    if (d && d.on) ['jobs', 'units', 'intakes', 'access'].forEach(function (ev) { try { d.on(ev, function () { later(); }); } catch (e) { /* older data layer */ } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  window.NeoWebRequest = { isNew: isNew, isWeb: isWeb, cardClass: cardClass, tag: tag, strip: strip, _look: look, _ago: ago };
})();
