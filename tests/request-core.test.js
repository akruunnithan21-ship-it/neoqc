/*
  Tests for the website's "raise a ticket" form: dashboard/help/request-core.js,
  the page that loads it, and the ways in from the home page.
  Run: node tests/request-core.test.js   — exits 1 on any failure.
*/
'use strict';
var assert = require('assert'), fs = require('fs'), path = require('path');
var root = path.join(__dirname, '..');
var R = require(path.join(root, 'dashboard', 'help', 'request-core.js'));
var C = require(path.join(root, 'shared', 'service-catalog.js'));
var read = function (p) { return fs.readFileSync(path.join(root, p), 'utf8'); };
var passed = 0, failures = 0;
function test(name, fn) { try { fn(); passed++; } catch (e) { failures++; console.error('FAIL ' + name + '\n  ' + e.message); } }
function form(o) { return Object.assign({ id: 'x', kind: 'service', device: '', faults: [], text: '', photos: [], way: '', area: '', address: '', when: '', from: '', model: '', serial: null, bill: null, name: '', phone: '' }, o); }

test('every problem on the form is a fault the shop\'s app knows', function () {
  var known = JSON.stringify(C.FAULTS);
  R.DEVICES.forEach(function (d) { assert.ok(R.FAULTS[d.key].length, d.key); R.FAULTS[d.key].forEach(function (f) { assert.ok(known.indexOf('"' + f[1] + '"') !== -1, f[1]); }); });
  R.PARTS.forEach(function (p) { assert.ok(R.SYMPTOMS[p.key].length, p.key); });
});
test('phone numbers people really type', function () {
  ['9847012345', '98470 12345', '+91 98470 12345', '+91-98470-12345', '098470 12345', '919847012345', '+971 50 123 4567', '+974 3312 3456'].forEach(function (n) { assert.ok(R.phoneOk(n), n); });
  ['', '12345', '1234567890', '5847012345', '98470123456', '+65 9123 4567', '+1 202 555 0123', 'call me'].forEach(function (n) { assert.ok(!R.phoneOk(n), n); });
  assert.strictEqual(R.last4('+91 98470 12345'), '2345');
});
test('each step says what is missing, and only that', function () {
  assert.ok(/needs fixing/.test(R.check(form(), 1)[0]));
  assert.ok(/the part/.test(R.check(form({ kind: 'warranty' }), 1)[0]));
  assert.ok(/what it is doing/.test(R.check(form({ device: 'pc', text: '  ' }), 1)[0]));
  assert.strictEqual(R.check(form({ device: 'pc', text: 'It smells' }), 1), null);
  assert.ok(/your area/.test(R.check(form({ way: 'visit' }), 2)[0]));
  assert.strictEqual(R.check(form({ way: 'visit', address: 'House 4' }), 2), null);
  assert.ok(/where you bought/.test(R.check(form({ kind: 'warranty' }), 2)[0]));
  assert.ok(/your name/.test(R.check(form({ name: '123' }), 3)[0]));
  assert.strictEqual(R.check(form({ name: '\u0d2e\u0d40\u0d30', phone: '9847012345' }), 3), null);
  assert.ok(/Indian mobile/.test(R.check(form({ name: 'A', phone: '+65 9123 4567' }), 3)[0]));
  assert.ok(/reach us/.test(R.check(form({ kind: 'warranty', name: 'A', phone: '9847012345' }), 3)[0]));
});
test('a refresh or the Back button never shows a step that is not reached yet', function () {
  assert.strictEqual(R.reach(form(), 3), 1);
  assert.strictEqual(R.reach(form({ device: 'pc', faults: ['Too hot'] }), 3), 2);
  assert.strictEqual(R.reach(form({ device: 'pc', faults: ['Too hot'], way: 'shop' }), 3), 3);
  assert.strictEqual(R.reach(form({ device: 'pc', faults: ['Too hot'], way: 'shop' }), 1), 1);
});
test('"Fix it online" only when every problem allows it', function () {
  assert.strictEqual(R.canRemote(form({ device: 'pc', faults: ['Slow or hangs', 'Blue screen'] })), true);
  assert.strictEqual(R.canRemote(form({ device: 'pc', faults: ['Slow or hangs', "Won't turn on"] })), false);
  assert.strictEqual(R.canRemote(form({ device: 'monitor', faults: ['Not sure'] })), false);
  assert.strictEqual(R.canRemote(form({ kind: 'warranty', device: 'gpu', faults: ['Too hot'] })), false);
});
test('what is sent: only what belongs to that kind of request', function () {
  var p = R.payload(form({ device: 'pc', faults: ['Too hot', 'Loud fans'], way: 'shop', area: 'Left over', when: 'Saturday', from: 'elsewhere', name: ' Anil ', phone: '9847012345', photos: [{ blob: 1 }, { blob: 2 }] }));
  assert.deepStrictEqual([p.kind, p.fault_keys, p.area, p.when, p.from, p.name, p.photos], ['service', ['overheating', 'noisy_fans'], '', '', '', 'Anil', ['other', 'other']]);
  p = R.payload(form({ kind: 'warranty', device: 'gpu', faults: ['Too hot'], way: 'courier', from: 'elsewhere', model: 'Zotac', bill: { blob: 9 } }));
  assert.deepStrictEqual([p.kind, p.fault_keys, p.from, p.model, p.photos], ['warranty', [], 'elsewhere', 'Zotac', ['invoice']]);
});
test('each photo goes to the place the server named for it', function () {
  var S = form({ kind: 'warranty', serial: { blob: 'S' }, bill: { blob: 'B' } });
  assert.deepStrictEqual(R.placePhotos(S, [{ role: 'invoice', path: 'i' }, { role: 'serial_label', path: 's' }]), [{ path: 's', blob: 'S' }, { path: 'i', blob: 'B' }]);
  assert.deepStrictEqual(R.placePhotos(form({ photos: [{ blob: 1 }, { blob: 2 }] }), [{ role: 'other', path: 'a' }]), [{ path: 'a', blob: 1 }]);
  assert.deepStrictEqual(R.placePhotos(S, null), []);
});
test('errors in plain words, never code', function () {
  assert.strictEqual(R.sorry(new Error('NEO_GATE: Tell us your name.')), 'Tell us your name.');
  assert.ok(/at our end/.test(R.sorry(Object.assign(new Error('relation "x" does not exist'), { status: 500 }))));
  assert.ok(/offline/.test(R.sorry(new TypeError('Failed to fetch'), true)));
  assert.ok(/Check your internet/.test(R.sorry(new TypeError('Failed to fetch'), false)));
});
test('the page: no inline script, every file it loads exists', function () {
  var h = read('dashboard/help/index.html');
  assert.ok(!/<script(?![^>]*\bsrc=)/.test(h), 'inline script');
  assert.ok(!/ on[a-z]+="/.test(h), 'inline handler');
  (h.match(/(?:src|href)="\/[^"#]*\.[a-z0-9]+"/g) || []).forEach(function (m) { var f = m.replace(/^[a-z]+="|"$/g, ''); assert.ok(fs.existsSync(path.join(root, 'dashboard', f)), f); });
});
test('the ways in: home page, menu, footer and service cards', function () {
  var h = read('dashboard/index.html');
  assert.ok((h.match(/href="\/help\/"/g) || []).length >= 5 && (h.match(/href="\/help\/#warranty"/g) || []).length === 3 && /href="\/help\/#visit"/.test(h));
  assert.ok(!/data-wa-msg/.test(h + read('dashboard/tracker/tracker.js')));
});
test('no emojis in what customers read', function () {
  assert.ok(!/[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/u.test(['index.html', 'request.js', 'request-core.js'].map(function (f) { return read('dashboard/help/' + f); }).join('')));
});

console.log((failures ? 'FAILED ' : 'ok ') + passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
