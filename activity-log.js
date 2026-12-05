/*
  Neo Service 1.22 — the activity log, page side.

  NeoActivity.log(kind, summary, detail?, ticketId?) writes one event: who is
  signed in, and (filled in by the main process, activity-main.js) when, the
  PC's name, its Windows user and the app version. The main process keeps the
  queue on disk; this file sends it to the server in batches of 200 (rpc
  app_activity_add, server v2.20) every 30 seconds, a few seconds after
  anything important, and at sign-out. Until v2.20 is on the server the
  events simply wait on the PC (and are in main.log).

  Kinds: app-start, app-quit (main process), sign-in, sign-out, screen,
  ticket-open, ticket-save, ticket (the build's own event log: status,
  timer, sign-off, flags, owner corrections), bench, forge, port, report,
  timer-left.

  window.NeoActivity = { log, flush, signedIn, signingOut, device, pending }
*/
(function () {
  'use strict';
  var ipc = null;
  try { ipc = require('electron').ipcRenderer; } catch (e) { ipc = null; }

  var SOON = { 'sign-in': 1, 'sign-out': 1, 'ticket-save': 1, bench: 1, forge: 1, report: 1, 'timer-left': 1, port: 1 };
  function me() { try { return typeof currentProfile !== 'undefined' ? currentProfile : null; } catch (e) { return null; } }

  function log(kind, summary, detail, ticketId) {
    if (!ipc) return;
    var p = me();
    try {
      ipc.send('activity:add', {
        kind: String(kind || 'event'),
        summary: String(summary == null ? '' : summary).slice(0, 400),
        detail: detail && typeof detail === 'object' ? detail : null,
        ticket_id: ticketId || null,
        who_email: (p && p.email) || null,
        who_name: (p && (p.full_name || p.email)) || null
      });
    } catch (e) { /* the log never stops the app */ }
    if (SOON[kind]) soon();
  }

  var busy = false, backoffUntil = 0, timer = null;
  async function flush() {
    if (!ipc || busy || Date.now() < backoffUntil) return false;
    var D = window.NeoQcData;
    if (!D || typeof D.activityAdd !== 'function' || !me()) return false;
    busy = true;
    try {
      for (var round = 0; round < 10; round++) {
        var batch = await ipc.invoke('activity:take', 200);
        if (!batch || !batch.length) break;
        await D.activityAdd(batch);
        ipc.send('activity:sent', batch.map(function (e) { return e.id; }));
        if (batch.length < 200) break;
      }
      return true;
    } catch (e) {
      var m = String((e && e.message) || e);
      // No v2.20 on the server yet, or offline: try again later; nothing is lost.
      backoffUntil = Date.now() + (/app_activity_add|function|schema cache|PGRST202|does not exist/i.test(m) ? 15 * 60000 : 2 * 60000);
      return false;
    } finally { busy = false; }
  }
  function soon() { clearTimeout(timer); timer = setTimeout(flush, 3000); }
  setInterval(flush, 30000);

  // Once per person per start of the app: "Signed in" from the login form,
  // "Opened the app, still signed in" when the session carried over.
  var lastSigned = null;
  function signedIn(profile, fresh) {
    if (!profile || !profile.id || lastSigned === profile.id) return;
    lastSigned = profile.id;
    log('sign-in', fresh ? 'Signed in' : 'Opened the app, still signed in', { tier: profile.tier != null ? profile.tier : null, designation: profile.designation || null });
    backoffUntil = 0;
    soon();
  }
  // Written and sent before the session ends (sending needs the session).
  async function signingOut() {
    log('sign-out', 'Signed out');
    lastSigned = null;
    backoffUntil = 0;
    try { await Promise.race([flush(), new Promise(function (r) { setTimeout(r, 2500); })]); } catch (e) { /* the queue keeps it */ }
  }

  function device() { return ipc ? ipc.invoke('app:device') : Promise.resolve(null); }
  function pending() { return ipc ? ipc.invoke('activity:count') : Promise.resolve(0); }

  window.NeoActivity = { log: log, flush: flush, signedIn: signedIn, signingOut: signingOut, device: device, pending: pending };
})();
