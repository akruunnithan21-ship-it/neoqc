/*
  Unit tests for shared/port-cert.js: one case port tested by hand. Pretend
  devices and a pretend clock; no Windows, no screens. The verdict wording is
  the one app.js has used since 1.12.5 / 1.22.
  Run: node tests/port-cert.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');
var C = require(path.join(__dirname, '..', 'shared', 'port-cert.js'));

var failures = 0, passed = 0, queue = Promise.resolve();
function test(name, fn) {
  queue = queue.then(function () { return fn(); }).then(function () { passed++; }, function (e) {
    failures++; console.error('FAIL ' + name + '\n  ' + (e && e.message ? e.message : e));
  });
}

var KEYBOARD = { instanceId: 'USB\\KBD', socketKey: 'k0', location: 'Port_#0001.Hub_#0001', status: 'OK' };
var DRIVE = { instanceId: 'USB\\STICK', socketKey: 'k2', location: 'Port_#0002.Hub_#0001', busDesc: 'Test stick', status: 'OK', panel: 'front' };

// A pretend PC. plugAfter: the poll at which the drive shows up.
function pc(opts) {
  opts = opts || {};
  var t = 0, polls = 0, disks = 0;
  var p = { steps: [], io: [], asked: [], cancelled: false,
    o: {
      port: { label: 'Front USB-A #1', type: opts.type || 'usb-a' },
      passed: opts.passed || [],
      now: function () { return t; },
      sleep: async function (ms) { t += ms; },
      waitContinue: opts.waitContinue || async function () { return true; },
      live: function () { return !p.cancelled; },
      step: function (s) { p.steps.push(s); if (opts.onStep) opts.onStep(s, p); },
      snapshot: async function (parts) {
        p.asked.push(parts);
        if (opts.noBaseline && p.asked.length === 1) return null;
        if (parts === 'devices,disks') return { usbDevices: [KEYBOARD], usbDisks: [{ driveLetters: ['D'] }] };
        if (parts === 'devices') { polls++; return { usbDevices: polls >= (opts.plugAfter || 2) ? [KEYBOARD, opts.device || DRIVE] : [KEYBOARD] }; }
        if (parts === 'disks') { disks++; return { usbDisks: [{ driveLetters: ['D'] }].concat(disks >= (opts.letterAfter || 1) ? [{ driveLetters: ['E'] }] : []) }; }
        if (parts === 'audio') {
          polls++;
          return { audioEndpoints: [{ instanceId: 'spk', name: 'Speakers' }].concat(polls > (opts.plugAfter || 2) ? [{ instanceId: 'hp', name: 'Headphones (Realtek)' }] : []) };
        }
        return null;
      },
      iotest: async function (letter, mb) { p.io.push([letter, mb]); return opts.io || { ok: true, data: { ok: true, testedMB: 48, writeMBps: 38, readMBps: 41 } }; }
    } };
  return p;
}
var kinds = function (p) { return p.steps.map(function (s) { return s.kind; }); };

test('a working port: found, given a letter, 48 MB out and back', async function () {
  var p = pc();
  var r = await C.run(p.o);
  assert.strictEqual(r.passed, true, r.detail);
  assert.strictEqual(r.detail, 'Verified on socket Port_#0002.Hub_#0001 — wrote & read back 48 MB intact · 38 MB/s write, 41 MB/s read. Windows lists this socket on the front panel.');
  assert.deepStrictEqual([r.socketKey, r.deviceName, r.writeMBps, r.readMBps], ['k2', 'Test stick', 38, 41]);
  assert.deepStrictEqual(p.io, [['E', 48]], 'the NEW letter is tested, never the drive that was already there');
  assert.deepStrictEqual(kinds(p), ['unplug', 'baseline', 'plug', 'letter', 'iotest']);
  assert.deepStrictEqual(p.steps.map(function (s) { return s.needsContinue; }), [true, false, false, false, false]);
});

test('nothing is read before Continue, and "no" ends it without a verdict', async function () {
  var p = pc({ waitContinue: async function () { return false; } });
  assert.deepStrictEqual(await C.run(p.o), { cancelled: true });
  assert.deepStrictEqual(p.asked, []);
});

test('nothing plugged in for 60 s: the port failed', async function () {
  var p = pc({ plugAfter: 1e9 });
  var r = await C.run(p.o);
  assert.strictEqual(r.passed, false);
  assert.ok(/Nothing appeared within 60 s/.test(r.detail), r.detail);
});

test('the socket that already passed cannot pass as another port', async function () {
  var r = await C.run(pc({ passed: [{ label: 'Front USB-A #2', socketKey: 'k2' }] }).o);
  assert.strictEqual(r.passed, false);
  assert.ok(/same socket that passed as “Front USB-A #2”/.test(r.detail), r.detail);
});

test('a device that does not start, no drive letter, a full drive, a bad transfer', async function () {
  var bad = await C.run(pc({ device: Object.assign({}, DRIVE, { status: 'Error' }) }).o);
  assert.ok(!bad.passed && /did not start \(Error\)/.test(bad.detail), bad.detail);
  var noLetter = await C.run(pc({ letterAfter: 1e9 }).o);
  assert.ok(!noLetter.passed && /no drive letter within 20 s/.test(noLetter.detail), noLetter.detail);
  var full = await C.run(pc({ io: { ok: true, data: { ok: false, error: 'There is not enough space on the disk.' } } }).o);
  assert.ok(!full.passed && /The port works .* test drive is full/.test(full.detail), full.detail);
  var io = await C.run(pc({ io: { ok: false, error: 'read back differs' } }).o);
  assert.ok(!io.passed && /data transfer failed: read back differs/.test(io.detail), io.detail);
});

test('Windows gives no device list: said so, not guessed', async function () {
  var r = await C.run(pc({ noBaseline: true }).o);
  assert.deepStrictEqual([r.passed, r.detail], [false, 'Could not read device list from Windows.']);
});

test('a headphone jack passes on the plug event, with two steps and no drive test', async function () {
  var p = pc({ type: 'headphone' });
  var r = await C.run(p.o);
  assert.strictEqual(r.passed, true, r.detail);
  assert.ok(/Headphones \(Realtek\)/.test(r.detail));
  assert.deepStrictEqual(kinds(p), ['unplug', 'baseline', 'plug']);
  assert.strictEqual(p.steps[0].of, 2);
  assert.strictEqual(p.io.length, 0);
});

test('cancelled at any step: no verdict, and no step shown after it', async function () {
  for (var at of ['unplug', 'baseline', 'plug', 'letter', 'iotest']) {
    var p = pc({ onStep: function (s, me) { if (s.kind === at) me.cancelled = true; } });
    assert.deepStrictEqual(await C.run(p.o), { cancelled: true }, at);
    assert.strictEqual(kinds(p).pop(), at);
  }
});

test('every step has words, and only the first asks for Continue', function () {
  ['unplug', 'baseline', 'plug', 'letter', 'iotest'].forEach(function (k) {
    var d = C.describe({ n: 1, kind: k, label: 'Front USB-C', data: true, needsContinue: k === 'unplug', device: 'Stick', location: 'Port_#0002.Hub_#0001', letter: 'E' });
    assert.ok(d.title && d.text && d.pct > 0, k);
    assert.strictEqual(d.needsContinue, k === 'unplug');
  });
  assert.ok(/Front USB-C now/.test(C.describe({ kind: 'plug', label: 'Front USB-C', data: true }).title));
  assert.strictEqual(C.socketName('Port_#0002.Hub_#0001'), 'port 2, hub 1');
  assert.strictEqual(C.socketName('odd place'), 'odd place');
});

queue.then(function () {
  console.log((failures ? 'FAILED' : 'OK') + ' port-cert: ' + passed + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
});
