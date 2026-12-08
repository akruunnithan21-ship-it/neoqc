/*
  Unit tests for how an invoice is read into the build's eight parts
  (shared/invoice-import.js, Neo Service 1.23): every word of every line,
  accessories kept out, the best fit for the whole invoice, serials glued to
  names. Made-up invoices in the layouts the shop sees; no customer data.
  Run: node tests/invoice-read.test.js   — exits 1 on any failure.
*/
'use strict';

var assert = require('assert');
var path = require('path');
var I = require(path.join(__dirname, '..', 'shared', 'invoice-import.js'));
var R = require(path.join(__dirname, '..', 'shared', 'ram-spec.js'));

var failures = 0, passed = 0;
function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.message ? e.message : e)); }
}
function read(text) { return I.buildFromInvoice(text, null); }
function name(b, c) { return b.results[c] ? b.results[c].displayName : null; }

// The owner's screenshot, 7 Dec 2026: "8 120mm Case fan 515" in the Case box,
// the SSD box empty.
var SHOP = [
  'Sl Description HSN Qty Rate Amount',
  '1 AMD Ryzen 7 7700 Processor 84733030 1 PCS 24,500.00 24,500.00',
  '2 MSI MAG B650 Tomahawk WiFi 84733020 1 PCS 18,900.00 18,900.00',
  '3 Corsair Vengeance 32GB (2x16GB) DDR5 6000MHz 84733099 1 PCS 9,800.00 9,800.00',
  '4 Zotac Gaming RTX 4070 Super Twin Edge OC 12GB 84733099 1 PCS 58,000.00 58,000.00',
  '5 Crucial P3 Plus 1TB 85235100 1 PCS 6,200.00 6,200.00',
  '6 MSI MAG A750GL PCIE5 85044030 1 PCS 8,400.00 8,400.00',
  '7 Lian Li Lancool 216 RGB Black 84733099 1 PCS 7,900.00 7,900.00',
  '8 120mm Case fan 84145990 4 PCS 515.00 2,060.00',
  '9 Deepcool AK400 Digital 84733099 1 PCS 3,200.00 3,200.00'
].join('\n');

test('the screenshot invoice: the cabinet is the Case, the SSD is found, the fans are left out', function () {
  var b = read(SHOP);
  assert.strictEqual(name(b, 'case'), 'Lian Li Lancool 216 RGB Black');
  assert.strictEqual(name(b, 'storage'), 'Crucial P3 Plus 1TB');
  assert.strictEqual(name(b, 'psu'), 'MSI MAG A750GL PCIE5');
  assert.strictEqual(name(b, 'cooler'), 'Deepcool AK400 Digital');
  assert.strictEqual(name(b, 'cpu'), 'AMD Ryzen 7 7700 Processor');
  assert.strictEqual(name(b, 'motherboard'), 'MSI MAG B650 Tomahawk WiFi');
  assert.ok(/RTX 4070 Super/.test(name(b, 'gpu')));
  assert.ok(/120mm Case fan/.test(b.unused.join(' | ')), 'the fan line is listed as not used, not thrown away');
  var e = R.expected(b.results.ram.displayName, b.results.ram.quantity);
  assert.strictEqual(e.sticks + 'x' + e.perStickGB, '2x16');
});

test('parts named only by their model, from a distributor invoice', function () {
  var b = read([
    'Item Description Qty Rate Value',
    'Intel Core i5-14400F 1 15,200.00 15,200.00',
    'Gigabyte B760M DS3H DDR4 1 10,100.00 10,100.00',
    'Kingston Fury Beast KF432C16BBK2/16 1 3,400.00 3,400.00',
    'Corsair 4000D Airflow Tempered Glass Black 1 7,600.00 7,600.00',
    'Corsair RM750e 1 8,900.00 8,900.00',
    'Arctic Liquid Freezer III 360 ARGB Black 1 9,700.00 9,700.00',
    'Kingston NV2 1TB 1 5,300.00 5,300.00',
    'Sapphire Pulse RX 7600 8GB 1 24,000.00 24,000.00'
  ].join('\n'));
  assert.strictEqual(name(b, 'case'), 'Corsair 4000D Airflow Tempered Glass Black');
  assert.strictEqual(name(b, 'psu'), 'Corsair RM750e');
  assert.strictEqual(name(b, 'cooler'), 'Arctic Liquid Freezer III 360 ARGB Black');
  assert.strictEqual(name(b, 'storage'), 'Kingston NV2 1TB');
  assert.ok(/i5-14400F/.test(name(b, 'cpu')));
  assert.ok(/B760M/.test(name(b, 'motherboard')), 'a board line that says DDR4 is still the board');
  assert.ok(/RX 7600/.test(name(b, 'gpu')));
  assert.ok(/Fury Beast/.test(name(b, 'ram')));
});

test('accessories never take one of the eight parts', function () {
  var b = read([
    '1 AMD Ryzen 5 7600 Processor 16,000.00 16,000.00',
    '2 Arctic MX-4 Thermal Paste 4g 650.00 650.00',
    '3 ARGB Fan Controller with remote 900.00 900.00',
    '4 TP-Link Archer TX20E WiFi 6 Card 3,100.00 3,100.00',
    '5 Windows 11 Pro License 1,500.00 1,500.00',
    '6 Build Labour 1,000.00 1,000.00',
    '7 Ant Esports ICE-200TG Mid Tower Cabinet with 4 ARGB fans 3,600.00 3,600.00',
    '8 Galax RTX 4060 1-Click OC Dual Fan 8GB 29,000.00 29,000.00'
  ].join('\n'));
  assert.strictEqual(name(b, 'case'), 'Ant Esports ICE-200TG Mid Tower Cabinet with 4 ARGB fans', 'a cabinet that comes with fans is still the Case');
  assert.ok(/RTX 4060/.test(name(b, 'gpu')), 'a dual-fan graphics card is still the GPU');
  ['cooler', 'storage', 'psu', 'motherboard', 'ram'].forEach(function (c) { assert.strictEqual(name(b, c), null, c + ' must stay empty'); });
});

test('two SSDs: one fills Storage, the other is listed as not used', function () {
  var b = read([
    '1 Samsung 990 EVO Plus 2TB 13,000.00 13,000.00',
    '2 WD Blue SN580 1TB 6,000.00 6,000.00'
  ].join('\n'));
  assert.ok(/990 EVO Plus 2TB|SN580/.test(name(b, 'storage')));
  assert.strictEqual(b.unused.length, 1);
});

test('serials glued to names and on their own line go to the serial list', function () {
  var b = read([
    '1 AMD Ryzen 5 7600X 84733030 1 PCS 18,000 3,240 21,240',
    '9ALM538050185 (18%)',
    '2 MSI B650M Gaming Plus WIFI 84733020 1 PCS 13,797.46 2,483.54 16,281',
    '601-7E24-020B2607001097 (18%)',
    '3 MSI MAG A650BN 3067ZP2B40CE010628000040 85044030 1 PCS 4,000 720 4,720'
  ].join('\n'));
  assert.strictEqual(name(b, 'cpu'), 'AMD Ryzen 5 7600X');
  assert.deepStrictEqual(b.results.cpu.serials, ['9ALM538050185']);
  assert.deepStrictEqual(b.results.motherboard.serials, ['601-7E24-020B2607001097']);
  assert.strictEqual(name(b, 'psu'), 'MSI MAG A650BN');
  assert.deepStrictEqual(b.results.psu.serials, ['3067ZP2B40CE010628000040']);
});

test('part numbers are never mistaken for serials', function () {
  ['CMH32GX5M2E6000C36', 'F5-6000J3636F16GX2-RS5K', 'KF556C40BBK2-32', 'SNV2S/1000G', 'WDS100T3X0E', 'CT1000P3PSSD8', 'MZ-V9E1T0BW', 'A750GL', 'B650M', '6000MHz']
    .forEach(function (t) {
      var s = I._splitTrailingSerials('Some part name ' + t);
      assert.deepStrictEqual(s.serials, [], t + ' is a part number');
    });
});

test('a cooler line that never says "cooler"', function () {
  var b = read('1 DEEPCOOL AK620 G2 DUAL TOWER 5,400.00 5,400.00\n2 Deepcool CG530 4F Mid Tower Cabinet 4,800.00 4,800.00');
  assert.strictEqual(name(b, 'cooler'), 'DEEPCOOL AK620 G2 DUAL TOWER');
  assert.strictEqual(name(b, 'case'), 'Deepcool CG530 4F Mid Tower Cabinet');
});

// The owner's screenshot, 8 Dec 2026 (the shop's own invoice layout): names run
// over two or three lines with a serial under each, then SUBTOTAL and the terms.
// The last part (the cooler) got the terms glued on; the RAM "(16x2)" without
// "GB" read as 1 × 32. Made-up parts and serials.
var SHOP_FOOTER_ITEMS = [
  'No Items HSN No. WARRANTY Qty. Rate Tax Total',
  '1 AMD Ryzen 5 9600X 84733010 3yr 1 PCS 17,000.00 3,060.00 20,060',
  '9XYZ123A45678 (18%)',
  '2 Gskill Ripjaws S5 32GB 84733030 10yr 1 PCS 30,000.00 5,400.00 35,400',
  '6000Mhz DDR5 (16x2) (18%)',
  '11223344556',
  '3 MSI RTX 5070 Ventus 2X 84733092 3 yr 1 PCS 55,000.00 9,900.00 64,900',
  'OC 12GB GDDR7 (18%)',
  '22334455667',
  '4 KIOXIA Exceria Plus 1TB 85235100 5YR 1 PCS 9,000.00 1,620.00 10,620',
  'PCIe Gen4 NVMe M.2 SSD (18%)',
  '7K9QW2ZTR4XB',
  '5 Antec C3 Argb Atx Mid Tower 84733099 2 yr 1 PCS 6,000.00 1,080.00 7,080',
  'Cabinet (Black) (18%)',
  '6 Corsair RM750E ATX 3.1 750 85049090 7 yr 1 PCS 8,000.00 1,440.00 9,440',
  'Watt Fully Modular (18%)',
  'B7QWZ1234567XY',
  '7 MSI B850M Gaming Plus 84733020 3 yr 1 PCS 14,000.00 2,520.00 16,520',
  'WIFI6E (18%)',
  '601-7E81-020B2699000123',
  '8 MSI MAG Coreliquid E360 84186920 5 yr 1 PCS 10,000 1,800 11,800',
  'ARGB 360mm CPU Liquid (18%)',
  'Cooler (Black)'
];
var SHOP_FOOTER_TERMS = [
  'Terms & Conditions Build Labour (excl 18% GST) ₹ 2,000',
  'Contract: Build begins only after 100% advance payment Taxable Amount ₹ 1,50,000.00',
  'received.',
  'Payment: 100% upfront, GST inclusive. EFT preferred; card',
  'payments attract 2.5% surcharge.',
  'Order: Confirmed orders cannot be cancelled.',
  'Quotation Validity: Valid until 1 day from DoI. Total Amount ₹ 1,75,820',
  'Warranty: As per manufacturer terms. Misuse or unauthorized',
  'modifications void warranty. Received Amount ₹ 1,75,820',
  'Liability: Neo Tokyo is not liable for delays or damages arising Balance ₹ 0',
  'from force majeure.',
  'Bank Details Current Balance ₹ 0'
];
function checkFooterInvoice(b) {
  assert.strictEqual(name(b, 'cooler'), 'MSI MAG Coreliquid E360 ARGB 360mm CPU Liquid Cooler (Black)', 'the terms stay off the last part');
  assert.strictEqual(name(b, 'cpu'), 'AMD Ryzen 5 9600X');
  assert.deepStrictEqual(b.results.cpu.serials, ['9XYZ123A45678']);
  assert.ok(/^KIOXIA Exceria Plus 1TB PCIe Gen4 NVMe M\.2 SSD$/.test(name(b, 'storage')), 'no serial on the SSD name: ' + name(b, 'storage'));
  assert.deepStrictEqual(b.results.storage.serials, ['7K9QW2ZTR4XB']);
  assert.ok(/Antec C3/.test(name(b, 'case')));
  assert.ok(/RM750E/.test(name(b, 'psu')));
  assert.ok(/B850M Gaming Plus/.test(name(b, 'motherboard')));
  assert.ok(/RTX 5070/.test(name(b, 'gpu')));
  var e = R.expected(b.results.ram.displayName, b.results.ram.quantity);
  assert.strictEqual(e.sticks + 'x' + e.perStickGB, '2x16', '"(16x2)" next to "32GB" is two 16 GB sticks');
  Object.keys(b.results).forEach(function (c) {
    assert.ok(I.looksLikeProductName(name(b, c)), c + ' is fit for the parts list: ' + name(b, c));
  });
  assert.deepStrictEqual(b.unused, [], 'nothing from the terms is offered as an unused part');
}

test('the 8 Dec invoice: SUBTOTAL then the terms, nothing glued to the cooler', function () {
  checkFooterInvoice(read(SHOP_FOOTER_ITEMS.concat(['SUBTOTAL 8 ₹ 25,000.00 ₹ 1,75,820']).concat(SHOP_FOOTER_TERMS).join('\n')));
});

test('the same invoice with no SUBTOTAL line: the footer words still stop the last part', function () {
  checkFooterInvoice(read(SHOP_FOOTER_ITEMS.concat(SHOP_FOOTER_TERMS).join('\n')));
});

test('RAM kits written without "GB" on the stick size', function () {
  [['Gskill Ripjaws S5 32GB 6000Mhz DDR5 (16x2)', '2x16'], ['Corsair Vengeance 64GB (32 x 2) DDR5', '2x32'], ['Kingston Fury 16GB 2x8 DDR4 3200', '2x8'],
   ['G-SKILL Ripjaws S5 32GB(16Gx2) DDR5 6000MT s', '2x16'], ['Crucial 32GB 2x16G DDR5', '2x16'], ['Corsair Vengeance LPX 16GB DDR4 3200', '1x16']]
    .forEach(function (p) { var e = R.expected(p[0], 1); assert.strictEqual(e.sticks + 'x' + e.perStickGB, p[1], p[0]); });
});

test('only product names join the shared parts list', function () {
  ['AMD Ryzen 7 9700X', 'Crucial P3 Plus 1TB Gen4 NVMe CT1000P3PSSD8', 'Samsung 990 Pro 2TB MZ-V9P2T0BW',
   'MSI MAG Coreliquid E360 ARGB 360mm CPU Liquid Cooler (White)', 'Gskill Ripjaws S5 32GB 6000Mhz DDR5 (16x2)', 'Corsair RM850e 850W 80+ Gold']
    .forEach(function (n) { assert.ok(I.looksLikeProductName(n), 'should be kept: ' + n); });
  ['MSI MAG Coreliquid E360 ARGB 360mm CPU Liquid Cooler (White) received. Order: Confirmed orders cannot be cancelled. Liability',
   'AMD Ryzen 7 9700X 9APW595M60144', 'KIOXIA Exceria Basic 1TB PCIe Gen4 NVMe M.2 SSD 1G5CT2SLZ2VZ',
   '13 11 2026 TRANSFER , .26 TRANSFER less 20L', 'Some Company Private Limited 6th Floor', 'Cooler 4,500.00', 'Bank Details IFSC HDFC0000000']
    .forEach(function (n) { assert.ok(!I.looksLikeProductName(n), 'should be left out: ' + n); });
});

console.log((failures ? 'FAILED' : 'OK') + ' invoice-read: ' + passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
