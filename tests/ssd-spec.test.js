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

// ── 1.23.2 — 500 / 512 GB drives (tickets KGHWOJ, KWKMAN: S60 512 GB failed) ──
var GEN4 = { busType: 'NVMe', pcieCurrentGen: 4, pcieMaxGen: 4, pcieCurrentWidth: 4 };

test('an S60 512 GB is held to its own 512 GB rating, not the 1 TB floor', function () {
  var m = S.minimums({ name: 'Adata XPG Gammix S60 512GB PCIe Gen4 NVMe M.2', online: { gen: 4, read: null, write: null }, health: GEN4, settings: SETTINGS });
  assert.deepStrictEqual(m.rated, { read: 4700, write: 1700 });
  assert.strictEqual(m.write, Math.round(1700 * S.WRITE_SHARE));
  assert.ok(S.meets(7389, m.read) && S.meets(1957, m.write), 'KGHWOJ (7,389 / 1,957) passes: min ' + m.read + ' / ' + m.write);
});

test('no name: the bench size (477 GiB) makes it a 512 GB drive', function () {
  var m = S.minimums({ name: '', health: Object.assign({ sizeGB: 477 }, GEN4), settings: SETTINGS });
  assert.strictEqual(m.gen, 4);
  assert.deepStrictEqual([m.read, m.write], S.FLOOR_512[4]);
  assert.ok(S.meets(4955, m.read) && S.meets(1932, m.write), 'KWKMAN (4,955 / 1,932) passes');
  var row = S.minimums({ name: 'Mystery Gen4 NVMe', driveSizeGB: 465, health: GEN4, settings: SETTINGS });
  assert.strictEqual(row.size, '500/512 GB', 'a 500 GB drive (465 GiB) from the bench row');
  var smaller = S.minimums({ name: 'Mystery 1TB PCIe Gen4', driveSizeGB: 477, settings: SETTINGS });
  assert.strictEqual(smaller.size, '500/512 GB', 'the measured drive is smaller than the name says: its size holds');
});

test('a 512 GB drive at its maker\'s rating passes (the 1 TB rating failed it)', function () {
  [['Crucial P3 Plus 500GB', 4700, 1900], ['Crucial CT500P3PSSD8', 4700, 1900], ['Kingston KC3000 512GB', 7000, 3900],
   ['Kingston SKC3000S/512G', 7000, 3900], ['Lexar NM790 512GB', 7200, 4400]].forEach(function (c) {
    var m = S.minimums({ name: c[0], health: GEN4, settings: SETTINGS });
    assert.ok(S.meets(c[1], m.read) && S.meets(c[2], m.write), c[0] + ' at ' + c[1] + ' / ' + c[2] + ' passes: min ' + m.read + ' / ' + m.write);
  });
  var nv2 = S.minimums({ name: 'Kingston NV2 500GB', health: GEN4, settings: SETTINGS });
  assert.ok(S.meets(3400, nv2.read) && S.meets(2000, nv2.write), 'a 512 GB drive without its own rating gets the 512 GB floor: ' + nv2.read + ' / ' + nv2.write);
});

test('1 TB drives and SATA drives keep their minimums', function () {
  var s60 = S.minimums({ name: 'Adata XPG Gammix S60 1TB M.2 NVMe Gen4 Internal SSD', health: GEN4, settings: SETTINGS });
  assert.deepStrictEqual(s60.rated, { read: 5000, write: 3200 });
  assert.ok(S.meets(5321, s60.read) && S.meets(3501, s60.write), 'the shop\'s 1 TB S60 (5,321 / 3,501) passes');
  assert.ok(!S.meets(2100, s60.write), 'a 1 TB S60 writing 2,100 still fails');
  var kc = S.minimums({ name: 'Kingston KC3000 1TB', settings: SETTINGS });
  assert.strictEqual(kc.write, Math.round(6000 * S.WRITE_SHARE), 'the 1 TB rating is unchanged');
  var sata = S.minimums({ name: 'Samsung 870 EVO 500GB', settings: SETTINGS });
  assert.strictEqual(sata.write, Math.round(530 * S.WRITE_SHARE), 'a 500 GB SATA drive runs at full SATA speed: same minimum');
  var unknown = S.minimums({ name: 'Mystery 1TB PCIe Gen4', health: GEN4, settings: SETTINGS });
  assert.deepStrictEqual([unknown.read, unknown.write], S.FLOOR[4], 'a 1 TB Gen 4 drive keeps the 3,000 / 2,000 floor');
});

test('the shops\' "up to" speeds are not used for a 512 GB drive', function () {
  var m = S.minimums({ name: 'Mystery 512GB PCIe Gen4', online: { gen: 4, read: 5000, write: 4200 }, settings: SETTINGS });
  assert.strictEqual(m.basis, 'generation');
  assert.ok(m.write <= 1200, 'min write ' + m.write + ' (the listing would have made it 2,940)');
});

test('within 3% of the minimum meets it; more than 3% short does not', function () {
  assert.strictEqual(S.meets(1957, 2000), true);
  assert.strictEqual(S.meets(1930, 2000), false);
  assert.strictEqual(S.meets(null, 2000), null);
});

test('the report: a 512 GB S60 at its speeds passes, and the badge agrees', function () {

  try {
    function ticket(storage, read, write, sizeGiB) {
      return { id: 't_ssd512', type: 'build', status: 'qc_testing', specs: { cpu: 'AMD Ryzen 5 7500F', gpu: 'NVIDIA GeForce RTX 4060', storage: storage },
        buildChecks: { cpuRamSsd: true, moboCase: true, cooler: true, cables: true, posted: true },
        qcChecks: { physCabinet: true, physMobo: true, physRam: true, physScrews: true, softWindows: true, softDrivers: true, softBios: true, portUsb: true, portVideo: true, portAudio: true, portWifi: true },
        diagnostics: { cpuTempMax: 75, cpuTempAvg: 70, gpuTempMax: 70, gpuTempAvg: 65, cinebench: 13000, furmark: 9000, ssdRead: read, ssdWrite: write, ramStress: 'passed',
          ssdHealth: { model: 'XPG GAMMIX S60', sizeGB: sizeGiB, busType: 'NVMe', mediaType: 'NVMe SSD', pcieCurrentGen: 4, pcieMaxGen: 4, pcieCurrentWidth: 4, pcieMaxWidth: 4 },
          driveBenchmarks: [{ drive: 'C:', model: 'XPG GAMMIX S60', busType: 'NVMe', pcieGen: 4, pcieWidth: 4, sizeGB: sizeGiB, seqRead: read, seqWrite: write, alone: true }] } };
    }
    var a = R.verdict(ticket('Adata XPG Gammix S60 512GB PCIe Gen4 NVMe M.2', 7389, 1957, 477), SETTINGS);
    assert.strictEqual(a.tests.ssd.pass, true, 'KGHWOJ passes');
    assert.strictEqual(a.tests.ssd.grade.label, 'AT SPEC', 'the badge agrees: ' + a.tests.ssd.grade.label);
    var b = R.verdict(ticket('', 4955, 1932, 477), SETTINGS);
    assert.strictEqual(b.tests.ssd.pass, true, 'KWKMAN (no storage name) passes');
    var c = R.verdict(ticket('Adata XPG Gammix S60 1TB M.2 NVMe Gen4', 5321, 3501, 954), SETTINGS);
    assert.strictEqual(c.tests.ssd.grade.label, 'AT SPEC', 'a healthy 1 TB S60 is no longer "BELOW SPEC"');
    var d = R.verdict(ticket('Adata XPG Gammix S60 512GB', 7389, 900, 477), SETTINGS);
    assert.strictEqual(d.tests.ssd.pass, false, 'a 512 GB S60 writing 900 still fails');
    assert.strictEqual(d.items.filter(function (i) { return /^SSD speed/.test(i.test); }).length, 1, 'one line for one problem');
  } finally { }
});

console.log((failures ? 'FAILED' : 'OK') + ' ssd-spec: ' + passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
