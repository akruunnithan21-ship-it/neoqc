/*
  Unit tests for probe-main.js (Neo Probe, phase 1): the session loop, the
  command allowlist, the scrubbing of a stress run's settings, the event
  batching (one temperature per batch), result thinning and closing.
  A fake server stands in for Supabase; no Electron, no network.
  Run: node tests/probe-main.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');
var P = require(path.join(__dirname, '..', 'probe-main.js'));

var failures = 0, passed = 0, queue = Promise.resolve();
function test(name, fn) {
  queue = queue.then(function () { return fn(); }).then(function () { passed++; }, function (e) {
    failures++; console.error('FAIL ' + name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n  ') : e));
  });
}
var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
async function until(fn, ms) {
  var end = Date.now() + (ms || 2000);
  while (Date.now() < end) { if (fn()) return true; await wait(5); }
  throw new Error('timed out waiting');
}

// A fake server: records every call; the test sets what poll returns.
function fakeServer() {
  var s = { calls: [], posts: [], done: [], byes: 0, pollReply: { status: 'waiting', commands: [] }, failNext: 0 };
  s.rpc = async function (fn, body) {
    s.calls.push(fn);
    if (s.failNext > 0) { s.failNext--; throw new Error('network down'); }
    if (fn === 'probe_hello') return { session_id: 's1', code: 'K7Q2PD', token: 'tok-1' };
    if (body && body.p_token !== 'tok-1') { var e = new Error('NEO_GATE: unknown token'); e.gate = true; throw e; }
    if (fn === 'probe_poll') { var r = s.pollReply; s.pollReply = Object.assign({}, r, { commands: [] }); return r; }
    if (fn === 'probe_post') { s.posts.push(body.p_items); return { ok: true }; }
    if (fn === 'probe_done') { s.done.push({ id: body.p_command_id, result: body.p_result, error: body.p_error }); return { ok: true }; }
    if (fn === 'probe_bye') { s.byes++; return { ok: true }; }
    return null;
  };
  return s;
}
function makeProbe(server, extra) {
  var states = [];
  var calls = { stopAll: 0, acked: [], closed: null, handlerArgs: [] };
  var handlers = new Map();
  handlers.set('sys:detect-hw', async function () { return { cpu: 'Ryzen 5 7600', gpu: 'RTX 4060' }; });
  handlers.set('sys:run-diagnostics', async function (event, cfg) {
    calls.handlerArgs.push(cfg);
    event.sender.send('sys:diag-log', 'Cinebench starting');
    return { success: true, runId: 'run-9', cpuTempMax: 81 };
  });
  handlers.set('sys:read-secrets', async function () { return 'secret'; });   // registered, but not allowlisted
  var probe = P.createProbe(Object.assign({
    rpc: server.rpc, handlers: handlers,
    device: async function () { return { pc: 'DESKTOP-TEST', cpu: 'Ryzen 5 7600' }; },
    stopAll: function () { calls.stopAll++; },
    ackRun: function (id) { calls.acked.push(id); },
    onState: function (s) { states.push(s); },
    onClosed: function (r) { calls.closed = r; },
    log: { info: function () {}, warn: function () {} },
    timing: { waitingMs: 10, pairedMs: 10, flushMs: 15, maxBackoffMs: 20, doneRetries: 2 }
  }, extra || {}));
  return { probe: probe, states: states, calls: calls, handlers: handlers };
}

test('hello: the probe gets a code and waits', async function () {
  var s = fakeServer(), p = makeProbe(s);
  p.probe.start();
  await until(function () { return p.probe.state().status === 'waiting'; });
  assert.strictEqual(p.probe.state().code, 'K7Q2PD');
  await until(function () { return s.calls.filter(function (c) { return c === 'probe_poll'; }).length >= 2; });
  await p.probe.close('test over');
});

test('a paired stress run: only its own settings reach the handler, the answer goes back, the run is handed over', async function () {
  var s = fakeServer(), p = makeProbe(s);
  s.pollReply = { status: 'paired', ticket_id: 't_abc', paired_by: 'Lead', commands: [
    { id: 7, channel: 'sys:run-diagnostics', args: { mode: 'stability', duration: 600, runPrime95: true, prime95Duration: 1200, ticketId: 't_abc',
      supabaseAnonKey: 'leak', pathCinebench: 'C:\\evil.exe', serviceQc: true, useCase: 'gaming' } }
  ] };
  p.probe.start();
  await until(function () { return s.done.length === 1; });
  assert.deepStrictEqual(p.calls.handlerArgs[0], { mode: 'stability', useCase: 'gaming', duration: 600, runPrime95: true, prime95Duration: 1200, ticketId: 't_abc' });
  assert.strictEqual(s.done[0].id, 7);
  assert.strictEqual(s.done[0].result.cpuTempMax, 81);
  assert.strictEqual(s.done[0].error, null);
  assert.deepStrictEqual(p.calls.acked, ['run-9'], 'the bench journal lets the finished run go');
  await until(function () { return s.posts.length >= 1; });
  assert.ok(s.posts.some(function (b) { return b.some(function (i) { return i.ch === 'sys:diag-log' && i.payload === 'Cinebench starting'; }); }), 'the console line was forwarded');
  assert.strictEqual(p.probe.state().ticketId, 't_abc');
  await p.probe.close('test over');
});

test('anything not on the allowlist is refused, even if a handler exists', async function () {
  var s = fakeServer(), p = makeProbe(s);
  s.pollReply = { status: 'paired', ticket_id: 't_abc', commands: [{ id: 1, channel: 'sys:read-secrets' }, { id: 2, channel: 'sys:print-pdf' }] };
  p.probe.start();
  await until(function () { return s.done.length === 2; });
  s.done.forEach(function (d) { assert.ok(d.error && /not something a probe runs/.test(d.error), d.id + ': ' + d.error); assert.strictEqual(d.result, null); });
  await p.probe.close('test over');
});

test('probe:stop stops every test tool', async function () {
  var s = fakeServer(), p = makeProbe(s);
  s.pollReply = { status: 'paired', ticket_id: 't_abc', commands: [{ id: 3, channel: 'probe:stop' }] };
  p.probe.start();
  await until(function () { return s.done.length === 1; });
  assert.ok(p.calls.stopAll >= 1);
  assert.deepStrictEqual(s.done[0].result, { ok: true });
  await p.probe.close('test over');
});

test('temperatures: only the newest one per batch is sent; console lines all go', async function () {
  var s = fakeServer(), p = makeProbe(s);
  p.probe.start();
  await until(function () { return p.probe.state().status === 'waiting'; });
  p.probe.emit('sys:sensor-update', { cpuTemp: 50 });
  p.probe.emit('sys:diag-log', 'line 1');
  p.probe.emit('sys:sensor-update', { cpuTemp: 60 });
  p.probe.emit('sys:diag-log', 'line 2');
  p.probe.emit('sys:sensor-update', { cpuTemp: 70 });
  p.probe.emit('sys:diag-finished', { id: 'x' });          // not forwarded
  p.probe.emit('update:status', { status: 'checking' });   // not forwarded
  await until(function () { return s.posts.length >= 1; });
  var items = s.posts[0];
  assert.deepStrictEqual(items.map(function (i) { return i.ch; }), ['sys:diag-log', 'sys:diag-log', 'sys:sensor-update']);
  assert.strictEqual(items[2].payload.cpuTemp, 70);
  await p.probe.close('test over');
});

test('the server ends the session: the probe stops its tools and closes without a goodbye', async function () {
  var s = fakeServer(), p = makeProbe(s);
  s.pollReply = { status: 'closed', commands: [] };
  p.probe.start();
  await until(function () { return p.calls.closed !== null; });
  assert.ok(/disconnected/i.test(p.calls.closed));
  assert.ok(p.calls.stopAll >= 1);
  assert.strictEqual(s.byes, 0);
});

test('Stop and close on this PC says goodbye to the server', async function () {
  var s = fakeServer(), p = makeProbe(s);
  p.probe.start();
  await until(function () { return p.probe.state().status === 'waiting'; });
  await p.probe.close();
  assert.strictEqual(s.byes, 1);
  assert.strictEqual(p.probe.state().status, 'closed');
});

test('no network at first: the probe keeps trying and then gets its code', async function () {
  var s = fakeServer(), p = makeProbe(s);
  s.failNext = 2;
  p.probe.start();
  await until(function () { return p.probe.state().status === 'waiting'; }, 3000);
  assert.strictEqual(p.probe.state().code, 'K7Q2PD');
  await p.probe.close('test over');
});

test('scrubArgs: only a stress run takes settings, and they are clamped', function () {
  assert.strictEqual(P.scrubArgs('sys:detect-hw', { anything: 1 }), undefined);
  var a = P.scrubArgs('sys:run-diagnostics', { mode: 'rm -rf', duration: 999999999, prime95Duration: -5, ticketId: "t'; drop", useCase: 'x' });
  assert.deepStrictEqual(a, { mode: 'stability', useCase: 'studio', duration: 172800, runPrime95: false, prime95Duration: 60, ticketId: null });
});

test('fitResult: a long run is thinned to fit, keeping the first and last sample', function () {
  var log = []; for (var i = 0; i < 200000; i++) log.push({ t: i, c: 50 + (i % 30) });
  var big = { success: true, cpuTempMax: 88, cpuTempLog: log };
  var fit = P.fitResult(big, 1024 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(fit)) <= 1024 * 1024);
  assert.strictEqual(fit.cpuTempMax, 88);
  assert.deepStrictEqual(fit.cpuTempLog[0], log[0]);
  assert.deepStrictEqual(fit.cpuTempLog[fit.cpuTempLog.length - 1], log[log.length - 1]);
  assert.ok(fit.probeThinned > 0);
  var small = { a: 1 };
  assert.strictEqual(P.fitResult(small), small, 'a small result is sent as it is');
});

// ── phase 3 (1.25): a case port, tested by the person at this PC ────────────
var STICK = { instanceId: 'STICK', socketKey: 'k2', location: 'Port_#0002.Hub_#0001', busDesc: 'Test stick', status: 'OK' };
function portProbe(server, over) {
  var plugged = false, io = [], attention = 0;
  var p = makeProbe(server, Object.assign({
    snapshot: async function (parts) {
      if (parts === 'devices,disks') return { usbDevices: [], usbDisks: [] };
      if (parts === 'devices') { var had = plugged; plugged = true; return { usbDevices: had ? [STICK] : [] }; }
      return { usbDisks: [{ driveLetters: ['E'] }] };
    },
    iotest: async function (letter, mb) { io.push([letter, mb]); return { ok: true, data: { ok: true, testedMB: mb, writeMBps: 38, readMBps: 41 } }; },
    onAttention: function () { attention++; },
    timing: { waitingMs: 10, pairedMs: 10, flushMs: 15, maxBackoffMs: 20, doneRetries: 2, plugMs: 2000, letterMs: 500, portPollMs: 5, continueMs: 3000 }
  }, over || {}));
  p.io = io; p.attention = function () { return attention; };
  return p;
}
function command(server, id, channel, args) { server.pollReply = { status: 'paired', ticket_id: 't_abc', paired_by: 'Lead', commands: [{ id: id, channel: channel, args: args }] }; }
var PORT = { portId: 'p1', label: 'Front USB-A #1', type: 'usb-a', passed: [] };
var kind = function (p) { var s = p.probe.state().port; return s && s.kind; };

test('phase 3: a port test runs here, step by step, and the verdict goes to the lead', async function () {
  var s = fakeServer(), p = portProbe(s);
  command(s, 31, 'probe:port-test', PORT);
  p.probe.start();
  await until(function () { return kind(p) === 'unplug'; });
  assert.strictEqual(p.probe.state().port.needsContinue, true);
  assert.strictEqual(p.attention(), 1, 'the window comes forward: someone is needed');
  await wait(40);
  assert.strictEqual(kind(p), 'unplug', 'it waits for Continue');
  assert.strictEqual(p.probe.portContinue(), true, 'pressed on this PC');
  assert.strictEqual(p.probe.portContinue(), false, 'a second press does nothing');
  await until(function () { return s.done.length === 1; });
  var r = s.done[0].result;
  assert.strictEqual(r.portId, 'p1');
  assert.strictEqual(r.passed, true, r.detail);
  assert.strictEqual(r.socketKey, 'k2');
  assert.deepStrictEqual(p.io, [['E', 48]]);
  var shown = p.probe.state().port;
  assert.deepStrictEqual([shown.kind, shown.passed, shown.socket], ['done', true, 'port 2, hub 1'], 'the verdict stays on the screen');
  await until(function () { return s.posts.length >= 1; });
  await wait(40);
  var steps = [].concat.apply([], s.posts).filter(function (i) { return i.ch === 'probe:port-step'; }).map(function (i) { return i.payload.kind; });
  assert.deepStrictEqual(steps, ['unplug', 'baseline', 'plug', 'letter', 'iotest'], 'the lead sees every step');
  await p.probe.close('test over');
});

test('phase 3: the lead presses Continue from their desk; Cancel gives no verdict', async function () {
  var s = fakeServer(), p = portProbe(s);
  command(s, 1, 'probe:port-test', PORT);
  p.probe.start();
  await until(function () { return kind(p) === 'unplug'; });
  command(s, 2, 'probe:port-continue');
  await until(function () { return s.done.length === 2; });
  assert.deepStrictEqual(s.done.find(function (d) { return d.id === 2; }).result, { ok: true });
  assert.strictEqual(s.done.find(function (d) { return d.id === 1; }).result.passed, true);
  command(s, 3, 'probe:port-test', PORT);
  await until(function () { return kind(p) === 'unplug'; });
  command(s, 4, 'probe:port-cancel');
  await until(function () { return s.done.length === 4; });
  var r = s.done.find(function (d) { return d.id === 3; }).result;
  assert.strictEqual(r.cancelled, true);
  assert.strictEqual(r.passed, undefined, 'never a pass or a fail');
  assert.ok(/Cancelled by the QC lead/.test(r.error), r.error);
  assert.strictEqual(p.probe.state().port, null);
  await p.probe.close('test over');
});

test('phase 3: nobody presses Continue: it gives up without a verdict', async function () {
  var s = fakeServer(), p = portProbe(s, { timing: { waitingMs: 10, pairedMs: 10, flushMs: 15, maxBackoffMs: 20, doneRetries: 2, continueMs: 60 } });
  command(s, 1, 'probe:port-test', PORT);
  p.probe.start();
  await until(function () { return s.done.length === 1; });
  assert.strictEqual(s.done[0].result.cancelled, true);
  assert.ok(/Nobody pressed Continue/.test(s.done[0].result.error), s.done[0].result.error);
  assert.strictEqual(p.probe.state().port, null);
  await p.probe.close('test over');
});

test('phase 3: not during a stress run; a stress run ends a port test; a broken script leaves nothing on screen', async function () {
  var s = fakeServer(), p = portProbe(s), finish;
  p.handlers.set('sys:run-diagnostics', function () { return new Promise(function (r) { finish = r; }); });
  command(s, 1, 'sys:run-diagnostics', {});
  p.probe.start();
  await until(function () { return !!finish; });
  command(s, 2, 'probe:port-test', PORT);
  await until(function () { return s.done.length === 1; });
  assert.ok(/A test is running on that PC/.test(s.done[0].error), s.done[0].error);
  finish({ success: true, runId: 'r' });
  await until(function () { return s.done.length === 2; });
  command(s, 3, 'probe:port-test', PORT);
  await until(function () { return kind(p) === 'unplug'; });
  finish = null;
  command(s, 4, 'sys:run-diagnostics', {});
  await until(function () { return s.done.length === 3 && !!finish; });
  assert.strictEqual(s.done[2].id, 3);
  assert.strictEqual(s.done[2].result.cancelled, true);
  finish({ success: true });
  await p.probe.close('test over');

  var s2 = fakeServer(), p2 = portProbe(s2, { snapshot: async function () { throw new Error('script gone'); } });
  command(s2, 9, 'probe:port-test', PORT);
  p2.probe.start();
  await until(function () { return kind(p2) === 'unplug'; });
  p2.probe.portContinue();
  await until(function () { return s2.done.length === 1; });
  assert.strictEqual(s2.done[0].error, 'script gone');
  assert.strictEqual(p2.probe.state().port, null);
  await p2.probe.close('test over');
});

test('phase 3: only short plain text and known kinds of port come in', function () {
  var a = P.scrubArgs('probe:port-test', { portId: 'p1; rm', label: '  Front\nUSB ' + 'x'.repeat(200), type: 'constructor', passed: [{ label: 'A', socketKey: 'k1', extra: 1 }, { label: 'no key' }, null], drive: 'C' });
  assert.deepStrictEqual(Object.keys(a).sort(), ['label', 'passed', 'portId', 'type']);
  assert.strictEqual(a.portId, '');
  assert.strictEqual(a.type, '');
  assert.ok(a.label.length === 60 && a.label.indexOf('\n') === -1);
  assert.deepStrictEqual(a.passed, [{ label: 'A', socketKey: 'k1' }]);
});

test('the allowlist matches the plan (and the server keeps the same list)', function () {
  assert.deepStrictEqual(P.ALLOWED.slice().sort(), ['diag:active-run', 'probe:port-cancel', 'probe:port-continue', 'probe:port-test', 'probe:stop', 'sys:check-ssd-health', 'sys:check-win', 'sys:component-passport',
    'sys:detect-hw', 'sys:enumerate-ports', 'sys:forge-drives', 'sys:forge-run', 'sys:forge-stop', 'sys:hw-inventory', 'sys:qc-disks',
    'sys:qc-idle-temps', 'sys:run-diagnostics']);
});

test('phase 2: a Neo Forge test takes only its own options, clamped', function () {
  assert.deepStrictEqual(P.scrubArgs('sys:forge-run', { testId: 'cpu-p95-small', minutes: 9999, ticketId: 't_abc', pathPrime95: 'C:\\evil.exe', supabaseAnonKey: 'x' }),
    { testId: 'cpu-p95-small', ticketId: 't_abc', minutes: 600 });
  assert.deepStrictEqual(P.scrubArgs('sys:forge-run', { testId: '../../x', drive: 'd', percent: 5, vramGb: 100 }),
    { testId: '', ticketId: null, percent: 25, vramGb: 48, drive: 'D:' });
  assert.strictEqual(P.scrubArgs('sys:forge-run', { testId: 'ssd-sustain', drive: 'C:; del *' }).drive, undefined, 'a strange drive is dropped');
  assert.deepStrictEqual(P.scrubArgs('sys:qc-idle-temps', { seconds: 9999 }), { seconds: 120 });
  assert.strictEqual(P.scrubArgs('sys:forge-drives', { x: 1 }), undefined);
});

test('phase 2: a finished Neo Forge run is handed over to the bench journal too', async function () {
  var s = fakeServer(), p = makeProbe(s);
  p.handlers.set('sys:forge-run', async function (event, cfg) { p.calls.handlerArgs.push(cfg); return { success: true, runId: 'forge-1', verdict: 'pass' }; });
  s.pollReply = { status: 'paired', ticket_id: null, commands: [{ id: 21, channel: 'sys:forge-run', args: { testId: 'sys-idle', minutes: 5 } }] };
  p.probe.start();
  await until(function () { return s.done.length === 1; });
  assert.deepStrictEqual(p.calls.acked, ['forge-1']);
  assert.deepStrictEqual(p.calls.handlerArgs[0], { testId: 'sys-idle', ticketId: null, minutes: 5 });
  await p.probe.close('test over');
});

queue.then(function () {
  console.log((failures ? 'FAILED' : 'OK') + ' probe-main: ' + passed + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
});
