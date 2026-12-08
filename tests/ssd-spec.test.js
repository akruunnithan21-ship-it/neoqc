/*
  Unit tests for shared/ssd-spec.js (Neo Service 1.23): what an SSD is, and
  the speeds QC holds it to — its rating when known, else its generation,
  else Settings — and that the report (print-render.js) uses it.
  Run: node tests/ssd-spec.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');
var S = require(path.join(__dirname, '..', 'shared', 'ssd-spec.js'));
var R = require(path.join(__dirname, '..', 'print-render.js'));

var failures = 0, passed = 0;
function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.message ? e.message : e)); }
}
var SETTINGS = { cpuMaxTemp: 90, gpuMaxTemp: 85, minCinebench: 10000, minFurmark: 5000, minSsdSpeed: 3000, minSsdWrite: 2500 };

test('drives are recognised by name, part number or the words in the name', function () {
  var cases = {
    'Crucial P3 Plus 1TB': 4, 'Crucial CT1000P3SSD8': 3, 'Crucial P3 1TB NVMe': 3, 'Kingston NV2 1TB': 4, 'Kingston SNV3S/1000G': 4,
    'Samsung 870 EVO 500GB': 'sata', 'Samsung 990 Pro 2TB': 4, 'WD Black SN770 1TB': 4, 'WD Blue SN570 1TB': 3,
    'Crucial T700 2TB': 5, 'KIOXIA Exceria Basic 1TB PCIe Gen4 NVMe M.2 SSD': 4, 'Seagate Barracuda 1TB 7200rpm HDD': 'hdd',
    'Some Brand 512GB 2.5" SATA SSD': 'sata', 'Some Brand 1TB PCIe 5.0 NVMe': 5, 'Some Unknown NVMe 1TB': null
  };
  Object.keys(cases).forEach(function (n) { assert.strictEqual(S.forName(n).gen, cases[n], n); });
});

test('a healthy Gen 3 drive passes; the old flat minimum failed its write', function () {
  var m = S.minimums({ name: 'Crucial P3 1TB', settings: SETTINGS });
  assert.strictEqual(m.gen, 3);
  assert.ok(3300 >= m.read && 2300 >= m.write, 'a P3 doing 3,300 / 2,300 passes (min ' + m.read + ' / ' + m.write + ')');
  assert.ok(2300 < 2500, 'the old flat write minimum would have failed it');
});

test('a SATA SSD is held to SATA speeds, a Gen 5 drive to Gen 5', function () {
  var sata = S.minimums({ name: 'Samsung 870 EVO 500GB', settings: SETTINGS });
  assert.ok(sata.read <= 450 && sata.write <= 400, 'SATA: ' + sata.read + ' / ' + sata.write);
  var g5 = S.minimums({ name: 'Crucial T700 2TB', settings: SETTINGS });
  assert.ok(g5.read > 6000, 'a Gen 5 drive at 6,000 (half speed) no longer passes: min ' + g5.read);
});

test('a drive the name does not explain: the bench, the shops online, then Settings', function () {
  assert.strictEqual(S.minimums({ name: 'Mystery 1TB', settings: SETTINGS }).basis, 'settings');
  assert.strictEqual(S.minimums({ name: 'Mystery 1TB', settings: SETTINGS }).read, 3000, 'Settings saves the read minimum as minSsdSpeed');
  var bench = S.minimums({ name: 'Mystery 1TB', health: { busType: 'SATA' }, settings: SETTINGS });
  assert.strictEqual(bench.gen, 'sata');
  var on = S.fromListings(['Mystery 1TB PCIe Gen4 NVMe M.2 SSD, Up to 5000 MB/s read', 'Mystery 1TB Gen 4 SSD 5000/4500 MB/s', 'Mystery 1TB SSD']);
  assert.strictEqual(on.gen, 4);
  assert.strictEqual(on.read, 5000);
  var m = S.minimums({ name: 'Mystery 1TB', online: on, settings: SETTINGS });
  assert.strictEqual(m.basis, 'online');
  assert.strictEqual(m.read, Math.round(5000 * S.READ_SHARE));
});

test('a Gen 4 drive in a Gen 3 slot is held to Gen 3, with a note', function () {
  var m = S.minimums({ name: 'Samsung 990 Pro 1TB', health: { busType: 'NVMe', pcieCurrentGen: 3, pcieMaxGen: 4 }, settings: SETTINGS });
  assert.strictEqual(m.gen, 3);
  assert.ok(/slot/.test(m.note));
});

test('small drives get a gentler floor (an NV2 250 GB is rated 3,000 / 1,300)', function () {
  var m = S.minimums({ name: 'Kingston NV2 250GB', settings: SETTINGS });
  assert.ok(m.write <= 1300, 'write min ' + m.write);
});

test('the QC report holds the SSD to its own speeds', function () {
  function build(storage, read, write) {
    return { id: 't_ssd1', type: 'build', status: 'qc_testing', specs: { cpu: 'Intel Core i5-14400F', gpu: 'NVIDIA GeForce RTX 4060', storage: storage },
      buildChecks: { cpuRamSsd: true, moboCase: true, cooler: true, cables: true, posted: true },
      qcChecks: { physCabinet: true, physMobo: true, physRam: true, physScrews: true, softWindows: true, softDrivers: true, softBios: true, portUsb: true, portVideo: true, portAudio: true, portWifi: true },
      diagnostics: { cpuTempMax: 75, cpuTempAvg: 70, gpuTempMax: 70, gpuTempAvg: 65, cinebench: 17000, furmark: 9000, ssdRead: read, ssdWrite: write, ramStress: 'passed' } };
  }
  var g3 = R.verdict(build('Crucial P3 1TB', 3300, 2300), SETTINGS);
  assert.strictEqual(g3.tests.ssd.pass, true, 'a Gen 3 drive at its own speeds passes');
  assert.strictEqual(g3.tests.ssd.kind, 'NVMe PCIe 3.0');
  var g4 = R.verdict(build('Samsung 990 Pro 1TB', 3300, 2300), SETTINGS);
  assert.strictEqual(g4.tests.ssd.pass, false, 'a 990 Pro at Gen 3 speeds fails');
  assert.ok(g4.items.some(function (i) { return i.test === 'SSD speed' && /NVMe PCIe 4\.0/.test(i.found) && /rated 7,450/.test(i.found); }), 'the reason names the drive and its rating');
});

console.log((failures ? 'FAILED' : 'OK') + ' ssd-spec: ' + passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
