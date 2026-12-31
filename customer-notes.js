/*
  Neo OS: notes on a customer (owner, 31 Dec 2026; server v2.34).
  A note belongs to the person, not to one ticket: "calls only after 6 pm",
  "wants the invoice in the company name". It shows on the Clients page
  (care.js) and in the customer history (customer-history.js), with who wrote
  it and when. This file keeps the list per phone number, draws the card and
  opens the dialog; the server decides who may read, write and remove.

  window.NeoCustomerNotes = { load, cached, card, add, remove, when }
*/
(function () {
  'use strict';

  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var SHOW = 2;                      // notes on the Clients card before "All notes"
  var by = {};                       // phone -> { state: 'loading'|'ok'|'error'|'off', list, at }
  function D() { return window.NeoQcData || null; }
  function U() { return window.NeoQcUI || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function errText(e) { var u = U(); return u && u.errText ? u.errText(e) : String((e && e.message) || e).replace(/^NEO_[A-Z]+:\s*/, ''); }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function key(p) { return String(p || '').replace(/\D/g, '').slice(-10); }
  function when(v) {
    var t = new Date(v), n = new Date();
    if (isNaN(t)) return '';
    var days = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 86400000);
    var h = t.getHours(), time = (h % 12 || 12) + ':' + String(t.getMinutes()).padStart(2, '0') + (h < 12 ? ' am' : ' pm');
    if (days === 0) return 'today, ' + time;
    if (days === 1) return 'yesterday, ' + time;
    return t.getDate() + ' ' + MON[t.getMonth()] + (t.getFullYear() === n.getFullYear() ? '' : ' ' + t.getFullYear());
  }
  function put(phone, list) { by[key(phone)] = { state: 'ok', list: Array.isArray(list) ? list : [], at: Date.now() }; }
  function cached(phone) { return by[key(phone)] || null; }

  // Reads once, then again after a minute; done() runs only when something new is there to draw.
  function load(phone, done) {
    var k = key(phone), d = D(), st = by[k];
    if (!k || !d || typeof d.customerNotes !== 'function') return;
    if (st && (st.state === 'loading' || Date.now() - st.at < 60000)) return;
    var old = st ? st.list : null;
    by[k] = { state: 'loading', list: old, at: Date.now() };
    d.customerNotes(phone).then(function (list) { put(phone, list); }, function (e) {
      // A server without v2.34 has no notes: the card stays away.
      var off = /PGRST202|could not find the function|does not exist/i.test(String((e && (e.code + ' ' + e.message)) || e));
      by[k] = { state: off ? 'off' : 'error', list: old, at: Date.now(), error: errText(e) };
    }).then(function () { if (done && (JSON.stringify(old) !== JSON.stringify(by[k].list) || by[k].state !== 'ok')) done(); else if (done && !old) done(); });
  }

  var PEN = '<svg class="cn-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19l1-4L16.5 4.5a1.8 1.8 0 0 1 2.5 0l.5.5a1.8 1.8 0 0 1 0 2.5L9 18z"/><path d="M14.5 6.5l3 3"/></svg>';
  function noteHtml(n) {
    return '<li class="cn-note"><p>' + esc(n.body) + '</p><div class="cn-by"><span>' + esc(n.by_name) + ', ' + esc(when(n.at)) + '</span>' +
      (n.can_remove ? '<button type="button" class="cn-x" data-cn="remove" data-id="' + esc(n.id) + '">Remove</button>' : '') + '</div></li>';
  }
  // The card on the Clients page.
  function card(phone) {
    var st = cached(phone);
    if (!phone || !st || st.state === 'off') return '';
    var list = st.list || [];
    var body = st.state === 'error' && !st.list ? '<p class="cn-none">Could not read the notes: ' + esc(st.error) + '</p>'
      : st.state === 'loading' && !st.list ? '<p class="cn-none">Reading the notes…</p>'
      : !list.length ? '<p class="cn-none">No notes yet. Write what the next person who speaks to them should know.</p>'
      : '<ul class="cn-list">' + list.slice(0, SHOW).map(noteHtml).join('') + '</ul>';
    return '<section class="cn-card" aria-label="Notes on this customer"><div class="cn-h">' + PEN + '<h3>Notes' + (list.length ? ' <span>' + list.length + '</span>' : '') + '</h3>' +
      (list.length > SHOW ? '<button type="button" class="cd-quiet" data-cn="all">All notes</button>' : '') +
      '<button type="button" class="cn-add" data-cn="add">Add a note</button></div>' + body + '</section>';
  }

  // The Clients page redraws its card also when the note was changed in the history on top of it.
  function changed() { try { window.dispatchEvent(new CustomEvent('neo-customer-notes')); } catch (e) { /* nothing listens */ } }
  function uuid() { try { return window.crypto.randomUUID(); } catch (e) { return null; } }
  function add(phone, name, done) {
    var u = U(), d = D(), req = uuid();
    if (!u || !u.dialog || !d || typeof d.addCustomerNote !== 'function') { toast('Notes are not available here.', 'warning'); return; }
    u.dialog({
      title: 'Note on ' + (name || 'this customer'), sub: 'Everyone at the service and RMA desks sees it here and in the customer history. The customer never does.', okText: 'Save the note',
      body: '<div class="cd-f"><textarea id="cn-text" rows="4" maxlength="1000" aria-label="The note" placeholder="For example: calls only after 6 pm"></textarea></div>',
      onOk: async function (root) {
        var i = root.querySelector('#cn-text'), v = String(i.value || '').trim();
        if (!v) { i.focus(); return 'Write the note first.'; }
        put(phone, await d.addCustomerNote(phone, v, req)); changed();
        toast('Note saved.', 'success');
        if (done) done();
      }
    });
    setTimeout(function () { var i = document.getElementById('cn-text'); if (i) i.focus(); }, 60);
  }
  function remove(phone, id, done) {
    var u = U(), d = D();
    if (!u || !u.dialog) return;
    u.dialog({
      title: 'Remove this note?', sub: 'It goes from the Clients page and the customer history.', okText: 'Remove', body: '',
      onOk: async function () {
        put(phone, await d.removeCustomerNote(id)); changed();
        toast('Note removed.', 'success');
        if (done) done();
      }
    });
  }

  window.NeoCustomerNotes = { load: load, cached: cached, put: put, card: card, add: add, remove: remove, when: when };
})();
