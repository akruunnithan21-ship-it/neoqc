/*
  Neo Service 1.22 — the activity log, main-process side.

  Owner, 4 Dec 2026: "make it sure that i get the complete logs of what is
  happening and which pc the neo service software is being installed in,
  logged in time, and what they are doing so that i can prevent errors and
  mistakes in the qc report like this mess up a new technician did."

  • Every copy of Neo Service gets an id of its own at its first start
    (userData/activity/device.json), sent with each event together with the
    Windows computer name, the Windows user and the app version.
  • Events wait in userData/activity/queue.jsonl (one line each, appended at
    once, so a crash loses nothing) until the page sends them to the server
    (rpc app_activity_add, server v2.20) and says which went through.
  • Each event is also a line in main.log ("[activity] …"), so the PC's own
    log tells the same story.

  require('./activity-main')({ app, log }) → { device, add, take, sent, count }
*/
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const MAX_QUEUE = 5000;

module.exports = function activityMain({ app, log }) {
  const dir = path.join(app.getPath('userData'), 'activity');
  const qFile = path.join(dir, 'queue.jsonl');
  const devFile = path.join(dir, 'device.json');
  let dev = null;
  let queue = null;

  function ensureDir() { try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* exists */ } }

  function device() {
    if (dev) return dev;
    ensureDir();
    let id = null, since = null;
    try { const j = JSON.parse(fs.readFileSync(devFile, 'utf8')); id = j.id || null; since = j.createdAt || null; } catch (e) { /* first start */ }
    if (!id) {
      id = 'pc_' + crypto.randomUUID();
      since = new Date().toISOString();
      try { fs.writeFileSync(devFile, JSON.stringify({ id, createdAt: since, pc: os.hostname() })); } catch (e) { log.warn('[activity] could not keep this PC\'s id:', e.message); }
    }
    let user = null;
    try { user = os.userInfo().username; } catch (e) { /* no user info */ }
    let osName = '';
    try { osName = (os.version ? os.version() : os.type()) + ' ' + os.release(); } catch (e) { /* ignore */ }
    dev = { deviceId: id, since, pc: os.hostname(), windowsUser: user, os: osName, version: app.getVersion() };
    return dev;
  }

  function load() {
    if (queue) return queue;
    queue = [];
    let raw = '';
    try { raw = fs.readFileSync(qFile, 'utf8'); } catch (e) { return queue; }
    raw.split('\n').forEach((line) => {
      if (!line.trim()) return;
      try { const e = JSON.parse(line); if (e && e.id) queue.push(e); } catch (e) { /* a half-written line */ }
    });
    if (queue.length > MAX_QUEUE) { queue = queue.slice(-MAX_QUEUE); rewrite(); }
    return queue;
  }
  function rewrite() {
    ensureDir();
    try {
      const tmp = qFile + '.tmp';
      fs.writeFileSync(tmp, queue.map(e => JSON.stringify(e)).join('\n') + (queue.length ? '\n' : ''));
      fs.renameSync(tmp, qFile);
    } catch (e) { log.warn('[activity] could not save the queue:', e.message); }
  }

  const clip = (v, n) => (v == null ? null : String(v).slice(0, n));
  function add(e) {
    load();
    const d = device();
    e = e || {};
    let detail = e.detail && typeof e.detail === 'object' && !Array.isArray(e.detail) ? e.detail : null;
    try { if (detail && JSON.stringify(detail).length > 6000) detail = { note: 'detail too large to keep' }; } catch (x) { detail = null; }
    const ev = {
      id: 'ev_' + crypto.randomUUID(),
      at: new Date().toISOString(),
      device_id: d.deviceId, pc: d.pc, windows_user: d.windowsUser, version: d.version,
      who_email: clip(e.who_email, 200), who_name: clip(e.who_name, 120),
      kind: clip(e.kind || 'event', 40), ticket_id: clip(e.ticket_id, 80),
      summary: clip(e.summary || '', 400), detail
    };
    queue.push(ev);
    ensureDir();
    try { fs.appendFileSync(qFile, JSON.stringify(ev) + '\n'); } catch (x) { log.warn('[activity] could not write an event:', x.message); }
    if (queue.length > MAX_QUEUE + 500) { queue = queue.slice(-MAX_QUEUE); rewrite(); }
    try { log.info(`[activity] ${ev.kind} · ${ev.who_name || ev.who_email || 'not signed in'} · ${ev.summary}${ev.ticket_id ? ' · ' + ev.ticket_id : ''}`); } catch (x) { /* ignore */ }
    return ev;
  }

  function take(n) { load(); return queue.slice(0, Math.max(1, Math.min(200, Number(n) || 200))); }
  function sent(ids) {
    load();
    const s = new Set(Array.isArray(ids) ? ids : []);
    if (!s.size) return;
    const before = queue.length;
    queue = queue.filter(e => !s.has(e.id));
    if (queue.length !== before) rewrite();
  }
  function count() { load(); return queue.length; }

  return { device, add, take, sent, count };
};
