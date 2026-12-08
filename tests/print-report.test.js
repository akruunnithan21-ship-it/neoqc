/*
  Unit tests for the 1.22 report helpers (print-render.js), from the owner's
  ticket NDLNZ9 (4 Dec 2026): the iGPU line, GPU readings that came from the
  CPU's built-in graphics, the RAM running below its rated speed, the build
  time of a timer left running, port results in plain words, the SSD grade
  (ssd-grading.js) and the activity queue (activity-main.js).
  Run: node tests/print-report.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');
var fs = require('fs');
var os = require('os');
var R = require(path.join(__dirname, '..', 'print-render.js'));
var G = require(path.join(__dirname, '..', 'ssd-grading.js'));

var failures = 0, passed = 0;
function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.message ? e.message : e)); }
}

// ── which CPUs have graphics of their own ──
test('CPU models: built-in graphics or not', function () {
  var cases = {
    'AMD RYZEN 9 7900X': true, 'AMD Ryzen 7 9800X3D': true, 'Ryzen 5 7600': true, 'Ryzen 5 7500F': false,
    'AMD Ryzen 5 8400F': false, 'Ryzen 7 8700G': true, 'Ryzen 5 5600X': false, 'Ryzen 5 5600G': true, 'Ryzen 7 5700X3D': false,
    'Intel Core i5-14400F': false, 'Intel Core i5-14400': true, 'Core i7-13700KF': false, 'Intel Core i9-14900K': true,
    'Intel Core Ultra 7 265K': true, 'Intel Core Ultra 7 265KF': false, 'AMD Ryzen Threadripper 7960X': false, '': null, 'Something else': null
  };
  Object.keys(cases).forEach(function (c) { assert.strictEqual(R.cpuHasIgpu(c), cases[c], c); });
});

test('built-in graphics names', function () {
  ['AMD Radeon(TM) Graphics', 'AMD Radeon (TM) Graphics', 'AMD Radeon Graphics', 'Intel(R) UHD Graphics 770', 'Intel(R) Graphics', 'Radeon 780M', 'Intel(R) Arc(TM) Graphics']
    .forEach(function (n) { assert.ok(R.isIntegratedName(n), n); });
  ['NVIDIA GeForce RTX 5070 Ti', 'AMD Radeon RX 7800 XT', 'Intel(R) Arc(TM) A770 Graphics', 'AMD Radeon RX 9070 XT']
    .forEach(function (n) { assert.ok(!R.isIntegratedName(n), n); });
});

// ── the iGPU line on page 1 ──
var ndl = {
  specs: { cpu: 'AMD RYZEN 9 7900X', gpu: 'Galax NVDIA GeForce RTX 5070 Ti 16GB GDDR7', ram: 'G.Skill Ripjaws S5 32GB 6000MHz CL36 DDR5 RAM' },
  detectedSpecs: { inventory: {
    gpus: [{ name: 'AMD Radeon(TM) Graphics' }, { name: 'NVIDIA GeForce RTX 5070 Ti' }],
    ramModules: [{ partNumber: 'F5-6000J3636F32G', speedMHz: 4800, configuredMHz: 4800 }]
  } },
  diagnostics: {
    gpuTempMax: 52, gpuClockMax: 600, gpuClockLog: Array(40).fill(600),
    consoleLog: [{ line: '[SENSORS] Cpu/Load/CPU Total|GpuAmd/Clock/GPU Core|GpuNvidia/Clock/GPU Core' }]
  }
};

test('a CPU with graphics: supported, and a serial line that is not blank', function () {
  var i = R.igpuInfo(ndl);
  assert.strictEqual(i.has, true);
  assert.ok(/Supported/.test(i.text) && /without a graphics card/.test(i.text), i.text);
  assert.ok(/AMD Radeon Graphics/.test(i.text), 'names the chip without (TM): ' + i.text);
  assert.ok(/No serial/.test(i.serial));
});
test('a CPU without graphics says the PC needs its card', function () {
  var i = R.igpuInfo({ specs: { cpu: 'Intel Core i5-14400F' } });
  assert.strictEqual(i.has, false);
  assert.ok(/needs its graphics card/.test(i.text) && i.serial === 'Not applicable');
});
test('an unknown CPU shows what was typed, or a dash', function () {
  assert.strictEqual(R.igpuInfo({ specs: { cpu: 'Mystery chip' } }).text, '—');
  assert.strictEqual(R.igpuInfo({ specs: { cpu: 'Mystery chip', igpu: 'Some graphics' } }).text, 'Some graphics');
});

// ── GPU readings from the wrong chip ──
test('NDLNZ9: the readings were the Radeon in the CPU, not the RTX card', function () {
  var c = R.gpuReadingCheck(ndl);
  assert.strictEqual(c.ok, false);
  assert.strictEqual(c.card, 'NVIDIA GeForce RTX 5070 Ti', 'the card by the name Windows gives (the spec has a typo)');
  assert.ok(/Radeon/.test(c.chip));
});
test('a 1.22 run that names the card is trusted', function () {
  var t = JSON.parse(JSON.stringify(ndl));
  t.diagnostics.gpuSensor = { name: 'NVIDIA GeForce RTX 5070 Ti', integrated: false };
  assert.strictEqual(R.gpuReadingCheck(t).ok, true);
});
test('a 1.22 run that read built-in graphics while a card is fitted is not', function () {
  var t = JSON.parse(JSON.stringify(ndl));
  t.diagnostics.gpuSensor = { name: 'AMD Radeon(TM) Graphics', integrated: true };
  assert.strictEqual(R.gpuReadingCheck(t).ok, false);
});
test('a PC with only built-in graphics is measured on them', function () {
  var t = { specs: { cpu: 'Ryzen 5 8600G', gpu: '' }, detectedSpecs: { inventory: { gpus: [{ name: 'AMD Radeon(TM) 760M' }] } },
    diagnostics: { gpuTempMax: 60, gpuClockLog: Array(40).fill(600) } };
  assert.strictEqual(R.gpuReadingCheck(t).ok, true);
});
test('an Intel iGPU + NVIDIA PC from before 1.22 was read right (NVIDIA comes first)', function () {
  var t = { specs: { cpu: 'Intel Core i5-14400', gpu: 'RTX 4060' },
    detectedSpecs: { inventory: { gpus: [{ name: 'Intel(R) UHD Graphics 730' }, { name: 'NVIDIA GeForce RTX 4060' }] } },
    diagnostics: { gpuTempMax: 70, gpuClockLog: [2500, 2600, 2550, 2700, 2600, 2650, 2500, 2600, 2700, 2650, 2600],
      consoleLog: ['[SENSORS] GpuNvidia/Clock/GPU Core|GpuIntel/Load/D3D 3D'] } };
  assert.strictEqual(R.gpuReadingCheck(t).ok, true);
});
test('owner corrections to the GPU figures are taken as they are', function () {
  var t = JSON.parse(JSON.stringify(ndl));
  t.__overridden = ['gpuTempMax'];
  assert.strictEqual(R.gpuReadingCheck(t).ok, true);
});

// ── RAM speed ──
test('NDLNZ9: 6000 MHz RAM running at 4800 MHz', function () {
  var r = R.ramSpeedCheck(ndl);
  assert.deepStrictEqual([r.running, r.rated, r.ok], [4800, 6000, false]);
});
test('RAM at its rated speed is fine; unknown rating is not flagged', function () {
  var t = JSON.parse(JSON.stringify(ndl));
  t.detectedSpecs.inventory.ramModules[0].configuredMHz = 6000;
  t.detectedSpecs.inventory.ramModules[0].speedMHz = 6000;
  assert.strictEqual(R.ramSpeedCheck(t).ok, true);
  assert.strictEqual(R.ramSpeedCheck({ specs: { ram: '16GB DDR4' }, detectedSpecs: { inventory: { ramModules: [{ partNumber: 'XYZ', configuredMHz: 2133 }] } } }).ok, true);
  assert.strictEqual(R.ramSpeedCheck({ specs: {}, detectedSpecs: { inventory: { ramModules: [{ partNumber: 'CMK32GX5M2B6000C36', configuredMHz: 4800 }] } } }).rated, 6000);
  assert.strictEqual(R.ramSpeedCheck({ specs: {}, detectedSpecs: { inventory: { ramModules: [{ partNumber: 'KF560C36BBE-16', configuredMHz: 4800 }] } } }).rated, 6000);
  assert.strictEqual(R.ramSpeedCheck({}), null);
});

// ── build time ──
test('a build time reads as hours and minutes; a timer left running prints nothing', function () {
  assert.strictEqual(R.fmtBuildTime(2.4 * 3600e3), '2 h 24 min');
  assert.strictEqual(R.fmtBuildTime(45 * 60e3), '45 min');
  assert.strictEqual(R.fmtBuildTime(694414905), null, 'NDLNZ9: 8 days');
  assert.strictEqual(R.fmtBuildTime(0), null);
});

// ── ports ──
test('a full test drive is said plainly; a rear socket is flagged', function () {
  var w = R.portWords({ status: 'fail', detail: 'Device appeared but data transfer failed: Exception calling "Write" with "3" argument(s): "There is not enough space on the disk. "' });
  assert.ok(w.full && /test drive was full/.test(w.detail) && !/Exception/.test(w.detail), w.detail);
  var r = R.portWords({ status: 'pass', detail: 'Verified on socket X — wrote & read back 48 MB intact. Windows lists this socket on the back panel — make sure the drive is in the front port.' });
  assert.ok(r.rear && !/back panel/.test(r.detail), r.detail);
});

// ── SSD grade ──
test('NDLNZ9: 5,982 MB/s against a 6,000 floor is at spec (3% margin)', function () {
  var g = G.grade({ busType: 'NVMe', pcieCurrentGen: 4, pcieCurrentWidth: 4 }, 5982, 5436, { alone: false });
  assert.strictEqual(g.level, 'pass');
  assert.ok(g.reasons.some(function (x) { return /while Prime95/.test(x); }), 'says it was measured under load');
});
test('slightly low and below spec', function () {
  assert.strictEqual(G.grade({ busType: 'NVMe', pcieCurrentGen: 4, pcieCurrentWidth: 4 }, 5600, 5000, { alone: true }).level, 'slight');
  assert.strictEqual(G.grade({ busType: 'NVMe', pcieCurrentGen: 4, pcieCurrentWidth: 4 }, 3500, 2000, { alone: true }).level, 'below');
});

// ── the chart draws ──
test('the run chart is an SVG with the limit line', function () {
  var svg = R.lineChart({ series: [{ data: [40, 60, 80, 82, 81], color: '#E7014E' }], limits: [{ value: 90, color: '#E7014E', label: 'CPU limit 90 °C' }], minutes: 40 });
  assert.ok(/^<svg/.test(svg) && /CPU limit 90/.test(svg) && /<path d="M/.test(svg));
});

// ── 1.23: the report's verdict without a page (the build summary shows it) ──
function benchTicket(over) {
  var t = {
    id: 't_verdict1', type: 'build', status: 'completed', technician: 'Tech',
    specs: { cpu: 'Intel Core i5-14400F', gpu: 'NVIDIA GeForce RTX 4060', windowsActivationState: 'Activated' },
    buildChecks: { cpuRamSsd: true, moboCase: true, cooler: true, cables: true, posted: true },
    qcChecks: { physCabinet: true, physMobo: true, physRam: true, physScrews: true, softWindows: true, softDrivers: true, softBios: true, portUsb: true, portVideo: true, portAudio: true, portWifi: true },
    diagnostics: { cpuTempMax: 78, cpuTempAvg: 70, gpuTempMax: 70, gpuTempAvg: 66, cinebench: 17000, furmark: 9000, ssdRead: 5000, ssdWrite: 4500, ramStress: 'passed',
      casePorts: [{ label: 'Front USB-A #1', status: 'pass' }, { label: 'Front USB-C', status: 'pass' }] }
  };
  Object.keys(over || {}).forEach(function (k) { t.diagnostics[k] = over[k]; });
  return t;
}
var POLICY = { cpuMaxTemp: 90, gpuMaxTemp: 85, minCinebench: 10000, minFurmark: 5000, minSsdRead: 3000, minSsdWrite: 2500 };

test('verdict: a clean run is approved, with the figures and limits', function () {
  var v = R.verdict(benchTicket(), POLICY);   // Node has no document: nothing on a page is touched
  assert.strictEqual(v.stamp, 'QC APPROVED');
  assert.deepStrictEqual(v.items, []);
  assert.strictEqual(v.tests.cpuTemp.max, 78);
  assert.strictEqual(v.tests.cpuTemp.limit, 90);
  assert.strictEqual(v.tests.cinebench.min, 10000);
  assert.strictEqual(v.tests.ssd.pass, true);
});

test('verdict: a failed port fails QC; a hot GPU fails too', function () {
  var v = R.verdict(benchTicket({ casePorts: [{ label: 'Front USB-C', status: 'fail', detail: 'No device seen.' }] }), POLICY);
  assert.strictEqual(v.stamp, 'QC FAILED');
  assert.ok(v.items.some(function (i) { return i.level === 'fail' && i.test === 'Front USB-C'; }));
  var hot = R.verdict(benchTicket({ gpuTempMax: 91 }), POLICY);
  assert.strictEqual(hot.stamp, 'QC FAILED');
  assert.strictEqual(hot.tests.gpuTemp.pass, false);
});

test('verdict: a score never recorded asks for a re-test', function () {
  var t = benchTicket();
  delete t.diagnostics.furmark;
  var v = R.verdict(t, POLICY);
  assert.strictEqual(v.stamp, 'RE-TEST NEEDED');
  assert.ok(v.items.some(function (i) { return i.level === 'retest' && i.test === 'FurMark' && /^No .*recorded/.test(i.found); }));
});

test('verdict: the owner\'s RAM correction wins over the RAM test record (1.23)', function () {
  var t = benchTicket({ ramTest: { passed: false, allocatedMB: 16000, faults: 3, passes: 4, seconds: 300 } });
  assert.strictEqual(R.verdict(t, POLICY).stamp, 'QC FAILED');
  t.diagnostics.ramStress = 'passed';
  t.diagnostics.ramDetail = 'Re-tested by hand: 0 errors';
  t.__overridden = ['ramStress', 'ramDetail'];
  var v = R.verdict(t, POLICY);
  assert.strictEqual(v.stamp, 'QC APPROVED');
  assert.strictEqual(v.tests.ram.pass, true);
});

test('a GPU field naming the CPU\'s own graphics is not a card (1.23)', function () {
  var t = benchTicket({ gpuSensor: { name: 'AMD Radeon 760M', integrated: true } });
  t.specs.cpu = 'AMD Ryzen 5 8600G';
  t.specs.gpu = 'Radeon 760M';
  delete t.diagnostics.furmark;
  var g = R.gpuReadingCheck(t);
  assert.strictEqual(g.ok, true, 'no card, so the iGPU reading is the right one');
  assert.ok(!R.verdict(t, POLICY).items.some(function (i) { return i.test === 'FurMark'; }), 'no FurMark re-test without a card');
});

// ── the activity queue (main process) ──
test('activity queue: written at once, survives a restart, sent ones removed', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-act-'));
  var fakeApp = { getPath: function () { return dir; }, getVersion: function () { return '1.22.0'; } };
  var quiet = { info: function () {}, warn: function () {} };
  var A = require(path.join(__dirname, '..', 'activity-main.js'));
  var a = A({ app: fakeApp, log: quiet });
  var d = a.device();
  assert.ok(/^pc_/.test(d.deviceId) && d.pc && d.version === '1.22.0');
  var e1 = a.add({ kind: 'sign-in', summary: 'Signed in', who_email: 'tech@t', who_name: 'Tech' });
  a.add({ kind: 'bench', summary: 'Stress test started', ticket_id: 't_1', detail: { big: 'x'.repeat(7000) } });
  assert.strictEqual(e1.device_id, d.deviceId);
  var b = A({ app: fakeApp, log: quiet });                // the app started again
  assert.strictEqual(b.device().deviceId, d.deviceId, 'same id after a restart');
  assert.strictEqual(b.count(), 2, 'both events still waiting');
  assert.deepStrictEqual(b.take(200)[1].detail, { note: 'detail too large to keep' });
  b.sent([e1.id]);
  assert.strictEqual(A({ app: fakeApp, log: quiet }).count(), 1, 'the sent one is gone for good');
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log((failures ? 'FAILED ' : 'OK ') + passed + ' passed, ' + failures + ' failed — print-report');
process.exit(failures ? 1 : 0);
