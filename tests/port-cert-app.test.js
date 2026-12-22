/*
  The case-port card end to end (1.25), without Electron: the real port code
  from app.js, the real probe-link.js, the real probe engine (probe-main.js)
  and shared/port-cert.js, joined by a pretend server and a pretend page.
  Run: node tests/port-cert-app.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var ROOT = path.join(__dirname, '..');
var read = function (f) { return fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); };
var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
async function until(fn, what) { var end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await wait(5); } throw new Error('timed out waiting for ' + what); }

// ── a tiny page ────────────────────────────────────────────────────────────
var els = {};
function el(id) {
  if (!els[id]) {
    var cls = new Set();
    els[id] = { id: id, innerHTML: '', textContent: '', value: '', disabled: false, style: {}, className: '', dataset: {},
      classList: { add: function (c) { cls.add(c); }, remove: function (c) { cls.delete(c); }, contains: function (c) { return cls.has(c); },
        toggle: function (c, on) { if (on === undefined) on = !cls.has(c); if (on) cls.add(c); else cls.delete(c); } } };
  }
  return els[id];
}
var store = new Map();
global.window = global;
global.localStorage = { getItem: function (k) { return store.has(k) ? store.get(k) : null; }, setItem: function (k, v) { store.set(k, String(v)); }, removeItem: function (k) { store.delete(k); } };
global.document = { getElementById: el, addEventListener: function () {}, removeEventListener: function () {}, createElement: function () { return {}; }, body: { appendChild: function () {} } };

var C = require(path.join(ROOT, 'shared', 'port-cert.js'));
// The real rules, with short waits.
window.NeoPortCert = Object.assign({}, C, { run: function (o) { return C.run(Object.assign({ pollMs: 5, plugMs: 1500, letterMs: 300 }, o)); } });

// ── a pretend PC with a test drive ─────────────────────────────────────────
var DRIVE = { instanceId: 'STICK', socketKey: 'k2', location: 'Port_#0002.Hub_#0001', busDesc: '<b>Stick</b>', status: 'OK', panel: 'front' };
function pc() {
  var p = { plugged: false, io: 0, looks: 0 };
  p.snapshot = async function (parts) {
    p.looks++;
    if (parts === 'devices,disks') return { usbDevices: [], usbDisks: [] };
    if (parts === 'devices') return { usbDevices: p.plugged ? [DRIVE] : [] };
    if (parts === 'disks') return { usbDisks: p.plugged ? [{ driveLetters: ['E'] }] : [] };
    return { audioEndpoints: [] };
  };
  p.iotest = async function (letter, mb) { p.io++; return { ok: true, data: { ok: true, testedMB: mb, writeMBps: 38, readMBps: 41 } }; };
  return p;
}
var desk = pc(), customer = pc();

// ── a pretend server between the two (probe_send / _poll / _post / _done / _feed) ──
var relay = { cmds: [], events: [], nextId: 1 };
window.NeoQcData = {
  probeSend: async function (sid, ch, args) { if (relay.refuse) throw new Error(relay.refuse); var c = { id: relay.nextId++, channel: ch, args: JSON.parse(JSON.stringify(args || {})), status: 'queued' }; relay.cmds.push(c); return c.id; },
  probeFeed: async function (sid, after, ids) {
    return JSON.parse(JSON.stringify({ status: 'paired', last_seen_at: new Date().toISOString(), last_event_id: relay.events.length,
      events: relay.events.filter(function (e) { return e.id > after; }),
      commands: relay.cmds.filter(function (c) { return ids.indexOf(c.id) !== -1; }) }));
  },
  probeMine: async function () { return []; }, probeClose: async function () { return { ok: true }; }, probeWaiting: async function () { return []; }
};
async function probeRpc(name, a) {
  a = a || {};
  if (name === 'probe_hello') return { session_id: 's', token: 'x'.repeat(64), code: 'K7Q2PD' };
  if (name === 'probe_poll') {
    var out = relay.cmds.filter(function (c) { return c.status === 'queued'; });
    out.forEach(function (c) { c.status = 'taken'; });
    return { status: 'paired', ticket_id: 't1', paired_by: 'Lead', commands: out.map(function (c) { return { id: c.id, channel: c.channel, args: c.args }; }) };
  }
  if (name === 'probe_post') { relay.events.push({ id: relay.events.length + 1, items: a.p_items }); return { ok: true }; }
  if (name === 'probe_done') { var c = relay.cmds.find(function (x) { return x.id === a.p_command_id; }); c.status = a.p_error ? 'failed' : 'done'; c.result = a.p_result; c.error = a.p_error; return { ok: true }; }
  return { ok: true };
}

// ── the port code out of app.js, with what it uses around it ───────────────
var APP = read('app.js');
function cut(from, to) { var a = APP.indexOf(from), b = APP.indexOf(to, a); assert.ok(a !== -1 && b > a, 'app.js: cannot find ' + from); return APP.slice(a, b); }
var portCode = cut('const PORTCERT_TYPES', "document.addEventListener('DOMContentLoaded', () => {\n  const caseList = document.getElementById('portcert-case-list');");
var saved = [], logged = [], toasts = [];
var ticket = { id: 't1', diagnostics: {} };
var ui = new Function('appState', 'ipcRenderer', 'escapeHtmlLite', 'activity', 'applyEvidenceChecks', 'saveDatabase', 'syncTicketToCloud', 'showToast',
  portCode + '\nreturn { start: startPortTest, cancel: cancelPortTest, onStep: onProbePortStep, render: renderCasePorts,' +
  ' ports: function (v) { if (v) casePorts = v; return casePorts; }, runner: function () { return portCertRunner; } };')(
  { tickets: [ticket, { id: 't2', diagnostics: {} }] },
  { invoke: async function (ch, a, b) { return ch === 'sys:port-snapshot2' ? { ok: true, data: await desk.snapshot(a) } : desk.iotest(a, b); } },
  function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); },
  function (kind, text, d, id) { logged.push([text, id]); }, function () {}, function () { saved.push(1); }, function () {}, function (m) { toasts.push(m); });
window.NeoProbeHost = { activeTicketId: function () { return el('client-ticket-select').value; }, onPortStep: ui.onStep, toast: function () {}, onChange: function () {}, emit: function () {} };
require(path.join(ROOT, 'probe-link.js'));
var NP = window.NeoProbe;
var P = require(path.join(ROOT, 'probe-main.js'));

var ports = function () { return [{ id: 'p1', type: 'usb-a', label: 'Front USB-A #1', status: 'untested' }, { id: 'p2', type: 'usb-c', label: 'Front USB-C', status: 'untested' }]; };
var stepHtml = function () { return el('portcert-step').innerHTML; };
var rows = function () { return el('portcert-case-list').innerHTML; };
var next = el('btn-portcert-next');
function pressNext() { assert.strictEqual(next.disabled, false, 'the button is off'); ui.runner().onNext(); }

var probe = null;
function connect() {
  probe = P.createProbe({ rpc: probeRpc, handlers: new Map(), device: async function () { return { pc: 'DESKTOP-7Q3K' }; }, stopAll: function () {}, ackRun: function () {},
    onState: function () {}, onLine: function () {}, onEvent: function () {}, onClosed: function () {}, log: { info: function () {}, warn: function () {}, error: function () {} },
    snapshot: customer.snapshot, iotest: customer.iotest,
    timing: { waitingMs: 10, pairedMs: 10, flushMs: 10, maxBackoffMs: 20, doneRetries: 2, plugMs: 3000, letterMs: 300, portPollMs: 5, continueMs: 4000 } });
  probe.start();
  NP._test.attach({ id: 's', code: 'K7Q2PD', status: 'paired', device: { pc: 'DESKTOP-7Q3K' }, last_seen_at: new Date().toISOString() }, 't1', { resume: false });
}

var failures = 0, passed = 0, queue = Promise.resolve();
function test(name, fn) {
  queue = queue.then(function () {
    el('client-ticket-select').value = 't1';
    desk.plugged = customer.plugged = false; desk.looks = customer.looks = desk.io = customer.io = 0; saved.length = logged.length = toasts.length = 0; relay.refuse = null;
    ui.ports(ports()); ui.render();
    return fn();
  }).then(function () { passed++; }, function (e) { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n  ') : e)); })
    .then(async function () { ui.cancel(); NP._test.end(null, true); if (probe) { await probe.close('test over'); probe = null; } relay.cmds = []; relay.events = []; });
}

test('on this PC: the same steps as before, and the result saved', async function () {
  ui.start('p1');
  assert.ok(/Step 1 of 3: Unplug the test drive/.test(stepHtml()), stepHtml());
  assert.ok(/Testing now</.test(rows()) && />Testing</.test(rows()), 'the row says so');
  assert.strictEqual(next.textContent, 'Continue');
  pressNext();
  await until(function () { return /Plug the test drive into Front USB-A #1 now/.test(stepHtml()); }, 'the plug step');
  assert.ok(/\d+ s left/.test(stepHtml()) || /Looking for it/.test(stepHtml()));
  assert.strictEqual(next.disabled, true);
  desk.plugged = true;
  await until(function () { return ui.runner() && ui.runner().done; }, 'the verdict');
  var p = ui.ports()[0];
  assert.deepStrictEqual([p.status, p.socketKey, p.writeMBps, p.testedOn], ['pass', 'k2', 38, undefined]);
  assert.ok(!/over the probe/.test(p.detail));
  assert.ok(/Front USB-A #1 works/.test(stepHtml()));
  assert.ok(/>Working</.test(rows()));
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(customer.looks, 0);
  pressNext();
  assert.strictEqual(ui.runner(), null, 'Done closes it');
});

test('over the probe: tested on that PC, shown here, continued from here', async function () {
  connect();
  ui.start('p1');
  assert.strictEqual(next.disabled, true, 'nothing to continue until the probe shows step 1');
  await until(function () { return /Unplug the test drive/.test(stepHtml()); }, 'step 1');
  assert.ok(/On Neo Probe’s screen now/.test(stepHtml()));
  assert.strictEqual(probe.state().port.kind, 'unplug', 'the same step is on the probe');
  assert.strictEqual(next.textContent, 'Continue for them');
  pressNext();
  await until(function () { return /Looking for it on DESKTOP-7Q3K/.test(stepHtml()); }, 'the plug step');
  assert.ok(/Testing now, on the probe/.test(rows()));
  customer.plugged = true;
  await until(function () { return ui.runner() && ui.runner().done; }, 'the verdict');
  var p = ui.ports()[0];
  assert.strictEqual(p.status, 'pass');
  assert.ok(/38 MB\/s write.*On DESKTOP-7Q3K, over the probe\.$/.test(p.detail), p.detail);
  assert.strictEqual(p.testedOn, 'DESKTOP-7Q3K');
  assert.strictEqual(desk.looks, 0, 'this PC was never looked at');
  assert.deepStrictEqual([desk.io, customer.io], [0, 1], 'and nothing was written to a drive here');
  assert.deepStrictEqual(logged.map(function (l) { return l[1]; }), ['t1']);
  // the second port: the same socket cannot pass twice
  ui.start('p2');
  await until(function () { return /Unplug/.test(stepHtml()); }, 'step 1 again');
  customer.plugged = false;
  pressNext();
  await until(function () { return /Plug the test drive into Front USB-C/.test(stepHtml()); }, 'the plug step');
  customer.plugged = true;
  await until(function () { return ui.runner() && ui.runner().done; }, 'the verdict');
  assert.ok(ui.ports()[1].status === 'fail' && /same socket that passed as “Front USB-A #1”/.test(ui.ports()[1].detail), ui.ports()[1].detail);
});

test('text from the probe never becomes HTML', async function () {
  connect();
  ui.start('p1');
  await until(function () { return /Unplug/.test(stepHtml()); }, 'step 1');
  ui.onStep({ portId: ui.runner().key, kind: 'letter', n: '<i>3</i>', of: 3, device: '<img src=x>', location: '<b>x</b>' });
  assert.ok(stepHtml().indexOf('<img') === -1 && stepHtml().indexOf('<b>x') === -1 && stepHtml().indexOf('<i>') === -1, stepHtml());
  var before = stepHtml();
  ui.onStep({ portId: 'another run', kind: 'plug', n: 2, of: 3 });
  assert.strictEqual(stepHtml(), before, 'a step of another run is ignored');
});

test('Cancel here takes it off the probe\'s screen; the port keeps what it had', async function () {
  connect();
  ui.ports()[0].status = 'pass';
  ui.start('p1');
  await until(function () { return probe.state().port; }, 'step 1 on the probe');
  ui.cancel();
  assert.strictEqual(ui.runner(), null);
  assert.ok(el('portcert-runner').classList.contains('hidden'));
  await until(function () { return !probe.state().port; }, 'the probe to clear');
  assert.strictEqual(ui.ports()[0].status, 'pass');
  assert.strictEqual(saved.length, 0);
});

test('another port started while one runs: only the new one is on the probe', async function () {
  connect();
  ui.start('p1');
  await until(function () { return /Unplug/.test(stepHtml()); }, 'step 1');
  await wait(5);   // the two runs need different keys
  ui.start('p2');
  await until(function () { var s = probe.state().port; return s && s.label === 'Front USB-C'; }, 'the new test on the probe');
  await until(function () { return ui.runner() && !ui.runner().done && next.disabled === false; }, 'step 1 of the new test');
  await wait(60);
  assert.strictEqual(probe.state().port.label, 'Front USB-C', 'still there: the old one\'s end did not end it');
  assert.strictEqual(ui.runner().label, 'Front USB-C');
});

test('a live update swaps the list mid-test: the result lands on the list as it is now', async function () {
  ui.start('p1');
  pressNext();
  var fresh = ports().map(function (p) { return Object.assign(p, { id: 'new-' + p.id }); });   // defaults get new ids
  ui.ports(fresh);
  desk.plugged = true;
  await until(function () { return ui.runner() && ui.runner().done; }, 'the verdict');
  assert.strictEqual(fresh[0].status, 'pass');
  assert.strictEqual(fresh[1].status, 'untested');
  assert.strictEqual(saved.length, 1);
});

test('an old probe, an old server, a probe that closes: said plainly, no verdict', async function () {
  connect();
  relay.refuse = 'NEO_GATE: A probe does not run that.';
  ui.start('p1');
  await until(function () { return ui.runner() && ui.runner().done; }, 'the refusal');
  assert.ok(/was not tested/.test(stepHtml()) && /server does not take port tests/.test(stepHtml()), stepHtml());
  assert.strictEqual(ui.ports()[0].status, 'untested');
  relay.refuse = null;
  ui.start('p1');
  await until(function () { return /Unplug/.test(stepHtml()); }, 'step 1');
  NP._test.end('The probe was closed on that PC.');
  await until(function () { return ui.runner() && ui.runner().done; }, 'the end');
  assert.ok(/closed on that PC/.test(stepHtml()), stepHtml());
  assert.strictEqual(saved.length, 0);
});

test('no emojis or symbol icons on the card', function () {
  ui.render();
  var html = rows() + read('index.html').slice(read('index.html').indexOf('id="portcert-card"'), read('index.html').indexOf('id="portcert-runner"'));
  assert.ok(!/[\u2600-\u27BF\u{1F000}-\u{1FAFF}\u26A1]/u.test(html));
  assert.ok(/<svg class="ic"/.test(rows()));
});

queue.then(function () {
  console.log((failures ? 'FAILED' : 'OK') + ' port-cert-app: ' + passed + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
});
