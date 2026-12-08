/*
  Unit tests for the quantity handling in shared/invoice-import.js
  (Neo OS 1.12.5): how many of an item an invoice line sells, so RAM gets the
  right number of sticks, and names without stray quantity / HSN columns.
  Run: node tests/invoice-qty.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');
var I = require(path.join(__dirname, '..', 'shared', 'invoice-import.js'));

var failures = 0, passed = 0;
function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.message ? e.message : e)); }
}
function row(line) { return I.reconstructRows(line)[0]; }

test('"2 PCS" is the quantity, not part of the name', function () {
  var r = row('Corsair Vengeance 16GB DDR5 5600MHz 2 PCS 5,500.00 11,000.00');
  assert.strictEqual(r.text, 'Corsair Vengeance 16GB DDR5 5600MHz');
  assert.strictEqual(r.qty, 2);
});

test('a bare quantity column after the noun', function () {
  var r = row('Kingston Fury Beast 16GB DDR5 RAM 2 5,500.00 11,000.00');
  assert.strictEqual(r.text, 'Kingston Fury Beast 16GB DDR5 RAM');
  assert.strictEqual(r.qty, 2);
});

test('a leading "2 x" is the quantity', function () {
  var r = row('2 x Corsair Vengeance 16GB DDR5 5,500.00 11,000.00');
  assert.strictEqual(r.text, 'Corsair Vengeance 16GB DDR5');
  assert.strictEqual(r.qty, 2);
});

test('total ÷ rate, with or without 18% GST', function () {
  assert.strictEqual(I._extractQty('RAM', 5500, 11000), 2);
  assert.strictEqual(I._extractQty('RAM', 5500, 12980), 2, '2 × 5,500 + 18% GST');
  assert.strictEqual(I._extractQty('RAM', 12999, 15338.82), 1, 'one item with GST is not two');
  assert.strictEqual(I._extractQty('RAM', 5500, 5500), 1);
});

test('a 4-digit HSN heading and a quantity of 1 leave the cabinet name', function () {
  var r = row('Lian Li Lancool 216 Cabinet 8473 1 6,299.00 6,299.00');
  assert.strictEqual(r.text, 'Lian Li Lancool 216 Cabinet');
  assert.strictEqual(r.qty, 1);
});

test('the same RAM stick billed on two lines adds up', function () {
  var text = '1 Corsair Vengeance 16GB DDR5 5600MHz 5,500.00 5,500.00\n' +
             '2 Corsair Vengeance 16GB DDR5 5600MHz 5,500.00 5,500.00\n' +
             '3 AMD Ryzen 7 7800X3D Processor 32,000.00 32,000.00';
  var b = I.buildFromInvoice(text, null);
  assert.ok(b.results.ram, 'RAM found');
  assert.strictEqual(b.results.ram.quantity, 2);
  assert.strictEqual(b.results.cpu.quantity, 1);
});

test('a kit name keeps its own size; quantity stays 1', function () {
  var r = row('G.Skill Trident Z5 32GB (2x16GB) DDR5 RAM 12,999.00 15,338.82');
  assert.strictEqual(r.qty, 1);
  assert.ok(/32GB \(2x16GB\)/.test(r.text));
});

// ── 1.23: how many sticks, from part numbers, kit words and split lines ──
var R = require(path.join(__dirname, '..', 'shared', 'ram-spec.js'));
function sticks(name, qty) { var e = R.expected(name, qty); return (e.sticks || '?') + 'x' + (e.perStickGB || '?'); }

test('part numbers say how many sticks are in the box', function () {
  var cases = {
    'G.Skill Ripjaws S5 F5-6000J3636F16GX2-RS5K 32GB DDR5': '2x16', 'G.Skill Ripjaws S5 32GB DDR5 F5-6000J3636F32G': '1x32',
    'G.Skill Ripjaws V F4-3200C16D-32GVK': '2x16', 'Corsair Vengeance 32GB CMH32GX5M2E6000C36': '2x16', 'Corsair LPX CMK16GX4M1E3200C16': '1x16',
    'Kingston Fury Beast 32GB KF556C40BBK2-32': '2x16', 'Kingston Fury Beast KF432C16BB/16': '1x16', 'Kingston ValueRAM KVR48U40BS8K2-32': '2x16',
    'Crucial Pro CT2K16G56C46U5 32GB': '2x16', 'Crucial CT16G56C46U5': '1x16', 'XPG Lancer 32GB AX5U6000C3016G-DCLARBK': '2x16',
    'TeamGroup T-Force Delta FF3D532G6000HC38ADC01': '2x16'
  };
  Object.keys(cases).forEach(function (n) { assert.strictEqual(sticks(n, 1), cases[n], n); });
});

test('kit words: dual channel kit, quad kit', function () {
  assert.strictEqual(sticks('G.Skill Trident Z5 Neo 32GB DDR5 6000 Dual Kit', 1), '2x16');
  assert.strictEqual(sticks('XPG 32GB DDR5 Dual Channel Kit', 1), '2x16');
  assert.strictEqual(sticks('Corsair 64GB Quad Kit DDR4', 1), '4x16');
  assert.strictEqual(sticks('Kingston Fury Beast 16GB DDR5 5600', null), '?x16', 'a size alone: the count is not known');
  assert.strictEqual(sticks('Intel Core i5-14400F', 1), '?x?', 'not RAM');
});

test('the same stick on two lines, each with its own serial, is two sticks', function () {
  var b = I.buildFromInvoice('1 Kingston Fury Beast 16GB DDR5 5600 RAM S/N: KF16A0012345 5,500.00 5,500.00\n' +
    '2 Kingston Fury Beast 16GB DDR5 5600 RAM S/N: KF16A0012399 5,500.00 5,500.00\n3 AMD Ryzen 5 7600 Processor 18,000.00 18,000.00', null);
  assert.strictEqual(b.results.ram.quantity, 2);
  assert.strictEqual(b.results.ram.displayName, 'Kingston Fury Beast 16GB DDR5 5600 RAM', 'no serial in the name');
  assert.deepStrictEqual(b.results.ram.serials, ['KF16A0012345', 'KF16A0012399']);
});

test('a serial on the line under each stick', function () {
  var b = I.buildFromInvoice('1 Kingston Fury Beast 16GB DDR5 5600 RAM 5,500.00 5,500.00\nSerial: KF16A0012345\n' +
    '2 Kingston Fury Beast 16GB DDR5 5600 RAM 5,500.00 5,500.00\nSerial: KF16A0012399', null);
  assert.strictEqual(b.results.ram.quantity, 2);
  assert.deepStrictEqual(b.results.ram.serials, ['KF16A0012345', 'KF16A0012399']);
});

test('a quantity column after an HSN code leaves a clean name', function () {
  var r = row('Kingston FURY Beast DDR5 16GB 5600MHz 84733099 2 5,084.75 10,169.50');
  assert.strictEqual(r.qty, 2);
  assert.strictEqual(r.text, 'Kingston FURY Beast DDR5 16GB 5600MHz');
});

test('a number at the end of a name is not a quantity when one was sold', function () {
  var r = row('be quiet! Pure Rock 2 CPU Cooler 4,500.00 4,500.00');
  assert.strictEqual(r.qty, 1);
  assert.ok(/Pure Rock 2/.test(r.text));
});

console.log((failures ? 'FAILED' : 'OK') + ' invoice-qty: ' + passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
