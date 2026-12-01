/*
  serial-model.js: which string on a label is the serial number.
  Run: node tests/serial-model.test.js
*/
'use strict';
var assert = require('assert');
var path = require('path');
var M = require(path.join(__dirname, '..', 'serial-model.js'));
var pass = 0, fail = 0;
function test(name, fn) { try { fn(); pass++; } catch (e) { fail++; console.error('FAIL ' + name + '\n  ' + (e && e.message ? e.message : e)); } }
function lines(a) { return a.map(function (t, i) { return { text: t, box: { x: 10, y: 10 + i * 40, w: 400, h: 24 } }; }); }
function bar(t, f, y) { return { text: t, format: f || 'Code128', box: { x: 10, y: y == null ? 60 : y, w: 400, h: 60 } }; }
function best(i, ctx) { var r = M.pick(i, ctx || {}); return r.best ? r.best.norm : ''; }

test('a barcode beats its own print read wrong (O for 0, 5 for S)', function () {
  var r = M.pick({ barcodes: [bar('S5ZSNJ0N392020H')], lines: lines(['Samsung', 'Model: MZ-V7S1T0', 'P/N: FGB-79358', 'Serial No. S5ZSNJON392020H']) }, {});
  assert.strictEqual(r.best.norm, 'S5ZSNJ0N392020H');
  assert.strictEqual(r.best.method, 'barcode');
  assert.ok(r.sure);
  assert.ok(!r.candidates.some(function (c) { return c.norm === 'S5ZSNJON392020H'; }), 'the wrong print is not offered');
});
test('EAN, part number and FCC barcodes are not the serial', function () {
  assert.strictEqual(best({ barcodes: [bar('0886226789012', 'EAN13', 200), bar('ABC-12345', 'Code128', 300), bar('WCC4P0YX64353', 'Code128', 60)],
    lines: [{ text: 'P/N ABC-12345', box: { x: 10, y: 370, w: 400, h: 20 } }, { text: 'S/N: WCC4P0YX64353', box: { x: 10, y: 130, w: 400, h: 20 } }] }), 'WCC4P0YX64353');
  assert.strictEqual(best({ barcodes: [bar('4719072123453', 'EAN13')], lines: [] }), '', 'only a shop barcode: nothing');
  assert.strictEqual(best({ barcodes: [], lines: lines(['FCC ID: TEH22XGMT7L', 'MAC: 1A:2C:9F:D4:60:1A', 'Date: 2025.10', 'DC 5V 2.5A', 'Made in China']) }), '');
});
test('the slash of S/N read as I, l, 1 or |; glued labels; a label on the line above', function () {
  ['S/N: 2J0420123456', 'SIN 2J0420123456', 'S|N: 2J0420123456', 'S1N 2J0420123456', 'SN•.2J0420123456', 'Serial Number: 2J0420123456', 'Serial No. 2J0420123456', 'S/N:2J0420123456', 'SER NO 2J0420123456'].forEach(function (t) {
    assert.strictEqual(best({ barcodes: [], lines: lines(['ADATA', 'PIN: ABC-12345', t]) }), '2J0420123456', t);
  });
  assert.strictEqual(best({ barcodes: [], lines: lines(['Serial No.', '2J0420123456']) }), '2J0420123456');
});
test('a slashed zero is a zero', function () {
  assert.strictEqual(best({ barcodes: [], lines: lines(['SN: F63496186Ø622ØØ']) }), 'F63496186062200');
});
test('a serial that looks like a rating is still a serial', function () {
  assert.strictEqual(best({ barcodes: [bar('2V0427454965')], lines: lines(['XPG', 'S/N 2V0427454965']) }), '2V0427454965');
  assert.ok(M.refuse('12V3A') && M.refuse('DC5V') && M.refuse('1000GB') && M.refuse('7200RPM'));
});
test('QR and Data Matrix fields, web links, GS1, MH10', function () {
  assert.strictEqual(best({ barcodes: [bar('P/N:ABC-123-XYZ;S/N:100GB2354F750528451809;DATE:202511', 'QRCode')], lines: [] }), '100GB2354F750528451809');
  assert.strictEqual(best({ barcodes: [bar('https://warranty.example.com/check?model=X1&sn=AB12CD345678', 'QRCode')], lines: [] }), 'AB12CD345678');
  assert.strictEqual(best({ barcodes: [bar('(01)08862267890123(21)AB12CD345678', 'DataMatrix')], lines: [] }), 'AB12CD345678');
  assert.strictEqual(M.splitPayload('S1AB2CD3456;1PXYZ-99999')[0].text, '1AB2CD3456');
  assert.strictEqual(best({ barcodes: [bar('https://example.com/support', 'QRCode')], lines: [] }), '');
});
test('print is never certain while it could be read two ways', function () {
  var r = M.pick({ barcodes: [], lines: lines(['Serial Number: KLOZCM15320200']) }, {});
  assert.strictEqual(r.best.norm, 'KLOZCM15320200');
  assert.strictEqual(r.sure, false);
  assert.ok(r.best.doubts.length > 0);
  assert.strictEqual(M.pick({ barcodes: [], lines: lines(['Serial Number: 1234 567890']) }, {}).sure, false);
});
test('it learns the shop’s shapes and puts look-alikes right', function () {
  var learned = M.learn([{ brand: 'ASUS', kind: 'motherboard', serial: 'KL0ZCM15320200' }, { brand: 'ASUS', kind: 'motherboard', serial: 'XT0MCM12009571' }, { brand: 'ASUS', kind: 'motherboard', serial: 'AH0GCM12429204' }, { brand: '', kind: '', serial: 'x' }]);
  assert.strictEqual(learned.n, 3);
  assert.ok(M.fit(learned, 'asus', 'motherboard', 'GG0FCM37827956') > 0.9);
  assert.ok(M.fit(learned, 'MSI', 'psu', 'GG0FCM37827956') < 0.2);
  var r = M.pick({ barcodes: [], lines: lines(['Serial Number: KPOBCM64406512']) }, { brand: 'ASUS', kind: 'motherboard', learned: learned });
  assert.strictEqual(r.best.norm, 'KP0BCM64406512');
  assert.strictEqual(r.best.repairedFrom, 'KPOBCM64406512');
  assert.strictEqual(M.repairs(learned, 'ASUS', 'motherboard', 'KP0BCM64406512').length, 0, 'nothing to repair');
});
test('the model name and brand are never the serial', function () {
  assert.strictEqual(best({ barcodes: [bar('WD10EZEX-08WN4A0')], lines: lines(['Model: WD10EZEX-08WN4A0']) }, { modelName: 'WD10EZEX-08WN4A0', brand: 'WD' }), '');
  assert.strictEqual(best({ barcodes: [], lines: lines(['Model: WDIOEZEX-08WN4AO', 'S/N: WCC6Y1234567']) }, { modelName: 'WD10EZEX-08WN4A0' }), 'WCC6Y1234567');
});
test('what is on record is confirmed', function () {
  var r = M.pick({ barcodes: [bar('ZZ11AA223344'), bar('AB12CD345678', 'Code128', 200)], lines: [] }, { known: ['ab12-cd34 5678'] });
  assert.strictEqual(r.best.norm, 'AB12CD345678');
});
test('compare and checkTyped', function () {
  assert.ok(M.compare('ab-12 c', 'AB12C').same);
  var c = M.compare('KL0ZCM1', 'KLOZCM1');
  assert.ok(!c.same && c.almost && c.diffs.length === 1 && c.diffs[0] === 2);
  assert.ok(!M.compare('AAAA1', 'BBBB1').almost);
  var read = { candidates: [{ norm: 'KLOZCM15320200' }], lines: [{ text: 'S/N KLOZCM15320200' }] };
  assert.strictEqual(M.checkTyped('KL0ZCM15320200', read).state, 'almost');
  assert.strictEqual(M.checkTyped('klozcm-15320200', read).state, 'match');
  assert.strictEqual(M.checkTyped('KLOZCM1532020', read).state, 'near');
  assert.strictEqual(M.checkTyped('QQQQ9999', read).state, 'none');
  assert.strictEqual(M.checkTyped('', read).state, 'none');
});
test('nothing seen, nothing offered; hostile and odd input is harmless', function () {
  assert.deepStrictEqual(M.pick({}, {}).candidates, []);
  assert.strictEqual(M.pick({ barcodes: [], lines: [{ text: '' }, { text: null }] }, null).best, null);
  assert.doesNotThrow(function () { M.pick({ barcodes: [{ text: null, format: null }, { text: 'x'.repeat(5000), format: 'QRCode' }], lines: [{ text: '<img src=x onerror=1> S/N' }] }, { learned: M.learn(null) }); });
  assert.doesNotThrow(function () { M.learn([null, {}, { serial: 5 }]); });
});

if (fail) { console.error('FAILED serial-model: ' + pass + ' passed, ' + fail + ' failed'); process.exit(1); }
console.log('OK serial-model: ' + pass + ' passed');
