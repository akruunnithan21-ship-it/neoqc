/*
  tech-roster.js — "Technicians" (Neo Service 1.23, server v2.25).

  Who can be given builds and service tickets, and, for a Builds or Service
  lead, ASKING to add or remove a technician who does NOT sign in to Neo
  Service (owner, 2026-12-10: technicians who have a login stay; the others have no
  email or account). Nothing changes until the owner (rank 5) approves the request in
  Super admin (owner: "the app asks for approval from me and I can only
  approve it in my admin dashboard"); superadmin.js has the approvals.

  A technician without a login is a name on the server (crew_techs) with a
  made-up key; the pickers list them and builds and tickets can be given to
  them like anyone else. People who have signed in (senior technicians, the
  leads) are shown but kept: they are changed in Settings → People. Nobody
  with open work is removed. The server checks every rule again on approval.

  window.NeoTechRoster.open() — from the Service toolbar ("Technicians") and
  the build form ("Manage technicians").
*/
(function () {
  'use strict';

  function U() { return window.NeoQcUI; }
  function D() { return window.NeoQcData; }
  function esc(s) { var u = U(); return u && u.esc ? u.esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function toast(m, k) { var u = U(); if (u && u.toast) u.toast(m, k); }
  function errText(e) {
    var u = U();
    var m = u && u.errText ? u.errText(e) : String((e && e.message) || e || 'Something went wrong.');
    return String(m).replace(/^NEO_(GATE|DENIED):\s*/, '');
  }
  function initials(n) { var u = U(); return u && u.initials ? u.initials(n) : String(n || '?').charAt(0).toUpperCase(); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function ago(iso) {
    var t = Date.parse(iso || '');
    if (!t) return '';
    var m = Math.max(0, Math.round((Date.now() - t) / 60000));
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';
  }
  function pools(r) { return [r.builds ? 'Builds' : '', r.service ? 'Service' : ''].filter(Boolean).join(' and '); }

  var busy = false;

  function rowHtml(p, state) {
    var open = (Number(p.open_builds) || 0) + (Number(p.open_service) || 0);
    var waiting = state.pending.some(function (r) { return r.action === 'remove' && r.email === p.email; });
    var tags = (p.builds ? '<span class="tr-tag">Builds</span>' : '') + (p.service ? '<span class="tr-tag">Service</span>' : '');
    var sub = [p.kind === 'crew' ? 'No login' : (p.can_remove ? 'Never signed in' : 'Has a login: change them in Settings → People')];
    if (open) sub.push(plural(open, 'open job'));
    if (waiting) sub.push('removal waiting for approval');
    var act = '';
    if (state.canManage && p.can_remove && !waiting) {
      act = state.asking === p.email
        ? '<span class="tr-ask">Ask to remove ' + esc(p.name) + '?</span>' +
          '<button type="button" class="tr-btn is-danger" data-tr-yes="' + esc(p.email) + '">Ask</button>' +
          '<button type="button" class="tr-btn" data-tr-no>Keep</button>'
        : '<button type="button" class="tr-btn" data-tr-remove="' + esc(p.email) + '"' +
          (open ? ' disabled title="Give their ' + esc(plural(open, 'open job')) + ' to someone else first"' : '') + '>Remove</button>';
    }
    return '<li class="tr-row' + (p.kind === 'crew' ? ' is-crew' : '') + (waiting ? ' is-waiting' : '') + '">' +
      '<span class="tr-av" aria-hidden="true">' + esc(initials(p.name)) + '</span>' +
      '<span class="tr-main"><span class="tr-name">' + esc(p.name) + '</span><span class="tr-tags">' + tags + '</span>' +
        '<span class="tr-sub">' + esc(sub.join(' · ')) + '</span></span>' +
      '<span class="tr-act">' + act + '</span></li>';
  }

  // Requests waiting for the owner: what, who asked, when; the asker can take it back.
  function pendingHtml(state) {
    if (!state.pending.length) return '';
    return '<section class="tr-pend"><h4>Waiting for ' + esc(state.approver || 'the owner') + '’s approval</h4><ul class="tr-list">' +
      state.pending.map(function (r) {
        var what = r.action === 'add' ? 'Add ' + r.name + (pools(r) ? ' (' + pools(r) + ')' : '') : 'Remove ' + r.name;
        return '<li class="tr-row is-pending"><span class="tr-av is-wait" aria-hidden="true">…</span>' +
          '<span class="tr-main"><span class="tr-name">' + esc(what) + '</span>' +
            '<span class="tr-sub">Asked by ' + esc(r.asked_by || 'someone') + (r.asked_at ? ' · ' + esc(ago(r.asked_at)) : '') + '</span></span>' +
          '<span class="tr-act">' + (r.mine || state.canApprove ? '<button type="button" class="tr-btn" data-tr-cancel="' + esc(r.id) + '">Take back</button>' : '') + '</span></li>';
      }).join('') + '</ul></section>';
  }

  // My own requests decided in the last 7 days: approved, or declined with the owner's reason.
  function decidedHtml(state) {
    if (!state.decided.length) return '';
    return '<ul class="tr-decided">' + state.decided.map(function (r) {
      var what = r.action === 'add' ? 'Add ' + r.name : 'Remove ' + r.name;
      return '<li class="is-' + esc(r.status) + '"><b>' + (r.status === 'approved' ? 'Approved' : 'Declined') + ':</b> ' + esc(what) +
        (r.decided_by ? ' — ' + esc(r.decided_by) : '') + (r.note ? ', “' + esc(r.note) + '”' : '') + '</li>';
    }).join('') + '</ul>';
  }

  function listHtml(state) {
    var people = state.people.filter(function (p) { return p.builds || p.service; });
    return decidedHtml(state) + pendingHtml(state) + (people.length ? '<ul class="tr-list">' + people.map(function (p) { return rowHtml(p, state); }).join('') + '</ul>'
      : '<p class="tr-empty">Nobody can be given work yet.</p>');
  }

  function addHtml() {
    return '<form class="tr-add" data-tr-add novalidate>' +
      '<label class="tr-add-name"><span>Ask to add a technician who does not sign in</span>' +
        '<input type="text" data-tr-name maxlength="40" autocomplete="off" spellcheck="false" placeholder="Name, e.g. Rahul"></label>' +
      '<label class="tr-check"><input type="checkbox" data-tr-builds checked> Builds</label>' +
      '<label class="tr-check"><input type="checkbox" data-tr-service checked> Service</label>' +
      '<button type="submit" class="primary-pink-btn tr-add-btn">Ask</button>' +
    '</form>';
  }

  async function open() {
    var u = U(), d = D();
    if (!u || typeof u.dialog !== 'function') { toast('The dialog kit (ops-ui.js) is not loaded.', 'error'); return; }
    if (!d || typeof d.techRoster !== 'function') { toast('Restart Neo Service to manage technicians.', 'error'); return; }
    var body = document.createElement('div');
    body.className = 'tr-dlg';
    body.innerHTML = '<p class="tr-status" role="status">Loading the technicians…</p><div class="tr-addwrap"></div><div class="tr-listwrap"></div>';
    var state = { people: [], pending: [], decided: [], canManage: false, canApprove: false, approver: '', asking: null };
    var statusEl = body.querySelector('.tr-status');
    var say = function (msg, kind) { statusEl.textContent = msg || ''; statusEl.className = 'tr-status' + (kind ? ' is-' + kind : ''); };
    var paint = function () { body.querySelector('.tr-listwrap').innerHTML = listHtml(state); };
    var rule = function () {
      return state.canManage
        ? 'Ask to add or remove a technician who does not sign in. ' + (state.approver || 'The owner') + ' approves it in Super admin; nothing changes before that. People with a login are changed in Settings → People.'
        : 'Only a Builds or Service lead can ask to add or remove technicians.';
    };

    var load = async function () {
      try {
        var r = await d.techRoster();
        state.people = r.people || [];
        state.pending = Array.isArray(r.pending) ? r.pending : [];
        state.decided = Array.isArray(r.decided) ? r.decided : [];
        state.canManage = r.can_manage === true;
        state.canApprove = r.can_approve === true;
        state.approver = r.approver || '';
        var addWrap = body.querySelector('.tr-addwrap');
        if (state.canManage && !addWrap.firstChild) addWrap.innerHTML = addHtml();
        paint();
        return true;
      } catch (e) {
        say(errText(e), 'err');
        return false;
      }
    };

    body.addEventListener('submit', async function (e) {
      if (!e.target.closest('[data-tr-add]')) return;
      e.preventDefault();
      if (busy) return;
      var nameIn = body.querySelector('[data-tr-name]');
      var name = String(nameIn.value || '').replace(/\s+/g, ' ').trim();
      var builds = body.querySelector('[data-tr-builds]').checked, service = body.querySelector('[data-tr-service]').checked;
      if (name.length < 2) { say('Type the technician’s name.', 'err'); nameIn.focus(); return; }
      if (!builds && !service) { say('Tick Builds, Service or both.', 'err'); return; }
      busy = true;
      var btn = body.querySelector('.tr-add-btn');
      btn.disabled = true;
      say('Asking…', '');
      try {
        await d.crewAdd(name, builds, service);
        nameIn.value = '';
        await load();
        say('Sent for approval. ' + name + ' is added once ' + (state.approver || 'the owner') + ' approves it.', 'ok');
      } catch (err) {
        say(errText(err), 'err');
      } finally {
        busy = false;
        btn.disabled = false;
      }
    });

    body.addEventListener('click', async function (e) {
      var t = e.target;
      var rm = t.closest('[data-tr-remove]');
      if (rm && !rm.disabled) { state.asking = rm.getAttribute('data-tr-remove'); paint(); return; }
      if (t.closest('[data-tr-no]')) { state.asking = null; paint(); return; }
      var cancel = t.closest('[data-tr-cancel]');
      var yes = t.closest('[data-tr-yes]');
      if ((!yes && !cancel) || busy) return;
      busy = true;
      (yes || cancel).disabled = true;
      try {
        if (yes) {
          var email = yes.getAttribute('data-tr-yes');
          var who = (state.people.filter(function (p) { return p.email === email; })[0] || {}).name || 'The technician';
          say('Asking…', '');
          await d.crewRemove(email);
          state.asking = null;
          await load();
          say('Sent for approval. ' + who + ' stays on the lists until ' + (state.approver || 'the owner') + ' approves it.', 'ok');
        } else {
          await d.crewRequestCancel(cancel.getAttribute('data-tr-cancel'));
          await load();
          say('Request taken back.', 'ok');
        }
      } catch (err) {
        state.asking = null;
        paint();
        say(errText(err), 'err');
      } finally {
        busy = false;
      }
    });

    await u.dialog({
      title: 'Technicians', sub: 'Who builds and service tickets can be given to.',
      body: body, okText: 'Done', cancelText: null, wide: true,
      onOpen: function () { load().then(function (ok) { if (ok) say(rule(), ''); }); }
    });
  }

  window.NeoTechRoster = { open: open };
})();
