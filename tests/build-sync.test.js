/*
  The 15 s build sync (1.26.1): it asks for one short line per build and
  downloads in full only the builds that need it. The real code from app.js
  against a pretend server that counts what it sends.
  Run: node tests/build-sync.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var ROOT = path.join(__dirname, '..');
var APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8').replace(/\r\n/g, '\n');

function cut(from, to) {
  var a = APP.indexOf(from), b = APP.indexOf(to, a);
  assert.ok(a !== -1 && b > a, 'app.js: cannot find ' + from);
  return APP.slice(a, b);
}
var CODE = [
  cut('const SERVER_OWNED_TICKET_FIELDS', '\n\n'),
  cut('function isPracticeTicket', '\n'),
  cut('async function syncTicketToCloud', '// 1.23 — builds whose upload failed'),
  cut('function tsMs(v)', '// Pull ONE build from the server'),
  cut('function mapDbRowToTicket', '// Subscribe to Postgres changes')
].join('\n');

// ── a pretend server ───────────────────────────────────────────────────────
function makeServer() {
  var db = { rows: new Map(), sent: 0, full: 0, calls: [], user: 'u1', fail: null, onSelect: null };
  var copy = function (x) { return JSON.parse(JSON.stringify(x)); };
  function query(columns) {
    var q = { from: 0, to: Infinity, ids: null };
    q.order = function () { return q; };
    q.range = function (a, b) { q.from = a; q.to = b; return q; };
    q.in = function (c, ids) { q.ids = ids; return q; };
    q.then = function (ok, bad) {
      return Promise.resolve().then(function () {
        db.calls.push(columns === '*' ? (q.ids ? 'ids:' + q.ids.length : 'all') : 'brief');
        if (db.fail) return { data: null, error: db.fail(columns, q) || null, ok: 1 };
        return { error: null };
      }).then(function (r) {
        if (r.error) return r;
        var list = db.user ? Array.from(db.rows.values()) : [];
        list.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
        if (q.ids) list = list.filter(function (x) { return q.ids.indexOf(x.id) !== -1; });
        list = list.slice(q.from, q.to + 1).map(function (row) {
          if (columns === '*') { db.full++; return Object.assign({ technician: null, technician_email: null }, copy(row)); }
          var out = {}; columns.split(',').forEach(function (c) { out[c] = row[c] === undefined ? null : copy(row[c]); });
          return out;
        });
        db.sent += JSON.stringify(list).length;
        var hook = db.onSelect;
        return Promise.resolve(hook && hook(columns, q)).then(function () { return { data: list, error: null }; });
      }).then(ok, bad);
    };
    return q;
  }
  db.client = {
    auth: { getSession: async function () { return { data: { session: db.user ? { user: { id: db.user } } : null } }; } },
    from: function () {
      return {
        select: query,
        upsert: async function (row) {
          db.rows.set(row.id, Object.assign({}, db.rows.get(row.id), copy(row)));
          return { error: null };
        }
      };
    }
  };
  return db;
}

var LOG = 'x'.repeat(50000);
function row(id, minute, more) {
  return Object.assign({
    id: id, created_at: '2026-12-01T09:00:00+00:00', updated_at: '2026-12-01T10:' + String(minute).padStart(2, '0') + ':00+00:00',
    type: 'gaming', customer_name: 'Customer ' + id, customer_phone: null, deadline: null, technician: null, technician_email: null,
    status: 'awaiting', completed_at: null, specs: { cpu: 'CPU ' + id }, diagnostics: { raw: LOG }, serials: {}, build_checks: {},
    qc_checks: { note: 'first' }, missing_components: null, missing_components_toggle: false, declined_emails: []
  }, more || {});
}

// ── one PC ─────────────────────────────────────────────────────────────────
function makePc(db) {
  var pc = { state: { tickets: [] }, clock: Date.parse('2026-12-01T12:00:00Z'), changed: 0, retried: 0 };
  var FakeDate = function (v) { return arguments.length ? new Date(v) : new Date(pc.clock); };
  FakeDate.now = function () { return pc.clock; };
  FakeDate.parse = Date.parse;
  var quiet = { log: function () {}, info: function () {}, warn: function () {}, error: function () { pc.errors = (pc.errors || 0) + 1; } };
  pc.app = new Function('supabaseClient', 'appState', 'pc', 'Date', 'console', 'saveDatabase', 'notifyBuildsChanged', 'retryPendingUploads', 'ownQueueActionAt',
    'let currentProfile = { email: "a@example.test" };\n' + CODE +
    '\nreturn { sync: syncFromCloud, upload: syncTicketToCloud, forget: forgetPulledTicket, pull: ticketPull, merge: mergeServerTicket,' +
    ' columns: TICKET_BRIEF_COLUMNS, signOut: function () { currentProfile = null; }, signIn: function (p) { currentProfile = p; } };')(
    db.client, pc.state, pc, FakeDate, quiet, async function () {}, function () { pc.changed++; }, function () { pc.retried++; }, {});
  pc.get = function (id) { return pc.state.tickets.find(function (t) { return t.id === id; }); };
  pc.poll = async function (opts) { pc.clock += 15000; db.calls = []; db.sent = 0; db.full = 0; await pc.app.sync(opts); return db.calls.join(' '); };
  return pc;
}
async function shop(n) {
  var db = makeServer();
  for (var i = 0; i < (n || 5); i++) db.rows.set('t' + (i + 1), row('t' + (i + 1), i));
  var pc = makePc(db);
  assert.strictEqual(await pc.poll(), 'all');
  return { db: db, pc: pc };
}

var failures = 0, passed = 0, chain = Promise.resolve();
function test(name, fn) {
  chain = chain.then(fn).then(function () { passed++; }, function (e) {
    failures++; console.error('FAIL ' + name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n  ') : e));
  });
}

test('nothing changed: only the short lines are asked for', async function () {
  var s = await shop(45), first = s.db.sent;
  var before = s.pc.changed;
  for (var i = 0; i < 20; i++) assert.strictEqual(await s.pc.poll(), 'brief');
  assert.strictEqual(s.db.full, 0);
  assert.ok(s.db.sent * 80 < first, 'the short pull is ' + s.db.sent + ' of ' + first);
  assert.strictEqual(s.pc.state.tickets.length, 45);
  assert.strictEqual(s.pc.changed, before, 'no screen is redrawn for nothing');
});

test('a build changed on another PC is downloaded, and only that one', async function () {
  var s = await shop();
  Object.assign(s.db.rows.get('t3'), { updated_at: '2026-12-01T11:00:00+00:00', status: 'qc_testing', qc_checks: { note: 'second' } });
  assert.strictEqual(await s.pc.poll(), 'brief ids:1');
  assert.strictEqual(s.pc.get('t3').status, 'qc_testing');
  assert.strictEqual(s.pc.get('t3').qcChecks.note, 'second');
  assert.strictEqual(await s.pc.poll(), 'brief');
});

test('a new build arrives, a deleted one goes, one made here stays', async function () {
  var s = await shop();
  s.db.rows.set('t9', row('t9', 30)); s.db.rows.delete('t2');
  s.pc.state.tickets.push({ id: 'local', updatedAt: '2026-12-01T11:30:00Z', status: 'awaiting' });
  assert.strictEqual(await s.pc.poll(), 'brief ids:1');
  assert.deepStrictEqual(s.pc.state.tickets.map(function (t) { return t.id; }).sort(), ['local', 't1', 't3', 't4', 't5', 't9']);
  assert.strictEqual(s.pc.get('t9').specs.cpu, 'CPU t9');
});

test('a new technician without a new time still shows', async function () {
  var s = await shop();
  s.db.rows.get('t1').technician_email = 'tech@example.test';
  assert.strictEqual(await s.pc.poll(), 'brief ids:1');
  assert.strictEqual(s.pc.get('t1').technicianEmail, 'tech@example.test');
});

test('an edit still waiting here keeps its content and takes the technician', async function () {
  var s = await shop();
  var t = s.pc.get('t4');
  t.updatedAt = '2026-12-01T11:40:00.000Z'; t.qcChecks = { note: 'mine' }; t.uploadPending = true;
  s.db.rows.get('t4').technician_email = 'tech@example.test';
  assert.strictEqual(await s.pc.poll(), 'brief');
  assert.strictEqual(s.pc.get('t4').qcChecks.note, 'mine');
  assert.strictEqual(s.pc.get('t4').specs.cpu, 'CPU t4', 'the short line never replaces a build');
  assert.strictEqual(s.pc.get('t4').technicianEmail, 'tech@example.test');
  assert.ok(s.pc.retried > 0, 'the waiting upload is tried again');
});

test('an upload from here is read back once', async function () {
  var s = await shop();
  var t = s.pc.get('t5'); t.qcChecks = { note: 'saved' }; t.updatedAt = '2026-12-01T11:50:00.000Z';
  assert.strictEqual(await s.pc.app.upload(t), true);
  assert.strictEqual(await s.pc.poll(), 'brief ids:1');
  assert.strictEqual(s.pc.get('t5').qcChecks.note, 'saved');
  assert.strictEqual(await s.pc.poll(), 'brief');
});

test('an upload without a new time, made while a pull is running, is not lost', async function () {
  var s = await shop();
  Object.assign(s.db.rows.get('t1'), { updated_at: '2026-12-01T11:00:00+00:00' });
  s.db.onSelect = async function (columns) {
    if (columns !== '*') return;
    s.db.onSelect = null;                                    // the answer is on its way: now the flag is raised
    var t = s.pc.get('t1'); t.updatedAt = '2026-12-01T11:00:00+00:00'; t.qcChecks = { note: 'flag raised' };
    await s.pc.app.upload(t);
  };
  await s.pc.poll();
  assert.strictEqual(await s.pc.poll(), 'brief ids:1');
  assert.strictEqual(s.pc.get('t1').qcChecks.note, 'flag raised');
});

test('a change over realtime without a new time is kept and checked once', async function () {
  var s = await shop();
  s.db.rows.get('t2').qc_checks = { note: 'by realtime' };
  s.pc.state.tickets[1] = s.pc.app.merge(s.pc.get('t2'), JSON.parse(JSON.stringify(s.db.rows.get('t2'))));
  s.pc.app.forget('t2');
  assert.strictEqual(await s.pc.poll(), 'brief ids:1');
  assert.strictEqual(s.pc.get('t2').qcChecks.note, 'by realtime');
  assert.strictEqual(await s.pc.poll(), 'brief');
});

test('a change left unsaved on this PC goes back, and a screen that keeps doing it is asked less and less', async function () {
  var s = await shop();
  var fetched = 0;
  s.pc.get('t1').qcChecks.note = 'left without saving';
  assert.strictEqual(await s.pc.poll(), 'brief ids:1', 'on the next tick');
  assert.strictEqual(s.pc.get('t1').qcChecks.note, 'first');
  for (var i = 0; i < 230; i++) { s.pc.get('t1').qcChecks.shown = i; if (/ids/.test(await s.pc.poll())) fetched++; }
  assert.ok(fetched > 0 && fetched <= 6, fetched + ' downloads in an hour');
});

test('a full pull at sign-in, after an hour and on Refresh', async function () {
  var s = await shop();
  assert.strictEqual(await s.pc.poll({ full: true }), 'all');
  assert.strictEqual(await s.pc.poll(), 'brief');
  s.pc.clock += 61 * 60 * 1000;
  assert.strictEqual(await s.pc.poll(), 'all');
  assert.strictEqual(await s.pc.poll(), 'brief');
  s.db.user = 'u2'; s.pc.app.signIn({ email: 'b@example.test' });
  assert.strictEqual(await s.pc.poll(), 'all');
  assert.strictEqual(await s.pc.poll(), 'brief');
});

test('signed out: nothing is wiped and nothing is downloaded', async function () {
  var s = await shop();
  s.db.user = null; s.pc.app.signOut();
  await s.pc.poll(); await s.pc.poll();
  assert.strictEqual(s.db.full, 0);
  assert.strictEqual(s.pc.state.tickets.length, 5);
});

test('an empty answer for a signed-in person removes nothing', async function () {
  var s = await shop();
  s.db.rows.clear();
  await s.pc.poll();
  assert.strictEqual(s.pc.state.tickets.length, 5);
});

test('an error leaves everything as it was, and the next poll goes on', async function () {
  var s = await shop();
  Object.assign(s.db.rows.get('t3'), { updated_at: '2026-12-01T11:00:00+00:00', status: 'completed' });
  s.db.fail = function (columns) { return columns === '*' ? { message: 'offline' } : null; };
  await s.pc.poll();
  assert.strictEqual(s.pc.errors, 1);
  assert.strictEqual(s.pc.get('t3').status, 'awaiting');
  assert.strictEqual(s.pc.state.tickets.length, 5);
  s.db.fail = null;
  assert.strictEqual(await s.pc.poll(), 'brief ids:1');
  assert.strictEqual(s.pc.get('t3').status, 'completed');
});

test('a server without one of the columns gets the old full pull', async function () {
  var s = await shop();
  s.db.fail = function (columns) { return columns === '*' ? null : { code: '42703', message: 'column does not exist' }; };
  assert.strictEqual(await s.pc.poll(), 'brief all');
  assert.strictEqual(await s.pc.poll(), 'all');
  assert.strictEqual(s.pc.state.tickets.length, 5);
});

test('many changed builds: by id in parts, or one full pull', async function () {
  var s = await shop(120);
  function touch(n) { for (var i = 1; i <= n; i++) s.db.rows.get('t' + i).updated_at = new Date(Date.parse('2026-12-01T11:00:00Z') + (touch.n = (touch.n || 0) + 1000)).toISOString(); }
  touch(60); assert.strictEqual(await s.pc.poll(), 'brief ids:40 ids:20');
  touch(100); assert.strictEqual(await s.pc.poll(), 'brief all');
  assert.strictEqual(await s.pc.poll(), 'brief');
});

test('the short line carries every field the server owns', function () {
  var s = makePc(makeServer());
  var cols = s.app.columns.split(',');
  var full = { id: 'x', created_at: 'c', updated_at: 'u', status: 'st', technician: 'a', technician_email: 'b', assigned_via: 'c', assigned_at: 'd',
    queued_at: 'e', offered_to_email: 'f', offered_to_name: 'g', offer_kind: 'h', offer_by_name: 'i', offer_reason: 'j', offered_at: 'k',
    offer_expires_at: 'l', declined_emails: ['m'], handed_over_at: 'n', handed_over_by: 'o' };
  Object.keys(full).forEach(function (k) { assert.ok(cols.indexOf(k) !== -1, k + ' is missing'); });
  assert.strictEqual(cols.length, Object.keys(full).length);
  ['specs', 'diagnostics', 'qc_checks', 'build_checks', 'serials'].forEach(function (k) { assert.ok(cols.indexOf(k) === -1, k + ' is heavy'); });
});

chain.then(function () {
  if (failures) { console.error(failures + ' failed, ' + passed + ' passed'); process.exit(1); }
  console.log('build-sync: ' + passed + ' passed');
});
