/*
  Unit tests for probe-link.js (Neo Probe, the QC lead's side) and the
  window bridge's emitLocal (bridge-require.js). A fake server (NeoQcData)
  and a tiny fake page; no Electron, no network.
  Run: node tests/probe-link.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');

// ── a tiny page ────────────────────────────────────────────────────────────
var store = new Map();
global.window = global;
global.localStorage = { getItem: function (k) { return store.has(k) ? store.get(k) : null; }, setItem: function (k, v) { store.set(k, String(v)); }, removeItem: function (k) { store.delete(k); } };
global.document = { addEventListener: function () {}, removeEventListener: function () {}, createElement: function () { return {}; }, body: { appendChild: function () {} } };

var server = { sent: [], feeds: [], closes: 0, feedReply: function () { return { status: 'paired', events: [], commands: [] }; }, nextId: 100 };
window.NeoQcData = {
  probeSend: async function (sid, ch, args) { server.sent.push({ sid: sid, ch: ch, args: args }); return ++server.nextId; },
  probeFeed: async function (sid, after, ids) { server.feeds.push({ after: after, ids: ids }); return server.feedReply(after, ids); },
  probeMine: async function () { return server.mine || []; },
  probeClose: async function () { server.closes++; return { ok: true }; },
  probeWaiting: async function () { return []; }
};
var host = { portSteps: [], emitted: [], toasts: [], runResults: [], forgeResults: [], active: 't_build1',
  onForgeResult: function (res, id) { host.forgeResults.push([res, id]); },
  ticket: function () { return { id: 't_build1', specs: {} }; },
  activeTicketId: function () { return host.active; },
  toast: function (m, t) { host.toasts.push([t, m]); },
  confirm: async function () { return true; },
  compare: function () { return { match: null, mismatches: [] }; },
  onPortStep: function (s) { host.portSteps.push(s); },
  onRunResult: function (res, id) { host.runResults.push([res, id]); },
  emit: function (ch, p) { host.emitted.push([ch, p]); },
  onChange: function () {}
};
window.NeoProbeHost = host;
require(path.join(__dirname, '..', 'probe-link.js'));
var NP = window.NeoProbe;

var failures = 0, passed = 0, queue = Promise.resolve();
function test(name, fn) {
  queue = queue.then(function () { return fn(); }).then(function () { passed++; }, function (e) {
    failures++; console.error('FAIL ' + name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n  ') : e));
  }).then(function () { NP._test.end(null, true); store.clear(); host.portSteps = []; host.emitted = []; host.toasts = []; host.runResults = []; host.forgeResults = []; host.active = 't_build1'; server.sent = []; server.feeds = []; server.feedReply = function () { return { status: 'paired', events: [], commands: [] }; }; });
}
var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
async function until(fn, ms) { var end = Date.now() + (ms || 3000); while (Date.now() < end) { if (fn()) return; await wait(10); } throw new Error('timed out'); }
var SESSION = { id: 's-1', code: 'K7Q2PD', status: 'paired', ticket_id: 't_build1', device: { pc: 'DESKTOP-7Q3K', cpu: 'Ryzen 5 5600X', gpu: 'RTX 3060' }, last_seen_at: new Date().toISOString() };

test('a stress run goes to the probe with its own settings only', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  assert.strictEqual(NP.active(), true);
  assert.strictEqual(NP.handles('sys:run-diagnostics'), true);
  assert.strictEqual(NP.handles('sys:print-pdf'), false);
  var p = NP.invoke('sys:run-diagnostics', { mode: 'stability', duration: 600, runPrime95: true, prime95Duration: 1200, ticketId: 't_build1', useCase: 'studio',
    supabaseAnonKey: 'secret-key', pathCinebench: 'C:\\x.exe', shopContact: 'phone' });
  await until(function () { return server.sent.length === 1; });
  assert.deepStrictEqual(server.sent[0].args, { mode: 'stability', useCase: 'studio', duration: 600, runPrime95: true, prime95Duration: 1200, ticketId: 't_build1' });
  var cmdId = server.nextId;
  assert.ok(JSON.parse(store.get('neoProbeRun:t_build1')).cmdId === cmdId, 'the run is remembered for a reload');
  server.feedReply = function () { return { status: 'paired', last_seen_at: new Date().toISOString(),
    events: [{ id: 5, items: [{ ch: 'sys:diag-log', payload: 'Cinebench starting' }, { ch: 'sys:sensor-update', payload: { cpuTemp: 70 } }] }],
    commands: [{ id: cmdId, status: 'done', result: { success: true, cpuTempMax: 81 } }] }; };
  var res = await p;
  assert.strictEqual(res.cpuTempMax, 81);
  assert.deepStrictEqual(host.emitted.map(function (e) { return e[0]; }), ['sys:diag-log', 'sys:sensor-update'], 'the live lines replay in order');
  assert.strictEqual(store.has('neoProbeRun:t_build1'), false, 'forgotten once applied');
});

test('a failed run comes back as a result the console shows; other failures throw', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  var p1 = NP.invoke('sys:run-diagnostics', { mode: 'stability' });
  var p2 = NP.invoke('sys:detect-hw');
  await until(function () { return server.sent.length === 2; });
  var ids = [server.nextId - 1, server.nextId];
  server.feedReply = function () { return { status: 'paired', events: [], commands: [{ id: ids[0], status: 'failed', error: 'Cinebench is missing' }, { id: ids[1], status: 'failed', error: 'WMI did not answer' }] }; };
  var r1 = await p1;
  assert.deepStrictEqual(r1, { success: false, error: 'Cinebench is missing' });
  await assert.rejects(p2, /WMI did not answer/);
});

test('after a reload: the run that finished meanwhile is applied, old lines are not replayed', async function () {
  store.set('neoProbeRun:t_build1', JSON.stringify({ sessionId: 's-1', cmdId: 77 }));
  server.mine = [Object.assign({}, SESSION)];
  server.feedReply = function (after) {
    return { status: 'paired', last_event_id: 900, events: after < 0 ? [] : [{ id: 901, items: [{ ch: 'sys:diag-log', payload: 'new line' }] }],
      commands: [{ id: 77, status: 'done', result: { success: true, ssdWrite: 1957 } }] };
  };
  await NP.attachFor('t_build1');
  await until(function () { return host.runResults.length === 1; });
  assert.strictEqual(host.runResults[0][0].ssdWrite, 1957);
  assert.strictEqual(host.runResults[0][1], 't_build1');
  assert.strictEqual(server.feeds[0].after, -1, 'the first call only asks where the newest event is');
  await until(function () { return server.feeds.length >= 2; });
  assert.strictEqual(server.feeds[1].after, 900, 'then it carries on from there');
  assert.ok(!host.emitted.some(function (e) { return e[1] !== 'new line'; }), 'nothing older than the reconnect is replayed');
});

test('leaving the build keeps the probe\'s run going (no "disconnected" error)', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  var p = NP.invoke('sys:run-diagnostics', { mode: 'stability' });
  await until(function () { return server.sent.length === 1; });
  NP.detachLocal();
  var r = await p;
  assert.strictEqual(r.success, false);
  assert.ok(/keeps running on the probe/.test(r.error), r.error);
  assert.ok(store.has('neoProbeRun:t_build1'), 'still remembered, to be applied when the build is opened again');
  assert.strictEqual(NP.active(), false);
});

test('the probe closes on that PC: the console lets go and says so', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  server.feedReply = function () { return { status: 'closed', events: [], commands: [] }; };
  await until(function () { return !NP.active(); });
  assert.ok(host.toasts.some(function (t) { return /closed on that PC/.test(t[1]); }));
});

test('the strip shows the probe, and its text cannot become HTML', function () {
  NP._test.attach(Object.assign({}, SESSION, { code: 'K7Q2PD', device: { pc: '<img src=x onerror=alert(1)>', cpu: 'Ryzen' } }), 't_build1', { resume: false });
  var el = { innerHTML: '' };
  NP.renderStrip(el);
  assert.ok(/K7Q2PD/.test(el.innerHTML) && /Online/.test(el.innerHTML) && /data-probe-disconnect/.test(el.innerHTML));
  assert.ok(el.innerHTML.indexOf('<img') === -1 && /&lt;img/.test(el.innerHTML), 'escaped');
  NP._test.end(null, true);
  NP.renderStrip(el);
  assert.ok(/This PC/.test(el.innerHTML) && /data-probe-connect/.test(el.innerHTML));
});

test('the window bridge replays only a bench run\'s channels to the page\'s listeners', function () {
  var calls = [];
  var saved = { require: window.require, neoBridge: window.neoBridge };
  delete window.require;
  window.neoBridge = { on: function () { return function () {}; }, invoke: function () {}, send: function () {} };
  delete require.cache[require.resolve(path.join(__dirname, '..', 'bridge-require.js'))];
  require(path.join(__dirname, '..', 'bridge-require.js'));
  var ipc = window.require('electron').ipcRenderer;
  var fn = function (e, p) { calls.push([e, p]); };
  ipc.on('sys:diag-log', fn);
  ipc.on('update:status', fn);
  assert.strictEqual(ipc.emitLocal('sys:diag-log', 'hello'), 1);
  assert.deepStrictEqual(calls, [[{}, 'hello']], 'called as main.js would: ({}, payload)');
  assert.strictEqual(ipc.emitLocal('update:status', { status: 'downloaded' }), 0, 'not a bench channel: nothing happens');
  ipc.removeListener('sys:diag-log', fn);
  assert.strictEqual(ipc.emitLocal('sys:diag-log', 'again'), 0, 'a removed listener is not called');
  window.require = saved.require; window.neoBridge = saved.neoBridge;
});

// ── phase 2 (1.24.1): Neo Forge over a probe, a probe with no build ──────────
var FREE = { id: 's-free', code: 'H2WQ8C', status: 'paired', ticket_id: null, device: { pc: 'USED-PC', cpu: 'Core i5' }, last_seen_at: new Date().toISOString() };

test('a Neo Forge test goes with its own options only; with no build it is remembered as "free"', async function () {
  NP._test.attach(Object.assign({}, FREE), null, { resume: false });
  assert.strictEqual(NP.handles('sys:forge-run'), true);
  var p = NP.invoke('sys:forge-run', { testId: 'gpu-fm-gl', minutes: 5, ticketId: null, pathFurmark: 'C:\\x.exe', shopContact: 'x' });
  await until(function () { return server.sent.length === 1; });
  assert.deepStrictEqual(server.sent[0].args, { testId: 'gpu-fm-gl', minutes: 5, ticketId: null });
  var r = JSON.parse(store.get('neoProbeRun:free'));
  assert.strictEqual(r.channel, 'sys:forge-run');
  server.feedReply = function () { return { status: 'paired', events: [], commands: [{ id: r.cmdId, status: 'done', result: { success: true, verdict: 'pass', summary: '5 min, no artefacts' } }] }; };
  var res = await p;
  assert.strictEqual(res.verdict, 'pass');
  assert.strictEqual(store.has('neoProbeRun:free'), false);
});

test('a Neo Forge run that ended during a reload is handed to Neo Forge to save', async function () {
  store.set('neoProbeRun:t_build1', JSON.stringify({ sessionId: 's-1', cmdId: 55, channel: 'sys:forge-run' }));
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: true });
  server.feedReply = function (after) { return { status: 'paired', last_event_id: 3, events: [], commands: [{ id: 55, status: 'done', result: { success: true, ticketId: 't_build1', label: 'Prime95 · Small FFTs' } }] }; };
  await until(function () { return host.forgeResults.length === 1; });
  assert.strictEqual(host.forgeResults[0][0].label, 'Prime95 · Small FFTs');
  assert.strictEqual(host.runResults.length, 0, 'not taken for a stress run');
});

test('leaving during a Neo Forge run: it keeps running on the probe', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  var p = NP.invoke('sys:forge-run', { testId: 'cpu-p95-small', minutes: 15, ticketId: 't_build1' });
  await until(function () { return server.sent.length === 1; });
  NP.detachLocal();
  var r = await p;
  assert.strictEqual(r.keepsRunning, true);
  assert.ok(store.has('neoProbeRun:t_build1'));
});

// ── phase 3 (1.25): case ports over a probe ─────────────────────────────────
var PORT = { portId: 'r1', label: 'Front USB-A #1', type: 'usb-a', passed: [{ label: 'Front USB-C', socketKey: 'k9' }], detail: 'not for the probe', id: 'p1' };
var sentChannels = function () { return server.sent.map(function (x) { return x.ch; }); };

test('phase 3: a port test goes with its own fields; its steps reach the console, its verdict comes back', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  var p = NP.invoke('probe:port-test', PORT);
  await until(function () { return server.sent.length === 1; });
  assert.deepStrictEqual(Object.keys(server.sent[0].args).sort(), ['label', 'passed', 'portId', 'type']);
  assert.strictEqual(store.get('neoProbePort:t_build1'), 's-1', 'marked, in case this window reloads');
  var id = server.nextId;
  server.feedReply = function () { return { status: 'paired', events: [{ id: 3, items: [{ ch: 'probe:port-step', payload: { portId: 'r1', kind: 'unplug', n: 1 } }, { ch: 'sys:diag-log', payload: 'a line' }] }],
    commands: [{ id: id, status: 'done', result: { portId: 'r1', passed: true, detail: 'ok' } }] }; };
  assert.strictEqual((await p).passed, true);
  assert.deepStrictEqual(host.portSteps.map(function (s) { return s.kind; }), ['unplug']);
  assert.deepStrictEqual(host.emitted.map(function (e) { return e[0]; }), ['sys:diag-log'], 'a step is not a console line');
  assert.strictEqual(store.has('neoProbePort:t_build1'), false, 'the mark goes with the verdict');
  NP.cancelPort();
  assert.deepStrictEqual(sentChannels(), ['probe:port-test'], 'nothing left to cancel');
});

test('phase 3: Cancel answers at once, and a new test never overtakes it', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  var p = NP.invoke('probe:port-test', PORT);
  await until(function () { return server.feeds.length >= 1; });
  var real = window.NeoQcData.probeSend, release;
  window.NeoQcData.probeSend = async function (sid, ch, args) {   // a slow network for the cancel
    if (ch === 'probe:port-cancel') await new Promise(function (r) { release = r; });
    return real(sid, ch, args);
  };
  try {
    NP.cancelPort();
    assert.deepStrictEqual(await p, { cancelled: true });
    NP.invoke('probe:port-test', PORT).catch(function () {});
    await wait(30);
    assert.deepStrictEqual(sentChannels(), ['probe:port-test'], 'the new test waits for the cancel');
    release();
    await until(function () { return server.sent.length === 3; });
    assert.deepStrictEqual(sentChannels(), ['probe:port-test', 'probe:port-cancel', 'probe:port-test']);
  } finally { window.NeoQcData.probeSend = real; }
});

test('phase 3: cancelled while it was still being sent: taken off that screen too', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  var p = NP.invoke('probe:port-test', PORT);
  NP.cancelPort();
  assert.deepStrictEqual(await p, { cancelled: true });
  await until(function () { return sentChannels().pop() === 'probe:port-cancel'; });
  assert.strictEqual(store.has('neoProbePort:t_build1'), false);
});

test('phase 3: leaving the build cancels a port test; coming back after a reload does too', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  var p = NP.invoke('probe:port-test', PORT);
  await until(function () { return server.sent.length === 1 && server.feeds.length >= 1; });
  NP.detachLocal();
  assert.deepStrictEqual(await p, { cancelled: true });
  await until(function () { return server.sent.length === 2; });
  assert.strictEqual(server.sent[1].ch, 'probe:port-cancel');
  server.sent = [];
  store.set('neoProbePort:t_build1', 's-1');
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: true });
  await until(function () { return server.sent.length === 1; });
  assert.strictEqual(server.sent[0].ch, 'probe:port-cancel');
  NP._test.end(null, true);
  server.sent = [];
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: true });
  await wait(40);
  assert.deepStrictEqual(server.sent, [], 'no mark, nothing sent');
});

test('phase 3: a refusal leaves nothing marked, and a stress run\'s record is untouched', async function () {
  NP._test.attach(Object.assign({}, SESSION), 't_build1', { resume: false });
  store.set('neoProbeRun:t_build1', 'the stress run');
  var real = window.NeoQcData.probeSend;
  window.NeoQcData.probeSend = async function () { throw new Error('NEO_GATE: A probe does not run that.'); };
  try { await assert.rejects(NP.invoke('probe:port-test', PORT), /does not run that/); } finally { window.NeoQcData.probeSend = real; }
  assert.strictEqual(store.has('neoProbePort:t_build1'), false);
  assert.strictEqual(store.get('neoProbeRun:t_build1'), 'the stress run');
});

test('each strip shows its own probe: My Bench the one with no build, the console the build\'s', function () {
  var bench = { innerHTML: '' }, consoleEl = { innerHTML: '' };
  NP.renderStrip(bench, { free: true });
  assert.ok(/data-probe-connect-free/.test(bench.innerHTML) && /This PC/.test(bench.innerHTML));
  NP._test.attach(Object.assign({}, FREE), null, { resume: false });
  NP.renderStrip(bench, { free: true });
  NP.renderStrip(consoleEl);
  assert.ok(/H2WQ8C/.test(bench.innerHTML) && /no build/.test(bench.innerHTML), 'My Bench shows the probe with no build');
  assert.ok(/This PC/.test(consoleEl.innerHTML) && !/H2WQ8C/.test(consoleEl.innerHTML), 'the console does not');
});

test('the console lets go of a probe with no build; My Bench picks it up again', async function () {
  NP._test.attach(Object.assign({}, FREE), null, { resume: false });
  await NP.attachFor(null);
  assert.strictEqual(NP.active(), false, 'the console (no build picked) lets it go');
  server.mine = [Object.assign({}, SESSION), Object.assign({}, FREE)];
  await NP.attachFree();
  assert.strictEqual(NP.active(), true);
  assert.strictEqual(NP.info().code, 'H2WQ8C', 'the one with no build');
  assert.strictEqual(NP.info().ticketId, null);
});

queue.then(function () {
  console.log((failures ? 'FAILED' : 'OK') + ' probe-link: ' + passed + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
});
