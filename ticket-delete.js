/*
  Neo Service 1.20 — deleting an RMA ticket; 1.20.1 — and a Service ticket
  (owner, 1 Dec 2026).

  The owner deletes any ticket, with or without a reason. The people the owner
  named (server: ticket_deleters) delete from their own sign-in and must say
  why. Nothing is lost: the whole ticket is kept on the server, and only the
  owner sees the list and can put one back (History → Deleted).

  NeoTicketDelete
    open(t, info) → resolves true when the ticket was deleted. info: { kind:
                    'rma' | 'service', owner, label, customer, stage, warn: [] }
    openList()    → the owner's list of deleted tickets
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function U() { return window.NeoQcUI || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function errText(e) { var u = U(); return u && u.errText ? u.errText(e) : String((e && e.message) || e); }
  function rupees(v) { var c = window.NeoQcCatalog; return c && c.rupees ? c.rupees(v) : '₹' + v; }
  function when(iso) { var u = U(); return u && u.fmtDateTime ? u.fmtDateTime(iso) : String(iso || ''); }

  async function open(u, info) {
    var ui = U(), d = D();
    info = info || {};
    if (!ui || !d || !u) return false;
    var service = info.kind === 'service';
    var warn = (info.warn || []).slice();
    if (u.stage === 'with_vendor') warn.push('This part is at the service centre now.');
    if (u.fee_status === 'paid') warn.push('The customer has paid the handling fee.');
    if (u.stage === 'closed') warn.push('This ticket is finished. Deleting it takes it out of the customer’s history.');
    var node = document.createElement('div');
    node.innerHTML = '<p class="cd-muted" style="margin-bottom:12px;">' + esc([info.label, info.customer, info.stage].filter(Boolean).join(' · ')) + '</p>' +
      (warn.length ? '<div class="sb-warn" style="margin-bottom:12px;">' + warn.map(esc).join('<br>') + '</div>' : '') +
      '<p class="cd-muted" style="margin-bottom:12px;">It goes from every screen, with its ' + (service ? 'items, photos, quotes, payments' : 'photos') + ' and history, and its tracking link stops working. ' + (info.owner ? 'You can put it back from History.' : 'The owner sees who deleted it and why, and can put it back.') + '</p>' +
      '<label class="ops-field"><span>' + (info.owner ? 'Why? (optional)' : 'Why is it deleted?') + '</span><textarea id="td-why" rows="3" maxlength="500" placeholder="Entered twice, wrong customer, a test…"></textarea></label>';
    var gone = false;
    await ui.dialog({ title: 'Delete ' + (u.public_code || 'this ticket'), body: node, okText: 'Delete the ticket', danger: true,
      onOk: async function (root) {
        var why = String(root.querySelector('#td-why').value || '').replace(/\s+/g, ' ').trim();
        if (!info.owner && why.length < 5) return 'Write why this ticket is deleted.';
        try { await (service ? d.deleteJob(u.id, why || null) : d.deleteRma(u.id, why || null)); } catch (e) { return errText(e); }
        gone = true;
        return true;
      } });
    if (gone) toast((u.public_code || 'The ticket') + ' was deleted.', 'success');
    return gone;
  }

  async function openList() {
    var ui = U(), d = D();
    if (!ui || !d || !d.deletedTickets) return;
    var node = document.createElement('div');
    node.innerHTML = '<div class="td-list" id="td-list"><p class="cd-muted">Loading…</p></div>';
    var rows = [];
    var paint = function () {
      var host = node.querySelector('#td-list');
      host.innerHTML = rows.length ? rows.map(function (r) {
        var paid = Number(r.paid) || 0;
        return '<div class="td-row"><div><b>' + esc(r.public_code || '') + '</b> ' + esc([r.kind === 'service' ? 'Service' : 'RMA', r.label, r.customer_name].filter(Boolean).join(' · ')) +
          '<p>' + esc('Deleted ' + when(r.deleted_at) + ' by ' + (r.deleted_by_name || r.deleted_by)) + '</p><p>' + esc(r.reason || 'No reason given') + '</p>' +
          (paid > 0 ? '<p class="td-paid">' + esc(rupees(paid) + ' was paid on it') + '</p>' : '') + '</div>' +
          (r.restored_at ? '<span class="sb-tag ok">Restored ' + esc(when(r.restored_at)) + '</span>' : '<button type="button" class="secondary-btn sv2-small" data-td="' + esc(r.id) + '">Restore</button>') + '</div>';
      }).join('') : '<p class="cd-muted">No ticket has been deleted.</p>';
    };
    node.addEventListener('click', async function (e) {
      var b = e.target.closest('[data-td]');
      if (!b || b.disabled) return;
      b.disabled = true; b.textContent = 'Restoring…';
      try {
        var res = await d.restoreTicket(b.getAttribute('data-td'));
        rows.forEach(function (r) { if (String(r.id) === b.getAttribute('data-td')) r.restored_at = new Date().toISOString(); });
        toast((res && res.public_code ? res.public_code : 'The ticket') + ' is back.', 'success');
        paint();
      } catch (x) { b.disabled = false; b.textContent = 'Restore'; toast('Not restored: ' + errText(x), 'error'); }
    });
    var p = ui.dialog({ title: 'Deleted tickets', sub: 'Only you see this', body: node, okText: 'Close', cancelText: null, wide: true });
    try { rows = await d.deletedTickets(); paint(); }
    catch (e) { node.querySelector('#td-list').innerHTML = '<p class="cd-muted">' + esc(errText(e)) + '</p>'; }
    await p;
  }

  window.NeoTicketDelete = { open: open, openList: openList };
})();
