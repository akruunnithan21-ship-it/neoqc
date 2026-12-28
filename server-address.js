/*
  server-address.js — which database Neo Service and Neo Probe use.

  One small public file on our own site (dashboard/server.json) names it, so
  moving every PC to another server, or back, is one change to that file and
  not a setting on each PC:

    { "url": "https://…", "anonKey": "…" }

  At start the app asks for the file and waits a moment only. No answer, or an
  answer that is not right → the address it remembered last time → the one built
  in (NEO_SERVER in main.js). So a site that is down never stops the app.
  While the app runs it looks again every few minutes. It never changes server
  in the middle of someone's work: onMoved says so, and a restart moves.

  The file decides where staff type their PINs. Only the addresses in ALLOWED
  are ever accepted, whatever the file says.

  An address the owner typed in Settings on one PC wins over this (app.js,
  currentServer).
*/
'use strict';

const fs = require('fs');

const POINTER_URL = 'https://service.neotokyo.in/server.json';
const ALLOWED = ['https://ggsxkhenzdhaachubrsc.supabase.co', 'https://db.neotokyo.in'];

// The file's contents → { url, anonKey }, or null when it cannot be used.
function readServer(text, allowed) {
  let j;
  try { j = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return null; }
  if (!j || typeof j.url !== 'string' || typeof j.anonKey !== 'string') return null;
  const url = j.url.trim().replace(/\/+$/, '');
  const anonKey = j.anonKey.trim();
  if ((allowed || ALLOWED).indexOf(url) === -1 || !/^[\w.-]{20,2000}$/.test(anonKey)) return null;
  return { url, anonKey };
}
const same = (a, b) => !!a && !!b && a.url === b.url && a.anonKey === b.anonKey;

/*
  opts: builtin { url, anonKey }, fetch, file (where to remember; none = do not),
        pointerUrl, allowed, log, onMoved(server), onBack()
*/
function createServerAddress(opts) {
  const allowed = opts.allowed || ALLOWED;
  const log = opts.log || { info() {}, warn() {} };
  let inUse = null, told = null, started = null;

  function remembered() {
    if (!opts.file) return null;
    try { return readServer(fs.readFileSync(opts.file, 'utf8'), allowed); } catch (e) { return null; }
  }
  function remember(s) {
    if (!opts.file || same(s, remembered())) return;
    try {
      fs.writeFileSync(opts.file + '.new', JSON.stringify(s));
      fs.renameSync(opts.file + '.new', opts.file);
    } catch (e) { log.warn('[server] could not remember the address: ' + e.message); }
  }
  async function ask() {
    const stop = new AbortController();
    const t = setTimeout(() => stop.abort(), 15000);
    try {
      const r = await opts.fetch(opts.pointerUrl || POINTER_URL, { cache: 'no-store', redirect: 'error', credentials: 'omit', signal: stop.signal });
      if (!r.ok) { log.info('[server] no address file (' + r.status + ')'); return null; }
      const s = readServer(await r.text(), allowed);
      if (!s) { log.warn('[server] the address file is not usable, ignored'); return null; }
      remember(s);
      return s;
    } catch (e) { log.info('[server] address file not reached: ' + (e && e.message)); return null; }
    finally { clearTimeout(t); }
  }
  // Say it once for each new address. If it goes back, onBack takes that away.
  function compare(s) {
    if (!s || !inUse) return;
    if (same(s, inUse)) { if (told) { told = null; if (opts.onBack) opts.onBack(); } return; }
    if (same(s, told)) return;
    told = s;
    log.info('[server] the database has moved to ' + s.url + '; a restart is needed');
    if (opts.onMoved) opts.onMoved(s);
  }

  return {
    // The address for this run. Every caller gets the same answer until a restart.
    start(waitMs) {
      if (!started) {
        started = new Promise((resolve) => {
          const settle = (s) => {
            if (inUse) return;
            inUse = s || remembered() || opts.builtin;
            log.info('[server] using ' + inUse.url);
            resolve(inUse);
          };
          const t = setTimeout(() => settle(null), waitMs == null ? 3000 : waitMs);
          ask().then((s) => { clearTimeout(t); settle(s); compare(s); });   // a late answer is still compared
        });
      }
      return started;
    },
    // For a window that was still loading when onMoved spoke.
    moved() { return !!told; },
    async recheck() { await this.start(); compare(await ask()); }
  };
}

module.exports = { createServerAddress, readServer, ALLOWED, POINTER_URL };
