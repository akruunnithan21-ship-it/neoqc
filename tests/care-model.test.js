/*
  Unit tests for care-model.js — the Customer desk's rules: who is on the call
  list and why, what is said to the customer, and who is whose customer.
  Run: node tests/care-model.test.js   — exits 1 on any failure.
*/
'use strict';
var assert = require('assert');
var path = require('path');
var M = require(path.join(__dirname, '..', 'shared', 'service-status.js'));
var C = require(path.join(__dirname, '..', 'shared', 'service-catalog.js'));
var Demo = require(path.join(__dirname, '..', 'shared', 'service-demo.js'));
var K = require(path.join(__dirname, '..', 'care-model.js'));

var NOW = Date.parse('2026-11-28T10:00:00Z');
var H = 3600000, D = 24 * H;
function ago(x) { return new Date(NOW - x).toISOString(); }
var pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; } catch (e) { fail++; console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}

function job(o) {
  return Object.assign({ id: 'j1', public_code: 'NT-AAAA1111', customer_name: 'Anjali M', customer_phone: '+91 98470 01002',
    service_type: 'in_store', model_version: 2, stage: 'diagnosing', stage_since: ago(5 * H), created_at: ago(30 * H),
    device_label: 'HP Pavilion 15', reported_fault: 'No display' }, o);
}
function unit(o) {
  return Object.assign({ id: 'u1', public_code: 'RM-BBBB2222', intake_id: 'i1', kind: 'gpu', brand: 'ASUS', model: 'RTX 4070',
    stage: 'received', stage_since: ago(D), created_at: ago(2 * D), return_method: 'collect', return_confirmed: false }, o);
}
var intake = { id: 'i1', source: 'walk_in', sender_kind: 'customer', sender_name: 'Anjali M', sender_phone: '919847001002', received_at: ago(2 * D) };
function buildT(o) {
  return Object.assign({ id: 't_abc123', customerName: 'Rahul P', customerPhone: '9847001099', status: 'building', createdAt: ago(4 * D),
    updatedAt: ago(H), deadline: null, technician: 'Adhil M', specs: { cpu: 'Ryzen 7', gpu: 'RTX 4070' }, diagnostics: {} }, o);
}
var nextId = 1;
function contact(o) {
  return Object.assign({ id: nextId++, kind: 'service', ref_id: 'j1', at: ago(H), channel: 'call', outcome: 'told',
    stage_key: 'diagnosing', stage_label: 'Diagnosing', by_name: 'Ancy Baby' }, o);
}
function run(o) {
  return K.build(Object.assign({ M: M, C: C, now: NOW, jobs: [], units: [], intakes: [intake], vendors: [], builds: [], contacts: [] }, o));
}
function keys(c) { return c.reasons.map(function (r) { return r.key; }); }
function one(o) { return run(o).cases[0]; }
function withContacts(base, list) { return Object.assign({ contacts: list }, base); }

// ── the call list ───────────────────────────────────────────────────────────
test('a ticket just taken in is not on the list', function () {
  var c = one({ jobs: [job({ stage: 'received', created_at: ago(2 * H), stage_since: ago(2 * H) })] });
  assert.deepStrictEqual(keys(c), []);
  assert.strictEqual(c.due, false);
});
test('never told, a day on: listed, with the reason in words', function () {
  var c = one({ jobs: [job({ stage: 'received' })] });
  assert.deepStrictEqual(keys(c), ['never']);
  assert.ok(/No update logged since it came in \(1 day\)/.test(c.reasons[0].text), c.reasons[0].text);
});
test('never told but already past the first step: listed even within a day', function () {
  assert.deepStrictEqual(keys(one({ jobs: [job({ created_at: ago(3 * H) })] })), ['never']);
});
test('told at this step an hour ago: off the list', function () {
  assert.deepStrictEqual(keys(one({ jobs: [job()], contacts: [contact()] })), []);
});
test('moved to a new step since they were told: listed, naming both steps', function () {
  var c = one({ jobs: [job({ stage: 'in_service' })], contacts: [contact()] });
  assert.deepStrictEqual(keys(c), ['moved']);
  assert.ok(c.reasons[0].text.indexOf('Diagnosing → On the bench') !== -1, c.reasons[0].text);
});
test('their own approval is not news', function () {
  var c = one({ jobs: [job({ stage: 'approved' })], contacts: [contact({ stage_key: 'quoted', stage_label: 'Quote' })] });
  assert.deepStrictEqual(keys(c), []);
});
test('silence: 2 days exactly is fine, over 2 days is listed', function () {
  assert.deepStrictEqual(keys(one({ jobs: [job()], contacts: [contact({ at: ago(2 * D) })] })), []);
  assert.deepStrictEqual(keys(one({ jobs: [job()], contacts: [contact({ at: ago(2 * D + H) })] })), ['quiet']);
});
test('an agreed later update stops the silence alarm, then becomes a follow-up', function () {
  var later = new Date(NOW + D).toISOString();
  assert.deepStrictEqual(keys(one({ jobs: [job()], contacts: [contact({ at: ago(5 * D), next_update_at: later })] })), []);
  assert.deepStrictEqual(keys(one({ jobs: [job()], contacts: [contact({ at: ago(D), next_update_at: ago(H) })] })), ['follow_up']);
});
test('a newer call clears an older promise to call back', function () {
  var c = one({ jobs: [job()], contacts: [contact({ at: ago(D), next_update_at: ago(2 * H) }), contact({ at: ago(H) })] });
  assert.deepStrictEqual(keys(c), []);
});
test('no answer is not "told", and steps back for two hours', function () {
  var base = { jobs: [job({ stage: 'ready' })] };
  var before = one(base);
  var after = one(withContacts(base, [contact({ outcome: 'no_answer', at: ago(H), stage_key: 'ready' })]));
  assert.strictEqual(before.reasons[0].key, 'ready');
  assert.strictEqual(after.reasons[0].key, 'ready');
  assert.ok(after.score < before.score);
  var later = one(withContacts(base, [contact({ outcome: 'no_answer', at: ago(3 * H), stage_key: 'ready' })]));
  assert.strictEqual(later.reasons[0].rank, 100);
});
test('ready and not told is the top of the list; once told, it waits 2 days', function () {
  var c = one({ jobs: [job({ stage: 'ready' })], contacts: [contact()] });
  assert.strictEqual(c.reasons[0].key, 'ready');
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'ready' })], contacts: [contact({ stage_key: 'ready', at: ago(D) })] })), []);
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'ready', stage_since: ago(4 * D) })], contacts: [contact({ stage_key: 'ready', at: ago(3 * D) })] })), ['ready_wait']);
});
test('a missed promise is listed until they are told about it', function () {
  var late = { jobs: [job({ promised_at: ago(D) })] };
  assert.ok(keys(one(withContacts(late, [contact({ at: ago(30 * H) })]))).indexOf('late') !== -1);
  assert.deepStrictEqual(keys(one(withContacts(late, [contact({ at: ago(H) })]))), []);
});
test('talking about the ticket does not clear the part being late', function () {
  var r = run({ jobs: [job({ stage: 'at_vendor', stage_since: ago(9 * D) })], contacts: [contact({ stage_key: 'at_vendor', at: ago(5 * H) })],
    units: [unit({ service_job_id: 'j1', holds_ticket: true, stage: 'with_vendor', submitted_at: ago(9 * D), vendor_accepted_at: ago(8 * D), expected_back_at: ago(3 * D), check_result: 'fault_confirmed', verified_at: ago(10 * D) })] });
  assert.deepStrictEqual(keys(r.cases.filter(function (x) { return x.kind === 'rma'; })[0]), ['late']);
});
// 1.18.0 took an opened WhatsApp for told, so a ready PC left the list although
// nothing may have been sent (found 30 Nov 2026).
test('WhatsApp opened is not told: every reason to call stays', function () {
  function opened(o) { return contact(Object.assign({ channel: 'whatsapp', outcome: 'opened', at: ago(H) }, o)); }
  var ready = one({ jobs: [job({ stage: 'ready' })], contacts: [opened({ stage_key: 'ready' })] });
  assert.deepStrictEqual(keys(ready), ['ready']);
  assert.strictEqual(ready.reasons[0].rank, 100);
  assert.strictEqual(ready.lastTold, null);
  assert.deepStrictEqual(keys(one({ jobs: [job()], contacts: [opened()] })), ['never']);
  assert.ok(/No update logged/.test(one({ jobs: [job()], contacts: [opened()] }).reasons[0].text));
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'in_service' })], contacts: [opened({ stage_key: 'in_service' }), contact({ at: ago(5 * H) })] })), ['moved']);
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'quoted' })], contacts: [opened({ stage_key: 'quoted' }), contact({ at: ago(5 * H) })] })), ['answer', 'moved']);
  assert.deepStrictEqual(keys(one({ jobs: [job()], contacts: [opened(), contact({ at: ago(3 * D) })] })), ['quiet']);
  assert.deepStrictEqual(keys(one({ jobs: [job({ promised_at: ago(D) })], contacts: [opened(), contact({ at: ago(30 * H) })] })), ['late']);
});
test('WhatsApp opened does not keep a promise to update them', function () {
  var c = one({ jobs: [job()], contacts: [contact({ outcome: 'opened', channel: 'whatsapp', at: ago(H) }), contact({ at: ago(D), next_update_at: ago(2 * H) })] });
  assert.deepStrictEqual(keys(c), ['follow_up']);
});
test('an unconfirmed WhatsApp is shown until it is logged as told', function () {
  var o = contact({ outcome: 'opened', channel: 'whatsapp', stage_key: 'ready', at: ago(H) });
  var c = one({ jobs: [job({ stage: 'ready' })], contacts: [o] });
  assert.strictEqual(c.openedAt, NOW - H);
  var after = one({ jobs: [job({ stage: 'ready' })], contacts: [contact({ stage_key: 'ready', at: ago(H / 2) }), o] });
  assert.strictEqual(after.openedAt, null);
  assert.deepStrictEqual(keys(after), []);
  // A no-answer call after it changes nothing; it is still unconfirmed.
  assert.strictEqual(one({ jobs: [job({ stage: 'ready' })], contacts: [contact({ outcome: 'no_answer', at: ago(H / 2) }), o] }).openedAt, NOW - H);
});
test('an unsent WhatsApp about the ticket does not cover its part', function () {
  var r = run({ jobs: [job({ stage: 'at_vendor', stage_since: ago(40 * H) })], contacts: [contact({ outcome: 'opened', channel: 'whatsapp', stage_key: 'at_vendor', at: ago(5 * H) })],
    units: [unit({ service_job_id: 'j1', holds_ticket: true, stage: 'with_vendor', submitted_at: ago(40 * H), check_result: 'fault_confirmed', verified_at: ago(50 * H) })] });
  assert.deepStrictEqual(keys(r.cases.filter(function (x) { return x.kind === 'rma'; })[0]), ['never']);
});
test('an unsent WhatsApp does not turn the ready message into a reminder', function () {
  var c = one({ jobs: [job({ stage: 'ready', ready_at: ago(D) })], contacts: [contact({ outcome: 'opened', channel: 'whatsapp', stage_key: 'ready' })] });
  assert.strictEqual(K.message(c, C, NOW), C.WA_TEMPLATES.ready(c.row));
});
test('they contacted us counts as told: the dialog asks what we told them', function () {
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'ready' })], contacts: [contact({ outcome: 'asked', stage_key: 'ready' })] })), []);
});
test('an unknown outcome from a newer server is never taken for told', function () {
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'ready' })], contacts: [contact({ outcome: 'delivered_later', stage_key: 'ready' })] })), ['ready']);
});
test('waiting for the quote answer', function () {
  var c = one({ jobs: [job({ stage: 'quoted' })], contacts: [contact()] });
  assert.strictEqual(c.reasons[0].key, 'answer');
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'quoted' })], contacts: [contact({ stage_key: 'quoted' })] })), []);
});
test('closed work is never on the list', function () {
  assert.deepStrictEqual(keys(one({ jobs: [job({ stage: 'closed', outcome: 'repaired', closed_at: ago(H) })] })), []);
});
test('no promised date is counted, and is not by itself a reason to call', function () {
  var r = run({ jobs: [job()], contacts: [contact()] });
  assert.strictEqual(r.counts.noPromise, 1);
  assert.strictEqual(r.counts.due, 0);
});

// ── builds ──────────────────────────────────────────────────────────────────
test('a build deadline is its day, kept until that day is over', function () {
  var d = new Date(one({ builds: [buildT({ deadline: new Date(2026, 10, 28, 18, 30).toISOString() })] }).promised);
  assert.strictEqual(d.getDate(), 28);
  assert.strictEqual(d.getHours(), 23);
  assert.strictEqual(one({ builds: [buildT({ deadline: '2026-11-28T12:30:00Z' })] }).late, false);   // today
  var y = one({ builds: [buildT({ deadline: '2026-11-27T12:30:00Z' })] });
  assert.strictEqual(y.late, true);
  assert.ok(/1 day late/.test(y.reasons.map(function (r) { return r.text; }).join()));
});
test('a build knows when each step was reached, and drops changes that changed nothing', function () {
  var c = one({ builds: [buildT({ diagnostics: { eventLog: [
    { timestamp: ago(30 * H), event: 'Status changed: "Awaiting Components" → "Build Commenced"', user: 'Neo Tokyo Kochi' },
    { timestamp: ago(20 * H), event: 'Deadline changed: 28/11 12:30 → 28/11 12:30 UTC', user: 'Neo Tokyo Kochi' }] } })] });
  var t = K.stepTimes(c, [], NOW);
  assert.strictEqual(t[2].at, Date.parse(ago(30 * H)));
  assert.strictEqual(t[2].by, 'Adhil M');
  assert.strictEqual(t[2].took, 30 * H);
  assert.strictEqual(K.feed(c, [], M, NOW).filter(function (x) { return /Deadline/.test(x.text); }).length, 0);
});
test('a build shows its step and its lateness', function () {
  var c = one({ builds: [buildT({ deadline: '2026-11-26T18:00:00Z' })] });
  assert.strictEqual(c.kind, 'build');
  assert.strictEqual(c.stageLabel, 'Assembly');
  assert.ok(keys(c).indexOf('late') !== -1);
  assert.strictEqual(c.say, 'Your PC is being assembled.');
});
test('a finished build is on the desk for 7 days, then leaves', function () {
  assert.strictEqual(one({ builds: [buildT({ status: 'completed', completedAt: ago(D) })] }).reasons[0].key, 'ready');
  var old = one({ builds: [buildT({ status: 'completed', completedAt: ago(20 * D) })] });
  assert.strictEqual(old.open, false);
  assert.deepStrictEqual(keys(old), []);
});
test('a finish time in the future is never shown as later than now', function () {
  var c = one({ builds: [buildT({ status: 'completed', completedAt: new Date(NOW + 2 * D).toISOString() })] });
  assert.ok(c.since <= NOW);
  assert.strictEqual(c.open, true);
});
test('the build view from build-summary.js is the one step rule', function () {
  var c = one({ builds: [buildT({ status: 'qc_testing' })], buildView: function () { return { cur: 4, labels: K.BUILD_STEPS, subs: [], now: 'x' }; } });
  assert.strictEqual(c.stageLabel, 'Stress test');
  assert.ok(/stress tested/.test(c.say));
});

test('a build handed over leaves the desk; taken back, it returns', function () {
  var done = { status: 'completed', completedAt: ago(D) };
  var c = one({ builds: [buildT(Object.assign({ handedOverAt: ago(H) }, done))] });
  assert.strictEqual(c.open, false);
  assert.deepStrictEqual(keys(c), []);
  assert.strictEqual(c.say, 'Your PC was handed over to you.');
  assert.strictEqual(one({ builds: [buildT(Object.assign({ handedOverAt: null }, done))] }).reasons[0].key, 'ready');
});
test('an answer from the workshop is news until they are told', function () {
  var q = { key: 'q:1', kind: 'service', ref_id: 'j1', question: 'Is the data safe?', answer: 'Yes, the drive was not touched.', status: 'answered', asked_at: ago(6 * H), answered_at: ago(H) };
  var before = run({ jobs: [job()], contacts: [contact({ at: ago(3 * H) })], questions: [q] }).cases[0];
  assert.strictEqual(before.reasons[0].key, 'answered');
  assert.ok(/not touched/.test(before.reasons[0].text));
  assert.strictEqual(K.bucketOf(before), 'news');
  assert.deepStrictEqual(keys(run({ jobs: [job()], contacts: [contact({ at: ago(H / 2) })], questions: [q] }).cases[0]), []);
  var open = run({ jobs: [job()], contacts: [contact()], questions: [Object.assign({}, q, { answer: null, status: 'open', answered_at: null })] }).cases[0];
  assert.strictEqual(open.asking, 1);
  assert.deepStrictEqual(keys(open), []);
  // another ticket's answer is not this one's
  assert.deepStrictEqual(keys(run({ jobs: [job()], contacts: [contact()], questions: [Object.assign({}, q, { ref_id: 'other' })] }).cases[0]), []);
});

// ── RMA ─────────────────────────────────────────────────────────────────────
test('a centre progress change counts as a new step', function () {
  var u = unit({ stage: 'with_vendor', submitted_at: ago(3 * D), vendor_accepted_at: ago(2 * D), vendor_progress: 'awaiting_stock',
    check_result: 'fault_confirmed', verified_at: ago(4 * D) });
  var a = one({ units: [u] });
  var told = contact({ kind: 'rma', ref_id: 'u1', stage_key: a.stageKey, stage_label: a.stageLabel });
  assert.deepStrictEqual(keys(one({ units: [u], contacts: [told] })), []);
  assert.deepStrictEqual(keys(one({ units: [Object.assign({}, u, { vendor_progress: 'model_change' })], contacts: [told] })), ['moved']);
});
test('RMA wording never names our distributor', function () {
  var v = { id: 7, name: 'Acro Engineering', public_name: 'Acro' };
  var c = one({ vendors: [v], units: [unit({ vendor_id: 7, stage: 'with_vendor', submitted_at: ago(D) })] });
  assert.ok(c.say.indexOf('ASUS') !== -1 && !/acro/i.test(c.say), c.say);
  assert.ok(!/acro/i.test(K.message(c, C, NOW)));
});
test('a part ready at the centre: the date is our collect-by date', function () {
  var c = one({ units: [unit({ stage: 'with_vendor', submitted_at: ago(9 * D), vendor_accepted_at: ago(8 * D), vendor_ready_at: ago(4 * D), vendor_ready_via: 'collect',
    expected_back_at: ago(2 * D), check_result: 'fault_confirmed', verified_at: ago(10 * D), handler_name: 'Anagha K C' })] });
  assert.strictEqual(c.promiseKind, 'collect');
  assert.ok(/To collect from the centre by/.test(c.reasons[0].text), c.reasons[0].text);
  assert.ok(/Ask Anagha K C when it will be collected/.test(K.whenLine(c, NOW)));
});
test('every RMA step has its date, person and time taken', function () {
  var c = one({ units: [unit({ stage: 'with_vendor', checked_at: ago(40 * H), checked_by: 'anagha.kc@neotokyo.in', verified_at: ago(30 * H), verified_by: 'Anagha K C',
    submitted_at: ago(10 * H), submitted_by: 'Anagha K C', check_result: 'fault_confirmed' })] });
  var t = K.stepTimes(c, [], NOW);
  assert.strictEqual(t[1].by, 'anagha.kc');
  assert.strictEqual(t[1].took, 10 * H);
  assert.strictEqual(t[3].took, 10 * H);      // the step it is on, so far
});
test('a call about the ticket covers the part it waits for', function () {
  var base = { jobs: [job({ stage: 'at_vendor', stage_since: ago(40 * H) })],
    units: [unit({ service_job_id: 'j1', holds_ticket: true, stage: 'with_vendor', submitted_at: ago(40 * H), check_result: 'fault_confirmed', verified_at: ago(50 * H) })] };
  function part(list) { return run(withContacts(base, list)).cases.filter(function (x) { return x.kind === 'rma'; })[0]; }
  assert.deepStrictEqual(keys(part([contact({ stage_key: 'at_vendor', at: ago(5 * H) })])), []);
  assert.deepStrictEqual(keys(part([contact({ stage_key: 'diagnosing', at: ago(45 * H) })])), ['moved']);
  assert.deepStrictEqual(keys(part([])), ['never']);
});
test('shop stock has no customer and is left out', function () {
  assert.strictEqual(run({ intakes: [{ id: 'i1', source: 'stock', sender_kind: 'shop', sender_name: 'Neo Tokyo stock' }], units: [unit()] }).cases.length, 0);
});
test('our own technician is never taken for the customer', function () {
  var r = run({ intakes: [{ id: 'i1', source: 'field', sender_kind: 'our_tech', sender_name: 'Jagath', sender_phone: '9999999999' }],
    jobs: [job()], units: [unit({ service_job_id: 'j1' })] });
  var c = r.cases.filter(function (x) { return x.kind === 'rma'; })[0];
  assert.strictEqual(c.customer, 'Anjali M');
  assert.strictEqual(c.phoneNorm, '919847001002');
});
test('a part sent in by a dealer belongs to its owner', function () {
  var c = one({ intakes: [{ id: 'i1', source: 'courier', sender_kind: 'third_party_tech', sender_name: 'Sreekumar Computers', sender_phone: '919847001020' }],
    units: [unit({ owner_name: 'Biju Antony', owner_phone: '919847001021' })] });
  assert.strictEqual(c.customer, 'Biju Antony');
  assert.strictEqual(c.via, 'Sreekumar Computers');
});

// ── customers ───────────────────────────────────────────────────────────────
test('one customer per phone number, whatever way it is typed', function () {
  var r = run({ jobs: [job()], units: [unit()], builds: [buildT({ customerPhone: '098470 01002', customerName: 'Anjali' })] });
  assert.strictEqual(r.customers.length, 1);
  assert.strictEqual(r.customers[0].cases.length, 3);
});
test('the same name without a number is never merged', function () {
  assert.strictEqual(run({ jobs: [job()], builds: [buildT({ customerName: 'Anjali M', customerPhone: '' })] }).customers.length, 2);
});
test('search: name, code, serial, and a phone typed any way', function () {
  var cs = run({ jobs: [job({ device_serial: '5CD1234XYZ' })], builds: [buildT()] }).customers;
  function find(q) { return K.filter(cs, 'due', '', q).map(function (g) { return g.name; }); }
  assert.deepStrictEqual(find('anjali'), ['Anjali M']);
  assert.deepStrictEqual(find('nt-aaaa1111'), ['Anjali M']);
  assert.deepStrictEqual(find('5cd1234'), ['Anjali M']);
  assert.deepStrictEqual(find('98470 01002'), ['Anjali M']);
  assert.deepStrictEqual(find('+91 98470 01002'), ['Anjali M']);
  assert.deepStrictEqual(find('rahul'), ['Rahul P']);
  assert.deepStrictEqual(find('nobody'), []);
});
test('the list is loudest first', function () {
  var r = run({ jobs: [job({ id: 'a', customer_phone: '9847000001', customer_name: 'Quiet' }),
                       job({ id: 'b', customer_phone: '9847000002', customer_name: 'Ready', stage: 'ready' })] });
  assert.deepStrictEqual(r.customers.map(function (g) { return g.name; }), ['Ready', 'Quiet']);
});

test('the list is worked in order: urgent, answers, news, check-ins, retries', function () {
  function b(o, list) { return K.bucketOf(one(withContacts({ jobs: [job(o)] }, list || []))); }
  assert.strictEqual(b({ stage: 'ready' }), 'first');
  assert.strictEqual(b({ stage: 'quoted' }, [contact()]), 'answer');
  assert.strictEqual(b({ stage: 'in_service' }, [contact()]), 'news');
  assert.strictEqual(b({}, [contact({ at: ago(3 * D) })]), 'checkin');
  assert.strictEqual(b({ stage: 'ready' }, [contact({ outcome: 'no_answer' })]), 'later');
  assert.strictEqual(b({}, [contact()]), '');
});
test('plain words: no jargon, no spec sheet when read aloud', function () {
  var c = one({ jobs: [job({ device_label: 'Desktop — Intel i5-12400, MSI B660', stage: 'in_service' })] });
  assert.strictEqual(K.kindWord(c), 'Repair');
  assert.strictEqual(K.shortWhat(c), 'Desktop');
  assert.strictEqual(c.say, 'Your Desktop is being repaired.');
  assert.strictEqual(K.kindWord(one({ builds: [buildT()] })), 'New PC');
  assert.strictEqual(K.kindWord(one({ units: [unit()] })), 'Warranty');
});

// ── the story ───────────────────────────────────────────────────────────────
test('feed: newest first, contacts in, the assigning noise out', function () {
  var c = one({ jobs: [job()], contacts: [contact({ at: ago(2 * H), body: 'Told them we are checking' })] });
  var f = K.feed(c, [
    { kind: 'stage', to_stage: 'received', at: ago(30 * H), actor_name: 'Vinayakan S' },
    { kind: 'offer', at: ago(29 * H) },
    { kind: 'stage', to_stage: 'diagnosing', at: ago(5 * H), actor_name: 'Adhil M' },
    { kind: 'note', at: ago(H), body: 'RAM looks bad', actor_name: 'Adhil M' }
  ], M, NOW);
  assert.deepStrictEqual(f.map(function (x) { return x.type; }), ['note', 'contact', 'step', 'step']);
  assert.strictEqual(K.sinceTold(f, c).length, 0);
});
test('step times: when each step was reached, by whom, for how long', function () {
  var c = one({ jobs: [job({ stage: 'quoted', received_at: ago(30 * H) })] });
  var t = K.stepTimes(c, [
    { to_stage: 'received', at: ago(30 * H), actor_name: 'Vinayakan S' },
    { to_stage: 'diagnosing', at: ago(20 * H), actor_name: 'Adhil M' },
    { to_stage: 'quoted', at: ago(5 * H), actor_name: 'Adhil M' }
  ], NOW);
  assert.strictEqual(t[0].by, 'Vinayakan S');
  assert.strictEqual(t[0].took, 10 * H);
  assert.strictEqual(t[1].took, 15 * H);
  assert.strictEqual(t[2].took, 5 * H);
  assert.strictEqual(t[3].at, null);
});

// ── the message ─────────────────────────────────────────────────────────────
test('a message greets by first name, says the step, and carries the code', function () {
  var m = K.message(one({ jobs: [job({ stage: 'in_service' })] }), C, NOW);
  assert.ok(/^Hi Anjali,/.test(m), m);
  assert.ok(m.indexOf('being repaired') !== -1 && m.indexOf('NT-AAAA1111') !== -1);
});
test('a missed date is never sent to the customer as a plan', function () {
  var c = one({ jobs: [job({ stage: 'in_service', promised_at: ago(D) })] });
  assert.ok(!/planned for/.test(K.message(c, C, NOW)));
  assert.ok(/missed it/.test(K.whenLine(c, NOW)));
});
test('ready uses the shop template, and a reminder the second time', function () {
  var c = one({ jobs: [job({ stage: 'ready', ready_at: ago(D) })] });
  assert.strictEqual(K.message(c, C, NOW), C.WA_TEMPLATES.ready(c.row));
  var again = one({ jobs: [job({ stage: 'ready', ready_at: ago(4 * D) })], contacts: [contact({ stage_key: 'ready', at: ago(3 * D) })] });
  assert.ok(/reminder/i.test(K.message(again, C, NOW)));
});

// ── every stage speaks ──────────────────────────────────────────────────────
test('every service and RMA stage has a sentence and a valid step', function () {
  var ONSITE = ['scheduled', 'en_route', 'on_site', 'work_done', 'revisit_needed'];
  var REMOTE = ['session_booked', 'in_session', 'resolved'];
  M.STAGE_ORDER.forEach(function (s) {
    var type = ONSITE.indexOf(s) !== -1 ? 'on_site' : REMOTE.indexOf(s) !== -1 ? 'remote' : 'in_store';
    var c = one({ jobs: [job({ stage: s, service_type: type })] });
    assert.ok(c.say && !/undefined|null/.test(c.say), s + ': ' + c.say);
    assert.ok(c.current >= 0, s + ' has no step');
  });
  M.RMA_ORDER.forEach(function (s) {
    var c = one({ units: [unit({ stage: s })] });
    assert.ok(c.say && !/undefined|null/.test(c.say), 'rma ' + s + ': ' + c.say);
  });
});
test('the whole demo shop builds, and every due case says why', function () {
  var d = Demo.build(NOW);
  var r = K.build({ M: M, C: C, now: NOW, jobs: d.jobs, items: d.items, units: d.units, intakes: d.intakes, vendors: d.vendors, builds: [], contacts: [] });
  assert.ok(r.cases.length > 20);
  r.cases.forEach(function (c) {
    assert.ok(c.customer, c.code + ' has no customer name');
    assert.strictEqual(c.due, c.reasons.length > 0);
    assert.ok(!/undefined|NaN|null/.test(JSON.stringify([c.say, c.staff, c.reasons, c.stageLabel, K.message(c, C, NOW), K.whenLine(c, NOW)])), c.code);
  });
});

console.log((fail ? 'FAILED' : 'OK') + ' care-model: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
