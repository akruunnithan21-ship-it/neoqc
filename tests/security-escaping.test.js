/*
  Security list #2 (9 Dec 2026): values from a cloud ticket must never reach the
  page as live HTML. Any active staff account can write a ticket's diagnostics,
  and the desktop window has Node, so one planted tag would run on every shop PC
  that shows the ticket. These tests feed attack text through the renderers that
  used to insert it raw and check that it comes out as plain text.
  Run: node tests/security-escaping.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}

var ATTACKS = [
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  "'><iframe srcdoc='x'>",
  '1 °C</td><script>alert(1)</script>'
];
// Live markup an attack would need: a tag opening, or a quote that closes an attribute.
function assertNoLiveMarkup(html, what) {
  assert.ok(!/<(img|svg|iframe|script)\b/i.test(html), what + ' contains a live tag: ' + html.slice(0, 200));
}

// ── shared/diagnostics-render.js ──────────────────────────────────────────────
var D = require(path.join(__dirname, '..', 'shared', 'diagnostics-render.js'));

test('diagnostics esc() escapes all five characters', function () {
  assert.strictEqual(D.esc(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.strictEqual(D.esc(null), '');
  assert.strictEqual(D.esc(12), '12');
});

test('port panel: a planted usbDeviceCount is shown as text', function () {
  ATTACKS.forEach(function (a) {
    var html = D.renderPortCheckPanel({ usbControllers: [], usbDeviceCount: a });
    assertNoLiveMarkup(html, 'port panel');
  });
  var plain = D.renderPortCheckPanel({ usbControllers: [], usbDeviceCount: 3 });
  assert.ok(plain.indexOf('3 external USB device(s) connected') >= 0, 'a real count still reads normally');
});

test('the website copy of diagnostics-render.js is the same file', function () {
  var fs = require('fs');
  var a = fs.readFileSync(path.join(__dirname, '..', 'shared', 'diagnostics-render.js'), 'utf8');
  var b = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'shared', 'diagnostics-render.js'), 'utf8');
  assert.strictEqual(a, b, 'run node sync-shared.js');
});

// ── print-render.js (the printed QC report) ───────────────────────────────────
// populate() writes into page elements; a small fake document records the HTML.
var written = {};
function fakeEl(id) {
  var el = {
    id: id, style: {}, dataset: {}, children: [],
    classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } },
    setAttribute: function () {}, removeAttribute: function () {}, getAttribute: function () { return null; },
    appendChild: function (c) { return c; }, querySelector: function () { return null; }, querySelectorAll: function () { return []; }
  };
  Object.defineProperty(el, 'innerHTML', { get: function () { return written[id] || ''; }, set: function (v) { written[id] = String(v); } });
  Object.defineProperty(el, 'textContent', { get: function () { return ''; }, set: function () {} });
  return el;
}
var els = {};
global.document = {
  getElementById: function (id) { return els[id] || (els[id] = fakeEl(id)); },
  querySelector: function () { return null; }, querySelectorAll: function () { return []; },
  getElementsByClassName: function () { return []; }, getElementsByTagName: function () { return []; },
  createElement: function () { return fakeEl('_new'); }
};
var R = require(path.join(__dirname, '..', 'print-render.js'));

function ticketWith(v) {
  return {
    id: 'ticket-abc123', type: 'build', status: 'completed', customerName: 'Test Customer',
    specs: { cpu: 'Intel Core i5-14400F', gpu: 'NVIDIA GeForce RTX 4060' },
    diagnostics: {
      cpuTempMin: v, cpuTempAvg: v, cpuTempMax: v, gpuTempMin: v, gpuTempAvg: v, gpuTempMax: v,
      cpuPower: { max: v }, gpuClockMin: 1, gpuClockAvg: 2, gpuClockMax: 3,
      gpuUnderLoad: { load: { avg: v }, power: { avg: v } },
      gpuSensor: { name: 'NVIDIA GeForce RTX 4060', tempSensor: 'gpu' }, ramStress: 'passed'
    }
  };
}

test('QC report: planted temperatures, power and load are shown as text', function () {
  ATTACKS.forEach(function (a) {
    written = {};
    try { R.populate(ticketWith(a), { cpuMaxTemp: 85, gpuMaxTemp: 80 }); }
    catch (e) { if (process.env.DEBUG_SEC) console.log(String(e.stack).split('\n').slice(0, 3).join(' | ')); }
    var body = written['print-thermal-body'];
    assert.ok(body, 'the thermal table was drawn');
    assertNoLiveMarkup(body, 'thermal table');
  });
});

test('QC report: real readings still read normally', function () {
  written = {};
  try { R.populate(ticketWith(78), { cpuMaxTemp: 85, gpuMaxTemp: 80 }); } catch (e) { /* see above */ }
  var body = written['print-thermal-body'] || '';
  assert.ok(body.indexOf('78 °C') >= 0, 'shows 78 °C');
  assert.ok(body.indexOf('up to 78 W') >= 0, 'shows the CPU power');
  assert.ok(body.indexOf('≤ 85 °C') >= 0, 'shows the CPU limit');
});

console.log((failed ? 'FAIL' : 'OK') + ' security-escaping: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
