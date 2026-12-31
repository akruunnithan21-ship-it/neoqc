/*
  Neo Tokyo Operations — the data layer for Service and RMA (window.NeoQcData).

  THE ONLY FILE THAT TALKS TO SUPABASE FOR SERVICE OR RMA. Screens read the
  caches here and write through the functions here, never through
  supabaseClient directly. That is what lets four modules (service board,
  intake, RMA, Overview) agree about what is open without each keeping its own
  copy, and what lets demo mode be read-only in exactly one place.

  Loaded after app.js, modules.js and ops-ui.js. Uses supabaseClient and
  currentProfile from app.js's script scope (they are `let` globals, so they
  are read through typeof guards, like service.js always has).

  HOW WRITES WORK
  - Every state change is an RPC (service_move, rma_dispatch, …) that changes
    the row and writes its event in ONE transaction. Plain column edits
    (updateJob, updateItem, updateRma) send only the columns that actually
    differ from what is cached — two people editing different fields of the
    same ticket must not overwrite each other — and never a jsonb column.
  - After a write the cache is updated from what the SERVER returned (or
    re-read when an RPC returns less than a row), never from what we sent.
  - In demo mode every write rejects with Error('DEMO_READONLY') before
    anything leaves the PC. Fixture data is never written to Supabase.
    Build tickets are the one exception: demo mode only fills the Service and
    RMA screens with practice tickets, and builds are always real, so the
    work-queue calls that act on a build (and buildQueueSend) still go to the
    server — see liveWritable() and THE WORK QUEUE below.
  - Failures reject with an Error whose message the UI turns into a sentence
    with NeoQcUI.errText(). Nothing here swallows a failed write.

  HOW READS STAY FRESH
  - One load of everything on first use (ensureLoaded), then realtime on
    service_jobs, service_items, rma_cases, rma_intakes and work_alerts — one
    channel per table, so a table missing on a not-yet-migrated database
    cannot take the others down with it.

  THE WORK QUEUE (v1.11, sql/work-queue.sql)
  - workQueue() is the source of truth for the queue screen; nothing of it is
    cached here. Every work_* write emits 'work'; a service result also
    refreshes that job in the cache. workTick() never throws.
  - Demo mode: the service side is practice data (read-only, built from the
    demo jobs); the build side stays live. workQueue() merges the real build
    items and build alerts into the demo feed, and build claims, offers,
    answers, hand-backs, queue history, queue sends and build-alert dismissals
    work as normal. A real build made on a demo PC must still reach the floor
    (owner decisions §0.1 / §0.3).
  - The server clock: workOffsetMs() is (server now − this PC's now) from the
    last work_queue / work_team answer, for every offer countdown.
  - A local write is protected for the length of any snapshot that was
    already in flight when it happened, so a slow reload cannot snap a ticket
    back to where it was before the user moved it.
*/
(function () {
  'use strict';

  var BUCKET = 'service-media';
  var DEMO_KEY = 'neo_demo_ops';
  var DAY = 86400000;
  var WINDOW_MS = 2 * DAY;            // closed rows stay in the caches this long
  var READ_MS = 20000;
  var WRITE_MS = 30000;
  var UPLOAD_MS = 180000;
  var GEO_MS = 3000;
  var MAX_FILE = 15 * 1024 * 1024;
  var MAX_SIDE = 2048;
  var JPEG_Q = 0.85;
  var CHUNK = 80;                     // ids per `in.(…)` filter; keeps URLs short
  var SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
  var DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
  var NAIVE_LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
  var ISO_LIKE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

  // ── vocab the writes check before calling (the server checks again) ───────
  var PRIORITIES = ['low', 'normal', 'high', 'urgent'];
  var FIELD_KINDS = ['punch_in', 'punch_out', 'left_base', 'arrived', 'departed', 'note', 'photo'];
  var FIELD_OUTCOMES = ['done', 'revisit_needed', 'parts_needed', 'customer_absent'];
  var VENDOR_RESULTS = ['replaced', 'repaired', 'credit_note', 'rejected', 'lost', 'shipped_to_customer'];
  var FEE_STATUSES = ['n_a', 'quoted', 'accepted', 'paid', 'waived'];
  var SHIP_MODES = ['courier', 'hand_delivery', 'vendor_pickup', 'bus_parcel'];
  // Every stage rma_release_hold can send a ticket to. Which of them fits the
  // ticket's type (in-store: ready / in_service; on-site: revisit_needed /
  // work_done) is the server's check, so the two lists can't drift apart.
  var RELEASE_TARGETS = ['ready', 'in_service', 'revisit_needed', 'work_done'];
  var MEDIA_ROLES = ['condition', 'serial_label', 'invoice', 'damage', 'packing', 'unboxing',
                     'during', 'after', 'vendor_doc', 'return_condition', 'other',
                     'submission', 'job_sheet', 'delivery_doc',   // 1.15 (v2.11)
                     'note'];                                     // 1.16 (v2.12): a photo taken for a note
  var PDF_ROLES = ['invoice', 'vendor_doc', 'job_sheet', 'delivery_doc'];
  var PRIVATE_ROLES = ['invoice', 'serial_label', 'vendor_doc', 'job_sheet', 'delivery_doc'];
  var INTAKE_PHASE_ROLES = ['condition', 'serial_label', 'invoice', 'unboxing', 'damage', 'packing'];
  var MODULES = ['service', 'rma', 'qc', 'neohr'];
  var ROLES = ['desk', 'tech', 'lead'];

  // Columns that only an RPC may change (stage moves, assignment, priority,
  // identity, audit). updateJob refuses them so a screen cannot quietly
  // bypass the stale check, the events or the claim rules.
  var JOB_RPC_ONLY = {
    id: 1, public_code: 1, stage: 1, stage_since: 1, assignee: 1, assignee_email: 1, assigned_via: 1,
    assigned_at: 1, assign_reason: 1, queued_at: 1, priority: 1, priority_reason: 1, priority_set_by: 1,
    suggested_tech_email: 1, suggest_reason: 1, model_version: 1, client_request_id: 1, created_at: 1,
    created_by_email: 1, created_by_name: 1, closed_at: 1, closed_by: 1, ready_at: 1, outcome: 1,
    converted_from: 1, service_type: 1, customer_id: 1, visit_count: 1, job_kind: 1, updated_at: 1,
    // Follows service_secrets (sql/service-v2.1.sql); the server ignores a
    // direct write, so refusing it here just says so sooner.
    has_device_password: 1
  };
  // jsonb columns are written once, at creation. A read-modify-write of a
  // jsonb blob is how two machines erase each other's edits.
  var JSONB_COLS = { intake: 1, details: 1, subject: 1, meta: 1 };
  var ITEM_FIXED = { id: 1, job_id: 1, serial_norm: 1, created_at: 1, created_by: 1, is_primary: 1 };
  // Exactly the column grant on rma_cases (SPEC §2.6). data_handling is
  // SPEC-AMENDMENTS A11's new column. SPEC-GAP: A11 does not say how it is
  // written; it is a plain column edit here, and the server must grant it.
  var UNIT_EDITABLE = {
    brand: 1, model: 1, serial: 1, fault: 1, diagnosed_by: 1, our_finding: 1, owner_name: 1, owner_phone: 1,
    purchase_source: 1, invoice_no: 1, purchase_date: 1, build_ticket_id: 1, vendor_id: 1, vendor_rma_no: 1,
    expected_back_at: 1, return_method: 1, return_address: 1, data_handling: 1,
    // 1.15 (v2.11): choosing the return method confirms it; the warranty date
    // can be corrected. Every other step fact goes through rma_step.
    return_confirmed: 1, warranty_until: 1
  };
  var INTAKE_EDITABLE = {
    sender_name: 1, sender_phone: 1, inbound_courier: 1, inbound_awb: 1, return_method: 1, return_address: 1, notes: 1
  };
  // timestamptz columns: a date-only value means a working day (18:00 local),
  // a chase date the morning (10:00, as the v1.9.11 move box did), and a
  // naive datetime-local value is LOCAL wall time.
  var TS_COLS = {
    promised_at: 18, needed_by: 18, window_start: 18, window_end: 18, visit_start: 18, visit_end: 18,
    remote_consent_at: 18, received_at: 18, next_chase_at: 10, expected_back_at: 10, advance_at: 18
  };

  // ── state ──────────────────────────────────────────────────────────────────
  var jobsById = {}, jobsList = null;
  var itemById = {}, itemsByJob = {};
  var unitById = {}, unitsList = null;
  var intakeById = {};
  var vendorById = {}, vendorList = null;
  // 1.15 (v2.11): the centre directory — brands and routes (brand + part type
  // + model → centre). Empty until the server has v2.11.
  var brandList = [], routeList = [];
  // 1.16 (v2.13): QC after a service. Empty until the server has v2.13.
  var qcList = [];
  // 1.18 (v2.15): the customer contact log. contactState: 'unknown' until the
  // first read, then 'on' or 'off' (a server without v2.15).
  var contactById = {}, contactState = 'unknown';
  // 1.19 (v2.16): questions asked for a customer: customer_questions (repairs
  // and warranty parts) and ticket_queries (builds), in one shape.
  var questionByKey = {}, questionState = 'unknown';
  var staffList = [], techList = [];
  var accessData = null;
  var mediaById = {};
  var demoData = null;                 // { events, rma_events, media } while demo is on
  var writeStamp = {};                 // 'job:<id>' | 'item:<id>' | 'unit:<id>' → ms of our last write
  var pinnedJobs = {}, pinnedUnits = {};   // fetched on purpose from outside the 2-day window
  var lastSnapshot = { jobs: 0, units: 0 };
  var seq = { jobs: 0, units: 0, vendors: 0, staff: 0, techs: 0 };
  var generation = 0;                  // bumps on sign-in change / demo switch; late answers are dropped
  var loadedFor = null;                // who the caches belong to ('demo' or a user id)
  var loadPromise = null;
  var loaded = false;
  var errorsByKind = {};
  var lastErr = null;
  var channels = [];
  var catchTimer = null, deltaBusy = false;
  var demoFlag = readDemoFlag();

  var readyResolve = null;
  var ready = new Promise(function (r) { readyResolve = r; });
  function resolveReady(st) { if (readyResolve) { var r = readyResolve; readyResolve = null; r(st); } }

  // ── environment ────────────────────────────────────────────────────────────
  function client() {
    try { return (typeof supabaseClient !== 'undefined' && supabaseClient) || null; } catch (e) { return null; }
  }
  function profile() {
    try { return (typeof currentProfile !== 'undefined' && currentProfile) || null; } catch (e) { return null; }
  }
  function uidOf(p) { return p ? String(p.id || p.email || '') : ''; }
  function myEmail() { var p = profile(); return p && p.email ? String(p.email) : null; }
  function myName() { var p = profile(); return p && p.full_name ? String(p.full_name) : null; }
  function UI() { return window.NeoQcUI || null; }
  function errText(e) {
    var u = UI();
    if (u && typeof u.errText === 'function') { try { return u.errText(e); } catch (x) { /* fall through */ } }
    return (e && e.message) ? String(e.message) : String(e);
  }
  function readDemoFlag() { try { return localStorage.getItem(DEMO_KEY) === '1'; } catch (e) { return false; } }
  function who() { return demoFlag ? 'demo' : uidOf(profile()); }

  function asError(x) {
    if (x instanceof Error) return x;
    var e = new Error((x && (x.message || x.error_description || x.error)) || String(x));
    if (x && typeof x === 'object') {
      if (x.code) e.code = x.code;
      if (x.details) e.details = x.details;
      if (x.hint) e.hint = x.hint;
      if (x.status || x.statusCode) e.status = x.status || x.statusCode;
    }
    return e;
  }

  // supabase-js has no request timeout. A write that hangs forever leaves a
  // button saying "Saving…" for ever; this says so instead. (The request may
  // still land, which is why every create carries an idempotency key and every
  // move a stale check.)
  function timed(thenable, ms, msg) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () {
        if (done) return;
        done = true;
        var e = new Error(msg || 'NEO_TIMEOUT: The server took too long to answer. Try again.');
        e.timeout = true;
        reject(e);
      }, ms);
      Promise.resolve(thenable).then(function (v) {
        if (done) return;
        done = true; clearTimeout(t); resolve(v);
      }, function (e) {
        if (done) return;
        done = true; clearTimeout(t); reject(e);
      });
    });
  }
  var WRITE_TIMEOUT_MSG = 'NEO_TIMEOUT: The server took too long to answer. Check whether the change went through before trying again.';

  async function rpc(name, params, ms) {
    var c = client();
    if (!c) throw new Error('NEO_OFFLINE: Not connected to the cloud. Try again once you are online.');
    // Only writes get the "check whether it went through" wording.
    var isWrite = !ms || ms === WRITE_MS;
    var r = await timed(c.rpc(name, params || {}), ms || WRITE_MS, isWrite ? WRITE_TIMEOUT_MSG : null);
    if (r && r.error) throw asError(r.error);
    return r ? r.data : null;
  }

  // Every write starts here.
  function writable() {
    if (demoFlag) throw new Error('DEMO_READONLY');
    return liveWritable();
  }
  // A write on a REAL build ticket. Demo mode is practice data for the
  // Service and RMA screens only — build tickets are never demo data — so
  // these skip the demo gate (and only these: every service / RMA / people
  // write goes through writable()).
  function liveWritable() {
    var c = client();
    if (!c) throw new Error('NEO_OFFLINE: Not connected to the cloud. Try again once you are online.');
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    return c;
  }
  function readable() {
    var c = client();
    if (!c) throw new Error('NEO_OFFLINE: Not connected to the cloud. Try again once you are online.');
    return c;
  }

  function requireId(id, what) {
    if (typeof id !== 'string' || !SAFE_ID.test(id)) {
      throw new Error('NEO_GATE: That ' + (what || 'record') + ' is not valid. Reopen it and try again.');
    }
    return id;
  }
  function idList(ids, what) {
    var list = (Array.isArray(ids) ? ids : [ids]).filter(function (x) { return x != null && x !== ''; });
    var seen = {}, out = [];
    list.forEach(function (x) { var s = String(x); if (!seen[s]) { seen[s] = true; out.push(requireId(s, what)); } });
    if (!out.length) throw new Error('NEO_GATE: Choose at least one ' + (what || 'record') + '.');
    return out;
  }
  function uniq(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (x) { if (x == null || x === '') return; var s = String(x); if (!seen[s]) { seen[s] = true; out.push(s); } });
    return out;
  }
  function clean(s) { if (s == null) return null; var t = String(s).trim(); return t ? t : null; }
  function need(s, msg) { var t = clean(s); if (!t) throw new Error('NEO_GATE: ' + msg); return t; }
  function toNum(v) {
    if (v == null || v === '') return null;
    var n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, ''));
    return isFinite(n) ? n : null;
  }
  function toInt(v) { var n = toNum(v); return n == null ? null : Math.trunc(n); }

  function uuid() {
    try { if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID(); } catch (e) { /* older engine */ }
    var b = new Uint8Array(16);
    try { (window.crypto || window.msCrypto).getRandomValues(b); }
    catch (e) { for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256); }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 0x100).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function randToken(n) {
    var abc = '0123456789abcdefghijklmnopqrstuvwxyz', out = '';
    var b = new Uint8Array(n);
    try { window.crypto.getRandomValues(b); } catch (e) { for (var i = 0; i < n; i++) b[i] = Math.floor(Math.random() * 256); }
    for (var j = 0; j < n; j++) out += abc[b[j] % 36];
    return out;
  }

  // The one phone rule (SPEC-AMENDMENTS A1'), the same as the SQL
  // norm_phone()/phone_ok() and ops-ui.js. Its source of truth is
  // NeoQcCatalog (shared/service-catalog.js); the copy below is identical and
  // only runs where the catalog is not loaded.
  //   normPhone: digits only; a leading 00 is dropped; 10 digits → 91 + d,
  //   11 digits starting with 0 → 91 + the last 10, anything else as it is.
  //   phoneOk (normalised): 12–15 digits, or 11 digits for Kuwait 965, Oman
  //   968, Bahrain 973 and Qatar 974 (a 3-digit code + 8 digits).
  var GULF_11 = ['965', '968', '973', '974'];
  function catalog() {
    var C = window.NeoQcCatalog;
    return (C && typeof C === 'object') ? C : null;
  }
  function normPhone(raw) {
    var C = catalog();
    if (C && typeof C.normPhone === 'function') { var v = C.normPhone(raw); return v == null ? '' : String(v); }
    var d = String(raw == null ? '' : raw).replace(/\D/g, '');
    if (d.slice(0, 2) === '00') d = d.slice(2);
    if (d.length === 10) return '91' + d;
    if (d.length === 11 && d.charAt(0) === '0') return '91' + d.slice(-10);
    return d;
  }
  function phoneOk(norm) {
    var C = catalog();
    if (C && typeof C.phoneOk === 'function') return !!C.phoneOk(norm);
    var n = String(norm == null ? '' : norm);
    if (!/^\d+$/.test(n)) return false;
    if (n.length >= 12 && n.length <= 15) return true;
    return n.length === 11 && GULF_11.indexOf(n.slice(0, 3)) !== -1;
  }

  function normTs(key, v) {
    if (v == null || v === '') return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString();
    if (typeof v === 'number') { var dn = new Date(v); return isNaN(dn.getTime()) ? null : dn.toISOString(); }
    var s = String(v).trim();
    var dm = DATE_ONLY.exec(s);
    if (dm) {
      var dd = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), TS_COLS[key] || 18, 0, 0);
      return isNaN(dd.getTime()) ? null : dd.toISOString();
    }
    var lm = NAIVE_LOCAL.exec(s);
    if (lm) {
      var dl = new Date(Number(lm[1]), Number(lm[2]) - 1, Number(lm[3]), Number(lm[4]), Number(lm[5]), Number(lm[6] || 0));
      return isNaN(dl.getTime()) ? null : dl.toISOString();
    }
    return s;                        // already carries an offset / Z
  }
  function normTsFields(obj) {
    var out = {};
    Object.keys(obj || {}).forEach(function (k) { out[k] = TS_COLS[k] ? normTs(k, obj[k]) : obj[k]; });
    return out;
  }

  // Do two values mean the same thing? Timestamps compare as instants (the
  // server answers +00:00, we send Z), '' equals null, arrays by content.
  function same(a, b) {
    if (a === b) return true;
    var an = (a == null || a === ''), bn = (b == null || b === '');
    if (Array.isArray(a) || Array.isArray(b)) {
      return JSON.stringify(Array.isArray(a) ? a : (an ? [] : [a])) === JSON.stringify(Array.isArray(b) ? b : (bn ? [] : [b]));
    }
    if (an || bn) return an && bn;
    if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
    if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
    if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
    var sa = String(a), sb = String(b);
    if (ISO_LIKE.test(sa) && ISO_LIKE.test(sb)) {
      var ta = Date.parse(sa), tb = Date.parse(sb);
      if (!isNaN(ta) && !isNaN(tb)) return ta === tb;
    }
    return sa === sb;
  }

  function diffAgainst(base, patch) {
    var out = {};
    Object.keys(patch || {}).forEach(function (k) {
      var v = patch[k];
      if (v === undefined) return;
      if (typeof v === 'string') { v = v.trim(); if (v === '') v = null; }
      if (!same(base ? base[k] : undefined, v)) out[k] = v;
    });
    return out;
  }

  // ── errors (for the screens to show) ───────────────────────────────────────
  var KIND_LABEL = {
    jobs: 'tickets', items: 'ticket items', units: 'RMA parts', intakes: 'RMA arrivals', vendors: 'vendors',
    staff: 'the staff list', techs: 'the technician list', access: 'module access', realtime: 'live updates',
    connection: 'data', demo: 'demo data', load: 'data'
  };
  function noteError(kind, e) {
    var msg = 'Could not load ' + (KIND_LABEL[kind] || kind) + ': ' + errText(e);
    errorsByKind[kind] = msg;
    lastErr = msg;
    console.warn('[ops-data] ' + msg);
  }
  function clearError(kind) {
    delete errorsByKind[kind];
    if (!Object.keys(errorsByKind).length) lastErr = null;
  }
  // A follow-up refresh after a SUCCESSFUL write failed. The write stands;
  // realtime will correct the cache; the screen does not need to alarm anyone.
  function quiet(kind) { return function (e) { console.warn('[ops-data] refresh of ' + kind + ' after a write failed:', e && e.message); }; }

  function status() {
    var errs = {};
    Object.keys(errorsByKind).forEach(function (k) { errs[k] = errorsByKind[k]; });
    return { ok: !Object.keys(errs).length, demo: demoFlag, errors: errs, lastError: lastErr };
  }

  // ── events ─────────────────────────────────────────────────────────────────
  var listeners = {};
  var pending = {};
  var emitTimer = null;
  // 'work': the work queue changed (any successful work_* write, a work_alerts
  // realtime row, a tick that moved something). Screens refetch workQueue().
  var ALL_EVENTS = ['jobs', 'items', 'units', 'intakes', 'vendors', 'staff', 'techs', 'access', 'work', 'qc', 'contacts', 'questions'];

  function emit(ev) {
    pending[ev] = true;
    if (!emitTimer) emitTimer = setTimeout(flush, 50);
  }
  function emitAll() { ALL_EVENTS.forEach(emit); }
  function flush() {
    emitTimer = null;
    var evs = Object.keys(pending);
    pending = {};
    evs.forEach(function (ev) {
      (listeners[ev] || []).slice().forEach(function (fn) {
        try { fn(ev); } catch (e) { console.warn('[ops-data] a "' + ev + '" listener failed:', e); }
      });
    });
    // '*' hears one call per flush with every event that fired.
    if (evs.length) {
      (listeners['*'] || []).slice().forEach(function (fn) {
        try { fn(evs); } catch (e) { console.warn('[ops-data] a "*" listener failed:', e); }
      });
    }
  }
  function on(ev, fn) {
    if (typeof fn !== 'function') return function () {};
    (listeners[ev] = listeners[ev] || []).push(fn);
    return function () { off(ev, fn); };
  }
  function off(ev, fn) {
    if (!listeners[ev]) return;
    listeners[ev] = listeners[ev].filter(function (f) { return f !== fn; });
  }
  function hasListeners() {
    return Object.keys(listeners).some(function (k) { return listeners[k].length > 0; });
  }

  // ── cache primitives ───────────────────────────────────────────────────────
  function inWindow(row, now) {
    if (!row) return false;
    if (row.stage !== 'closed') return true;
    var t = row.closed_at ? Date.parse(row.closed_at) : NaN;
    return !isNaN(t) && t >= (now || Date.now()) - WINDOW_MS;
  }

  function mergeJob(row, fromWrite) {
    if (!row || row.id == null) return;
    var id = String(row.id);
    // Merge rather than replace: a realtime UPDATE may omit unchanged large
    // values, and a missing key must not read as "cleared".
    jobsById[id] = jobsById[id] ? Object.assign({}, jobsById[id], row) : Object.assign({}, row);
    jobsList = null;
    if (fromWrite) writeStamp['job:' + id] = Date.now();
  }
  function dropJob(id) {
    if (!jobsById[id]) return false;
    delete jobsById[id];
    jobsList = null;
    Object.keys(itemById).forEach(function (iid) { if (itemById[iid].job_id === id) delete itemById[iid]; });
    delete itemsByJob[id];
    return true;
  }

  function sortItems(list) {
    return list.sort(function (a, b) {
      if (!!a.is_primary !== !!b.is_primary) return a.is_primary ? -1 : 1;
      var s = (Number(a.sort) || 0) - (Number(b.sort) || 0);
      if (s) return s;
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
  }
  function rebuildItemsIndex() {
    var idx = {};
    Object.keys(itemById).forEach(function (iid) {
      var it = itemById[iid];
      var j = String(it.job_id);
      (idx[j] = idx[j] || []).push(it);
    });
    Object.keys(idx).forEach(function (j) { sortItems(idx[j]); });
    itemsByJob = idx;
  }
  function mergeItem(row, fromWrite) {
    if (!row || row.id == null) return;
    var id = String(row.id);
    itemById[id] = itemById[id] ? Object.assign({}, itemById[id], row) : Object.assign({}, row);
    if (fromWrite) writeStamp['item:' + id] = Date.now();
    rebuildItemsIndex();
  }
  // Replace the items of these jobs with a fresh read, keeping anything we
  // wrote after the read began.
  function replaceItemsFor(jobIds, rows, started, prune) {
    var set = {};
    jobIds.forEach(function (j) { set[String(j)] = true; });
    Object.keys(itemById).forEach(function (iid) {
      var it = itemById[iid];
      var mine = (writeStamp['item:' + iid] || 0) > started;
      if (set[String(it.job_id)] && !mine) delete itemById[iid];
      else if (prune && !jobsById[String(it.job_id)] && !mine) delete itemById[iid];
    });
    (rows || []).forEach(function (r) {
      if (!r || r.id == null) return;
      var id = String(r.id);
      if ((writeStamp['item:' + id] || 0) > started && itemById[id]) return;
      itemById[id] = r;
    });
    rebuildItemsIndex();
  }

  function mergeUnit(row, fromWrite) {
    if (!row || row.id == null) return;
    var id = String(row.id);
    unitById[id] = unitById[id] ? Object.assign({}, unitById[id], row) : Object.assign({}, row);
    unitsList = null;
    if (fromWrite) writeStamp['unit:' + id] = Date.now();
  }
  function mergeIntake(row) {
    if (!row || row.id == null) return;
    var id = String(row.id);
    intakeById[id] = intakeById[id] ? Object.assign({}, intakeById[id], row) : Object.assign({}, row);
  }
  function mergeVendor(row) {
    if (!row || row.id == null) return;
    var id = String(row.id);
    vendorById[id] = vendorById[id] ? Object.assign({}, vendorById[id], row) : Object.assign({}, row);
    vendorList = null;
  }

  // Snapshot replace for jobs / units: what the server says now, except rows
  // we wrote after this read began and rows fetched on purpose (a closed
  // ticket an RMA part points at).
  function applySnapshot(map, rows, started, kind, pinned) {
    var next = {};
    (rows || []).forEach(function (r) { if (r && r.id != null) next[String(r.id)] = r; });
    Object.keys(map).forEach(function (id) {
      var mine = (writeStamp[kind + ':' + id] || 0) > started;
      if (mine) next[id] = map[id];
      else if (!next[id] && pinned[id]) next[id] = map[id];
    });
    return next;
  }

  function resetCaches() {
    generation++;
    unsubscribe();
    jobsById = {}; jobsList = null;
    itemById = {}; itemsByJob = {};
    unitById = {}; unitsList = null;
    intakeById = {};
    vendorById = {}; vendorList = null;
    brandList = []; routeList = [];
    qcList = [];
    contactById = {}; contactState = 'unknown';
    questionByKey = {}; questionState = 'unknown';
    staffList = []; techList = [];
    mediaById = {};
    demoData = null;
    quotesByJob = {};
    paymentsByJob = {};
    writeStamp = {};
    pinnedJobs = {}; pinnedUnits = {};
    lastSnapshot = { jobs: 0, units: 0 };
    errorsByKind = {};
    lastErr = null;
    loaded = false;
    loadPromise = null;
    loadSettled = false;
    loadedFor = null;
    demoBuildAlerts = {};
    emitAll();
  }

  // The caches belong to one person. A different person signing in on the
  // same PC must see nothing of the last one's customers, even for the
  // moment before their own load finishes.
  var revalidateQueued = false;
  function cacheValid() {
    if (demoFlag) return loadedFor === 'demo' || ensureSoon();
    var w = who();
    if (!w) return false;
    if (loadedFor === w) return true;
    return ensureSoon();
  }
  function ensureSoon() {
    if (!revalidateQueued && who()) {
      revalidateQueued = true;
      setTimeout(function () { revalidateQueued = false; ensureLoaded(); }, 0);
    }
    return false;
  }

  // ── reading from the server ────────────────────────────────────────────────
  async function fetchByIds(table, col, ids) {
    var c = readable();
    var list = uniq(ids);
    if (!list.length) return [];
    var chunks = [];
    for (var i = 0; i < list.length; i += CHUNK) chunks.push(list.slice(i, i + CHUNK));
    var results = await Promise.all(chunks.map(function (ch) {
      return timed(c.from(table).select('*').in(col, ch), READ_MS);
    }));
    var out = [];
    results.forEach(function (r) {
      if (r && r.error) throw asError(r.error);
      out = out.concat((r && r.data) || []);
    });
    return out;
  }

  // Open rows plus rows closed in the last two days, newest first, max 500.
  // If the combined filter is refused for any reason, fall back to the
  // v1.9.11 query and filter here, so the board never goes blank over a
  // filter-syntax disagreement.
  async function fetchWindow(table) {
    var c = readable();
    var since = new Date(Date.now() - WINDOW_MS).toISOString();
    var r = await timed(c.from(table).select('*')
      .or('stage.neq.closed,closed_at.gte."' + since + '"')
      .order('created_at', { ascending: false }).limit(500), READ_MS);
    if (r && !r.error) return r.data || [];
    var first = r && r.error;
    var r2 = await timed(c.from(table).select('*').order('created_at', { ascending: false }).limit(500), READ_MS);
    if (r2 && r2.error) throw asError(first || r2.error);
    var now = Date.now();
    return ((r2 && r2.data) || []).filter(function (row) { return inWindow(row, now); });
  }

  async function loadJobs(gen) {
    var my = ++seq.jobs;
    var started = Date.now();
    var rows = await fetchWindow('service_jobs');
    if (gen !== generation || my !== seq.jobs) return;
    jobsById = applySnapshot(jobsById, rows, started, 'job', pinnedJobs);
    jobsList = null;
    lastSnapshot.jobs = started;
    clearError('jobs');
    emit('jobs');
    try {
      var ids = Object.keys(jobsById);
      var items = await fetchByIds('service_items', 'job_id', ids);
      if (gen !== generation || my !== seq.jobs) return;
      replaceItemsFor(ids, items, started, true);
      clearError('items');
      emit('items');
    } catch (e) {
      if (gen === generation) noteError('items', e);
    }
  }

  async function loadUnits(gen) {
    var my = ++seq.units;
    var started = Date.now();
    var rows = await fetchWindow('rma_cases');
    if (gen !== generation || my !== seq.units) return;
    unitById = applySnapshot(unitById, rows, started, 'unit', pinnedUnits);
    unitsList = null;
    lastSnapshot.units = started;
    clearError('units');
    emit('units');
    try {
      var intakeIds = uniq(Object.keys(unitById).map(function (id) { return unitById[id].intake_id; }));
      var intakes = await fetchByIds('rma_intakes', 'id', intakeIds);
      if (gen !== generation) return;
      intakes.forEach(mergeIntake);
      clearError('intakes');
      emit('intakes');
      emit('units');
    } catch (e) {
      if (gen === generation) noteError('intakes', e);
    }
  }

  async function loadVendors(gen) {
    var my = ++seq.vendors;
    var c = readable();
    var r = await timed(c.from('rma_vendors').select('*').order('name'), READ_MS);
    if (r && r.error) throw asError(r.error);
    if (gen !== generation || my !== seq.vendors) return;
    vendorById = {};
    ((r && r.data) || []).forEach(mergeVendor);
    vendorList = null;
    // 1.15: brands and routes ride with the vendors. Before v2.11 is on the
    // server the tables do not exist: the directory is just empty then.
    try {
      var rb = await timed(c.from('rma_brands').select('*').order('name'), READ_MS);
      var rr = await timed(c.from('rma_routes').select('*').order('id'), READ_MS);
      if (gen !== generation || my !== seq.vendors) return;
      brandList = (rb && !rb.error && rb.data) || [];
      routeList = (rr && !rr.error && rr.data) || [];
    } catch (e) { brandList = []; routeList = []; }
    emit('vendors');
  }

  async function loadStaff(gen) {
    var my = ++seq.staff;
    var c = readable();
    // Everyone, not a designation filter: service work is spread across
    // several job titles and a keyword match would quietly drop somebody.
    var r = await timed(c.from('profiles').select('email, full_name, designation, active, tier, avatar_url').order('full_name'), READ_MS);
    if (r && r.error) throw asError(r.error);
    if (gen !== generation || my !== seq.staff) return;
    staffList = ((r && r.data) || []).filter(function (p) { return p && p.full_name; });
    emit('staff');
  }

  async function loadTechs(gen) {
    var my = ++seq.techs;
    var data = await rpc('service_tech_list', {}, READ_MS);
    if (gen !== generation || my !== seq.techs) return;
    techList = Array.isArray(data) ? data : [];
    emit('techs');
  }

  async function loadAccess(gen) {
    var M = window.NeoQcModules;
    var a = null;
    if (M && typeof M.access === 'function') {
      a = M.access();
      if (!a && typeof M.refreshAccess === 'function') a = await M.refreshAccess();
    } else {
      a = await rpc('my_modules', {}, 4000);
    }
    if (gen !== generation) return;
    accessData = a || null;
    emit('access');
  }

  // 1.16 (v2.13): QC jobs after a service, newest first. Before v2.13 the
  // table does not exist: the list is just empty, never an error banner.
  async function loadQc(gen) {
    var c = readable();
    var r = null;
    try { r = await timed(c.from('service_qc').select('*').order('requested_at', { ascending: false }).limit(200), READ_MS); }
    catch (e) { r = null; }
    if (gen !== generation) return;
    qcList = (r && !r.error && r.data) || [];
    emit('qc');
  }

  // 1.19 (v2.16). A server without it: builds' questions still load.
  function normQuestion(r) {
    return { key: 'q:' + r.id, kind: r.kind, ref_id: String(r.ref_id), question: r.question || '', answer: r.answer || null, status: r.status || 'open',
      asked_at: r.asked_at, asked_by: r.asked_by_name || '', answered_at: r.answered_at, answered_by: r.answered_by_name || '' };
  }
  function normQuery(r) {
    return { key: 'tq:' + r.id, kind: 'build', ref_id: String(r.ticket_id), question: r.question || '', answer: r.answer || null,
      status: r.status === 'resolved' ? 'closed' : r.answer ? 'answered' : 'open', asked_at: r.created_at, asked_by: r.raised_by || 'Sales', answered_at: r.answered_at || null, answered_by: r.answered_by || '' };
  }
  async function loadQuestions(gen) {
    var c = readable();
    var since = new Date(Date.now() - 120 * DAY).toISOString();
    var get = async function (b) { try { return await timed(b, READ_MS); } catch (e) { return null; } };
    var rs = await Promise.all([
      get(c.from('customer_questions').select('*').gte('asked_at', since).order('asked_at', { ascending: false }).limit(500)),
      get(c.from('ticket_queries').select('*').gte('created_at', since).order('created_at', { ascending: false }).limit(300))
    ]);
    if (gen !== generation) return;
    var next = {};
    var old = questionByKey;
    if (rs[0] && !rs[0].error) { questionState = 'on'; (rs[0].data || []).forEach(function (r) { var q = normQuestion(r); next[q.key] = q; }); }
    else if (rs[0] && rs[0].error && /customer_questions|PGRST205|42P01|schema cache/i.test(String(rs[0].error.code || '') + ' ' + String(rs[0].error.message || ''))) questionState = 'off';
    else Object.keys(old).forEach(function (k) { if (k.indexOf('q:') === 0) next[k] = old[k]; });
    if (rs[1] && !rs[1].error) (rs[1].data || []).forEach(function (r) { var q = normQuery(r); next[q.key] = q; });
    else Object.keys(old).forEach(function (k) { if (k.indexOf('tq:') === 0) next[k] = old[k]; });
    questionByKey = next;
    emit('questions');
  }

  // 1.18 (v2.15): what customers were told, the last 120 days. Before v2.15
  // the table does not exist: the Customer desk says so, nothing else breaks.
  // A read that failed for another reason keeps what we have.
  async function loadContacts(gen) {
    var c = readable();
    var r = null;
    try {
      r = await timed(c.from('customer_contacts').select('*').gte('at', new Date(Date.now() - 120 * DAY).toISOString())
        .order('at', { ascending: false }).limit(1000), READ_MS);
    } catch (e) { r = null; }
    if (gen !== generation) return;
    if (r && !r.error && Array.isArray(r.data)) {
      contactById = indexBy(r.data);
      contactState = 'on';
    } else if (r && r.error && /customer_contacts|PGRST205|42P01|schema cache/i.test(String(r.error.code || '') + ' ' + String(r.error.message || ''))) {
      contactById = {};
      contactState = 'off';
    }
    emit('contacts');
  }

  var LOADERS = { jobs: loadJobs, units: loadUnits, vendors: loadVendors, staff: loadStaff, techs: loadTechs, access: loadAccess, qc: loadQc, contacts: loadContacts, questions: loadQuestions };

  async function runKind(kind, gen) {
    try {
      await LOADERS[kind](gen);
      if (gen === generation) clearError(kind);
      return true;
    } catch (e) {
      if (gen === generation) noteError(kind, e);
      return false;
    }
  }

  async function loadAll(gen) {
    if (demoFlag) { loadDemo(); return Object.assign(status(), { anyOk: !!demoData }); }
    if (!client()) {
      noteError('connection', new Error('NEO_OFFLINE: Not connected to the cloud.'));
      return Object.assign(status(), { anyOk: false });
    }
    clearError('connection');
    var kinds = Object.keys(LOADERS);
    var res = await Promise.all(kinds.map(function (k) { return runKind(k, gen); }));
    if (gen !== generation) return Object.assign(status(), { anyOk: false, superseded: true });
    loaded = true;
    subscribe();
    startCatchUp();
    return Object.assign(status(), { anyOk: res.some(Boolean) });
  }

  // Kinds whose last read failed (items ride on jobs, arrivals on units).
  function failedKinds() {
    var out = Object.keys(LOADERS).filter(function (k) { return !!errorsByKind[k]; });
    if (errorsByKind.items && out.indexOf('jobs') === -1) out.push('jobs');
    if (errorsByKind.intakes && out.indexOf('units') === -1) out.push('units');
    return out;
  }
  // A network blip during the first load must not leave a screen empty until
  // the app restarts: opening the screen again (or the 90 s timer) retries
  // just what failed, at most every 15 s.
  var lastRetry = 0;
  async function retryFailed() {
    var kinds = failedKinds();
    if (!kinds.length || demoFlag || !client() || Date.now() - lastRetry < 15000) return status();
    lastRetry = Date.now();
    var gen = generation;
    await Promise.all(kinds.map(function (k) { return runKind(k, gen); }));
    return status();
  }

  // Idempotent. Resolves (never rejects) with { ok, demo, errors, lastError }.
  var loadSettled = false;
  function ensureLoaded() {
    var w = who();
    if (!w) {
      return Promise.resolve({ ok: false, demo: false, errors: { auth: 'Not signed in.' }, lastError: 'Not signed in.' });
    }
    if (loadedFor !== null && loadedFor !== w) resetCaches();
    if (loadPromise) return (loadSettled && failedKinds().length) ? retryFailed() : loadPromise;
    loadedFor = w;
    loadSettled = false;
    var gen = generation;
    var p = loadAll(gen).then(function (st) {
      if (gen === generation) loadSettled = true;
      resolveReady(st);
      // Nothing at all came back (offline, or every read failed): let the
      // next ensureLoaded() try again rather than caching the failure. Not in
      // demo: missing fixtures do not appear on a retry, and a screen that
      // calls ensureLoaded() from its change listener would spin.
      if (gen === generation && !demoFlag && !st.anyOk && !st.superseded && loadPromise === p) loadPromise = null;
      return st;
    }, function (e) {
      if (gen === generation) { noteError('load', e); loadSettled = true; }
      var st = status();
      resolveReady(st);
      if (gen === generation && loadPromise === p) loadPromise = null;
      return st;
    });
    loadPromise = p;
    return p;
  }

  // reload('jobs' | 'items' | 'units' | 'intakes' | 'vendors' | 'staff' |
  // 'techs' | 'access' | 'all'). Resolves with the status, never rejects.
  async function reload(kind) {
    if (!who()) return status();
    if (loadedFor !== who()) return ensureLoaded();
    var gen = generation;
    if (demoFlag) { loadDemo(); return status(); }
    if (!client()) { noteError('connection', new Error('NEO_OFFLINE: Not connected to the cloud.')); return status(); }
    var k = kind || 'all';
    if (k === 'items') k = 'jobs';
    if (k === 'intakes') k = 'units';
    if (k === 'all') {
      await Promise.all(Object.keys(LOADERS).map(function (x) { return runKind(x, gen); }));
    } else if (LOADERS[k]) {
      await runKind(k, gen);
    }
    return status();
  }

  // Re-read specific rows into the caches (also rows outside the window).
  async function fetchJobsInto(ids, fromWrite) {
    var list = uniq(ids);
    if (!list.length || !client()) return [];
    var gen = generation;
    var started = Date.now();
    var both = await Promise.all([fetchByIds('service_jobs', 'id', list), fetchByIds('service_items', 'job_id', list)]);
    if (gen !== generation) return both[0];
    var now = Date.now();
    both[0].forEach(function (r) {
      mergeJob(r, fromWrite);
      if (!inWindow(r, now)) pinnedJobs[String(r.id)] = true;
    });
    replaceItemsFor(list, both[1], started, false);
    emit('jobs');
    emit('items');
    return both[0];
  }

  async function refreshUnits(ids) {
    var list = uniq(ids);
    if (!list.length || !client()) return [];
    var gen = generation;
    var rows = await fetchByIds('rma_cases', 'id', list);
    if (gen !== generation) return rows;
    var now = Date.now();
    rows.forEach(function (r) {
      mergeUnit(r, true);
      if (!inWindow(r, now)) pinnedUnits[String(r.id)] = true;
    });
    emit('units');
    var intakeIds = uniq(rows.map(function (r) { return r.intake_id; }));
    if (intakeIds.length) {
      var ins = await fetchByIds('rma_intakes', 'id', intakeIds);
      if (gen !== generation) return rows;
      ins.forEach(mergeIntake);
      emit('intakes');
    }
    // A unit move can move its ticket (the RMA sync) or create one (a paid
    // repair), so the linked tickets are read back too.
    var jobIds = uniq(rows.map(function (r) { return r.service_job_id; })
      .concat(rows.map(function (r) { return r.followup_job_id; })));
    if (jobIds.length) await fetchJobsInto(jobIds, true);
    return rows;
  }

  // ── realtime ───────────────────────────────────────────────────────────────
  function onJobChange(payload) {
    if (payload.eventType === 'DELETE') {
      var oid = payload.old && payload.old.id;
      if (oid != null && dropJob(String(oid))) { emit('jobs'); emit('items'); }
      return;
    }
    if (!payload.new || payload.new.id == null) return;
    mergeJob(payload.new, false);
    emit('jobs');
  }
  function onItemChange(payload) {
    if (payload.eventType === 'DELETE') {
      var oid = payload.old && payload.old.id;
      if (oid != null && itemById[String(oid)]) { delete itemById[String(oid)]; rebuildItemsIndex(); emit('items'); }
      return;
    }
    if (!payload.new || payload.new.id == null) return;
    mergeItem(payload.new, false);
    emit('items');
  }
  var intakeFetchQueue = {};
  var intakeFetchTimer = null;
  function queueIntakeFetch(id) {
    if (!id || intakeById[id]) return;
    intakeFetchQueue[id] = true;
    if (intakeFetchTimer) return;
    intakeFetchTimer = setTimeout(function () {
      intakeFetchTimer = null;
      var ids = Object.keys(intakeFetchQueue);
      intakeFetchQueue = {};
      var gen = generation;
      fetchByIds('rma_intakes', 'id', ids).then(function (rows) {
        if (gen !== generation) return;
        rows.forEach(mergeIntake);
        emit('intakes'); emit('units');
      }, quiet('intakes'));
    }, 300);
  }
  function onUnitChange(payload) {
    if (payload.eventType === 'DELETE') {
      var oid = payload.old && payload.old.id;
      if (oid != null && unitById[String(oid)]) { delete unitById[String(oid)]; unitsList = null; emit('units'); }
      return;
    }
    if (!payload.new || payload.new.id == null) return;
    mergeUnit(payload.new, false);
    queueIntakeFetch(payload.new.intake_id);
    emit('units');
  }
  function onIntakeChange(payload) {
    if (payload.eventType === 'DELETE') {
      var oid = payload.old && payload.old.id;
      if (oid != null && intakeById[String(oid)]) { delete intakeById[String(oid)]; emit('intakes'); emit('units'); }
      return;
    }
    if (!payload.new || payload.new.id == null) return;
    mergeIntake(payload.new);
    emit('intakes');
    emit('units');
  }
  // sql/work-queue.sql publishes work_alerts (RLS: leads of that item's kind
  // only). Nothing is cached here: a row is a nudge to refetch workQueue().
  function onWorkAlertChange() { emit('work'); }
  function onQuestionChange(payload) {
    if (!payload.new || payload.new.id == null) return;
    var q = normQuestion(payload.new);
    questionByKey[q.key] = q;
    emit('questions');
  }
  function onQueryChange(payload) {
    if (payload.eventType === 'DELETE') { if (payload.old && payload.old.id) delete questionByKey['tq:' + payload.old.id]; emit('questions'); return; }
    if (!payload.new || payload.new.id == null) return;
    var q = normQuery(payload.new);
    questionByKey[q.key] = q;
    emit('questions');
  }
  function onContactChange(payload) {
    if (payload.eventType === 'DELETE' || !payload.new || payload.new.id == null) return;
    contactById[String(payload.new.id)] = payload.new;
    contactState = 'on';
    emit('contacts');
  }

  var REALTIME = [
    ['service_jobs', onJobChange],
    ['service_items', onItemChange],
    ['rma_cases', onUnitChange],
    ['rma_intakes', onIntakeChange],
    ['work_alerts', onWorkAlertChange],
    ['customer_contacts', onContactChange],
    ['customer_questions', onQuestionChange],
    ['ticket_queries', onQueryChange]
  ];

  function subscribe() {
    var c = client();
    if (!c || demoFlag || channels.length || typeof c.channel !== 'function') return;
    var gen = generation;
    REALTIME.forEach(function (t) {
      try {
        var joins = 0;
        var ch = c.channel('ops-' + t[0] + '-' + gen)
          .on('postgres_changes', { event: '*', schema: 'public', table: t[0] }, function (payload) {
            if (gen !== generation || !payload) return;
            try { t[1](payload); } catch (e) { console.warn('[ops-data] realtime ' + t[0] + ' handler failed:', e); }
          })
          .subscribe(function (st, err) {
            if (gen !== generation) return;
            if (st === 'SUBSCRIBED') {
              joins++;
              // A re-join after a dropped socket: anything that changed while
              // we were away was never delivered, so catch up once.
              if (joins > 1) deltaSync();
            } else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') {
              console.warn('[ops-data] live updates for ' + t[0] + ' are not available (' + st + ')' + (err && err.message ? ': ' + err.message : ''));
            }
          });
        channels.push(ch);
      } catch (e) {
        console.warn('[ops-data] could not subscribe to ' + t[0] + ':', e && e.message);
      }
    });
  }

  function unsubscribe() {
    var c = client();
    channels.forEach(function (ch) {
      try { if (c && typeof c.removeChannel === 'function') c.removeChannel(ch); else if (ch && ch.unsubscribe) ch.unsubscribe(); }
      catch (e) { /* already gone */ }
    });
    channels = [];
  }

  // SPEC-GAP: the spec relies on realtime alone. A table left out of the
  // realtime publication, or a socket that dropped without a re-join, would
  // leave the board silently stale, so every 90 s (only while the window is
  // visible and a screen is listening) rows UPDATED in the last ten minutes
  // are merged in. Small reads, never a full reload.
  function startCatchUp() {
    if (catchTimer) return;
    catchTimer = setInterval(function () {
      if (demoFlag || !loaded) return;
      try { if (document.visibilityState === 'hidden') return; } catch (e) { /* no document */ }
      if (!hasListeners()) return;
      if (failedKinds().length) retryFailed();
      deltaSync();
    }, 90000);
  }

  async function deltaSync() {
    if (deltaBusy || demoFlag || !loaded) return;
    var c = client();
    if (!c) return;
    deltaBusy = true;
    var gen = generation;
    try {
      var started = Date.now();
      var sinceJ = new Date((lastSnapshot.jobs || started) - 10 * 60000).toISOString();
      var sinceU = new Date((lastSnapshot.units || started) - 10 * 60000).toISOString();
      var rs = await Promise.all([
        timed(c.from('service_jobs').select('*').gte('updated_at', sinceJ).order('updated_at', { ascending: false }).limit(200), READ_MS),
        timed(c.from('rma_cases').select('*').gte('updated_at', sinceU).order('updated_at', { ascending: false }).limit(200), READ_MS)
      ]);
      if (gen !== generation) return;
      var rj = rs[0], ru = rs[1];
      if (rj && !rj.error) {
        var jobRows = (rj.data || []).filter(function (r) { return !((writeStamp['job:' + r.id] || 0) > started); });
        jobRows.forEach(function (r) { mergeJob(r, false); });
        lastSnapshot.jobs = started;
        if (jobRows.length) {
          emit('jobs');
          var jids = jobRows.map(function (r) { return String(r.id); });
          var its = await fetchByIds('service_items', 'job_id', jids);
          if (gen !== generation) return;
          replaceItemsFor(jids, its, started, false);
          emit('items');
        }
      }
      if (ru && !ru.error) {
        var unitRows = (ru.data || []).filter(function (r) { return !((writeStamp['unit:' + r.id] || 0) > started); });
        unitRows.forEach(function (r) { mergeUnit(r, false); queueIntakeFetch(r.intake_id); });
        lastSnapshot.units = started;
        if (unitRows.length) emit('units');
      }
    } catch (e) {
      console.warn('[ops-data] catch-up read failed:', e && e.message);
    } finally {
      deltaBusy = false;
    }
  }

  try { window.addEventListener('online', function () { deltaSync(); }); } catch (e) { /* no window events */ }
  try {
    window.addEventListener('neo-modules-changed', function (e) {
      if (e && e.detail) { accessData = e.detail.access || null; emit('access'); }
    });
  } catch (e) { /* no window events */ }

  // ── demo ───────────────────────────────────────────────────────────────────
  function asArray(x) {
    if (Array.isArray(x)) return x;
    if (x && typeof x === 'object') return Object.keys(x).map(function (k) { return x[k]; });
    return [];
  }
  function indexBy(list) {
    var out = {};
    asArray(list).forEach(function (r) { if (r && r.id != null) out[String(r.id)] = r; });
    return out;
  }
  function sameLocalDay(iso, now) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return false;
    var n = new Date(now);
    return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  }
  function demoRoleOf(s) {
    var r = s.service_role || s.role || s.module_role || (s.modules && s.modules.service) || null;
    if (ROLES.indexOf(r) !== -1) return r;
    var t = Number(s.tier) || 0;
    return t >= 3 ? 'lead' : t === 2 ? 'tech' : null;
  }
  // Shape of service_tech_list() (v2.2: + pools, level, load and capacity),
  // computed from the fixtures. Only service-pool members are listed, as on
  // the server.
  function demoTechs(staff, jobs, now) {
    return asArray(staff).filter(function (s) {
      return s && s.email && s.active !== false && ['tech', 'lead'].indexOf(demoRoleOf(s)) !== -1 && s.service_pool !== false;
    }).map(function (s) {
      var email = s.email;
      var mine = jobs.filter(function (j) { return j.assignee_email === email && j.stage !== 'closed'; });
      var level = WORK_LEVELS.indexOf(s.build_level) !== -1 ? s.build_level : null;
      var cap = workDefaults(level);
      var load = demoLoad(email, jobs, now);
      return {
        email: email,
        name: s.full_name || s.name || email,
        designation: s.designation || '',
        role: demoRoleOf(s),
        open_count: mine.length,
        visits_today: mine.filter(function (j) { return sameLocalDay(j.visit_start, now); }).length,
        in_queue_requested: jobs.filter(function (j) {
          return !j.assignee_email && j.stage !== 'closed' && j.suggested_tech_email === email;
        }).length,
        service_pool: true,
        build_pool: s.build_pool === true,
        build_level: level,
        points: load.points,
        jobs: load.jobs,
        capacity_points: s.capacity_points || cap.capacity_points,
        max_jobs: s.max_jobs || cap.max_jobs
      };
    }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  }

  function loadDemo() {
    var D = window.NeoQcDemo;
    var gen = generation;
    if (!D || typeof D.build !== 'function') {
      noteError('demo', new Error('NEO_DEMO: Demo data is not part of this build.'));
      demoData = null;
      emitAll();
      return;
    }
    var d;
    try { d = D.build(Date.now()) || {}; }
    catch (e) { noteError('demo', e); demoData = null; emitAll(); return; }
    if (gen !== generation) return;
    var now = Date.now();
    jobsById = indexBy(d.jobs); jobsList = null;
    itemById = indexBy(d.items); rebuildItemsIndex();
    unitById = indexBy(d.units); unitsList = null;
    intakeById = indexBy(d.intakes);
    vendorById = indexBy(d.vendors); vendorList = null;
    brandList = asArray(d.brands); routeList = asArray(d.routes);
    qcList = asArray(d.service_qc);
    contactById = indexBy(asArray(d.contacts)); contactState = 'on';
    questionByKey = {}; questionState = 'on';
    asArray(d.questions).forEach(function (r) { var q = normQuestion(r); questionByKey[q.key] = q; });
    staffList = asArray(d.staff).filter(function (s) { return s && (s.full_name || s.name); }).map(function (s) {
      return Object.assign({ full_name: s.name, active: true }, s);
    });
    var jobList = Object.keys(jobsById).map(function (k) { return jobsById[k]; });
    techList = Array.isArray(d.techs) ? d.techs : demoTechs(staffList, jobList, now);
    demoData = { events: asArray(d.events), rma_events: asArray(d.rma_events), media: asArray(d.media), customers: asArray(d.customers) };
    quotesByJob = {};
    paymentsByJob = {};
    asArray(d.quotes).forEach(function (q) { if (q && q.job_id) (quotesByJob[q.job_id] = quotesByJob[q.job_id] || []).push(q); });
    mediaById = {};
    loaded = true;
    errorsByKind = {};
    lastErr = null;
    emitAll();
  }

  // The fixtures' `events` already contains the RMA events that `rma_events`
  // lists again, so the two are merged without doubles.
  function demoEvents(match) {
    if (!demoData) return [];
    var seen = {}, out = [];
    demoData.events.concat(demoData.rma_events).forEach(function (e) {
      if (!e || !match(e)) return;
      var k = (e.case_id ? 'c:' + e.case_id : 'j:' + e.job_id) + ':' + e.id + ':' + e.at;
      if (seen[k]) return;
      seen[k] = true;
      out.push(e);
    });
    return out.sort(function (a, b) { return (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0); });
  }

  function demoLookup(n) {
    var jobs = Object.keys(jobsById).map(function (k) { return jobsById[k]; })
      .filter(function (j) { return normPhone(j.customer_phone) === n; })
      .sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    var open = jobs.filter(function (j) { return j.stage !== 'closed'; });
    var closed = jobs.filter(function (j) { return j.stage === 'closed'; })
      .sort(function (a, b) { return String(b.closed_at || '').localeCompare(String(a.closed_at || '')); });
    var techs = {};
    jobs.forEach(function (j) {
      if (!j.assignee_email) return;
      var t = techs[j.assignee_email] || (techs[j.assignee_email] = { email: j.assignee_email, name: j.assignee || j.assignee_email, jobs: 0, last_at: null });
      t.jobs++;
      var at = j.closed_at || j.updated_at || j.created_at;
      if (!t.last_at || String(at) > String(t.last_at)) t.last_at = at;
    });
    var units = Object.keys(unitById).map(function (k) { return unitById[k]; }).filter(function (u) {
      if (u.stage === 'closed') return false;
      var it = intakeById[String(u.intake_id)];
      return normPhone(u.owner_phone || (it && it.sender_phone)) === n;
    });
    var latest = jobs[0];
    var cust = demoData ? demoData.customers.find(function (x) { return x && normPhone(x.phone_norm) === n; }) : null;
    return {
      phone_norm: n,
      customer: cust ? {
        id: cust.id, name: cust.name || null, email: cust.email || null, kind: cust.kind || 'person',
        address: cust.address || null, area: cust.area || null, pincode: cust.pincode || null,
        landmark: cust.landmark || null, maps_url: cust.maps_url || null
      } : latest ? {
        id: latest.customer_id || null, name: latest.customer_name || null, email: latest.customer_email || null,
        kind: 'person', address: latest.site_address || null, area: latest.site_area || null,
        pincode: latest.site_pincode || null, landmark: latest.site_landmark || null, maps_url: latest.site_maps_url || null
      } : null,
      open_jobs: open.map(function (j) {
        return { id: j.id, public_code: j.public_code, service_type: j.service_type || 'in_store', stage: j.stage,
                 device_label: j.device_label, created_at: j.created_at, assignee: j.assignee || null };
      }),
      recent_jobs: closed.slice(0, 5).map(function (j) {
        return { public_code: j.public_code, service_type: j.service_type || 'in_store', stage: j.stage, outcome: j.outcome || null,
                 device_label: j.device_label, created_at: j.created_at, closed_at: j.closed_at || null, assignee: j.assignee || null };
      }),
      jobs_total: jobs.length,
      open_rma: units.map(function (u) { return { id: u.id, public_code: u.public_code, kind: u.kind, brand: u.brand, model: u.model, stage: u.stage }; }),
      past_techs: Object.keys(techs).map(function (k) { return techs[k]; })
        .sort(function (a, b) { return String(b.last_at || '').localeCompare(String(a.last_at || '')); }),
      limited: false
    };
  }

  // 1.17 (v2.14) — demo answers for serial_history / customer_history, from
  // the demo caches, in the server's shapes.
  function normSerial(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function demoUnitRow(u, sn) {
    var it = intakeById[String(u.intake_id)] || {};
    var v = vendorById ? vendorById[String(u.vendor_id)] : null;
    return {
      id: u.id, public_code: u.public_code, kind: u.kind, brand: u.brand || null, model: u.model || null,
      serial: u.serial || null, replacement_serial: u.replacement_serial || null,
      matched: sn && normSerial(u.serial) === sn ? 'serial' : 'replacement',
      stage: u.stage, disposition: u.disposition || null, vendor_result: u.vendor_result || null,
      fault: u.fault || null, our_finding: u.our_finding || null,
      purchase_source: u.purchase_source || null, invoice_no: u.invoice_no || null, purchase_date: u.purchase_date || null,
      build_ticket_id: u.build_ticket_id || null, warranty_until: u.warranty_until || null,
      warranty_over: !!(u.warranty_until && String(u.warranty_until).slice(0, 10) < new Date().toISOString().slice(0, 10)),
      vendor_id: u.vendor_id || null, vendor_name: v ? (v.public_name || v.name) : null,
      owner_name: u.owner_name || null, owner_phone: u.owner_phone || null,
      sender_name: it.sender_name || null, sender_phone: it.sender_phone || null,
      service_job_id: u.service_job_id || null, created_at: u.created_at, closed_at: u.closed_at || null
    };
  }
  function demoJobRow(j) {
    return { id: j.id, public_code: j.public_code, service_type: j.service_type || 'in_store', stage: j.stage, outcome: j.outcome || null,
      device_label: j.device_label || null, reported_fault: j.reported_fault || null, work_done: j.work_done || null,
      assignee: j.assignee || null, bill_total: j.bill_total || null, customer_name: j.customer_name || null,
      customer_phone: j.customer_phone || null, created_at: j.created_at, closed_at: j.closed_at || null };
  }
  function demoSerialHistory(sn) {
    var today = new Date().toISOString().slice(0, 10);
    var hits = Object.keys(unitById).map(function (k) { return unitById[k]; })
      .filter(function (u) { return normSerial(u.serial) === sn || normSerial(u.replacement_serial) === sn; });
    var hidden = hits.filter(function (u) { return u.stage === 'closed' && u.warranty_until && String(u.warranty_until).slice(0, 10) < today; });
    var jobs = Object.keys(jobsById).map(function (k) { return jobsById[k]; }).filter(function (j) {
      if (normSerial(j.device_serial) === sn) return true;
      return (itemsByJob[String(j.id)] || []).some(function (it) { return normSerial(it.serial) === sn; });
    }).map(function (j) {
      var it = (itemsByJob[String(j.id)] || []).filter(function (x) { return normSerial(x.serial) === sn; })[0];
      var row = demoJobRow(j);
      row.item_label = it ? it.label : null;
      row.item_kind = it ? it.kind : null;
      return row;
    });
    return {
      serial: sn,
      rma: hits.filter(function (u) { return hidden.indexOf(u) === -1; }).map(function (u) { return demoUnitRow(u, sn); })
        .sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); }),
      hidden_rma: hidden.length,
      jobs: jobs.sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); }),
      builds: []
    };
  }
  function demoCustomerHistory(n) {
    var base = demoLookup(n);
    var jobs = Object.keys(jobsById).map(function (k) { return jobsById[k]; })
      .filter(function (j) { return normPhone(j.customer_phone) === n; })
      .sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    var rma = Object.keys(unitById).map(function (k) { return unitById[k]; }).filter(function (u) {
      var it = intakeById[String(u.intake_id)];
      return normPhone(u.owner_phone) === n || normPhone(it && it.sender_phone) === n;
    }).sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    return { phone_norm: n, customer: base.customer, jobs: jobs.map(demoJobRow), rma: rma.map(function (u) { return demoUnitRow(u, ''); }), builds: [] };
  }

  function isDemo() { return demoFlag; }

  // Switching swaps every cache. Resolves with the new load's status.
  function setDemo(on) {
    on = !!on;
    try { if (on) localStorage.setItem(DEMO_KEY, '1'); else localStorage.removeItem(DEMO_KEY); }
    catch (e) { /* storage blocked: the switch still holds for this session */ }
    if (on === demoFlag && loadPromise) return loadPromise;
    demoFlag = on;
    resetCaches();
    return ensureLoaded();
  }

  // ── getters (synchronous, from the caches) ─────────────────────────────────
  function jobs() {
    if (!cacheValid()) return [];
    if (!jobsList) {
      jobsList = Object.keys(jobsById).map(function (k) { return jobsById[k]; })
        .sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    }
    return jobsList.slice();
  }
  function job(id) { return (id != null && cacheValid() && jobsById[String(id)]) || null; }
  function itemsOf(jobId) { return (jobId != null && cacheValid() && itemsByJob[String(jobId)]) ? itemsByJob[String(jobId)].slice() : []; }
  function item(id) { return (id != null && cacheValid() && itemById[String(id)]) || null; }
  function units() {
    if (!cacheValid()) return [];
    if (!unitsList) {
      unitsList = Object.keys(unitById).map(function (k) { return unitById[k]; })
        .sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    }
    return unitsList.slice();
  }
  function unit(id) { return (id != null && cacheValid() && unitById[String(id)]) || null; }
  function unitsOfJob(jobId) {
    if (jobId == null || !cacheValid()) return [];
    var j = String(jobId);
    return Object.keys(unitById).map(function (k) { return unitById[k]; })
      .filter(function (u) { return u.service_job_id === j; })
      .sort(function (a, b) { return String(a.created_at || '').localeCompare(String(b.created_at || '')); });
  }
  function unitsOfIntake(intakeId) {
    if (intakeId == null || !cacheValid()) return [];
    var i = String(intakeId);
    return Object.keys(unitById).map(function (k) { return unitById[k]; })
      .filter(function (u) { return String(u.intake_id) === i; })
      .sort(function (a, b) { return String(a.created_at || '').localeCompare(String(b.created_at || '')); });
  }
  function intake(id) { return (id != null && cacheValid() && intakeById[String(id)]) || null; }
  function vendors() {
    if (!cacheValid()) return [];
    if (!vendorList) {
      vendorList = Object.keys(vendorById).map(function (k) { return vendorById[k]; })
        .sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || '')); });
    }
    return vendorList.slice();
  }
  function vendor(id) { return (id != null && id !== '' && cacheValid() && vendorById[String(id)]) || null; }
  function brands() { return cacheValid() ? brandList.slice() : []; }
  function qcJobs() { return cacheValid() ? qcList.slice() : []; }
  // The ticket's QC job: the open one, else the latest.
  function qcOfJob(jobId) {
    if (!cacheValid() || jobId == null) return null;
    var mine = qcList.filter(function (q) { return q && String(q.job_id) === String(jobId); });
    var open = mine.filter(function (q) { return q.status === 'queued' || q.status === 'testing'; })[0];
    return open || mine.sort(function (a, b) { return String(b.requested_at).localeCompare(String(a.requested_at)); })[0] || null;
  }
  function contacts() { return cacheValid() ? Object.keys(contactById).map(function (k) { return contactById[k]; }) : []; }
  // Newest first, for one ticket, part or build.
  function questionsOf(kind, id) {
    if (!cacheValid()) return [];
    return Object.keys(questionByKey).map(function (k) { return questionByKey[k]; }).filter(function (q) { return q.kind === kind && q.ref_id === String(id); })
      .sort(function (a, b) { return (Date.parse(b.asked_at) || 0) - (Date.parse(a.asked_at) || 0); });
  }
  function allQuestions() { return cacheValid() ? Object.keys(questionByKey).map(function (k) { return questionByKey[k]; }) : []; }
  // { service: n, rma: n, build: n } waiting for an answer on work still open.
  function openQuestions() {
    var out = {};
    allQuestions().forEach(function (q) {
      if (q.status !== 'open' || q.answer) return;
      var r = q.kind === 'service' ? job(q.ref_id) : q.kind === 'rma' ? unit(q.ref_id) : true;
      if (r && (r === true || r.stage !== 'closed')) out[q.kind] = (out[q.kind] || 0) + 1;
    });
    return out;
  }
  function questionLogState() { return cacheValid() ? questionState : 'unknown'; }
  // 'on' | 'off' (the server has no contact log yet) | 'unknown'
  function contactLogState() { return cacheValid() ? contactState : 'unknown'; }
  // Newest first, for one ticket, part or build.
  function contactsOf(kind, id) {
    return contacts().filter(function (c) { return c.kind === kind && c.ref_id === String(id); })
      .sort(function (a, b) { return (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0); });
  }
  function routes() { return cacheValid() ? routeList.slice() : []; }
  function staff() { return cacheValid() ? staffList.slice() : []; }
  function techs() { return cacheValid() ? techList.slice() : []; }
  function me() { return profile(); }
  function nameOf(email) {
    if (!email) return '';
    var e = String(email).toLowerCase();
    var hit = staffList.find(function (s) { return String(s.email || '').toLowerCase() === e; }) ||
              techList.find(function (t) { return String(t.email || '').toLowerCase() === e; });
    if (hit) return hit.full_name || hit.name || String(email);
    // 1.23: a removed technician without a login (server v2.25 crew key).
    return /@crew\.invalid$/i.test(e) ? 'A former technician' : String(email);
  }
  function role(module) {
    var M = window.NeoQcModules;
    if (M && typeof M.roleFor === 'function') return M.roleFor(module);
    var p = profile();
    if (!p) return null;
    if ((Number(p.tier) || 0) >= 3) return 'lead';
    var r = accessData ? accessData[module] : null;
    return ROLES.indexOf(r) !== -1 ? r : null;
  }
  function isLoaded() { return loaded && cacheValid(); }
  function errors() { return status().errors; }

  // ── reads (async) ──────────────────────────────────────────────────────────
  async function events(jobId) {
    requireId(jobId, 'ticket');
    if (demoFlag) return demoEvents(function (e) { return e && e.job_id === jobId && !e.case_id; });
    var c = readable();
    var r = await timed(c.from('service_events').select('*').eq('job_id', jobId)
      .order('at', { ascending: false }).limit(300), READ_MS);
    if (r && r.error) throw asError(r.error);
    return (r && r.data) || [];
  }

  async function rmaEvents(caseId) {
    requireId(caseId, 'RMA part');
    if (demoFlag) return demoEvents(function (e) { return e && e.case_id === caseId; });
    var c = readable();
    var r = await timed(c.from('rma_events').select('*').eq('case_id', caseId)
      .order('at', { ascending: false }).limit(300), READ_MS);
    if (r && r.error) throw asError(r.error);
    return (r && r.data) || [];
  }

  function displayRole(m) {
    if (m.role) return m.role;
    if (!m.phase || m.phase === 'intake') return 'condition';
    return m.phase;
  }
  function decorateMedia(m, url) {
    var p = String(m.path || '').toLowerCase();
    m.display_role = displayRole(m);
    m.is_pdf = /\.pdf$/.test(p);
    m.is_heic = /\.hei[cf]$/.test(p);
    m.is_rma = !!m.rma_case_id;
    m.url = url || m.url || null;
    if (m.id != null) mediaById[String(m.id)] = m;
    return m;
  }

  // The ticket item an RMA part's photos may also live on, or null.
  // q.itemId (explicit) wins; otherwise the cached part's service_item_id.
  // includeItem:false turns it off.
  function mediaItemFor(q) {
    if (q.includeItem === false) return null;
    var id = q.itemId != null && q.itemId !== '' ? q.itemId : null;
    if (id == null) { var u = unit(q.caseId); id = u && u.service_item_id != null ? u.service_item_id : null; }
    return (id != null && SAFE_ID.test(String(id))) ? String(id) : null;
  }
  // One row per id, order kept (newest first). A row of the part itself is
  // never from_item, even when it also carries the item id; a row that only
  // matched through the item is.
  function markCaseRows(rows, caseId, itemId) {
    var seen = {}, out = [];
    (rows || []).forEach(function (m) {
      if (!m) return;
      if (m.id != null) {
        var k = String(m.id);
        if (seen[k]) return;
        seen[k] = true;
      }
      m.from_item = !!itemId && String(m.rma_case_id == null ? '' : m.rma_case_id) !== String(caseId);
      out.push(m);
    });
    return out;
  }

  // What media() answers when the session that asked has gone.
  function staleMedia() {
    var none = [];
    none.urls = {};
    none.superseded = true;
    return none;
  }

  // media({ jobId }) → the ticket's media AND the media of RMA parts linked to
  // it (row.is_rma marks those); pass includeUnits:false for the ticket's own.
  // media({ caseId }) → one RMA part's media, PLUS the photos taken for its
  // ticket item (service_media.service_item_id = the part's service_item_id,
  // usually the serial label or invoice photographed at intake), each marked
  // `from_item: true`. The server's ship gate (_rma_gate_problems) counts
  // those, so the screen must see them too. On by default when the cached part
  // has a service_item_id; includeItem:false leaves them out, itemId names the
  // item when the part is not cached. Newest first, one row per id. Each row
  // carries `url` (a signed link valid 15 minutes, or null) and display_role;
  // the array also carries `.urls` (path → url). An answer that arrives after
  // sign-out, a change of user or a demo switch is dropped: nothing is cached
  // and an empty array marked `.superseded` comes back (staleMedia, above), so
  // no screen shows a photo the session that asked for it can no longer see.
  async function media(q) {
    q = q || {};
    // Sign-out alone does not bump the generation, so who asked is kept too.
    var gen = generation, asker = who();
    function gone() { return gen !== generation || who() !== asker; }
    var rows;
    var caseItem = q.caseId ? mediaItemFor(q) : null;
    if (demoFlag) {
      var all = demoData ? demoData.media : [];
      rows = all.filter(function (m) {
        if (!m) return false;
        if (q.caseId) return m.rma_case_id === q.caseId || (!!caseItem && m.service_item_id === caseItem);
        if (q.jobId) {
          if (m.job_id === q.jobId) return true;
          if (q.includeUnits === false) return false;
          var u = m.rma_case_id ? unitById[String(m.rma_case_id)] : null;
          return !!(u && u.service_job_id === q.jobId);
        }
        return false;
      }).map(function (m) { return decorateMedia(Object.assign({}, m), m.url); });
      if (q.caseId) rows = markCaseRows(rows, q.caseId, caseItem);
      rows.urls = {};
      rows.forEach(function (m) { if (m.path && m.url) rows.urls[m.path] = m.url; });
      return rows;
    }

    var c = readable();
    var query = c.from('service_media').select('*');
    if (q.caseId) {
      requireId(q.caseId, 'RMA part');
      // Both ids passed SAFE_ID, so neither can break out of the or() filter.
      query = caseItem
        ? query.or('rma_case_id.eq.' + q.caseId + ',service_item_id.eq.' + caseItem)
        : query.eq('rma_case_id', q.caseId);
    } else if (q.jobId) {
      requireId(q.jobId, 'ticket');
      var unitIds = q.includeUnits === false ? [] : unitsOfJob(q.jobId).map(function (u) { return u.id; })
        .filter(function (id) { return SAFE_ID.test(String(id)); });
      query = unitIds.length
        ? query.or('job_id.eq.' + q.jobId + ',rma_case_id.in.(' + unitIds.join(',') + ')')
        : query.eq('job_id', q.jobId);
    } else {
      throw new Error('NEO_GATE: Say which ticket or RMA part the photos belong to.');
    }
    var r = await timed(query.order('created_at', { ascending: false }).limit(500), READ_MS);
    if (gone()) return staleMedia();
    if (r && r.error) throw asError(r.error);
    rows = (r && r.data) || [];
    if (q.caseId) rows = markCaseRows(rows, q.caseId, caseItem);

    // The bucket is private: every thumbnail needs a signed URL. Pair them BY
    // PATH, never by position — the API does not promise to keep the order,
    // and a mismatch would show one customer's photo under another's caption
    // and "show customer" tick.
    var urls = {};
    var paths = uniq(rows.map(function (m) { return m.path; }));
    if (paths.length) {
      try {
        var signed = await timed(c.storage.from(BUCKET).createSignedUrls(paths, 900), READ_MS);
        var list = (signed && signed.data) || [];
        var anyPath = false;
        list.forEach(function (s) {
          if (s && s.path) {
            anyPath = true;
            var u = s.signedUrl || s.signedURL || null;
            if (u && !s.error) urls[s.path] = u;
          }
        });
        // Positional pairing only when the API returned no paths at all, and
        // only when the counts agree.
        if (!anyPath && list.length === paths.length) {
          list.forEach(function (s, i) {
            var u = s && (s.signedUrl || s.signedURL);
            if (u) urls[paths[i]] = u;
          });
        }
      } catch (e) {
        // Thumbnails are a nicety; the list still renders without them.
        console.warn('[ops-data] signing photo links failed:', e && e.message);
      }
      if (gone()) return staleMedia();
    }
    rows.forEach(function (m) { decorateMedia(m, urls[m.path]); });
    rows.urls = urls;
    return rows;
  }

  // Full shape for anyone with service/RMA access; a reduced one for the
  // others (SPEC-AMENDMENTS A19: { phone_norm, known, display_name,
  // open_count }), marked `limited: true`. A number the phone rule refuses
  // (phoneOk, A1') is not sent to the server.
  async function lookupCustomer(phone) {
    var n = normPhone(phone);
    var empty = { phone_norm: n, customer: null, open_jobs: [], recent_jobs: [], jobs_total: 0,
                  open_rma: [], past_techs: [], limited: false };
    if (!phoneOk(n)) return empty;
    if (demoFlag) return demoLookup(n);
    var res = await rpc('lookup_customer', { p_phone: n }, READ_MS);
    if (!res || typeof res !== 'object') return empty;
    var out = Object.assign({}, empty, res);
    ['open_jobs', 'recent_jobs', 'open_rma', 'past_techs'].forEach(function (k) { if (!Array.isArray(out[k])) out[k] = []; });
    out.limited = !('open_jobs' in res) && ('known' in res || 'open_count' in res);
    return out;
  }

  async function myModules() {
    var M = window.NeoQcModules;
    var a = (M && typeof M.refreshAccess === 'function') ? await M.refreshAccess() : await rpc('my_modules', {}, 4000);
    accessData = a || null;
    emit('access');
    return accessData;
  }

  // 1.17 (server v2.14, owner's brief §5): everything known about one part by
  // its serial — earlier RMA claims (claims whose warranty has ended are only
  // counted, owner's rule), service tickets it came in on, builds it went into.
  async function serialHistory(serial) {
    var sn = normSerial(serial);
    var empty = { serial: sn, rma: [], hidden_rma: 0, jobs: [], builds: [] };
    if (sn.length < 4) return empty;
    if (demoFlag) return demoSerialHistory(sn);
    var res = await rpc('serial_history', { p_serial: sn }, READ_MS);
    if (!res || typeof res !== 'object') return empty;
    var out = Object.assign({}, empty, res);
    ['rma', 'jobs', 'builds'].forEach(function (k) { if (!Array.isArray(out[k])) out[k] = []; });
    return out;
  }
  // 1.17 (server v2.14, brief §6): one customer, everything — every service
  // ticket (never purged), every RMA part (expired warranties included) and
  // the builds they bought.
  // Server v2.34 — notes on a customer. Each call answers the customer's whole list, newest first.
  async function customerNotes(phone) {
    if (demoFlag) return [];
    readable();
    return (await rpc('customer_notes_for', { p_phone: clean(phone) }, READ_MS)) || [];
  }
  async function addCustomerNote(phone, body, request) {
    writable();
    return (await rpc('customer_note_add', { p_phone: clean(phone), p_body: clean(body), p_request: request || null })) || [];
  }
  async function removeCustomerNote(id) {
    writable();
    return (await rpc('customer_note_remove', { p_id: Number(id) })) || [];
  }

  async function customerHistory(phone) {
    var n = normPhone(phone);
    if (!phoneOk(n)) throw new Error('NEO_GATE: That phone number is not complete.');
    if (demoFlag) return demoCustomerHistory(n);
    var res = await rpc('customer_history', { p_phone: n }, READ_MS);
    var out = Object.assign({ phone_norm: n, customer: null, jobs: [], rma: [], builds: [] }, res || {});
    ['jobs', 'rma', 'builds'].forEach(function (k) { if (!Array.isArray(out[k])) out[k] = []; });
    return out;
  }

  // 1.19: finished work, newest first, a page at a time (history-page.js).
  // o: { kind: 'service' | 'rma', q, from, offset, limit, result: '' | 'ok' |
  // 'no' | 'x', notFixed, cancelled, hideExpired }. → { rows, total, hidden }
  var LIKE_SAFE = /[,()*%"'\\]/g;
  function likeTerms(q) {
    return String(q || '').replace(LIKE_SAFE, ' ').trim().slice(0, 60);
  }
  async function closedWork(o) {
    o = o || {};
    var lim = o.limit || 50, off = o.offset || 0, isRma = o.kind === 'rma';
    var outCol = isRma ? 'disposition' : 'outcome';
    var q = likeTerms(o.q);
    var digits = q.replace(/\D/g, '');
    if (demoFlag) {
      var pool = isRma ? units() : jobs();
      var w = q.toLowerCase();
      var all = pool.filter(function (r) {
        if (r.stage !== 'closed') return false;
        if (o.from && !(Date.parse(r.closed_at) >= Date.parse(o.from))) return false;
        if (o.result === 'no' && (o.notFixed || []).indexOf(r[outCol]) === -1) return false;
        if (o.result === 'x' && (o.cancelled || []).indexOf(r[outCol]) === -1) return false;
        if (o.result === 'ok' && (o.notFixed || []).concat(o.cancelled || []).indexOf(r[outCol]) !== -1) return false;
        var it = isRma ? intake(r.intake_id) : null;
        return !w || [r.customer_name, r.owner_name, it && it.sender_name, r.public_code, r.device_label, r.brand, r.model, r.serial, r.customer_phone].join(' ').toLowerCase().indexOf(w) !== -1;
      }).sort(function (a, b) { return (Date.parse(b.closed_at) || 0) - (Date.parse(a.closed_at) || 0); });
      return { rows: all.slice(off, off + lim).map(function (r) { var it = isRma ? intake(r.intake_id) : null; return Object.assign({ sender_name: it && it.sender_name }, r); }), total: all.length, hidden: 0 };
    }
    var c = readable();
    var make = function (cols, opts) {
      var b = c.from(isRma ? 'rma_cases' : 'service_jobs').select(cols, opts).eq('stage', 'closed');
      if (o.from) b = b.gte('closed_at', o.from);
      if (o.result === 'no') b = b.in(outCol, o.notFixed || []);
      else if (o.result === 'x') b = b.in(outCol, o.cancelled || []);
      else if (o.result === 'ok') b = b.or(outCol + '.is.null,' + outCol + '.not.in.(' + (o.notFixed || []).concat(o.cancelled || []).join(',') + ')');
      return b;
    };
    var search = null;
    if (q) {
      var like = '.ilike.*' + q.replace(/\s+/g, '*') + '*';
      if (isRma) {
        // The sender's name is on the arrival, not on the part.
        var ir = await timed(c.from('rma_intakes').select('id').ilike('sender_name', '%' + q + '%').limit(100), READ_MS);
        var ids = (ir && !ir.error && ir.data || []).map(function (x) { return String(x.id); }).filter(function (x) { return SAFE_ID.test(x); });
        search = ['owner_name', 'brand', 'model', 'serial', 'public_code', 'vendor_rma_no', 'invoice_no'].map(function (k) { return k + like; });
        if (digits.length >= 6) search.push('owner_phone.ilike.*' + digits.slice(-10) + '*');
        if (ids.length) search.push('intake_id.in.(' + ids.join(',') + ')');
      } else {
        search = ['customer_name', 'public_code', 'device_label', 'device_serial'].map(function (k) { return k + like; });
        if (digits.length >= 6) search.push('customer_phone.ilike.*' + digits.slice(-10) + '*');
      }
    }
    var today = new Date();
    var isoDay = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    var b1 = make('*', { count: 'exact' });
    if (search) b1 = b1.or(search.join(','));
    if (o.hideExpired) b1 = b1.or('warranty_until.is.null,warranty_until.gte.' + isoDay);
    var r1 = await timed(b1.order('closed_at', { ascending: false, nullsFirst: false }).order('id').range(off, off + lim - 1), READ_MS);
    if (r1 && r1.error) throw asError(r1.error);
    var rows = (r1 && r1.data) || [];
    if (isRma && rows.length) {
      var need = uniq(rows.map(function (r) { return r.intake_id; }).filter(Boolean));
      var ins = await fetchByIds('rma_intakes', 'id', need);
      var byId = indexBy(ins);
      rows = rows.map(function (r) { var it = byId[String(r.intake_id)]; return Object.assign({ sender_name: it && it.sender_name }, r); });
    }
    var hidden = 0;
    if (o.hideExpired && off === 0) {
      var b2 = make('id', { count: 'exact', head: true }).lt('warranty_until', isoDay);
      if (search) b2 = b2.or(search.join(','));
      var r2 = await timed(b2, READ_MS);
      hidden = (r2 && !r2.error && r2.count) || 0;
    }
    return { rows: rows, total: r1 && r1.count != null ? r1.count : null, hidden: hidden };
  }

  // 1.19: the signed-in person's own day. done: what is recorded in their name
  // since midnight (moves, notes, calls, build history); now: the open work
  // assigned to them. Builds come from the app's own list.
  async function myToday() {
    var p = profile();
    if (!p) throw new Error('NEO_DENIED: Sign in first.');
    var email = lowerS(p.email), name = clean(p.full_name) || '';
    var t0 = new Date(); t0.setHours(0, 0, 0, 0);
    var done = [], now = [];
    var M = window.NeoQcService || null;
    var builds = [];
    try { builds = (typeof appState !== 'undefined' && appState && appState.tickets) || []; } catch (e) { builds = []; }
    builds.forEach(function (t) {
      if (!t) return;
      var bcode = String(t.id || '').slice(-6).toUpperCase();
      var log = t.diagnostics && Array.isArray(t.diagnostics.eventLog) ? t.diagnostics.eventLog : [];
      log.forEach(function (e) {
        // 1.23 — a bench PC writes "Name on PCNAME" (app.js benchActor): that is me too.
        var u = e ? String(e.user || '') : '';
        if (e && name && (u === name || u.indexOf(name + ' on ') === 0) && Date.parse(e.timestamp) >= t0.getTime()) done.push({ kind: 'build', id: t.id, at: e.timestamp, title: String(e.event || ''), who: t.customerName || '', code: bcode });
      });
      if (t.status !== 'completed' && lowerS(t.technicianEmail) === email) {
        now.push({ kind: 'build', id: t.id, title: 'New PC: ' + (typeof getStatusLabelText === 'function' ? getStatusLabelText(t.status) : t.status), who: t.customerName || '', code: bcode });
      }
    });
    jobs().forEach(function (j) {
      if (j.stage !== 'closed' && lowerS(j.assignee_email) === email) now.push({ kind: 'service', id: j.id, title: (M ? M.staffLabel(j.stage) : j.stage) + (j.device_label ? ': ' + j.device_label : ''), who: j.customer_name || '', code: j.public_code || '' });
    });
    units().forEach(function (u) {
      if (u.stage !== 'closed' && lowerS(u.handler_email) === email) now.push({ kind: 'rma', id: u.id, title: (M ? M.rmaStaffLabel(u.stage) : u.stage) + ': ' + [u.brand, u.model].filter(Boolean).join(' '), who: u.owner_name || '', code: u.public_code || '' });
    });
    contacts().forEach(function (c) {
      if (lowerS(c.by_email) === email && Date.parse(c.at) >= t0.getTime()) done.push({ kind: c.kind, id: c.ref_id, at: c.at, title: (c.outcome === 'no_answer' ? 'Called, no answer' : c.outcome === 'opened' ? 'Opened WhatsApp' : 'Told the customer') + (c.stage_label ? ': ' + c.stage_label : ''), who: '', code: c.code || '' });
    });
    var QUIET = { offer: 1, suggest: 1, claim: 1 };
    var add = function (list, kind, idOf, rowOf, label) {
      (list || []).forEach(function (e) {
        if (!e || QUIET[e.kind] || lowerS(e.actor_email) !== email || !(Date.parse(e.at) >= t0.getTime())) return;
        var r = rowOf(idOf(e));
        done.push({ kind: kind, id: idOf(e), at: e.at, title: e.kind === 'note' ? 'Note: ' + String(e.body || '').slice(0, 140) : e.to_stage ? 'Moved to ' + label(e.to_stage) : String(e.body || e.kind).slice(0, 140),
          who: (r && (r.customer_name || r.owner_name)) || '', code: (r && r.public_code) || '' });
      });
    };
    if (demoFlag) {
      add(demoData && demoData.events.filter(function (e) { return e && e.job_id && !e.case_id; }), 'service', function (e) { return e.job_id; }, job, function (s) { return M ? M.staffLabel(s) : s; });
    } else {
      var c = readable();
      var q = function (table) { return timed(c.from(table).select('*').eq('actor_email', p.email).gte('at', t0.toISOString()).order('at', { ascending: false }).limit(200), READ_MS); };
      var role = roleOfMe;
      var rs = await Promise.all([role('service') ? q('service_events') : null, role('rma') ? q('rma_events') : null]);
      if (rs[0] && rs[0].error) throw asError(rs[0].error);
      if (rs[1] && rs[1].error) throw asError(rs[1].error);
      add(rs[0] && rs[0].data, 'service', function (e) { return e.job_id; }, job, function (s) { return M ? M.staffLabel(s) : s; });
      add(rs[1] && rs[1].data, 'rma', function (e) { return e.case_id; }, unit, function (s) { return M ? M.rmaStaffLabel(s) : s; });
    }
    done.sort(function (a, b) { return (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0); });
    return { done: done, now: now };
  }
  function roleOfMe(m) { var X = window.NeoQcModules; try { return X ? X.roleFor(m) : null; } catch (e) { return null; } }

  // SPEC-AMENDMENTS A20: find a past build by receipt code, name or serial.
  async function findBuilds(query) {
    var q = clean(query);
    if (!q || q.length < 2) return [];
    if (demoFlag) return [];
    var res = await rpc('find_builds', { p_query: q }, READ_MS);
    return Array.isArray(res) ? res : [];
  }

  async function myRequests() {
    if (demoFlag) return { jobs: [], units: [] };
    return rpc('service_my_requests', {}, READ_MS);
  }

  async function fetchJob(id) {
    requireId(id, 'ticket');
    if (demoFlag) return job(id);
    var rows = await fetchJobsInto([id], false);
    return rows[0] || null;
  }
  async function fetchUnit(id) {
    requireId(id, 'RMA part');
    if (demoFlag) return unit(id);
    var rows = await refreshUnits([id]);
    return rows[0] || null;
  }

  // ── service writes ─────────────────────────────────────────────────────────
  function looksLikeJob(o) {
    return !!(o && typeof o === 'object' && o.id != null && ('stage' in o) && ('customer_name' in o || 'public_code' in o));
  }
  // RPC answers vary ({ok, job}, the row itself, a summary). Use a row when
  // there is one; otherwise read the ticket back.
  async function applyJobResult(jobId, res) {
    var row = null;
    if (res && typeof res === 'object') {
      if (looksLikeJob(res.job)) row = res.job;
      else if (looksLikeJob(res.row)) row = res.row;
      else if (looksLikeJob(res)) row = res;
    }
    if (row && String(row.id) === String(jobId) && (jobsById[String(jobId)] || ('created_at' in row && 'customer_name' in row))) {
      mergeJob(row, true);
      emit('jobs');
      return;
    }
    try { await fetchJobsInto([jobId], true); } catch (e) { quiet('jobs')(e); }
  }
  function refreshTechsQuietly() {
    if (demoFlag || !client()) return;
    runKind('techs', generation);
  }
  function openUnitIdsOf(jobId) {
    return Object.keys(unitById).map(function (k) { return unitById[k]; })
      .filter(function (u) { return u.service_job_id === jobId && u.stage !== 'closed'; })
      .map(function (u) { return u.id; });
  }

  // payload per SPEC §2.9 service_create. A client_request_id is added to the
  // CALLER'S object when missing, so a retry with the same object is the
  // same request and cannot create a second ticket.
  async function createJob(payload) {
    writable();
    if (!payload || typeof payload !== 'object') throw new Error('NEO_GATE: Nothing to create.');
    if (!payload.client_request_id) payload.client_request_id = uuid();
    var p = normTsFields(payload);
    var res = await rpc('service_create', { p: p });
    if (res && res.id) {
      try { await fetchJobsInto([String(res.id)], true); } catch (e) { quiet('jobs')(e); }
      refreshTechsQuietly();
    }
    return res;
  }

  // Column-diff UPDATE. Returns the row as the server now has it (or the
  // cached row when nothing differs, without a request).
  async function updateJob(jobId, patch) {
    var c = writable();
    requireId(jobId, 'ticket');
    if (!patch || typeof patch !== 'object') throw new Error('NEO_GATE: Nothing to save.');
    Object.keys(patch).forEach(function (k) {
      if (JSONB_COLS[k]) throw new Error('NEO_GATE: ' + k + ' is recorded when the ticket is created and cannot be edited.');
      if (JOB_RPC_ONLY[k]) throw new Error('NEO_GATE: ' + k + ' changes through its own action (move, claim, assign or priority), not a field edit.');
    });
    var base = jobsById[jobId] || null;
    var diff = diffAgainst(base, normTsFields(patch));
    if (!Object.keys(diff).length) return base;
    var r = await timed(c.from('service_jobs').update(diff).eq('id', jobId).select().maybeSingle(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    if (!r || !r.data) throw new Error("NEO_DENIED: That change was not saved — you may not have access to this ticket, or it no longer exists.");
    mergeJob(r.data, true);
    emit('jobs');
    return jobsById[jobId];
  }

  async function moveJob(jobId, from, to, note, visible, extra) {
    writable();
    requireId(jobId, 'ticket');
    var target = need(to, 'Choose where to move it.');
    var cached = jobsById[jobId];
    var fromStage = clean(from) || (cached && cached.stage) || null;
    var res = await rpc('service_move', {
      p_job_id: jobId,
      p_from: fromStage,
      p_to: target,
      p_note: clean(note),
      // A note is internal unless the caller says the customer may read it;
      // the move itself is always shown (the server decides that part).
      p_visible: visible === true,
      p_extra: normTsFields(extra && typeof extra === 'object' ? extra : {})
    });
    await applyJobResult(jobId, res);
    // Closing a ticket can close the parts that travelled with it.
    var unitIds = openUnitIdsOf(jobId);
    if (unitIds.length) { try { await refreshUnits(unitIds); } catch (e) { quiet('units')(e); } }
    return res;
  }

  // 1.27 (server v2.31) — a ticket the customer raised on the website: someone
  // spoke to them (real), or it was not a real request and the ticket closes.
  async function settleWebRequest(kind, id, real) {
    writable();
    var rma = kind === 'rma';
    requireId(id, rma ? 'RMA part' : 'ticket');
    var again = function () { return rma ? refreshUnits([id]) : fetchJobsInto([id], true); };
    var res;
    try {
      res = await rpc('web_request_settle', { p_kind: rma ? 'rma' : 'service', p_id: id, p_real: real === true });
    } catch (e) {
      // Answered by someone else, or already moved on: show how it stands now.
      if (/NEO_(STALE|GATE)/.test(String((e && e.message) || ''))) { try { await again(); } catch (x) { quiet('jobs')(x); } }
      throw e;
    }
    if (rma) { try { await again(); } catch (e) { quiet('units')(e); } }
    else await applyJobResult(id, res);
    return res;
  }

  async function claimJob(jobId, visitStart, visitEnd, reason) {
    writable();
    requireId(jobId, 'ticket');
    var res = await rpc('service_claim', {
      p_job_id: jobId,
      p_visit_start: normTs('visit_start', visitStart),
      p_visit_end: normTs('visit_end', visitEnd),
      p_reason: clean(reason)
    });
    // Taken by someone else is an answer, not an error: re-read so the board
    // shows who has it.
    await applyJobResult(jobId, res && res.ok !== false ? res : null);
    refreshTechsQuietly();
    return res;
  }

  async function releaseJob(jobId, reason) {
    writable();
    requireId(jobId, 'ticket');
    var why = need(reason, "Say why you're handing it back.");
    var res = await rpc('service_release', { p_job_id: jobId, p_reason: why });
    await applyJobResult(jobId, res);
    refreshTechsQuietly();
    return res;
  }

  // SPEC-AMENDMENTS A16: compare-and-set on the assignee the screen showed.
  // `expected` defaults to the cached assignee; pass it explicitly (null =
  // "it was unassigned") to override.
  async function assignJob(jobId, email, reason, expected) {
    writable();
    requireId(jobId, 'ticket');
    var why = clean(reason);   // 1.12.5: needed only when moving (the server says so)
    var cached = jobsById[jobId];
    var exp = arguments.length >= 4 ? (expected || null) : ((cached && cached.assignee_email) || null);
    var res = await rpc('service_assign', { p_job_id: jobId, p_email: clean(email), p_reason: why, p_expected: exp });
    await applyJobResult(jobId, res && res.ok !== false ? res : null);
    refreshTechsQuietly();
    return res;
  }

  async function suggestTech(jobId, email, reason) {
    writable();
    requireId(jobId, 'ticket');
    var res = await rpc('service_suggest', { p_job_id: jobId, p_email: clean(email), p_reason: clean(reason) });
    await applyJobResult(jobId, res);
    refreshTechsQuietly();
    return res;
  }

  async function setPriority(jobId, p, reason) {
    writable();
    requireId(jobId, 'ticket');
    if (PRIORITIES.indexOf(p) === -1) throw new Error('NEO_GATE: Choose a priority.');
    var why = need(reason, 'Say why the priority changes.');
    var res = await rpc('service_set_priority', { p_job_id: jobId, p_priority: p, p_reason: why });
    await applyJobResult(jobId, res);
    return res;
  }

  async function addItem(jobId, itemData) {
    writable();
    requireId(jobId, 'ticket');
    if (!itemData || typeof itemData !== 'object') throw new Error('NEO_GATE: Describe the item first.');
    var res = await rpc('service_add_item', { p_job_id: jobId, p_item: itemData });
    var row = res && typeof res === 'object' ? (res.item && res.item.id ? res.item : (res.id ? res : null)) : null;
    if (row && row.job_id) {
      mergeItem(row, true);
      emit('items');
      if (row.is_primary) { try { await fetchJobsInto([jobId], true); } catch (e) { quiet('jobs')(e); } }
    } else {
      try { await fetchJobsInto([jobId], true); } catch (e) { quiet('items')(e); }
    }
    return res;
  }

  async function updateItem(itemId, patch) {
    var c = writable();
    requireId(itemId, 'item');
    if (!patch || typeof patch !== 'object') throw new Error('NEO_GATE: Nothing to save.');
    Object.keys(patch).forEach(function (k) {
      if (ITEM_FIXED[k]) throw new Error('NEO_GATE: ' + k + " can't be changed on an item.");
    });
    var base = itemById[itemId] || null;
    var diff = diffAgainst(base, patch);
    if (!Object.keys(diff).length) return base;
    var r = await timed(c.from('service_items').update(diff).eq('id', itemId).select().maybeSingle(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    if (!r || !r.data) throw new Error("NEO_DENIED: That change was not saved — you may not have access to this item, or it no longer exists.");
    mergeItem(r.data, true);
    emit('items');
    // The primary item feeds the ticket's device line (a trigger copies it).
    if (r.data.is_primary && r.data.job_id) {
      try { await fetchJobsInto([String(r.data.job_id)], true); } catch (e) { quiet('jobs')(e); }
    }
    return itemById[itemId];
  }

  // ── quotes (1.13, sql/service-v2.8.sql) ──────────────────────────────────
  // Read per ticket when its panel needs them (newest first); written only
  // through the two RPCs, which also move the ticket and return it.
  var quotesByJob = {};
  async function quotes(jobId) {
    requireId(jobId, 'ticket');
    if (demoFlag) return (quotesByJob[jobId] || []).slice();
    var c = readable();
    var r = await timed(c.from('service_quotes').select('*').eq('job_id', jobId)
      .order('version', { ascending: false }).limit(50), READ_MS);
    if (r && r.error) throw asError(r.error);
    quotesByJob[jobId] = (r && r.data) || [];
    return quotesByJob[jobId].slice();
  }
  function cachedQuotes(jobId) { return (quotesByJob[jobId] || []).slice(); }
  function keepQuote(q) {
    if (!q || !q.job_id) return;
    var list = (quotesByJob[q.job_id] || []).filter(function (x) { return x.id !== q.id; });
    // A new quote replaces one still waiting (the server marks it withdrawn).
    if (q.status === 'sent') list = list.map(function (x) { return x.status === 'sent' ? Object.assign({}, x, { status: 'withdrawn' }) : x; });
    list.push(q);
    list.sort(function (a, b) { return (Number(b.version) || 0) - (Number(a.version) || 0); });
    quotesByJob[q.job_id] = list;
  }
  // lines: [{ kind, text, qty, price }]; prices include GST.
  async function sendQuote(jobId, from, lines, diagnosis, note, promisedAt) {
    writable();
    requireId(jobId, 'ticket');
    if (!Array.isArray(lines) || !lines.length) throw new Error('NEO_GATE: Add at least one line to the quote.');
    var res = await rpc('service_quote_send', {
      p_job_id: jobId, p_from: clean(from), p_lines: lines, p_diagnosis: clean(diagnosis),
      p_note: clean(note), p_promised_at: promisedAt || null
    });
    if (res && res.quote) keepQuote(res.quote);
    await applyJobResult(jobId, res);
    emit('quotes');
    return res;
  }
  // approved: the line numbers (n) the customer said yes to; [] declines it.
  async function decideQuote(jobId, quoteId, approved, via, note) {
    writable();
    requireId(jobId, 'ticket');
    requireId(quoteId, 'quote');
    var res = await rpc('service_quote_decide', {
      p_quote_id: quoteId, p_approved: (approved || []).map(Number), p_via: clean(via), p_note: clean(note)
    });
    if (res && res.quote) keepQuote(res.quote);
    await applyJobResult(jobId, res);
    emit('quotes');
    return res;
  }

  // ── handover (1.13, sql/service-v2.9.sql) ─────────────────────────────────
  var paymentsByJob = {};
  async function payments(jobId) {
    requireId(jobId, 'ticket');
    if (demoFlag) return (paymentsByJob[jobId] || []).slice();
    var c = readable();
    var r = await timed(c.from('service_payments').select('*').eq('job_id', jobId)
      .order('received_at', { ascending: true }).limit(50), READ_MS);
    if (r && r.error) throw asError(r.error);
    paymentsByJob[jobId] = (r && r.data) || [];
    return paymentsByJob[jobId].slice();
  }
  function cachedPayments(jobId) { return (paymentsByJob[jobId] || []).slice(); }
  // o: { outcome, billTotal, payments: [{ amount, method, reference }],
  //      collectedBy, collectedPhone, workDone, note }. Closes the ticket.
  async function handover(jobId, from, o) {
    writable();
    requireId(jobId, 'ticket');
    o = o || {};
    var bill = Number(o.billTotal);
    if (!isFinite(bill) || bill < 0) throw new Error('NEO_GATE: Give the bill total incl. GST — ₹0 if there is no charge.');
    var res = await rpc('service_handover', {
      p_job_id: jobId, p_from: clean(from), p_outcome: clean(o.outcome), p_bill_total: Math.round(bill * 100) / 100,
      p_payments: (o.payments || []).map(function (p) {
        return { amount: Math.round(Number(p.amount) * 100) / 100, method: clean(p.method), reference: clean(p.reference) };
      }),
      p_collected_by: clean(o.collectedBy), p_collected_phone: clean(o.collectedPhone),
      p_work_done: clean(o.workDone), p_note: clean(o.note)
    });
    if (res && Array.isArray(res.payments)) paymentsByJob[jobId] = res.payments;
    await applyJobResult(jobId, res);
    emit('jobs');
    return res;
  }

  // mediaIds (1.16, server v2.12): photos already uploaded for this note. Sent
  // only when there are some, so a note without photos works on any server.
  function noteMediaIds(ids) {
    return (Array.isArray(ids) ? ids : []).map(function (x) { return Number(x); })
      .filter(function (x) { return isFinite(x) && x > 0; });
  }
  async function addNote(jobId, body, visible, mediaIds) {
    writable();
    requireId(jobId, 'ticket');
    var text = need(body, 'Write something first.');
    var params = { p_job_id: jobId, p_body: text, p_visible: visible === true };
    var ids = noteMediaIds(mediaIds);
    if (ids.length) params.p_media_ids = ids;
    return rpc('service_add_note', params);
  }

  // ── the customer contact log (sql/service-v2.15.sql) ─────────────────────
  // o: { kind, refId, channel, outcome, stageKey, stageLabel, body, nextUpdateAt }.
  // The server fills in who, when, the code and the phone. Builds are never
  // demo data, so a build contact still goes to the server in demo mode.
  async function logContact(o) {
    o = o || {};
    if (o.kind === 'build') liveWritable(); else writable();
    requireId(o.refId, 'ticket');
    var row = await rpc('care_log', { p: {
      kind: o.kind, ref_id: String(o.refId), channel: o.channel, outcome: o.outcome,
      stage_key: o.stageKey || '', stage_label: o.stageLabel || '', body: clean(o.body),
      next_update_at: o.nextUpdateAt || null, client_request_id: o.requestId || uuid()
    } });
    if (row && row.id != null) { contactById[String(row.id)] = row; contactState = 'on'; emit('contacts'); }
    return row;
  }

  // ── customer questions (sql/service-v2.16.sql; builds: ticket_queries) ────
  async function askQuestion(o) {
    var text = need(o && o.text, 'Write the question first.');
    requireId(o.refId, 'ticket');
    if (o.kind === 'build') {
      var c = liveWritable();
      var r = await timed(c.from('ticket_queries').insert({ ticket_id: String(o.refId), question: text, status: 'open', raised_by: myName() || myEmail() }).select().maybeSingle(), WRITE_MS);
      if (r && r.error) throw asError(r.error);
      if (r && r.data) onQueryChange({ new: r.data });
      return 'asked';
    }
    writable();
    if (questionState !== 'on') {
      // An older server: the question is kept on the ticket as a staff note.
      if (o.kind === 'service') await addNote(o.refId, 'Customer question: ' + text, false);
      else await rmaNote(o.refId, 'Customer question: ' + text, false);
      return 'noted';
    }
    var row = await rpc('care_ask', { p: { kind: o.kind, ref_id: String(o.refId), question: text, client_request_id: o.requestId || uuid() } });
    if (row && row.id != null) onQuestionChange({ new: row });
    return 'asked';
  }
  async function answerQuestion(key, text) {
    var a = need(text, 'Write the answer first.');
    if (String(key).indexOf('tq:') === 0) {
      var c = liveWritable();
      var r = await timed(c.from('ticket_queries').update({ answer: a, status: 'answered', answered_by: myName() || myEmail(), answered_at: new Date().toISOString() }).eq('id', String(key).slice(3)).select().maybeSingle(), WRITE_MS);
      if (r && r.error) throw asError(r.error);
      if (!r || !r.data) throw new Error('NEO_GATE: That question no longer exists.');
      onQueryChange({ new: r.data });
      try { if (typeof loadTicketQueryCounts === 'function') loadTicketQueryCounts(); } catch (e) { /* the badge follows later */ }
      return;
    }
    writable();
    var row = await rpc('care_answer', { p_id: Number(String(key).slice(2)), p_answer: a, p_close: false });
    if (row && row.id != null) onQuestionChange({ new: row });
  }

  // ── a finished build handed to its customer ───────────────────────────────
  // The same columns the sales board on the website writes.
  async function setHandedOver(ticketId, on) {
    var c = liveWritable();
    requireId(ticketId, 'build');
    var now = new Date().toISOString();
    var r = await timed(c.from('tickets').update(on ? { handed_over_at: now, handed_over_by: myEmail(), updated_at: now } : { handed_over_at: null, handed_over_by: null, updated_at: now })
      .eq('id', ticketId).eq('status', 'completed').select('id, handed_over_at, handed_over_by, updated_at').maybeSingle(), WRITE_MS);
    if (r && r.error) throw asError(r.error);
    if (!r || !r.data) throw new Error('NEO_GATE: Only a finished build can be handed over.');
    try {
      var t = appState.tickets.filter(function (x) { return x && x.id === ticketId; })[0];
      if (t) { t.handedOverAt = r.data.handed_over_at; t.handedOverBy = r.data.handed_over_by; t.updatedAt = r.data.updated_at; }
      if (typeof saveDatabase === 'function') saveDatabase();
    } catch (e) { /* the next sync brings it */ }
    try { window.dispatchEvent(new CustomEvent('neo-builds-changed')); } catch (e) { /* no window events */ }
    return r.data;
  }

  // ── device password (sql/service-v2.1.sql) ────────────────────────────────
  // The value goes straight to the server and straight back to the one caller
  // that asked. It never enters a cache, an event, a log line or an error we
  // build: only has_device_password (a yes/no) is kept, on the cached job.
  var SECRET_MAX = 500;               // service_secrets.secret is 1–500 characters

  // Saves, changes or (with an empty / blank value) removes it. Stored
  // exactly as typed. Desk and up, open tickets only (the server checks).
  async function setDevicePassword(jobId, secret) {
    writable();
    requireId(jobId, 'ticket');
    var s = secret == null ? '' : String(secret);
    if (s.length > SECRET_MAX) throw new Error('NEO_GATE: That password is too long — keep it under ' + SECRET_MAX + ' characters.');
    var res = await rpc('service_set_password', { p_job_id: jobId, p_secret: s.trim() ? s : null });
    await applyJobResult(jobId, res);
    return { ok: !(res && res.ok === false), has_device_password: !!(res && res.has_device_password), unchanged: !!(res && res.unchanged) };
  }

  // Reads it. Every read the server answers with a password is written on the
  // ticket's internal timeline ("Device password viewed by …"). Demo mode has
  // no passwords: it answers a placeholder and sends nothing.
  async function getDevicePassword(jobId) {
    requireId(jobId, 'ticket');
    if (demoFlag) return { secret: '1234 (demo)', set_by_name: 'Demo', set_at: null };
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('service_get_password', { p_job_id: jobId }, READ_MS);
    var r = res && typeof res === 'object' ? res : {};
    return {
      secret: r.secret == null ? null : String(r.secret),
      set_by_name: r.set_by_name == null ? null : String(r.set_by_name),
      set_at: r.set_at || null
    };
  }

  function getGeo(ms) {
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (v) { if (!done) { done = true; resolve(v); } };
      try {
        if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') return finish(null);
        setTimeout(function () { finish(null); }, ms);
        navigator.geolocation.getCurrentPosition(function (pos) {
          var c = pos && pos.coords;
          finish(c ? { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy } : null);
        }, function () { finish(null); }, { enableHighAccuracy: false, timeout: ms, maximumAge: 120000 });
      } catch (e) { finish(null); }
    });
  }

  // "Left shop / Checked in / Checked out". `at` is the moment of the press,
  // not when the location (best effort, at most 3 s) came back. Pass the
  // previous result's client_request_id to retry the same press safely.
  async function fieldActivity(jobId, kind, outcome, note, clientRequestId) {
    writable();
    requireId(jobId, 'ticket');
    if (FIELD_KINDS.indexOf(kind) === -1) throw new Error('NEO_GATE: Unknown field action.');
    var out = clean(outcome);
    if (out && FIELD_OUTCOMES.indexOf(out) === -1) throw new Error('NEO_GATE: Unknown visit outcome.');
    if (kind === 'departed' && !out) throw new Error('NEO_GATE: Say how the visit ended.');
    var at = new Date().toISOString();
    var crid = clientRequestId || uuid();
    var geo = await getGeo(GEO_MS);
    var p = {
      client_request_id: crid, module: 'service', ref_type: 'service_job', ref_id: jobId,
      kind: kind, outcome: out, at: at, note: clean(note), source: 'desktop'
    };
    if (geo && isFinite(geo.lat) && isFinite(geo.lng)) {
      p.lat = geo.lat; p.lng = geo.lng;
      if (isFinite(geo.accuracy)) p.accuracy_m = geo.accuracy;
    }
    var res = await rpc('record_field_activity', { p: p });
    try { await fetchJobsInto([jobId], true); } catch (e) { quiet('jobs')(e); }
    if (res && typeof res === 'object' && !res.client_request_id) res.client_request_id = crid;
    return res;
  }

  // ── RMA writes ─────────────────────────────────────────────────────────────
  function looksLikeUnit(o) {
    return !!(o && typeof o === 'object' && o.id != null && ('intake_id' in o) && ('stage' in o) && ('public_code' in o));
  }
  async function afterRmaWrite(res, ids) {
    var more = [];
    if (res && typeof res === 'object') {
      if (looksLikeUnit(res)) { mergeUnit(res, true); more.push(res.id); }
      if (looksLikeUnit(res.unit)) { mergeUnit(res.unit, true); more.push(res.unit.id); }
      asArray(res.units).forEach(function (u) {
        if (!u || u.id == null) return;
        if (looksLikeUnit(u)) mergeUnit(u, true);
        more.push(u.id);
      });
      if (res.followup_job_id) {
        try { await fetchJobsInto([String(res.followup_job_id)], true); } catch (e) { quiet('jobs')(e); }
      }
      emit('units');
    }
    try { await refreshUnits((ids || []).concat(more)); } catch (e) { quiet('units')(e); }
    return res;
  }

  // payload per SPEC §2.10 rma_create (+ A14 already_with_vendor). Like
  // createJob, a missing client_request_id is added to the caller's object.
  async function createRma(payload) {
    writable();
    if (!payload || typeof payload !== 'object') throw new Error('NEO_GATE: Nothing to create.');
    if (!Array.isArray(payload.units) || !payload.units.length) throw new Error('NEO_GATE: Add at least one part.');
    if (payload.units.length > 20) throw new Error('NEO_GATE: One arrival can hold at most 20 parts. Log the rest as a second arrival.');
    if (!payload.client_request_id) payload.client_request_id = uuid();
    var p = Object.assign({}, payload, {
      units: payload.units.map(function (u) { return normTsFields(u || {}); })
    });
    var res = await rpc('rma_create', { p: p });
    await afterRmaWrite(res, []);
    if (payload.service_job_id && SAFE_ID.test(String(payload.service_job_id))) {
      try { await fetchJobsInto([String(payload.service_job_id)], true); } catch (e) { quiet('jobs')(e); }
    }
    return res;
  }

  async function receiveRma(ids, note) {
    writable();
    var list = idList(ids, 'RMA part');
    var res = await rpc('rma_receive', { p_case_ids: list, p_note: clean(note) });
    return afterRmaWrite(res, list);
  }

  async function moveRma(id, from, to, note, visible, extra) {
    writable();
    requireId(id, 'RMA part');
    var target = need(to, 'Choose where to move it.');
    var cached = unitById[id];
    var res = await rpc('rma_move', {
      p_case_id: id,
      p_from: clean(from) || (cached && cached.stage) || null,
      p_to: target,
      p_note: clean(note),
      p_visible: visible === true,
      p_extra: normTsFields(extra && typeof extra === 'object' ? extra : {})
    });
    return afterRmaWrite(res, [id]);
  }

  // dispatchRma(ids, vendorId, courier, awb, cost, note[, mode, carriedBy])
  // or dispatchRma(ids, { vendorId, mode, courier, awb, cost, note, carriedBy }).
  // SPEC-AMENDMENTS A9: an AWB only for a courier; otherwise who carried it or
  // a note.
  async function dispatchRma(ids, vendorId, courier, awb, cost, note, mode, carriedBy) {
    writable();
    var list = idList(ids, 'RMA part');
    var o = (vendorId && typeof vendorId === 'object')
      ? vendorId
      : { vendorId: vendorId, courier: courier, awb: awb, cost: cost, note: note, mode: mode, carriedBy: carriedBy };
    var m = clean(o.mode) || 'courier';
    if (SHIP_MODES.indexOf(m) === -1) throw new Error('NEO_GATE: Choose how it is going to the vendor.');
    var vid = toInt(o.vendorId);
    if (vid == null) throw new Error('NEO_GATE: Choose the vendor.');
    var awbText = clean(o.awb);
    if (m === 'courier' && !awbText) throw new Error('NEO_GATE: Enter the AWB (tracking number) from the courier slip.');
    if (m !== 'courier' && !clean(o.carriedBy) && !clean(o.note)) throw new Error('NEO_GATE: Say who carried it, or add a note.');
    var res = await rpc('rma_dispatch', {
      p_case_ids: list, p_vendor_id: vid, p_mode: m, p_courier: clean(o.courier), p_awb: awbText,
      p_cost: toNum(o.cost), p_note: clean(o.note), p_carried_by: clean(o.carriedBy)
    });
    return afterRmaWrite(res, list);
  }

  // 1.15 (v2.11): record an RMA step — check, verify, submitted, accepted,
  // progress or ready. The server checks the gate and writes the customer's
  // line; a NEO_GATE message says what is missing.
  var RMA_STEP_NAMES = ['check', 'verify', 'submitted', 'accepted', 'progress', 'ready'];
  async function rmaStep(id, step, payload) {
    writable();
    requireId(id, 'RMA part');
    if (RMA_STEP_NAMES.indexOf(step) === -1) throw new Error('NEO_GATE: That is not one of the RMA steps.');
    var p = {};
    Object.keys(payload || {}).forEach(function (k) {
      var v = payload[k];
      if (v === '' || v === undefined) return;
      p[k] = typeof v === 'string' ? v.trim() : v;
    });
    var res = await rpc('rma_step', { p_case_id: id, p_step: step, p: p });
    return afterRmaWrite(res, [id]);
  }

  // ── 1.20 (v2.18): the serial photo, the handover, deleting ────────────────
  async function setSerial(id, p) {
    writable();
    requireId(id, 'RMA part');
    var q = { method: p.method, serial: clean(p.serial), again: clean(p.again), note: clean(p.note) };
    if (p.mediaId != null) q.media_id = Number(p.mediaId);
    var res = await rpc('rma_serial', { p_case_id: id, p: q });
    return afterRmaWrite(res, [id]);
  }
  // → true when the second person read the same serial.
  async function crossSerial(id, serial) {
    writable();
    requireId(id, 'RMA part');
    var res = await rpc('rma_serial_cross', { p_case_id: id, p_serial: need(serial, 'Type the serial number you read on the part.') });
    await afterRmaWrite(res, [id]);
    return !!(res && res.match);
  }
  async function setHandover(intakeId, p) {
    writable();
    requireId(intakeId, 'RMA arrival');
    var res = await rpc('rma_handover', { p_intake_id: intakeId, p: { handed_by: clean(p.by), handed_to: clean(p.to), handed_at: p.at } });
    if (res && res.id) { mergeIntake(res); emit('intakes'); emit('units'); }
    return res;
  }
  // Who may delete a ticket: { can, owner, service }. A server without v2.18:
  // nobody; without v2.19: RMA tickets only.
  var deleteAcc = null, deleteAccFor = '';
  async function deleteAccess(fresh) {
    var me = who();
    if (demoFlag || !client() || !me) return { can: false, owner: false, service: false };
    if (deleteAcc && deleteAccFor === me && !fresh) return deleteAcc;
    try {
      var r = await rpc('rma_can_delete', {}, READ_MS);
      if (who() !== me) return { can: false, owner: false, service: false };
      deleteAcc = { can: !!(r && r.can), owner: !!(r && r.owner), service: !!(r && r.service) };
      deleteAccFor = me;
    } catch (e) { return { can: false, owner: false, service: false }; }
    return deleteAcc;
  }
  async function deleteRma(id, reason) {
    writable();
    requireId(id, 'RMA part');
    var u = unitById[id];
    var res = await rpc('rma_delete', { p_case_id: id, p_reason: clean(reason) });
    if (unitById[id]) { delete unitById[id]; unitsList = null; emit('units'); }
    if (u && u.service_job_id) { try { await fetchJobsInto([String(u.service_job_id)], true); } catch (e) { quiet('jobs')(e); } }
    return res;
  }
  async function deleteJob(id, reason) {
    writable();
    requireId(id, 'ticket');
    var units = unitsOfJob(id).map(function (u) { return u.id; });
    var res = await rpc('service_delete', { p_job_id: id, p_reason: clean(reason) });
    delete pinnedJobs[String(id)];
    if (dropJob(String(id))) { emit('jobs'); emit('items'); }
    if (units.length) { try { await refreshUnits(units); } catch (e) { quiet('units')(e); } }
    return res;
  }
  // Both kinds, newest first: the server keeps one list.
  async function deletedTickets() {
    if (demoFlag) return [];
    readable();
    var r = await rpc('rma_deleted_list', {}, READ_MS);
    return Array.isArray(r) ? r : [];
  }
  async function restoreTicket(deletedId) {
    writable();
    var res = await rpc('rma_restore', { p_id: Number(deletedId) });
    if (res && res.id) {
      try { await (res.kind === 'service' ? fetchJobsInto([String(res.id)], true) : refreshUnits([String(res.id)])); }
      catch (e) { quiet(res.kind === 'service' ? 'jobs' : 'units')(e); }
    }
    return res;
  }

  // 1.15: the centre directory. Plain table writes under RLS (rma desk), like
  // addVendor; the database checks the shapes.
  function rowOrThrow(r, what) {
    if (r && r.error) {
      var e = asError(r.error);
      if (String(e.code) === '23505') throw new Error('NEO_GATE: ' + what + ' is already in the list.');
      throw e;
    }
    if (!r || !r.data) throw new Error('NEO_DENIED: That change was not saved — you may not have access to the RMA desk.');
    return r.data;
  }
  async function saveBrand(row) {
    var c = writable();
    var name = need(row && row.name, 'Enter the brand name.');
    var months = row.warranty_months == null || row.warranty_months === '' ? null : toInt(row.warranty_months);
    if (months != null && (months < 0 || months > 240)) throw new Error('NEO_GATE: Warranty months should be between 0 and 240.');
    var rec = { name: name, warranty_months: months, invoice_needed: row.invoice_needed !== false, notes: clean(row.notes) };
    var q = row.id != null
      ? c.from('rma_brands').update(rec).eq('id', row.id).select().single()
      : c.from('rma_brands').insert(Object.assign({ created_by: (profile() && profile().full_name) || null }, rec)).select().single();
    var data = rowOrThrow(await timed(q, WRITE_MS, WRITE_TIMEOUT_MSG), name);
    brandList = brandList.filter(function (b) { return String(b.id) !== String(data.id); }).concat([data])
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    emit('vendors');
    return data;
  }
  async function saveRoute(row) {
    var c = writable();
    if (!row || row.brand_id == null || row.brand_id === '') throw new Error('NEO_GATE: Choose the brand.');
    if (row.vendor_id == null || row.vendor_id === '') throw new Error('NEO_GATE: Choose the service centre.');
    var rec = {
      brand_id: toInt(row.brand_id), vendor_id: toInt(row.vendor_id), kind: clean(row.kind),
      model_hint: clean(row.model_hint), invoice_rule: clean(row.invoice_rule), return_how: clean(row.return_how), notes: clean(row.notes)
    };
    var q = row.id != null
      ? c.from('rma_routes').update(rec).eq('id', row.id).select().single()
      : c.from('rma_routes').insert(Object.assign({ created_by: (profile() && profile().full_name) || null }, rec)).select().single();
    var data = rowOrThrow(await timed(q, WRITE_MS, WRITE_TIMEOUT_MSG), 'That brand and centre');
    routeList = routeList.filter(function (x) { return String(x.id) !== String(data.id); }).concat([data]);
    emit('vendors');
    return data;
  }
  async function deleteRoute(id) {
    var c = writable();
    requireId(id, 'route');
    var r = await timed(c.from('rma_routes').delete().eq('id', id).select(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    routeList = routeList.filter(function (x) { return String(x.id) !== String(id); });
    emit('vendors');
    return true;
  }
  var VENDOR_KIND_KEYS = ['brand', 'distributor', 'service_centre', 'portal'];
  async function saveVendor(row) {
    var c = writable();
    var name = need(row && row.name, 'Enter the name of the service centre.');
    var tat = row.typical_tat_days == null || row.typical_tat_days === '' ? 14 : toInt(row.typical_tat_days);
    if (tat == null || tat < 1 || tat > 365) throw new Error('NEO_GATE: Typical turnaround must be between 1 and 365 days.');
    var kind = clean(row.kind) || 'service_centre';
    if (VENDOR_KIND_KEYS.indexOf(kind) === -1) throw new Error('NEO_GATE: Choose what kind of place this is.');
    var rec = {
      name: name, public_name: clean(row.public_name) || name, kind: kind, typical_tat_days: tat,
      contact: clean(row.contact), address: clean(row.address), portal_url: clean(row.portal_url),
      submit_how: clean(row.submit_how), invoice_rule: clean(row.invoice_rule), return_how: clean(row.return_how), notes: clean(row.notes)
    };
    if (row.active === false) rec.active = false;
    var q = row.id != null
      ? c.from('rma_vendors').update(rec).eq('id', row.id).select().single()
      : c.from('rma_vendors').insert(rec).select().single();
    var data = rowOrThrow(await timed(q, WRITE_MS, WRITE_TIMEOUT_MSG), name);
    mergeVendor(data);
    emit('vendors');
    return vendorById[String(data.id)];
  }

  // 1.16 (v2.13): QC after a service.
  function mergeQc(row) {
    if (!row || row.id == null) return;
    qcList = [row].concat(qcList.filter(function (q) { return String(q.id) !== String(row.id); }));
    emit('qc');
  }
  async function sendToQc(jobId, o) {
    writable();
    requireId(jobId, 'ticket');
    o = o || {};
    var res = await rpc('service_qc_send', {
      p_job_id: jobId, p_goals: Array.isArray(o.goals) ? o.goals : [], p_charge: o.charge === 'paid' ? 'paid' : 'free',
      p_amount: o.charge === 'paid' ? toNum(o.amount) : null, p_minutes: Number(o.minutes) || 15, p_words: clean(o.words)
    });
    mergeQc(res);
    try { await fetchJobsInto([String(jobId)], true); } catch (e) { quiet('jobs')(e); }
    return res;
  }
  async function cancelQc(id, reason) {
    writable();
    var res = await rpc('service_qc_cancel', { p_id: Number(id), p_reason: clean(reason) });
    mergeQc(res);
    return res;
  }
  async function startQc(id) {
    writable();
    var res = await rpc('service_qc_start', { p_id: Number(id) });
    mergeQc(res);
    return res;
  }
  async function finishQc(id, passed, results, summary) {
    writable();
    var res = await rpc('service_qc_finish', { p_id: Number(id), p_passed: passed === true, p_results: results || {}, p_summary: clean(summary) });
    mergeQc(res);
    return res;
  }

  async function vendorResult(id, result, reason, replacementSerial, courier, awb, note) {
    writable();
    requireId(id, 'RMA part');
    if (VENDOR_RESULTS.indexOf(result) === -1) throw new Error('NEO_GATE: Choose what the vendor did.');
    var serial = clean(replacementSerial);
    if (result === 'replaced' && !serial) throw new Error('NEO_GATE: Enter the serial of the replacement part.');
    var res = await rpc('rma_vendor_result', {
      p_case_id: id, p_result: result, p_reason: clean(reason), p_replacement_serial: serial,
      p_courier: clean(courier), p_awb: clean(awb), p_note: clean(note)
    });
    return afterRmaWrite(res, [id]);
  }

  async function setFee(id, amount, feeStatus, ref, note) {
    writable();
    requireId(id, 'RMA part');
    if (FEE_STATUSES.indexOf(feeStatus) === -1) throw new Error('NEO_GATE: Choose the fee status.');
    var amt = toNum(amount);
    if (amt != null && amt < 0) throw new Error("NEO_GATE: The fee can't be negative.");
    if (feeStatus === 'paid' && !clean(ref)) throw new Error('NEO_GATE: Enter the bill number for the payment.');
    if (feeStatus === 'waived' && !clean(note)) throw new Error('NEO_GATE: Say why the fee is waived.');
    var res = await rpc('rma_set_fee', { p_case_id: id, p_amount: amt, p_status: feeStatus, p_ref: clean(ref), p_note: clean(note) });
    return afterRmaWrite(res, [id]);
  }

  // SPEC-AMENDMENTS A5: an in-store ticket goes to 'ready' (outcome, normally
  // returned_rma_pending) or 'in_service'; an on-site one to 'revisit_needed'
  // or 'work_done'. The parts may go back by courier. No target (null or '')
  // only releases the parts: a closed ticket stays closed, and the server
  // decides whether an open one may stay where it is.
  async function releaseHold(ids, jobTo, outcome, note, returnMethod, returnAddress) {
    writable();
    var list = idList(ids, 'RMA part');
    var to = (jobTo == null || jobTo === '') ? null : jobTo;
    if (to !== null && RELEASE_TARGETS.indexOf(to) === -1) throw new Error('NEO_GATE: Choose what happens to the ticket now.');
    var params = {
      p_case_ids: list, p_job_to: to,
      // Only 'ready' records an outcome; the server ignores it for the rest.
      p_outcome: to === 'ready' ? (clean(outcome) || 'returned_rma_pending') : null,
      p_note: clean(note)
    };
    // Sent only when used, so this works against the signature with or
    // without A5's two optional parameters.
    var rm = clean(returnMethod);
    if (rm) {
      if (rm === 'courier' && !clean(returnAddress)) throw new Error('NEO_GATE: Enter the address to courier the part back to.');
      params.p_return_method = rm;
      params.p_return_address = clean(returnAddress);
    }
    var res = await rpc('rma_release_hold', params);
    var jobIds = uniq(list.map(function (id) { return unitById[id] && unitById[id].service_job_id; }));
    await afterRmaWrite(res, list);
    if (jobIds.length) { try { await fetchJobsInto(jobIds, true); } catch (e) { quiet('jobs')(e); } }
    return res;
  }

  async function advanceReplace(id, stockSerial, note) {
    writable();
    requireId(id, 'RMA part');
    var serial = need(stockSerial, 'Enter the serial of the part taken from stock.');
    var res = await rpc('rma_advance_replace', { p_case_id: id, p_stock_serial: serial, p_note: clean(note) });
    return afterRmaWrite(res, [id]);
  }

  async function claimRma(id) {
    writable();
    requireId(id, 'RMA part');
    var res = await rpc('rma_claim', { p_case_id: id });
    return afterRmaWrite(res, [id]);
  }

  async function rmaNote(id, body, visible, mediaIds) {
    writable();
    requireId(id, 'RMA part');
    var text = need(body, 'Write something first.');
    var params = { p_case_id: id, p_body: text, p_visible: visible === true };
    var ids = noteMediaIds(mediaIds);
    if (ids.length) params.p_media_ids = ids;
    return rpc('rma_add_note', params);
  }

  // Column-diff UPDATE, only the columns the server grants.
  async function updateRma(id, patch) {
    var c = writable();
    requireId(id, 'RMA part');
    if (!patch || typeof patch !== 'object') throw new Error('NEO_GATE: Nothing to save.');
    var clean2 = {};
    Object.keys(patch).forEach(function (k) {
      if (k === 'updated_at') return;            // the trigger stamps it
      if (!UNIT_EDITABLE[k]) throw new Error('NEO_GATE: ' + k + " can't be edited here.");
      clean2[k] = k === 'vendor_id' ? toInt(patch[k]) : patch[k];
    });
    var base = unitById[id] || null;
    var diff = diffAgainst(base, normTsFields(clean2));
    if (!Object.keys(diff).length) return base;
    var r = await timed(c.from('rma_cases').update(diff).eq('id', id).select().maybeSingle(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    if (!r || !r.data) throw new Error("NEO_DENIED: That change was not saved — you may not have access to this part, or it no longer exists.");
    mergeUnit(r.data, true);
    emit('units');
    // Vendor and expected date feed the linked ticket's "waiting on" line.
    if (r.data.service_job_id) { try { await fetchJobsInto([String(r.data.service_job_id)], true); } catch (e) { quiet('jobs')(e); } }
    return unitById[id];
  }

  // Not in SPEC §4.3 by name; the intake's column grant (§2.6) exists, and
  // this keeps the RMA screen from writing to it directly.
  async function updateIntake(id, patch) {
    var c = writable();
    requireId(id, 'RMA arrival');
    if (!patch || typeof patch !== 'object') throw new Error('NEO_GATE: Nothing to save.');
    Object.keys(patch).forEach(function (k) {
      if (!INTAKE_EDITABLE[k]) throw new Error('NEO_GATE: ' + k + " can't be edited here.");
    });
    var base = intakeById[id] || null;
    var diff = diffAgainst(base, patch);
    if (!Object.keys(diff).length) return base;
    var r = await timed(c.from('rma_intakes').update(diff).eq('id', id).select().maybeSingle(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    if (!r || !r.data) throw new Error("NEO_DENIED: That change was not saved — you may not have access to this arrival, or it no longer exists.");
    mergeIntake(r.data);
    emit('intakes');
    emit('units');
    return intakeById[id];
  }

  async function addVendor(name, publicName, tatDays, kind) {
    var c = writable();
    var n = need(name, 'Enter the vendor name.');
    var tat = tatDays == null || tatDays === '' ? 14 : toInt(tatDays);
    if (tat == null || tat < 1 || tat > 365) throw new Error('NEO_GATE: Typical turnaround must be between 1 and 365 days.');
    var k = clean(kind) || 'brand';
    if (['brand', 'distributor', 'service_centre'].indexOf(k) === -1) throw new Error('NEO_GATE: Choose the kind of vendor.');
    var r = await timed(c.from('rma_vendors').insert({
      name: n, public_name: clean(publicName) || n, typical_tat_days: tat, kind: k
    }).select().single(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) {
      var e = asError(r.error);
      if (String(e.code) === '23505') throw new Error('NEO_GATE: A vendor called ' + n + ' already exists.');
      throw e;
    }
    mergeVendor(r.data);
    emit('vendors');
    return vendorById[String(r.data.id)];
  }

  // ── media writes ───────────────────────────────────────────────────────────
  function fileInfo(file) {
    var t = String(file.type || '').toLowerCase();
    var n = String(file.name || '').toLowerCase();
    var ext = (n.match(/\.([a-z0-9]+)$/) || [])[1] || '';
    if (t === 'image/jpeg' || t === 'image/jpg' || t === 'image/pjpeg') return { kind: 'jpeg', mime: 'image/jpeg', ext: 'jpg', resize: true };
    if (t === 'image/png') return { kind: 'png', mime: 'image/png', ext: 'png', resize: true };
    if (t === 'image/webp') return { kind: 'webp', mime: 'image/webp', ext: 'webp', resize: true };
    if (t === 'image/heic' || t === 'image/heif') return { kind: 'heic', mime: t, ext: t === 'image/heif' ? 'heif' : 'heic', resize: false };
    if (t === 'application/pdf') return { kind: 'pdf', mime: 'application/pdf', ext: 'pdf', resize: false };
    // Windows often reports no type (HEIC) or a generic one: go by extension.
    if (!t || t === 'application/octet-stream') {
      if (ext === 'jpg' || ext === 'jpeg') return { kind: 'jpeg', mime: 'image/jpeg', ext: 'jpg', resize: true };
      if (ext === 'png') return { kind: 'png', mime: 'image/png', ext: 'png', resize: true };
      if (ext === 'webp') return { kind: 'webp', mime: 'image/webp', ext: 'webp', resize: true };
      if (ext === 'heic') return { kind: 'heic', mime: 'image/heic', ext: 'heic', resize: false };
      if (ext === 'heif') return { kind: 'heic', mime: 'image/heif', ext: 'heif', resize: false };
      if (ext === 'pdf') return { kind: 'pdf', mime: 'application/pdf', ext: 'pdf', resize: false };
    }
    return null;
  }

  function loadImageEl(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('image decode failed')); };
      img.src = url;
    });
  }

  // Longest side ≤ 2048 px, JPEG q 0.85. Re-encoding also drops EXIF (a
  // phone photo's GPS position). Any failure → null, and the original is
  // uploaded unchanged.
  async function shrinkImage(file, side) {
    var bmp = null, url = null;
    try {
      var src, w, h;
      if (typeof createImageBitmap === 'function') {
        try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
        catch (e) { bmp = await createImageBitmap(file); }
        src = bmp; w = bmp.width; h = bmp.height;
      } else {
        url = URL.createObjectURL(file);
        src = await loadImageEl(url); w = src.naturalWidth; h = src.naturalHeight;
      }
      if (!w || !h) return null;
      var scale = Math.min(1, (side || MAX_SIDE) / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      var canvas = document.createElement('canvas');
      canvas.width = cw; canvas.height = ch;
      var ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';                 // a transparent PNG must not turn black
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(src, 0, 0, cw, ch);
      var blob = await new Promise(function (resolve) {
        try { canvas.toBlob(function (b) { resolve(b); }, 'image/jpeg', JPEG_Q); } catch (e) { resolve(null); }
      });
      return blob && blob.size ? blob : null;
    } catch (e) {
      return null;
    } finally {
      try { if (bmp && typeof bmp.close === 'function') bmp.close(); } catch (e) { /* ignore */ }
      try { if (url) URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
    }
  }

  function phaseFor(r) {
    if (r === 'during' || r === 'after') return r;
    if (INTAKE_PHASE_ROLES.indexOf(r) !== -1) return 'intake';
    // SPEC-GAP: §4.3 names the phase only for the roles above. The legacy
    // column has only ever held intake / during / after (old clients filter on
    // it), so the remaining roles map onto those three.
    if (r === 'return_condition') return 'after';
    return 'during';                              // vendor_doc, other
  }

  // uploadMedia({ jobId?, caseId?, itemId?, role, remark, file }) → the new
  // media row. Path: <jobId>/<rand>.<ext>, or rma/<caseId>/<rand>.<ext> when
  // the photo belongs to an RMA part (the row then carries both ids if both
  // were given). The stored object is removed again if the row cannot be
  // written, so the bucket never fills with files nothing points at.
  async function uploadMedia(opts) {
    var c = writable();
    opts = opts || {};
    var jobId = opts.jobId ? requireId(String(opts.jobId), 'ticket') : null;
    var caseId = opts.caseId ? requireId(String(opts.caseId), 'RMA part') : null;
    var itemId = opts.itemId ? requireId(String(opts.itemId), 'item') : null;
    if (!jobId && !caseId) throw new Error('NEO_GATE: Say which ticket or RMA part the photo belongs to.');
    var r = opts.role || 'condition';
    if (MEDIA_ROLES.indexOf(r) === -1) throw new Error('NEO_GATE: Choose what the photo shows.');
    var file = opts.file;
    if (!file || typeof file.size !== 'number') throw new Error('NEO_GATE: Choose a file first.');
    if (!file.size) throw new Error('NEO_GATE: That file is empty.');
    var info = fileInfo(file);
    if (!info) throw new Error("NEO_GATE: That file type isn't supported. Use JPEG, PNG, WebP, HEIC or PDF.");
    if (info.kind === 'pdf' && PDF_ROLES.indexOf(r) === -1) {
      throw new Error('NEO_GATE: A PDF can only be added as an invoice or a vendor document.');
    }
    if (file.size > MAX_FILE) throw new Error('NEO_GATE: That file is over the 15 MB limit.');

    var body = file, mime = info.mime, ext = info.ext;
    if (info.resize) {
      var small = await shrinkImage(file, r === 'serial_label' ? Math.max(MAX_SIDE, 2600) : 0);
      if (small && small.size <= MAX_FILE) { body = small; mime = 'image/jpeg'; ext = 'jpg'; }
    }

    var path = (caseId ? 'rma/' + caseId : jobId) + '/' + Date.now().toString(36) + '-' + randToken(8) + '.' + ext;
    var up = await timed(c.storage.from(BUCKET).upload(path, body, { upsert: false, contentType: mime, cacheControl: '3600' }),
      UPLOAD_MS, 'NEO_TIMEOUT: The upload took too long. Check the connection and try again.');
    if (up && up.error) throw asError(up.error);

    var now = new Date().toISOString();
    var remark = clean(opts.remark);
    var row = {
      job_id: jobId, rma_case_id: caseId, service_item_id: itemId,
      path: path, phase: phaseFor(r), role: r,
      remark: remark, remark_by: remark ? remarkBy() : null, remark_at: remark ? now : null,
      uploaded_by: myEmail(), uploaded_name: myName()
    };
    var ins;
    try {
      ins = await timed(c.from('service_media').insert(row).select().single(), WRITE_MS, WRITE_TIMEOUT_MSG);
    } catch (e) {
      // A timeout may still have written the row; removing the file then
      // would leave a row pointing at nothing. Keep the file.
      if (!e || !e.timeout) { try { await c.storage.from(BUCKET).remove([path]); } catch (e2) { /* orphan; costs storage only */ } }
      throw e;
    }
    if (ins && ins.error) {
      try { await c.storage.from(BUCKET).remove([path]); } catch (e3) { /* orphan; costs storage only */ }
      throw asError(ins.error);
    }
    return decorateMedia(ins.data, null);
  }

  // Who wrote a remark, as the gallery shows it ("Remark by …"): the name
  // when the profile has one. SPEC-GAP: the spec does not say name or email.
  function remarkBy() { return myName() || myEmail(); }

  // Only the remark columns — never a whole-row write.
  async function setMediaRemark(mediaId, remark) {
    var c = writable();
    if (mediaId == null || mediaId === '') throw new Error('NEO_GATE: That photo is not valid. Reopen the photos and try again.');
    var text = clean(remark);
    var patch = { remark: text, remark_by: remarkBy(), remark_at: new Date().toISOString() };
    var r = await timed(c.from('service_media').update(patch).eq('id', mediaId).select().maybeSingle(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    if (!r || !r.data) throw new Error('NEO_DENIED: That remark was not saved — the photo may have been removed.');
    var prev = mediaById[String(mediaId)];
    return decorateMedia(r.data, prev ? prev.url : null);
  }

  async function setMediaVisible(mediaId, visible) {
    var c = writable();
    if (mediaId == null || mediaId === '') throw new Error('NEO_GATE: That photo is not valid. Reopen the photos and try again.');
    var known = mediaById[String(mediaId)];
    if (visible && known && PRIVATE_ROLES.indexOf(displayRole(known)) !== -1) {
      throw new Error('NEO_GATE: Invoices, serial labels and vendor documents are never shown to the customer.');
    }
    var r = await timed(c.from('service_media').update({ customer_visible: !!visible }).eq('id', mediaId).select().maybeSingle(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    if (!r || !r.data) throw new Error('NEO_DENIED: That change was not saved — the photo may have been removed.');
    return decorateMedia(r.data, known ? known.url : null);
  }

  // Row first, then the file: a failed file removal leaves an unreferenced
  // object (storage cost only); the other order leaves a row pointing at
  // nothing, a broken tile forever.
  async function deleteMedia(rowOrId) {
    var c = writable();
    var row = (rowOrId && typeof rowOrId === 'object') ? rowOrId : mediaById[String(rowOrId)];
    var id = row ? row.id : rowOrId;
    if (id == null || id === '') throw new Error('NEO_GATE: That photo is not valid. Reopen the photos and try again.');
    var r = await timed(c.from('service_media').delete().eq('id', id).select(), WRITE_MS, WRITE_TIMEOUT_MSG);
    if (r && r.error) throw asError(r.error);
    var gone = (r && r.data) || [];
    if (!gone.length) throw new Error('NEO_DENIED: That photo was not deleted. Only a lead can delete photos, or it was already removed.');
    var path = (gone[0] && gone[0].path) || (row && row.path) || null;
    var objectRemoved = false;
    if (path) {
      try {
        var rm = await timed(c.storage.from(BUCKET).remove([path]), WRITE_MS);
        objectRemoved = !(rm && rm.error);
      } catch (e) { objectRemoved = false; }
    }
    delete mediaById[String(id)];
    return { ok: true, id: id, path: path, objectRemoved: objectRemoved };
  }

  // ── module access (Settings → Operations) ─────────────────────────────────
  async function moduleAccessList() {
    var res = await rpc('module_access_list', {}, READ_MS);
    return Array.isArray(res) ? res : [];
  }

  async function moduleAccessSet(email, module, roleKey) {
    writable();
    var e = need(email, 'Choose a person.');
    if (MODULES.indexOf(module) === -1) throw new Error('NEO_GATE: Choose a module.');
    var r = clean(roleKey);
    if (r && ROLES.indexOf(r) === -1) throw new Error('NEO_GATE: Choose Desk, Tech or Lead.');
    return rpc('module_access_set', { p_email: e, p_module: module, p_role: r });
  }

  // ── the work queue (sql/work-queue.sql, v2.2) ─────────────────────────────
  // Thin wrappers: the server decides everything (eligibility, offers, the
  // 4-hour clock). The checks below only say a missing reason sooner.
  var WORK_KINDS = ['build', 'service'];
  var WORK_LEVELS = ['junior', 'senior'];
  var WORK_REASON_MAX = 300;
  var CLAIM_MS = 4 * 3600000;
  var STAFF_PATCH_KEYS = {
    full_name: 1, designation: 1, department: 1, active: 1, is_staff: 1, tier: 1, build_pool: 1, service_pool: 1,
    build_level: 1, capacity_points: 1, max_jobs: 1, roles: 1, apply_preset: 1
  };
  var workOffset = 0;                  // server now − this PC's now, from the last work_queue / work_team answer
  // Demo mode: ids of the REAL build alerts the last live read showed. Only
  // those may be dismissed while demo is on (an alert id alone does not say
  // its kind). Cleared by resetCaches (sign-in change, demo switch).
  var demoBuildAlerts = {};

  function Work() { return window.NeoQcWork || null; }
  function lowerS(s) { return String(s == null ? '' : s).trim().toLowerCase(); }
  function tsMs(v) { var t = v ? Date.parse(v) : NaN; return isFinite(t) ? t : null; }
  // _work_defaults: senior 8 points / 5 jobs, junior 5 / 3, no level 6 / 4.
  function workDefaults(level) {
    if (level === 'senior') return { capacity_points: 8, max_jobs: 5 };
    if (level === 'junior') return { capacity_points: 5, max_jobs: 3 };
    return { capacity_points: 6, max_jobs: 4 };
  }
  function serviceCostOf(type) {
    var W = Work();
    if (W && typeof W.serviceCost === 'function') return W.serviceCost(type);
    return type === 'on_site' ? 2 : 1;
  }
  function offerLiveRow(j, now) {
    var t = tsMs(j && j.offer_expires_at);
    return !!(j && j.offered_to_email && t != null && t > now);
  }
  // Load points and jobs of one person over the cached service jobs: what
  // they hold plus live offers to them (§1 "load").
  function demoLoad(email, jobs, now) {
    var e = lowerS(email), points = 0, n = 0;
    if (!e) return { points: 0, jobs: 0 };
    (jobs || []).forEach(function (j) {
      if (!j || j.stage === 'closed') return;
      var holds = lowerS(j.assignee_email) === e;
      var offered = !j.assignee_email && offerLiveRow(j, now) && lowerS(j.offered_to_email) === e;
      if (holds || offered) { points += serviceCostOf(j.service_type); n++; }
    });
    return { points: points, jobs: n };
  }

  function workKind(kind) {
    if (WORK_KINDS.indexOf(kind) === -1) throw new Error('NEO_GATE: Say whether it is a build or a service ticket.');
    return kind;
  }
  function workId(kind, id) {
    return requireId(id == null ? id : String(id), kind === 'build' ? 'build' : 'ticket');
  }
  function workReason(reason, msg) {
    var r = need(reason, msg);
    if (r.length > WORK_REASON_MAX) throw new Error('NEO_GATE: The reason is too long — keep it under 300 characters.');
    return r;
  }
  function noteOffset(res, receivedAt) {
    if (!res || typeof res !== 'object' || !res.now) return;
    var W = Work();
    var off = (W && typeof W.serverOffsetMs === 'function') ? W.serverOffsetMs(res.now, receivedAt)
                                                           : ((tsMs(res.now) || receivedAt) - receivedAt);
    if (isFinite(off)) workOffset = off;
  }
  function workOffsetMs() { return workOffset; }

  // The demo gate for one work call: a build is real data, so it always goes
  // to the server; a service job in demo mode is practice data (read-only).
  function workWritable(kind) { return kind === 'build' ? liveWritable() : writable(); }
  function buildsOnly(list) {
    return (Array.isArray(list) ? list : []).filter(function (x) { return !!x && x.kind === 'build'; });
  }
  function buildAlertsOnly(list) {
    return (Array.isArray(list) ? list : []).filter(function (a) { return !!a && a.item_kind === 'build'; });
  }
  function rememberDemoAlerts(alerts) {
    (alerts || []).forEach(function (a) { if (a && a.id != null) demoBuildAlerts[String(a.id)] = true; });
  }

  // After any work_* write: a service answer refreshes that job (the row it
  // carries, else a re-read — an {ok:false} answer always re-reads, because
  // it means somebody else changed it), then everyone hears 'work'.
  async function afterWork(kind, id, res) {
    if (kind === 'service') {
      await applyJobResult(id, res && typeof res === 'object' && res.ok !== false ? res : null);
      refreshTechsQuietly();
    }
    emit('work');
    return res;
  }

  // The feed. In demo mode: the practice feed built from the demo service
  // jobs, plus the REAL builds and build alerts (builds are never demo data).
  // An answer that lands after a sign-out, a change of user or a demo switch
  // comes back empty and marked `superseded`.
  async function workQueue() {
    if (demoFlag) {
      await ensureLoaded();
      return demoFeedWithBuilds();
    }
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var asker = who(), gen = generation;
    var res = await rpc('work_queue', {}, READ_MS);
    var at = Date.now();
    if (gen !== generation || who() !== asker) {
      return { now: null, claim_hours: 4, offer_minutes: 30, me: null, items: [], alerts: [], superseded: true };
    }
    noteOffset(res, at);
    var f = (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
    if (!Array.isArray(f.items)) f.items = [];
    if (!Array.isArray(f.alerts)) f.alerts = [];
    return f;
  }

  // Demo mode's feed: the practice service items from demoWorkFeed, merged
  // with the real build items and build alerts from work_queue (read only for
  // someone with a Builds role — nobody else gets builds from the server). If
  // the live part cannot be read (offline, a database without v2.2) the
  // practice feed still shows, and builds_error says why.
  async function demoFeedWithBuilds() {
    var gen = generation, asker = uidOf(profile());
    var live = null, liveErr = null;
    if (asker && role('qc')) {
      try {
        readable();
        live = await rpc('work_queue', {}, READ_MS);
      } catch (e) { liveErr = e; }
    }
    var at = Date.now();
    if (gen !== generation || !demoFlag || uidOf(profile()) !== asker) {
      return { now: null, claim_hours: 4, offer_minutes: 30, me: null, items: [], alerts: [], superseded: true };
    }
    if (!live || typeof live !== 'object' || Array.isArray(live)) live = null;
    if (live) noteOffset(live, at);
    var feed = demoWorkFeed(at);
    if (live) {
      var W = Work();
      var items = feed.items.concat(buildsOnly(live.items));
      feed.items = (W && typeof W.sortItems === 'function') ? W.sortItems(items, at + workOffset) : items;
      if (live.now) feed.now = live.now;
      feed.alerts = buildAlertsOnly(live.alerts);
      rememberDemoAlerts(feed.alerts);
    }
    feed.live_builds = !!live;
    if (liveErr) {
      feed.builds_error = errText(liveErr);
      console.warn('[ops-data] demo mode: the real builds could not be read:', liveErr && liveErr.message);
    }
    return feed;
  }

  // claim → the item, or {ok:false, reason:'offered'|'taken'|…}. For service it
  // is service_claim behind the pool check (a live offer TO the caller is an
  // accept).
  async function workClaim(kind, id, visitStart, visitEnd) {
    var k = workKind(kind);
    workWritable(k);
    var i = workId(k, id);
    var res = await rpc('work_claim', {
      p_kind: k, p_id: i,
      p_visit_start: normTs('visit_start', visitStart),
      p_visit_end: normTs('visit_end', visitEnd)
    });
    return afterWork(k, i, res);
  }

  // A lead offers an item to one person (30 minutes to accept), or withdraws
  // the live offer (email null / ''). expected = the assignee email the
  // screen showed (null = "it was unassigned"; WQ-C8 compare-and-set). Left
  // out, a service job uses its cached assignee; a build sends null, so
  // build callers always pass what they displayed.
  async function workOffer(kind, id, email, reason, expected) {
    var k = workKind(kind);
    workWritable(k);
    var i = workId(k, id);
    var to = clean(email);
    var why = to ? workReason(reason, "Say why you're offering it to them.") : clean(reason);
    var exp;
    if (arguments.length >= 5) exp = clean(expected);
    else if (k === 'service') { var cj = jobsById[i]; exp = (cj && cj.assignee_email) || null; }
    else exp = null;
    var res = await rpc('work_offer', { p_kind: k, p_id: i, p_email: to, p_reason: why, p_expected: exp });
    return afterWork(k, i, res);
  }

  // The offered person answers. Accept may carry a visit (on-site / remote);
  // a decline needs a reason, which the leads read.
  async function workRespond(kind, id, accept, reason, visitStart, visitEnd) {
    var k = workKind(kind);
    workWritable(k);
    var i = workId(k, id);
    var yes = accept === true;
    var why = yes ? clean(reason) : workReason(reason, "Say why you can't take it.");
    var res = await rpc('work_respond', {
      p_kind: k, p_id: i, p_accept: yes, p_reason: why,
      p_visit_start: yes ? normTs('visit_start', visitStart) : null,
      p_visit_end: yes ? normTs('visit_end', visitEnd) : null
    });
    return afterWork(k, i, res);
  }

  async function workRelease(kind, id, reason) {
    var k = workKind(kind);
    workWritable(k);
    var i = workId(k, id);
    var why = workReason(reason, "Say why you're handing it back.");
    var res = await rpc('work_release', { p_kind: k, p_id: i, p_reason: why });
    return afterWork(k, i, res);
  }

  // Expires offers and auto-offers overdue items. Called every 60 s by the
  // desktop. NEVER throws: resolves null on any failure (and in demo mode, or
  // signed out).
  async function workTick() {
    try {
      if (demoFlag || !client() || !profile()) return null;
      var res = await rpc('work_tick', {}, READ_MS);
      if (res && typeof res === 'object' && ((Number(res.expired) || 0) + (Number(res.offered) || 0)) > 0) emit('work');
      return res && typeof res === 'object' ? res : null;
    } catch (e) {
      console.warn('[ops-data] work_tick failed:', e && e.message);
      return null;
    }
  }

  // Leads: everyone's load. In demo mode the team is still the real one (an
  // offer of a real build needs it), but only its build side is shown: the
  // Service screens hold practice tickets, so real service items, offers and
  // alerts are left out. points / jobs stay the real totals — the load the
  // server judges an offer by.
  async function workTeam() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var demo = demoFlag, gen = generation, asker = uidOf(profile());
    var res = await rpc('work_team', {}, READ_MS);
    noteOffset(res, Date.now());
    var f = (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
    if (!Array.isArray(f.people)) f.people = [];
    if (!Array.isArray(f.alerts)) f.alerts = [];
    if (demo || demoFlag) {
      if (gen !== generation || uidOf(profile()) !== asker) return { now: null, people: [], alerts: [], superseded: true };
      f.people = f.people.map(function (p) {
        if (!p || typeof p !== 'object') return p;
        return Object.assign({}, p, { items: buildsOnly(p.items), offers: buildsOnly(p.offers) });
      });
      f.alerts = buildAlertsOnly(f.alerts);
      rememberDemoAlerts(f.alerts);
      f.demo = true;
    }
    return f;
  }

  // The queue history of one item, newest first (at most 100). A build's
  // history is real in demo mode too; a demo service job has none.
  async function workEvents(kind, id) {
    var k = workKind(kind), i = workId(k, id);
    if (demoFlag && k !== 'build') throw new Error('DEMO_READONLY');
    readable();
    var res = await rpc('work_events_for', { p_kind: k, p_id: i }, READ_MS);
    if (Array.isArray(res)) return res;
    return (res && Array.isArray(res.events)) ? res.events : [];
  }

  // In demo mode only a real BUILD alert this PC was shown may be dismissed
  // (the id alone does not say the alert's kind).
  async function workAlertResolve(alertId) {
    var n = toInt(alertId);
    if (n == null || n <= 0) throw new Error('NEO_GATE: That alert is not valid. Refresh and try again.');
    if (demoFlag && !demoBuildAlerts[String(n)]) throw new Error('DEMO_READONLY');
    liveWritable();
    var res = await rpc('work_alert_resolve', { p_id: n });
    emit('work');
    return res;
  }

  // A new desktop build goes to the floor: the 4-hour claim clock starts.
  // {ok:true} | {ok:true, already:true} | {ok:false, reason:'assigned'|'closed'|'not_found'}.
  // Builds are real in demo mode too, so this skips the demo gate.
  async function buildQueueSend(ticketId) {
    liveWritable();
    var i = requireId(ticketId == null ? ticketId : String(ticketId), 'build');
    var res = await rpc('build_queue_send', { p_ticket_id: i });
    if (!(res && res.ok === false)) emit('work');
    return res;
  }

  // 1.12.3 — builds have no queue: the Builds desk (or a lead) gives a build
  // to a technician directly. expected = the technician email the caller saw
  // ('' / null = nobody), so a change made meanwhile is never overwritten.
  // A reason is needed only when the build moves from someone to someone else.
  // {ok:true, item} | {ok:true, unchanged:true, item} | {ok:false, reason:'changed', by, by_email, at}
  async function buildAssign(ticketId, email, reason, expected) {
    liveWritable();
    var i = requireId(ticketId == null ? ticketId : String(ticketId), 'build');
    var to = clean(email);
    if (!to) throw new Error('NEO_GATE: Choose who builds it.');
    var res = await rpc('build_assign', { p_ticket_id: i, p_email: to, p_reason: clean(reason), p_expected: clean(expected) });
    emit('work');
    return res;
  }

  // 1.21 — notes on a build ticket (server v2.20). Anyone who can see the
  // build reads them; anyone with a Builds role (or the sales owner of the
  // build) adds one; the writer can take theirs back within 15 minutes.
  // → [{id, body, author_email, author_name, at, mine, can_delete}]
  async function buildNotes(ticketId) {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var i = requireId(ticketId == null ? ticketId : String(ticketId), 'build');
    var res = await rpc('build_notes_for', { p_ticket_id: i }, READ_MS);
    return Array.isArray(res) ? res : [];
  }
  // 1.23 (server v2.21) — visible: the customer reads it on the build's
  // tracking page. An internal note also goes to a server without v2.21 (the
  // two-argument call); a visible one there is refused, never saved as internal.
  async function addBuildNote(ticketId, body, visible) {
    liveWritable();
    var i = requireId(ticketId == null ? ticketId : String(ticketId), 'build');
    var b = String(body == null ? '' : body).trim();
    if (!b) throw new Error('NEO_GATE: Write the note first.');
    if (b.length > 2000) throw new Error('NEO_GATE: Keep a note under 2000 characters.');
    var res;
    if (visible) {
      try { res = await rpc('build_note_add', { p_ticket_id: i, p_body: b, p_visible: true }); }
      catch (e) {
        if (/PGRST202|Could not find the function|does not exist/i.test(String(e && e.message))) {
          throw new Error('NEO_GATE: Notes for the customer need a server update. Untick the box to add it as an internal note.');
        }
        throw e;
      }
    } else {
      res = await rpc('build_note_add', { p_ticket_id: i, p_body: b });
    }
    emit('work');
    return res;
  }
  async function deleteBuildNote(noteId) {
    liveWritable();
    var n = Number(noteId);
    if (!isFinite(n) || n <= 0) throw new Error('NEO_GATE: That note is not here.');
    return rpc('build_note_delete', { p_id: n });
  }
  // 1.21 — a crash record from crash-watch.js goes to the server, so the shop
  // can read why the app stopped without visiting the PC (server v2.20).
  async function reportCrash(rec) {
    liveWritable();
    if (!rec || typeof rec !== 'object') return null;
    return rpc('app_crash_report', { p_report: rec });
  }
  // 1.22 — the activity log (server v2.20): a batch of this PC's events goes
  // up; the owner reads them back by PC, person, build or time.
  async function activityAdd(events) {
    liveWritable();
    if (!Array.isArray(events) || !events.length) return { ok: true, saved: 0 };
    return rpc('app_activity_add', { p_events: events.slice(0, 200) });
  }
  async function activityList(filter) {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var f = {};
    Object.keys(filter || {}).forEach(function (k) {
      var v = filter[k];
      if (v != null && String(v).trim() !== '') f[k] = typeof v === 'number' ? v : String(v).trim();
    });
    return rpc('app_activity_list', { p_filter: f }, READ_MS);
  }
  async function activityPcs() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    return rpc('app_activity_pcs', {}, READ_MS);
  }
  async function crashReportsList(limit) {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    return rpc('app_crash_reports_list', { p_limit: limit || 100 }, READ_MS);
  }

  // Who the desk can give a build to: {now, people:[{email, name, build_pool,
  // build_level, qc_role, points, jobs, capacity_points, max_jobs, builds}]}.
  async function buildTechList() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('build_tech_list', {}, READ_MS);
    noteOffset(res, Date.now());
    var f = (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
    if (!Array.isArray(f.people)) f.people = [];
    return f;
  }

  // 1.23 (server v2.25) — technicians without a login ("Manage technicians").
  // {can_manage, people:[{email, name, kind:'account'|'crew', builds, service,
  //  open_builds, open_service, can_remove, note}]}.
  async function techRoster() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('tech_roster', {}, READ_MS);
    var f = (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
    if (!Array.isArray(f.people)) f.people = [];
    return f;
  }
  // Leads only (the server checks). Both refresh the Service picker's list;
  // the build picker reads build_tech_list each time a build opens.
  async function crewAdd(name, builds, service) {
    writable();
    var res = await rpc('crew_add', { p_name: clean(name), p_builds: builds !== false, p_service: service !== false });
    await reload('techs');
    return res;
  }
  async function crewRemove(email) {
    writable();
    var res = await rpc('crew_remove', { p_email: clean(email) });
    await reload('techs');
    return res;
  }
  // 1.23 — adding and removing wait for the owner (rank 5), who decides in
  // Super admin. crewAdd / crewRemove above only ASK (res.pending = true).
  async function crewRequestCancel(id) {
    writable();
    return rpc('crew_request_cancel', { p_id: Number(id) });
  }
  async function crewRequests() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('crew_requests', {}, READ_MS);
    var f = (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
    if (!Array.isArray(f.pending)) f.pending = [];
    if (!Array.isArray(f.recent)) f.recent = [];
    return f;
  }
  async function crewRequestCount() {
    readable();
    if (!profile()) return 0;
    return Number(await rpc('crew_request_count', {}, READ_MS)) || 0;
  }
  // 1.23.1 (server v2.27) — testing a signed-off build again, with the
  // owner's approval. Build tickets are never demo data, so these write with
  // liveWritable, like the other build actions.
  async function qcRetestRequest(ticketId, reason, verdict) {
    liveWritable();
    return rpc('qc_retest_request', { p_ticket_id: clean(ticketId), p_reason: clean(reason),
      p_verdict: verdict === 'passed' || verdict === 'failed' ? verdict : null });
  }
  async function qcRetestCancel(id) {
    liveWritable();
    return rpc('qc_retest_cancel', { p_id: Number(id) });
  }
  async function qcRetestStatus(ticketId) {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    return rpc('qc_retest_status', { p_ticket_id: clean(ticketId) }, READ_MS);
  }
  async function qcRetestCount() {
    readable();
    if (!profile()) return 0;
    return Number(await rpc('qc_retest_count', {}, READ_MS)) || 0;
  }
  async function qcRetestRequests() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('qc_retest_requests', {}, READ_MS);
    var f = (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
    if (!Array.isArray(f.pending)) f.pending = [];
    if (!Array.isArray(f.recent)) f.recent = [];
    return f;
  }
  async function qcRetestDecide(id, approve, note) {
    liveWritable();
    return rpc('qc_retest_decide', { p_id: Number(id), p_approve: approve === true, p_note: clean(note) });
  }

  // 1.24 (server v2.28) — Neo Probe, the QC lead's side of the relay
  // (probe-link.js). Build tickets are never demo data, so the writes use
  // liveWritable, like the other build actions.
  async function probeWaiting() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var r = await rpc('probe_waiting', {}, READ_MS);
    return Array.isArray(r) ? r : [];
  }
  async function probePair(sessionId, ticketId) {
    liveWritable();
    return rpc('probe_pair', { p_session_id: clean(sessionId), p_ticket_id: clean(ticketId) });
  }
  // 1.24.1 (server v2.29) — a probe with no build: a quick PC check from My Bench.
  async function probePairFree(sessionId) {
    liveWritable();
    return rpc('probe_pair_free', { p_session_id: clean(sessionId) });
  }
  async function probeMine() {
    readable();
    if (!profile()) return [];
    var r = await rpc('probe_mine', {}, READ_MS);
    return Array.isArray(r) ? r : [];
  }
  async function probeSend(sessionId, channel, args) {
    liveWritable();
    var id = await rpc('probe_send', { p_session_id: clean(sessionId), p_channel: clean(channel),
      p_args: (args && typeof args === 'object' && !Array.isArray(args)) ? args : {} });
    return Number(id);
  }
  // A finished stress run's answer can be large (temperature logs): a longer wait.
  async function probeFeed(sessionId, afterEventId, commandIds) {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    return rpc('probe_feed', { p_session_id: clean(sessionId), p_after_event_id: Number(afterEventId) || 0,
      p_command_ids: (Array.isArray(commandIds) ? commandIds : []).map(Number).filter(function (n) { return Number.isFinite(n) && n > 0; }) }, 60000);
  }
  async function probeClose(sessionId) {
    liveWritable();
    return rpc('probe_close', { p_session_id: clean(sessionId) });
  }
  async function crewRequestDecide(id, approve, note) {
    writable();
    var res = await rpc('crew_request_decide', { p_id: Number(id), p_approve: approve === true, p_note: clean(note) });
    await reload('techs');
    return res;
  }

  async function myWorkProfile() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    return rpc('my_work_profile', {}, READ_MS);
  }

  // ── NeoHR (the people side; reads only) ───────────────────────────────────
  // Logs, field activity and the team are real people's data, never demo
  // data, so these read the server in demo mode too. Who may see whose rows
  // is the server's rule (tier 3+ or a NeoHR lead).
  var HR_DAY = /^\d{4}-\d{2}-\d{2}$/;
  function hrDay(v, what) {
    var s = v == null ? '' : String(v).trim();
    if (!HR_DAY.test(s) || isNaN(Date.parse(s + 'T00:00:00Z'))) throw new Error('NEO_GATE: Choose a ' + what + ' date.');
    return s;
  }
  function hrSpanDays(from, to) { return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY); }

  // The small dashboard the phone shows (rpc neo_dashboard): only the
  // sections the caller may read come back.
  async function neoDashboard() {
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('neo_dashboard', {}, READ_MS);
    if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { res = null; } }
    return (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
  }

  // Everyone's (or one person's) work logs for shop days from..to
  // ('YYYY-MM-DD', India time, both included, at most 62 days), newest
  // first, at most 2000 → { from, to, rows: [...], more }.
  async function workLogTeam(from, to, email) {
    var f = hrDay(from, 'start'), t = hrDay(to, 'end');
    if (t < f) throw new Error('NEO_GATE: The end date is before the start date.');
    if (hrSpanDays(f, t) > 61) throw new Error('NEO_GATE: Ask for at most 62 days at a time.');
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('work_log_team', { p_from: f, p_to: t, p_email: clean(email) ? lowerS(email) : null }, READ_MS);
    if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { res = null; } }
    var out = (res && typeof res === 'object' && !Array.isArray(res)) ? res : {};
    if (Array.isArray(res)) out = { rows: res };
    if (!Array.isArray(out.rows)) out.rows = [];
    out.more = out.more === true;
    return out;
  }

  // Field activity per person per day (rpc tech_activity): claims, hand-backs,
  // assignments, site visits and their outcomes, punches. A service or NeoHR
  // lead (tier 3+ are both) gets everyone; anyone else only themselves.
  async function techActivity(from, to) {
    var f = hrDay(from, 'start'), t = hrDay(to, 'end');
    if (t < f) throw new Error('NEO_GATE: The end date is before the start date.');
    if (hrSpanDays(f, t) > 366) throw new Error('NEO_GATE: Ask for at most a year at a time.');
    readable();
    if (!profile()) throw new Error('NEO_DENIED: Sign in first.');
    var res = await rpc('tech_activity', { p_from: f, p_to: t }, READ_MS);
    if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { res = null; } }
    return Array.isArray(res) ? res.filter(function (r) { return r && typeof r === 'object'; }) : [];
  }

  // The latest NeoHR phone release (GitHub Releases of the public repo; the
  // same rule the phone's own updater uses, NEOHR-SPEC §2): non-draft
  // releases tagged neohr-vMAJOR.MINOR.PATCH, newest version first. No
  // credentials. GitHub allows 60 unauthenticated reads an hour per network,
  // so an answer is kept 15 minutes in memory and 30 on this PC.
  // NEVER rejects: { release | null, checkedAt, stale, error } — error is a
  // sentence (and the last good answer, if any, comes back with stale:true).
  var NEOHR_REPO = 'akruunnithan21-ship-it/neoqc';
  var NEOHR_API = 'https://api.github.com/repos/' + NEOHR_REPO + '/releases?per_page=30';
  var NEOHR_PAGE = 'https://github.com/' + NEOHR_REPO + '/releases/';
  var NEOHR_TAG = /^neohr-v(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
  var NEOHR_CACHE_KEY = 'neo_neohr_release';
  var NEOHR_MEM_MS = 15 * 60000, NEOHR_DISK_MS = 30 * 60000, NEOHR_FETCH_MS = 12000;
  var neohrMem = null;                 // { at, release }
  var neohrBusy = null;

  function semverCmp(a, b) { return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]); }
  // The release body is the Markdown notes file (publish-neohr.mjs passes
  // tools/notes/<v>.md as --notes-file); the card shows plain text. Made the
  // same way as that tool's notesToPlain, which writes neohr.json's notes:
  // the first "# " heading is the release title and goes, then heading #'s,
  // "- " bullets (→ "• "), links (→ their text), **, __ and backticks.
  // Plain text passes through unchanged (apart from "- " bullets).
  function neohrNotesPlain(md) {
    var lines = String(md).replace(/\r\n?/g, '\n').split('\n');
    var h1 = -1;
    for (var i = 0; i < lines.length && h1 < 0; i++) if (/^#\s+\S/.test(lines[i])) h1 = i;
    return lines.filter(function (l, j) { return j !== h1; }).map(function (l) {
      return l.replace(/^#{1,6}\s+/, '')
        .replace(/^\s*[-*+]\s+/, '• ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__|`)/g, '')
        .replace(/\s+$/, '');
    }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function neohrPick(list) {
    if (!Array.isArray(list)) return null;
    var best = null;
    list.forEach(function (r) {
      if (!r || typeof r !== 'object' || r.draft) return;
      var m = NEOHR_TAG.exec(String(r.tag_name || ''));
      if (!m) return;
      var v = [Number(m[1]), Number(m[2]), Number(m[3])];
      // Newest version first — by number, never by text (2.10.0 > 2.9.0).
      if (!best || semverCmp(v, best.v) > 0) best = { v: v, r: r };
    });
    if (!best) return null;
    var r = best.r, ver = best.v.join('.');
    var assets = Array.isArray(r.assets) ? r.assets : [];
    var want = 'neohr-' + ver + '.apk';
    var apk = null;
    assets.forEach(function (a) {
      if (!a || typeof a.name !== 'string' || !/\.apk$/i.test(a.name)) return;
      if (!apk || (a.name.toLowerCase() === want && apk.name.toLowerCase() !== want)) apk = a;
    });
    // Only links into this repo's releases are ever handed to the browser.
    var dl = apk && typeof apk.browser_download_url === 'string' &&
      apk.browser_download_url.indexOf(NEOHR_PAGE + 'download/') === 0 ? apk.browser_download_url : null;
    var page = typeof r.html_url === 'string' && r.html_url.indexOf(NEOHR_PAGE) === 0 ? r.html_url : NEOHR_PAGE + 'tag/' + encodeURIComponent(r.tag_name);
    var notes = typeof r.body === 'string' ? neohrNotesPlain(r.body) : '';
    if (notes.length > 2000) notes = notes.slice(0, 2000).replace(/\s+\S*$/, '') + '…';
    return {
      version: ver,
      versionCode: best.v[0] * 10000 + best.v[1] * 100 + best.v[2],
      tag: String(r.tag_name),
      title: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 200) : 'NeoHR ' + ver,
      publishedAt: r.published_at || r.created_at || null,
      prerelease: r.prerelease === true,
      notes: notes,
      pageUrl: page,
      apk: dl ? { name: String(apk.name).slice(0, 120), size: Number(apk.size) || null, url: dl } : null
    };
  }
  function neohrDiskRead() {
    try {
      var o = JSON.parse(localStorage.getItem(NEOHR_CACHE_KEY) || 'null');
      return (o && typeof o === 'object' && typeof o.at === 'number') ? o : null;
    } catch (e) { return null; }
  }
  function neohrDiskWrite(o) {
    try { localStorage.setItem(NEOHR_CACHE_KEY, JSON.stringify(o)); } catch (e) { /* kept in memory only */ }
  }
  function neohrAnswer(o, stale, error) {
    return { release: o ? o.release : null, checkedAt: o ? new Date(o.at).toISOString() : null, stale: !!stale, error: error || null };
  }

  function latestNeoHrRelease(opts) {
    var force = !!(opts && opts.force);
    var now = Date.now();
    if (!force && neohrMem && now - neohrMem.at < NEOHR_MEM_MS) return Promise.resolve(neohrAnswer(neohrMem, false, null));
    var disk = neohrDiskRead();
    if (!force && disk && now - disk.at < NEOHR_DISK_MS && now >= disk.at) {
      neohrMem = disk;
      return Promise.resolve(neohrAnswer(disk, false, null));
    }
    if (neohrBusy) return neohrBusy;
    var p = (async function () {
      var lastGood = neohrMem || disk;
      try {
        if (typeof fetch !== 'function') throw new Error('offline');
        var ctl = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = setTimeout(function () { if (ctl) ctl.abort(); }, NEOHR_FETCH_MS);
        var resp;
        try {
          resp = await fetch(NEOHR_API, {
            method: 'GET', headers: { Accept: 'application/vnd.github+json' },
            credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
            signal: ctl ? ctl.signal : undefined
          });
        } finally { clearTimeout(timer); }
        if (!resp || !resp.ok) {
          var status = resp ? resp.status : 0;
          var limited = status === 429 || (status === 403 && resp.headers && resp.headers.get && resp.headers.get('x-ratelimit-remaining') === '0');
          var msg = limited ? 'GitHub is limiting requests from this network just now — try again in a few minutes.'
            : status === 404 ? 'The release list could not be found on GitHub.'
            : 'GitHub did not answer (' + (status || 'no response') + ').';
          return neohrAnswer(lastGood, !!lastGood, msg);
        }
        var list = await resp.json();
        var o = { at: Date.now(), release: neohrPick(list) };
        neohrMem = o;
        neohrDiskWrite(o);
        return neohrAnswer(o, false, null);
      } catch (e) {
        console.warn('[ops-data] NeoHR release check failed:', e && e.message);
        return neohrAnswer(lastGood, !!lastGood, 'Could not reach GitHub — check the internet connection and try again.');
      }
    })();
    // Cleared AFTER it is set: the body above can finish before this line
    // runs (no fetch at all), and a guard cleared first would stick forever.
    neohrBusy = p;
    var clear = function () { if (neohrBusy === p) neohrBusy = null; };
    p.then(clear, clear);
    return p;
  }

  // ── HR: attendance, requests, roster, routes, travel allowance (v1.12) ────
  // sql/neohr-hr.sql (v2.3, HR-SPEC §9). Thin wrappers: the server decides
  // who may read or change what (approvers = tier 3+ or a NeoHR lead; tier
  // 4+ for settings; nobody acts on their own records). Attendance is real
  // people's data, never demo data, so the reads go to the server in demo
  // mode too; every write goes through writable() (DEMO_READONLY in demo).
  // Each write emits 'hr'. Answers that carry `now` set the server clock
  // offset (workOffsetMs) like the work queue's do.
  var HR_DUTIES = ['shop', 'field', 'off', 'leave', 'wfh'];
  var HR_EVENT_KINDS = ['punch_in', 'punch_out', 'break_start', 'break_end'];
  // pending_v4 / all_v4 (v1.12.1, sql v2.4): the same lists WITH the punch
  // kinds (punch_reason, away_punch); pending / all leave them out, for the
  // 1.12 desktops and 2.2 phones that cannot decide them. mine_v4 is 'mine'
  // with the punch kinds (mine keeps to the v2.3 kinds for NeoHR 2.2).
  var HR_SCOPES = ['mine', 'pending', 'all', 'pending_v4', 'all_v4', 'mine_v4'];
  var HR_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var HR_NOTE_MAX = 300;

  function hrParse(res) {
    if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { res = null; } }
    return res;
  }
  function hrObj(res) { res = hrParse(res); return (res && typeof res === 'object' && !Array.isArray(res)) ? res : {}; }
  function hrRead(name, params) {
    readable();
    if (!profile()) return Promise.reject(new Error('NEO_DENIED: Sign in first.'));
    return rpc(name, params || {}, READ_MS).then(function (res) {
      res = hrParse(res);
      noteOffset(res, Date.now());
      return res;
    });
  }
  function hrEmail(v, msg) { return lowerS(need(v, msg || 'Choose a person.')); }
  function hrOptEmail(v) { return clean(v) ? lowerS(v) : null; }
  function hrRange(from, to, max) {
    var f = hrDay(from, 'start'), t = hrDay(to, 'end');
    if (t < f) throw new Error('NEO_GATE: The end date is before the start date.');
    if (hrSpanDays(f, t) > (max || 62) - 1) throw new Error('NEO_GATE: Ask for at most ' + (max || 62) + ' days at a time.');
    return { from: f, to: t };
  }
  function hrMonth(v) { return hrDay(v, 'month').slice(0, 8) + '01'; }
  function hrNote(v, required, msg) {
    var n = required ? need(v, msg || 'Add a note.') : clean(v);
    if (n && n.length > HR_NOTE_MAX) throw new Error('NEO_GATE: The note is too long — keep it under ' + HR_NOTE_MAX + ' characters.');
    return n;
  }
  function hrUuid(v, what) {
    var s = clean(v);
    if (!s || !HR_UUID.test(s)) throw new Error('NEO_GATE: That ' + (what || 'record') + ' is not valid. Refresh and try again.');
    return s.toLowerCase();
  }
  function hrRows(res, key) {
    res = hrParse(res);
    if (Array.isArray(res)) return res;
    return (res && Array.isArray(res[key || 'rows'])) ? res[key || 'rows'] : [];
  }
  function afterHr(res) { emit('hr'); return res; }

  // The live board: every active staff member's status now.
  // → { now, people: [...] }
  async function hrBoard() {
    var res = await hrRead('hr_board');
    var out = Array.isArray(res) ? { people: res } : hrObj(res);
    if (!Array.isArray(out.people)) out.people = hrRows(res, 'rows');
    return out;
  }
  // { now, me, hr } — hr only for approvers.
  async function hrDashboard() { return hrObj(await hrRead('hr_dashboard')); }

  // Day records per person, from..to (≤ 62 days). → { from, to, rows | people }
  async function hrRegister(from, to, email) {
    var r = hrRange(from, to, 62);
    var res = await hrRead('hr_register', { p_from: r.from, p_to: r.to, p_email: hrOptEmail(email) });
    var out = Array.isArray(res) ? { rows: res } : hrObj(res);
    out.from = out.from || r.from; out.to = out.to || r.to;
    return out;
  }
  // One person's day: the record, every event (voided ones too), visits, km.
  async function hrMyDay(day, email) {
    return hrObj(await hrRead('hr_my_day', { p_day: day ? hrDay(day, 'day') : null, p_email: hrOptEmail(email) }));
  }
  // A person's route for a day. VOLATILE on the server: a view of someone
  // else's route is written to hr_route_views (they can see who looked).
  async function hrRoute(email, day) {
    return hrObj(await hrRead('hr_route', { p_email: hrOptEmail(email), p_day: day ? hrDay(day, 'day') : null }));
  }

  // → the list of requests ({…, can_decide, can_cancel}), waiting ones first.
  async function hrRequestsList(scope, from, to) {
    var s = HR_SCOPES.indexOf(scope) !== -1 ? scope : 'pending';
    var f = from ? hrDay(from, 'start') : null, t = to ? hrDay(to, 'end') : null;
    if (f && t && t < f) throw new Error('NEO_GATE: The end date is before the start date.');
    var res = await hrRead('hr_requests_list', { p_scope: s, p_from: f, p_to: t });
    var list = hrRows(res, 'requests');
    return list.length ? list : hrRows(res, 'rows');
  }
  // Approve / reject (approvers, never their own). → the request, or
  // {ok:false, reason:'decided', status, by, at} when someone was first.
  async function hrRequestDecide(id, approve, note) {
    writable();
    var i = hrUuid(id, 'request');
    var yes = approve === true;
    var n = hrNote(note, !yes, 'Say why you are rejecting it.');
    return afterHr(hrParse(await rpc('hr_request_decide', { p_id: i, p_approve: yes, p_note: n })));
  }
  // The owner cancels a pending (or not-yet-started approved) request; an
  // approver cancels anyone else's with a note.
  async function hrRequestCancel(id, note) {
    writable();
    var i = hrUuid(id, 'request');
    return afterHr(hrParse(await rpc('hr_request_cancel', { p_id: i, p_note: hrNote(note, false) })));
  }

  // ── v1.12.1 (sql/neohr-hr-v2.4.sql): punch reasons, away punches, photos ──
  // A punch reason (punch_reason: Late or a typed reason at punch-in) or an
  // away punch (away_punch: a punch away from the shop, which counts only
  // once HR approves) is decided here, never with hr_request_decide (that
  // one refuses both). Approvers only, never their own. A reject needs a
  // note. correctAt (rejecting an away punch only): the right time — the
  // server voids the punch and adds an HR punch of the same kind there when
  // the day allows it; when it does not, it answers correct: {ok:false,
  // message} and Correct… does the rest. → {ok, request, day, correct?} or
  // {ok:false, reason:'decided', status, by, at} when someone was first.
  async function hrPunchRequestDecide(id, approve, note, correctAt) {
    writable();
    var i = hrUuid(id, 'request');
    var yes = approve === true;
    var n = hrNote(note, !yes, 'Say why you are rejecting it.');
    var at = null;
    if (!yes && correctAt != null && correctAt !== '') {
      at = normTs('at', correctAt);
      if (!at || isNaN(Date.parse(at))) throw new Error('NEO_GATE: Choose the right time of the punch.');
    }
    return afterHr(hrParse(await rpc('hr_punch_request_decide', { p_id: i, p_approve: yes, p_note: n, p_correct_at: at })));
  }
  // One punch's full photo (approvers; the server logs every look, and the
  // person can see who looked). → {jpeg_b64, taken_at, w, h, late}. Kept in
  // memory only: never cached, stored or written to disk.
  async function hrSelfieGet(eventId) {
    var i = hrUuid(eventId, 'punch');
    return hrObj(await hrRead('hr_selfie_get', { p_event_id: i }));
  }
  // Every punch in and out of one India day with its checks (place, verify,
  // flags, reason, request) and a small photo next to the person's previous
  // one (approvers). Flagged and unverified first. → { day, punches: [...] }
  async function hrPunchChecks(day) {
    var d = hrDay(day, 'day');
    var res = await hrRead('hr_punch_checks', { p_day: d });
    var out = Array.isArray(res) ? { punches: res } : hrObj(res);
    if (!Array.isArray(out.punches)) out.punches = hrRows(res, 'rows');
    out.day = out.day || d;
    return out;
  }

  // { from, to, people: [{email, name, self, days: [{day, duty, source
  // ('roster'|'holiday'|'weekly_off'|'default'), note, request_id, holiday}]}],
  // holidays: [{day, name}] }
  async function hrRosterGet(from, to, email) {
    var r = hrRange(from, to, 62);
    var res = await hrRead('hr_roster_get', { p_from: r.from, p_to: r.to, p_email: hrOptEmail(email) });
    var out = Array.isArray(res) ? { rows: res } : hrObj(res);
    if (!Array.isArray(out.people)) out.people = [];
    if (!Array.isArray(out.holidays)) out.holidays = [];
    return out;
  }
  // duty null / '' clears the day back to the default.
  async function hrRosterSet(email, day, duty, note) {
    writable();
    var e = hrEmail(email);
    var d = hrDay(day, 'roster');
    var k = clean(duty);
    if (k && HR_DUTIES.indexOf(k) === -1) throw new Error('NEO_GATE: Choose shop, field, off, leave or work from home.');
    var n = clean(note);
    if (n && n.length > 200) throw new Error('NEO_GATE: The note is too long — keep it under 200 characters.');
    return afterHr(hrParse(await rpc('hr_roster_set', { p_email: e, p_day: d, p_duty: k, p_note: n })));
  }
  // name null / '' removes the holiday.
  async function hrHolidaySet(day, name) {
    writable();
    var d = hrDay(day, 'holiday');
    var n = clean(name);
    if (n && (n.length < 2 || n.length > 80)) throw new Error('NEO_GATE: Name the holiday in 2 to 80 characters.');
    return afterHr(hrParse(await rpc('hr_holiday_set', { p_day: d, p_name: n })));
  }

  // An HR correction (approvers, never their own day). One change:
  //   { op: 'add', kind, at, note }   → p = {action:'add', id, kind, at, note}:
  //                                      a source 'hr' punch at `at` (a fresh
  //                                      id, so a retry cannot add it twice)
  //   { op: 'void', id, note }         → p = {action:'void', id, note}
  // Several changes, applied and checked TOGETHER as one correction:
  //   { ops: [{op:'void', id} | {op:'add', kind, at}, …], note, request_id }
  //     → p = {ops: [{action:'void', id} | {action:'add', id, kind, at}, …],
  //            note, request_id}
  //   1 to 10 changes, one note for all: "replace this punch" = [void, add],
  //   "remove this out–in pair" = [void, void]. request_id (optional): a
  //   pending missed punch of the same person — its punch is one more add,
  //   and the request is approved with the changes ({ops: []} approves it
  //   with no other change). A single {op…} with a request_id is sent in
  //   this form too.
  // The note is required (at least 3 characters on the server).
  // → {ok, event, events, day, days, request?}; with a request no longer
  //   pending, {ok:false, reason:'decided', status, by, at} (nothing changed).
  var HR_CORRECT_MAX = 10;
  function hrCorrectOp(o) {
    var a = o && typeof o === 'object' ? (o.op || o.action) : null;
    if (a === 'void') return { action: 'void', id: hrUuid(o.id, 'punch') };
    if (a === 'add') {
      if (HR_EVENT_KINDS.indexOf(o.kind) === -1) throw new Error('NEO_GATE: Choose punch in, punch out, break start or break end.');
      var at = normTs('at', o.at);
      if (!at) throw new Error('NEO_GATE: Choose the time of the punch.');
      return { action: 'add', id: uuid(), kind: o.kind, at: at };
    }
    throw new Error('NEO_GATE: Say add or void.');
  }
  async function hrCorrect(email, p) {
    writable();
    var e = hrEmail(email);
    if (!p || typeof p !== 'object') throw new Error('NEO_GATE: Nothing to change.');
    var note = hrNote(p.note, true, 'Say why you are correcting it.');
    if (note.length < 3) throw new Error('NEO_GATE: Say why — HR corrections need a note.');
    var rid = clean(p.request_id) ? hrUuid(p.request_id, 'request') : null;
    var body;
    if (Array.isArray(p.ops) || rid) {
      var list = Array.isArray(p.ops) ? p.ops : [p];
      if (list.length > HR_CORRECT_MAX || (!list.length && !rid)) throw new Error('NEO_GATE: Send from 1 to ' + HR_CORRECT_MAX + ' changes.');
      var ops = [], voided = {};
      for (var i = 0; i < list.length; i++) {
        var o = hrCorrectOp(list[i]);
        if (o.action === 'void') {
          if (voided[o.id]) throw new Error('NEO_GATE: That punch is already voided.');
          voided[o.id] = true;
        }
        ops.push(o);
      }
      body = { ops: ops, note: note, request_id: rid };
    } else if (p.op === 'void') {
      body = { action: 'void', id: hrUuid(p.id, 'punch'), note: note };
    } else if (p.op === 'add') {
      var one = hrCorrectOp(p);
      body = { action: 'add', id: one.id, kind: one.kind, at: one.at, note: note };
    } else {
      throw new Error('NEO_GATE: Nothing to change.');
    }
    return afterHr(hrParse(await rpc('hr_correct', { p_email: e, p: body })));
  }

  // Settings (any staff reads; tier 4+ writes). Tier 4+ also get `people`:
  // each active staff member's overrides, current shift row and can_edit.
  async function hrSettingsGet() { return hrObj(await hrRead('hr_settings_get')); }
  async function hrSettingsSet(p) {
    writable();
    if (!p || typeof p !== 'object' || Array.isArray(p) || !Object.keys(p).length) throw new Error('NEO_GATE: Nothing to save.');
    return afterHr(hrParse(await rpc('hr_settings_set', { p: p })));
  }
  // One person's overrides (tier 4+; the staff hierarchy; a key sent as
  // null falls back to the default).
  async function hrPersonSet(email, p) {
    writable();
    var e = hrEmail(email);
    if (!p || typeof p !== 'object' || Array.isArray(p) || !Object.keys(p).length) throw new Error('NEO_GATE: Nothing to save.');
    return afterHr(hrParse(await rpc('hr_person_set', { p_email: e, p: p })));
  }

  // Travel allowance for one month (approvers). → { month, closed, rate,
  // people: [{email, name, self, eligible, days, km, rate, amount, live_km,
  // changed, approved: {by, at, note} | null, can_approve}] }
  async function hrTaReport(month) {
    var m = hrMonth(month);
    var res = await hrRead('hr_ta_report', { p_month: m });
    var out = Array.isArray(res) ? { rows: res } : hrObj(res);
    out.month = out.month || m;
    return out;
  }
  // expectedKm = the km on screen. → {ok:true, km, rate, amount} |
  // {ok:false, reason:'changed', km} | {ok:false, reason:'approved', by, at}
  async function hrTaApprove(email, month, note, expectedKm) {
    writable();
    var e = hrEmail(email);
    var m = hrMonth(month);
    var km = toNum(expectedKm);
    if (km == null || km < 0) throw new Error('NEO_GATE: Refresh the report and try again.');
    return afterHr(hrParse(await rpc('hr_ta_approve', { p_email: e, p_month: m, p_note: hrNote(note, false), p_expected_km: km })));
  }
  async function hrTaUnapprove(email, month, note) {
    writable();
    var e = hrEmail(email);
    var m = hrMonth(month);
    var n = hrNote(note, true, "Say why you're taking the approval back.");
    return afterHr(hrParse(await rpc('hr_ta_unapprove', { p_email: e, p_month: m, p_note: n })));
  }

  // ── people and designation presets (tier 4+, Settings → People) ──────────
  // Reads work in demo mode (the people are real); writes do not.
  function listOf(res, key) {
    if (Array.isArray(res)) return res;
    return (res && Array.isArray(res[key])) ? res[key] : [];
  }
  // Someone's pools, roles or status changed: the cached staff and technician
  // lists follow, and if it was me, my own module access too.
  function afterPeople(email) {
    emit('staff');
    emit('work');
    if (!demoFlag && client()) {
      runKind('staff', generation);
      runKind('techs', generation);
    }
    if (email && lowerS(email) === lowerS(myEmail())) {
      var M = window.NeoQcModules;
      if (M && typeof M.refreshAccess === 'function') { try { M.refreshAccess(); } catch (e) { /* the next sign-in reads it */ } }
    }
  }

  async function staffListRpc() {
    readable();
    return listOf(await rpc('staff_list', {}, READ_MS), 'people');
  }

  // patch keys (all optional): full_name, designation, department, active,
  // is_staff, tier, build_pool, service_pool, build_level, capacity_points,
  // max_jobs, roles {service, rma, qc}, apply_preset. The server checks who
  // may change what. Returns the staff_list entry.
  async function staffUpdate(email, patch) {
    writable();
    var e = need(email, 'Choose a person.');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('NEO_GATE: Nothing to save.');
    var p = {};
    Object.keys(patch).forEach(function (k) {
      if (patch[k] === undefined) return;
      if (!STAFF_PATCH_KEYS[k]) throw new Error('NEO_GATE: ' + k + " can't be changed here.");
      p[k] = patch[k];
    });
    if (!Object.keys(p).length) throw new Error('NEO_GATE: Nothing to save.');
    var res = await rpc('staff_update', { p_email: e, p: p });
    afterPeople(e);
    return res;
  }

  async function staffApplyPreset(email) {
    writable();
    var e = need(email, 'Choose a person.');
    var res = await rpc('staff_apply_preset', { p_email: e });
    afterPeople(e);
    return res;
  }

  async function presetList() {
    readable();
    return listOf(await rpc('preset_list', {}, READ_MS), 'presets');
  }

  async function presetUpsert(p) {
    writable();
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('NEO_GATE: Nothing to save.');
    need(p.designation, 'Enter the designation.');
    return rpc('preset_upsert', { p: p });
  }

  async function presetDelete(key) {
    writable();
    var k = need(key, 'Choose a preset.');
    return rpc('preset_delete', { p_key: k });
  }

  // ── the demo feed: work_queue() answered from the demo service jobs ───────
  function demoClock(iso) {
    var W = Work();
    if (W && typeof W.fmtClock === 'function') return W.fmtClock(iso);
    var t = tsMs(iso);
    if (t == null) return '';
    var d = new Date(t);
    return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
  }
  function demoWorkFeed(now) {
    var W = Work();
    var S = window.NeoQcService || null;
    var M = window.NeoQcModules;
    var RANK = { desk: 1, tech: 2, lead: 3 };
    var p = profile() || {};
    var me = lowerS(p.email);
    var pl = (M && typeof M.pools === 'function') ? M.pools() : { build: false, service: false, level: null };
    var svcRole = role('service'), qcRole = role('qc');
    var deskService = (RANK[svcRole] || 0) >= 1, leadService = (RANK[svcRole] || 0) >= 3;
    var jobs = Object.keys(jobsById).map(function (k) { return jobsById[k]; }).filter(function (j) { return j && j.stage !== 'closed'; });
    var load = demoLoad(me, jobs, now);
    var cap = workDefaults(pl.level);
    var person = { tier: Number(p.tier) || 0, active: p.active !== false, service_role: svcRole, qc_role: qcRole,
                   service_pool: pl.service === true, build_pool: pl.build === true, build_level: pl.level };
    var whyCode = (W && typeof W.whyNot === 'function') ? W.whyNot(person, 'service', null) : (pl.service ? null : 'no_pool');
    var mySentence = whyCode ? ((W && typeof W.whySentence === 'function') ? W.whySentence(whyCode, 'service', true) : "You aren't in the service pool.") : null;
    function label(fn, v) { try { return (S && typeof S[fn] === 'function') ? (S[fn](v) || '') : (v || ''); } catch (e) { return v || ''; } }
    function firstWord(n) { return String(n || '').trim().split(/\s+/)[0] || ''; }

    var items = [];
    if (deskService) jobs.forEach(function (j) {
      var live = offerLiveRow(j, now);
      var toMe = live && !!me && lowerS(j.offered_to_email) === me;
      var mine = !!me && lowerS(j.assignee_email) === me;
      var open = !j.assignee_email;
      if (!(open || toMe || mine || (leadService && live))) return;
      var type = j.service_type || 'in_store';
      var cat = label('categoryLabel', j.category);
      var other = live && !toMe;
      var q = open ? tsMs(j.queued_at) : null;
      items.push({
        kind: 'service', id: j.id, code: j.public_code || '', title: j.device_label || cat || 'Service',
        sub: [label('typeLabel', type), cat].filter(Boolean).join(' · '),
        customer: (mine || svcRole === 'desk' || svcRole === 'lead') ? (j.customer_name || '') : firstWord(j.customer_name),
        area: j.site_area || null, service_type: type, stage: j.stage, priority: j.priority || 'normal',
        build_tier: null, needs_senior: false,
        deadline: j.visit_start || j.needed_by || null,
        queued_at: open ? (j.queued_at || null) : null,
        claim_due: q != null ? new Date(q + CLAIM_MS).toISOString() : null,
        cost: serviceCostOf(type),
        assignee_email: j.assignee_email || null, assignee_name: j.assignee || null,
        assigned_via: j.assigned_via || null, assigned_at: j.assigned_at || null,
        offer: live ? {
          to_email: j.offered_to_email, to_name: j.offered_to_name || j.offered_to_email, kind: j.offer_kind || null,
          by_name: j.offer_by_name || null, reason: j.offer_reason || null, offered_at: j.offered_at || null,
          expires_at: j.offer_expires_at
        } : null,
        declined_count: Array.isArray(j.declined_emails) ? j.declined_emails.length : 0,
        mine: mine, offered_to_me: toMe,
        can_claim: open && !other && !whyCode,
        why_not: other ? 'Offered to ' + (j.offered_to_name || 'someone else') + ' until ' + demoClock(j.offer_expires_at) + '.'
                       : (open ? mySentence : null)
      });
    });
    var sorted = (W && typeof W.sortItems === 'function') ? W.sortItems(items, now) : items;
    return {
      now: new Date(now).toISOString(), claim_hours: 4, offer_minutes: 30,
      me: {
        email: p.email || null, name: p.full_name || p.email || null, designation: p.designation || null,
        tier: Number(p.tier) || 0, build_pool: pl.build === true, service_pool: pl.service === true, build_level: pl.level || null,
        capacity_points: cap.capacity_points, max_jobs: cap.max_jobs, points: load.points, jobs: load.jobs,
        lead_builds: (RANK[qcRole] || 0) >= 3, lead_service: leadService,
        desk_builds: (RANK[qcRole] || 0) >= 1, desk_service: deskService
      },
      items: sorted,
      alerts: [],
      demo: true
    };
  }

  var api = {
    // state
    isDemo: isDemo,
    setDemo: setDemo,
    ensureLoaded: ensureLoaded,
    reload: reload,
    isLoaded: isLoaded,
    errors: errors,
    on: on,
    off: off,
    ready: ready,

    // getters
    jobs: jobs,
    job: job,
    itemsOf: itemsOf,
    item: item,
    units: units,
    unit: unit,
    unitsOfJob: unitsOfJob,
    unitsOfIntake: unitsOfIntake,
    intake: intake,
    vendors: vendors,
    vendor: vendor,
    staff: staff,
    techs: techs,
    me: me,
    role: role,
    nameOf: nameOf,

    // reads
    events: events,
    rmaEvents: rmaEvents,
    media: media,
    lookupCustomer: lookupCustomer,
    serialHistory: serialHistory,
    customerHistory: customerHistory,
    customerNotes: customerNotes, addCustomerNote: addCustomerNote, removeCustomerNote: removeCustomerNote,
    myModules: myModules,
    findBuilds: findBuilds,
    myToday: myToday,
    closedWork: closedWork,
    myRequests: myRequests,
    fetchJob: fetchJob,
    fetchUnit: fetchUnit,

    // service writes
    createJob: createJob,
    updateJob: updateJob,
    moveJob: moveJob,
    claimJob: claimJob,
    releaseJob: releaseJob,
    assignJob: assignJob,
    suggestTech: suggestTech,
    setPriority: setPriority,
    addItem: addItem,
    updateItem: updateItem,
    addNote: addNote,
    quotes: quotes,
    cachedQuotes: cachedQuotes,
    sendQuote: sendQuote,
    decideQuote: decideQuote,
    payments: payments,
    cachedPayments: cachedPayments,
    handover: handover,
    setDevicePassword: setDevicePassword,
    getDevicePassword: getDevicePassword,
    fieldActivity: fieldActivity,

    // RMA writes
    createRma: createRma,
    receiveRma: receiveRma,
    moveRma: moveRma,
    dispatchRma: dispatchRma,
    vendorResult: vendorResult,
    setFee: setFee,
    releaseHold: releaseHold,
    advanceReplace: advanceReplace,
    claimRma: claimRma,
    rmaNote: rmaNote,
    updateRma: updateRma,
    updateIntake: updateIntake,
    addVendor: addVendor,
    // 1.15 (v2.11): the RMA steps and the centre directory
    rmaStep: rmaStep,
    setSerial: setSerial, crossSerial: crossSerial, setHandover: setHandover,
    deleteAccess: deleteAccess, deleteRma: deleteRma, deleteJob: deleteJob, deletedTickets: deletedTickets, restoreTicket: restoreTicket,
    brands: brands,
    routes: routes,
    saveBrand: saveBrand,
    saveRoute: saveRoute,
    deleteRoute: deleteRoute,
    saveVendor: saveVendor,
    // 1.16 (v2.13): QC after a service
    // 1.18 (v2.15): the customer contact log
    contacts: contacts,
    contactsOf: contactsOf,
    contactLogState: contactLogState,
    logContact: logContact,
    // 1.19 (v2.16): customer questions; builds handed over
    questionsOf: questionsOf,
    allQuestions: allQuestions,
    openQuestions: openQuestions,
    questionLogState: questionLogState,
    askQuestion: askQuestion,
    answerQuestion: answerQuestion,
    setHandedOver: setHandedOver,
    qcJobs: qcJobs,
    qcOfJob: qcOfJob,
    sendToQc: sendToQc,
    cancelQc: cancelQc,
    startQc: startQc,
    finishQc: finishQc,

    // media
    uploadMedia: uploadMedia,
    setMediaRemark: setMediaRemark,
    setMediaVisible: setMediaVisible,
    deleteMedia: deleteMedia,

    // module access
    moduleAccessList: moduleAccessList,
    moduleAccessSet: moduleAccessSet,

    // the work queue (sql/work-queue.sql)
    workQueue: workQueue,
    workClaim: workClaim,
    workOffer: workOffer,
    workRespond: workRespond,
    workRelease: workRelease,
    workTick: workTick,
    workTeam: workTeam,
    workEvents: workEvents,
    workAlertResolve: workAlertResolve,
    workOffsetMs: workOffsetMs,
    buildQueueSend: buildQueueSend,
    buildAssign: buildAssign,
    buildTechList: buildTechList,
    techRoster: techRoster,
    crewAdd: crewAdd,
    crewRemove: crewRemove,
    crewRequestCancel: crewRequestCancel,
    crewRequests: crewRequests,
    crewRequestCount: crewRequestCount,
    crewRequestDecide: crewRequestDecide,
    settleWebRequest: settleWebRequest,
    qcRetestRequest: qcRetestRequest,
    qcRetestCancel: qcRetestCancel,
    qcRetestStatus: qcRetestStatus,
    qcRetestCount: qcRetestCount,
    qcRetestRequests: qcRetestRequests,
    qcRetestDecide: qcRetestDecide,
    probeWaiting: probeWaiting,
    probePair: probePair,
    probePairFree: probePairFree,
    probeMine: probeMine,
    probeSend: probeSend,
    probeFeed: probeFeed,
    probeClose: probeClose,
    buildNotes: buildNotes,
    addBuildNote: addBuildNote,
    deleteBuildNote: deleteBuildNote,
    reportCrash: reportCrash,
    activityAdd: activityAdd,
    activityList: activityList,
    activityPcs: activityPcs,
    crashReportsList: crashReportsList,
    myWorkProfile: myWorkProfile,

    // NeoHR (reads only)
    neoDashboard: neoDashboard,
    workLogTeam: workLogTeam,
    techActivity: techActivity,
    latestNeoHrRelease: latestNeoHrRelease,

    // HR (sql/neohr-hr.sql, v1.12)
    hrBoard: hrBoard,
    hrDashboard: hrDashboard,
    hrRegister: hrRegister,
    hrMyDay: hrMyDay,
    hrRoute: hrRoute,
    hrRequestsList: hrRequestsList,
    hrRequestDecide: hrRequestDecide,
    hrRequestCancel: hrRequestCancel,
    hrRosterGet: hrRosterGet,
    hrRosterSet: hrRosterSet,
    hrHolidaySet: hrHolidaySet,
    hrCorrect: hrCorrect,
    hrSettingsGet: hrSettingsGet,
    hrSettingsSet: hrSettingsSet,
    hrPersonSet: hrPersonSet,
    hrTaReport: hrTaReport,
    hrTaApprove: hrTaApprove,
    hrTaUnapprove: hrTaUnapprove,
    // v1.12.1 (sql v2.4)
    hrPunchRequestDecide: hrPunchRequestDecide,
    hrSelfieGet: hrSelfieGet,
    hrPunchChecks: hrPunchChecks,

    // people and designation presets (tier 4+)
    staffList: staffListRpc,
    staffUpdate: staffUpdate,
    staffApplyPreset: staffApplyPreset,
    presetList: presetList,
    presetUpsert: presetUpsert,
    presetDelete: presetDelete,

    // helpers other modules may want
    newRequestId: uuid,
    normPhone: normPhone,
    phoneOk: phoneOk
  };
  // Read-only: the most recent load problem as a sentence, or null.
  Object.defineProperty(api, 'lastError', { enumerable: true, get: function () { return lastErr; } });

  window.NeoQcData = api;
})();
