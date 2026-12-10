/*
  Unit tests for reading an invoice into an RMA (shared/invoice-import.js
  readInvoiceHeader / invoiceItems / rmaKindOf, Neo Service 1.23): the
  invoice number and date, who it was billed to, whether it is our own bill,
  and every product on it with its RMA kind. Made-up invoices in the layouts
  the shop sees (our template, a plain one, a distributor's); no customer data.
  Run: node tests/invoice-rma.test.js   — exits 1 on any failure.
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

// Our own template: the values sit under a row of labels, the payments are
// printed beside them, and the name repeats for Bill To and Ship To.
var OURS = [
  'TAX INVOICE',
  'NeoTokyo',
  'ORIGINAL FOR RECIPIENT',
  'accounts@neotokyo.in',
  'Invoice No. Invoice Date Transfer 1',
  'UPI - 20,000/- 03-08-',
  '200111 04/08/2026 2026',
  'Bill To Ship To',
  'Test Person Kumar Test Person Kumar',
  '12 Example Road, Sample Nagar, Ernakulam, Kerala, 682000 12 Example Road, Sample Nagar, Ernakulam, Kerala, 682000',
  'Mobile 9876501234',
  'Place of Supply Kerala',
  'No ITEMS/SERVICES HSN/SAC WARRANTY Qty. Rate Tax Total',
  '1 AMD Ryzen 5 7600X 84733010 3yr 1 PCS 16,000.00 2,880.00 18,880',
  'TESTSERIAL0001 (18%)',
  '2 MSI B650M Gaming Plus WIFI 84733020 3yr 1 PCS 13,000.00 2,340.00 15,340',
  '3 Samsung 990 Pro 2TB NVMe M.2 SSD 85235100 5yr 1 PCS 15,000.00 2,700.00 17,700',
  '4 Seagate Barracuda 2TB 7200 RPM HDD 84717020 2yr 1 PCS 5,000.00 900.00 5,900',
  '5 LG UltraGear 27 inch 180Hz IPS Monitor 85285200 3yr 1 PCS 18,000.00 3,240.00 21,240',
  '6 Logitech G502 Hero Gaming Mouse 84716060 2yr 1 PCS 3,000.00 540.00 3,540',
  '7 Build Labour N A 1 PCS 1,000.00 180.00 1,180',
  'SUBTOTAL 70,000.00 12,600.00 82,600'
].join('\n');

// A plain bill from another shop: labels and values on one line.
var PLAIN = [
  'Sample Computers',
  'GSTIN 99XXXXX0000X1Z0',
  'Invoice No: SC/2026/0457',
  'Invoice Date: 15-Mar-2026',
  'Bill To: Another Customer',
  'Ph: +91 98470 12345',
  'Sl Description Qty Rate Amount',
  '1 ZOTAC RTX 4060 Twin Edge 8GB 1 27,500.00 27,500.00',
  'S/N: ZT1234567890',
  'Total 27,500.00'
].join('\n');

var PROFORMA = [
  'PROFORMA',
  'NeoTokyo',
  'INVOICE',
  'Proforma Invoice No. Proforma Date Transfer 1',
  '50000/- Credit Card',
  '20269999 21/11/2026 20/11/2026',
  'Bill To Ship To',
  'Some Buyer Some Buyer',
  'Mobile 9000012345',
  'No ITEMS/SERVICES HSN/SAC WARRANTY Qty. Rate Tax Total',
  '1 Corsair RM750e 750W Power Supply 85044030 10yr 1 PCS 8,000.00 1,440.00 9,440'
].join('\n');

test('our template: number and date from the row under the labels', function () {
  var h = I.readInvoiceHeader(OURS);
  assert.strictEqual(h.invoiceNo, '200111');
  assert.strictEqual(h.date, '2026-08-04');          // not the payment date beside it
});

test('our template: the repeated Bill To / Ship To name is one name, with its mobile', function () {
  var h = I.readInvoiceHeader(OURS);
  assert.strictEqual(h.customerName, 'Test Person Kumar');
  assert.strictEqual(h.customerPhone, '9876501234');
  assert.strictEqual(h.fromNeoTokyo, true);
  assert.strictEqual(h.proforma, false);
});

test('a plain bill: labels and values on one line, a month name, +91 phone', function () {
  var h = I.readInvoiceHeader(PLAIN);
  assert.strictEqual(h.invoiceNo, 'SC/2026/0457');
  assert.strictEqual(h.date, '2026-03-15');
  assert.strictEqual(h.customerName, 'Another Customer');
  assert.strictEqual(h.customerPhone, '9847012345');
  assert.strictEqual(h.fromNeoTokyo, false);
});

test('a proforma is flagged, its number and date still read', function () {
  var h = I.readInvoiceHeader(PROFORMA);
  assert.strictEqual(h.proforma, true);
  assert.strictEqual(h.invoiceNo, '20269999');
  assert.strictEqual(h.date, '2026-11-21');
  assert.strictEqual(h.customerName, 'Some Buyer');
});

test('every product is offered, each with its RMA kind; labour is not a part', function () {
  var r = I.invoiceItems(OURS, null);
  var kinds = r.items.map(function (it) { return it.kind; });
  assert.deepStrictEqual(kinds, ['cpu', 'motherboard', 'ssd', 'hdd', 'monitor', 'peripheral']);
  assert.ok(!r.items.some(function (it) { return /labour/i.test(it.name); }), 'labour listed as a part');
  assert.strictEqual(r.header.invoiceNo, '200111');
});

test('the serial printed under a line stays with that part', function () {
  var r = I.invoiceItems(OURS, null);
  var cpu = r.items.filter(function (it) { return it.kind === 'cpu'; })[0];
  assert.strictEqual(cpu.serial, 'TESTSERIAL0001');
  var gpu = I.invoiceItems(PLAIN, null).items[0];
  assert.strictEqual(gpu.kind, 'gpu');
  assert.strictEqual(gpu.serial, 'ZT1234567890');
});

test('rmaKindOf: storage splits into SSD and HDD; other products by their words', function () {
  assert.strictEqual(I.rmaKindOf('storage', 'WD Blue SN580 1TB NVMe'), 'ssd');
  assert.strictEqual(I.rmaKindOf('storage', 'Seagate Barracuda 1TB 7200 RPM'), 'hdd');
  assert.strictEqual(I.rmaKindOf('case', 'Lian Li Lancool 216'), 'other');
  assert.strictEqual(I.rmaKindOf(null, 'Samsung Odyssey G5 32 inch 165Hz'), 'monitor');
  assert.strictEqual(I.rmaKindOf(null, 'HyperX Cloud II Headset'), 'peripheral');
  assert.strictEqual(I.rmaKindOf(null, 'Lenovo LOQ Gaming Laptop'), 'laptop');
});

test('isoDateIn: day-first dates, two-digit years, impossible dates refused', function () {
  assert.strictEqual(I.isoDateIn('Date 05/01/2026'), '2026-01-05');
  assert.strictEqual(I.isoDateIn('5-1-26'), '2026-01-05');
  assert.strictEqual(I.isoDateIn('2026-12-10'), '2026-12-10');
  assert.strictEqual(I.isoDateIn('1st Sept 2026'), '2026-09-01');
  assert.strictEqual(I.isoDateIn('31/02/2026'), '');
  assert.strictEqual(I.isoDateIn('no date here'), '');
});

test('an empty or unreadable text gives an empty header, not an error', function () {
  var h = I.readInvoiceHeader('');
  assert.strictEqual(h.invoiceNo, '');
  assert.strictEqual(I.invoiceItems('nothing useful', null).items.length, 0);
});

console.log((failures ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failures + ' failed — invoice-rma');
if (failures) process.exit(1);
