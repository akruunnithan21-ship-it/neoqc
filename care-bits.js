/*
  Neo Service 1.19 — what the workshop sees of the Customer desk (owner, 30 Nov
  2026): on every Service, RMA and QC card a short line (a question waiting, an
  update promised, when they were last told), and on every ticket page a
  Customer box with the questions to answer.

  Reads NeoQcData.contactsOf / questionsOf; writes answerQuestion and
  setHandedOver. The line is drawn into [data-cb="kind:id"] holders, refilled
  when the log or the questions change, so no board needs a repaint for it.
  window.NeoCareBits = { line, box, canHandOver, handOver }.
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function K() { return window.NeoCareModel || null; }
  function U() { return window.NeoQcUI || null; }
  function Mods() { return window.NeoQcModules || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function errText(e) { var u = U(); return u && u.errText ? u.errText(e) : String((e && e.message) || e); }
  function questions(kind, id) { var d = D(); return d && d.questionsOf ? d.questionsOf(kind, id) : []; }
  function openQs(kind, id) { return questions(kind, id).filter(function (q) { return q.status === 'open' && !q.answer; }); }

  // ── what was told, and what was promised ──────────────────────────────────
  function toldIn(list, k) {
    var out = { last: null, next: null };
    for (var i = 0; i < list.length; i++) {
      if (out.next == null && !out.last && list[i].next_update_at) out.next = k.ms(list[i].next_update_at);
      if (k.isTold(list[i])) { out.last = list[i]; break; }
    }
    return out;
  }
  function told(kind, id) {
    var d = D(), k = K();
    var out = { last: null, next: null };
    if (!k) return out;
    out = toldIn(d && d.contactsOf ? d.contactsOf(kind, id) : [], k);
    // 1.23 — a warranty part's customer is often told through its service
    // ticket (as care-model.js counts it): the later of the two is what they
    // last heard. This chip used to say "Nothing logged" or an older date.
    var u = kind === 'rma' && d && typeof d.unit === 'function' ? d.unit(id) : null;
    if (u && u.service_job_id && d.contactsOf) {
      var viaJob = toldIn(d.contactsOf('service', u.service_job_id), k);
      if (viaJob.last && (!out.last || (k.ms(viaJob.last.at) || 0) > (k.ms(out.last.at) || 0))) out.last = viaJob.last;
      if (out.next == null) out.next = viaJob.next;
    }
    return out;
  }
  function nextText(n, now) {
    var k = K();
    if (n <= now) return [k.daysOver(n, now) ? 'Update was promised ' + k.fmtDate(n, now) : 'Update promised today', 'due'];
    return ['Update promised ' + k.fmtDate(n, now), ''];
  }
  function lineHtml(kind, id) {
    var k = K();
    if (!k) return '';
    var now = Date.now(), t = told(kind, id), n = openQs(kind, id).length, out = '';
    if (n) out += '<span class="cb-chip ask">' + (n === 1 ? 'Customer asks' : n + ' customer questions') + '</span>';
    if (t.next != null) { var x = nextText(t.next, now); out += '<span class="cb-chip ' + x[1] + '">' + esc(x[0]) + '</span>'; }
    if (t.last) out += '<span class="cb-told">Told ' + esc(k.fmtAgo(now - k.ms(t.last.at))) + ' ago</span>';
    return out;
  }
  function line(kind, id) { return '<div class="cb" data-cb="' + esc(kind + ':' + id) + '">' + lineHtml(kind, id) + '</div>'; }
  function refill() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-cb]'), function (n) {
      var v = n.getAttribute('data-cb'), i = v.indexOf(':');
      var html = lineHtml(v.slice(0, i), v.slice(i + 1));
      if (n.innerHTML !== html) n.innerHTML = html;
    });
  }

  // ── the Customer box on a ticket page ─────────────────────────────────────
  function canAnswer(kind) {
    var m = Mods();
    if (!m) return true;
    try { return kind === 'build' ? m.hasRole('qc', 'desk') : m.hasRole(kind, 'desk'); } catch (e) { return false; }
  }
  function box(kind, id) {
    var k = K();
    if (!k) return '';
    var now = Date.now(), t = told(kind, id), qs = questions(kind, id), may = canAnswer(kind);
    var rows = '';
    rows += '<div class="tk-fact"><dt>Last told</dt><dd>' + (t.last ? esc(k.fmtWhen(k.ms(t.last.at), now) + (t.last.by_name ? ' by ' + t.last.by_name : '')) + (t.last.body ? '<span class="cb-said">' + esc(t.last.body) + '</span>' : '') : 'Nothing logged yet') + '</dd></div>';
    if (t.next != null) rows += '<div class="tk-fact"><dt>Next update</dt><dd class="' + (t.next <= now ? 'cb-due' : '') + '">' + esc(nextText(t.next, now)[0]) + '</dd></div>';
    var list = qs.map(function (q) {
      var waiting = q.status === 'open' && !q.answer;
      return '<li class="cb-q' + (waiting ? ' wait' : '') + '"><div class="cb-q-h">' + esc(q.question) + '</div><div class="cb-q-m">' + esc([q.asked_by ? q.asked_by + ' asked' : 'Asked', q.asked_at ? k.fmtAgo(now - k.ms(q.asked_at)) + ' ago' : ''].filter(Boolean).join(', ')) + '</div>' +
        (q.answer ? '<div class="cb-a">' + esc(q.answer) + '<span class="cb-q-m">' + esc([q.answered_by, q.answered_at ? k.fmtAgo(now - k.ms(q.answered_at)) + ' ago' : ''].filter(Boolean).join(', ')) + '</span></div>'
          : waiting ? (may ? '<div class="cb-reply"><textarea rows="2" maxlength="1000" data-cb-text="' + esc(q.key) + '" id="cb-' + esc(q.key.replace(/[^a-z0-9]/gi, '')) + '" placeholder="Your answer" aria-label="Answer this question"></textarea>' +
              '<button type="button" class="primary-pink-btn" data-cb-answer="' + esc(q.key) + '">Answer</button></div>' : '<div class="cb-q-m">No reply yet</div>')
          : '<div class="cb-q-m">Closed without a reply</div>') + '</li>';
    }).join('');
    return '<div class="cb-box" data-cb-box="' + esc(kind + ':' + id) + '"><dl class="tk-facts">' + rows + '</dl>' + (list ? '<ul class="cb-qs">' + list + '</ul>' : '') + '</div>';
  }
  // Redrawn in place, keeping an answer being typed.
  function refillBoxes() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-cb-box]'), function (n) {
      var v = n.getAttribute('data-cb-box'), i = v.indexOf(':');
      var keep = {}, focus = null;
      Array.prototype.forEach.call(n.querySelectorAll('[data-cb-text]'), function (t) {
        if (t.value) keep[t.id] = t.value;
        if (document.activeElement === t) focus = [t.id, t.selectionStart, t.selectionEnd];
      });
      var tmp = document.createElement('div');
      tmp.innerHTML = box(v.slice(0, i), v.slice(i + 1));
      if (!tmp.firstChild || tmp.firstChild.innerHTML === n.innerHTML) return;
      n.innerHTML = tmp.firstChild.innerHTML;
      Object.keys(keep).forEach(function (id) { var t = document.getElementById(id); if (t) t.value = keep[id]; });
      if (focus) { var f = document.getElementById(focus[0]); if (f) { f.focus(); try { f.setSelectionRange(focus[1], focus[2]); } catch (e) { /* fine */ } } }
    });
  }
  async function answer(b) {
    var key = b.getAttribute('data-cb-answer'), d = D();
    var t = b.parentNode.querySelector('[data-cb-text]');
    var text = String((t && t.value) || '').trim();
    if (!text) { if (t) t.focus(); return; }
    b.disabled = true;
    try { t.value = ''; await d.answerQuestion(key, text); toast('Answer sent.', 'success'); }
    catch (e) { t.value = text; toast('Could not send the answer: ' + errText(e), 'error'); }
    b.disabled = false;
  }

  // ── handed over ───────────────────────────────────────────────────────────
  function canHandOver() {
    var m = Mods();
    if (!m) return false;
    try { return m.hasRole('qc', 'desk') || m.edition() === 'care'; } catch (e) { return false; }
  }
  function canUndo() { var m = Mods(); try { return !!m && m.hasRole('qc', 'lead'); } catch (e) { return false; } }
  var handing = false;   // a double click asks once
  async function handOver(t, on) {
    var d = D(), u = U();
    if (!t || !d || !u || handing) return;
    handing = true;
    try { await handOverNow(t, on, d, u); } finally { handing = false; }
  }
  async function handOverNow(t, on, d, u) {
    if (on ? !canHandOver() : !canUndo()) { toast('You can’t change that here.', 'warning'); return; }
    var yes = await u.confirm(on ? 'Has ' + (t.customerName || 'the customer') + ' collected this PC?' : 'Take back “handed over” on this PC? It returns to the finished builds.',
      { title: on ? 'Handed over' : 'Not handed over', okText: on ? 'Yes, handed over' : 'Take it back' });
    if (!yes) return;
    try { await d.setHandedOver(t.id, on); toast(on ? 'Marked as handed over.' : 'Taken back.', 'success'); }
    catch (e) { toast('Could not save it: ' + errText(e), 'error'); }
  }

  // ── wiring ────────────────────────────────────────────────────────────────
  function railDots() {
    var m = Mods(), s = window.NeoQcShell, d = D();
    if (!m || !s || !s.setRailAlert || !d || !d.openQuestions) return;
    var by = d.openQuestions();
    if (m.edition && m.edition() === 'care') by = {};       // they asked; the answer shows on their own list
    try {
      s.setRailAlert('builds', !!by.build && m.hasRole('qc', 'desk'));
      s.setRailAlert('service', !!by.service && m.hasRole('service', 'desk'));
      s.setRailAlert('rma', !!by.rma && m.hasRole('rma', 'desk'));
    } catch (e) { /* a dot is a nicety */ }
  }
  var pending = null;
  function changed() { if (pending) return; pending = setTimeout(function () { pending = null; refill(); refillBoxes(); railDots(); }, 60); }
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-cb-answer]') : null;
    if (b && !b.disabled) { e.stopPropagation(); answer(b); }
  });
  function boot() {
    var d = D();
    if (d && d.on) ['contacts', 'questions', 'access'].forEach(function (ev) { try { d.on(ev, changed); } catch (e) { /* older data layer */ } });
  }
  boot();
  setInterval(refill, 60000);

  window.NeoCareBits = { line: line, box: box, canHandOver: canHandOver, canUndo: canUndo, handOver: handOver };
})();
