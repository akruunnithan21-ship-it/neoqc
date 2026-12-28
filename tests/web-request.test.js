/*
  Tickets raised on service.neotokyo.in, the staff side (web-request.js, 1.27)
  with the real message templates. A pretend page and pretend data; no
  Electron, no server. Run: node tests/web-request.test.js
*/
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const C = require(path.join(ROOT, 'shared', 'service-catalog.js'));
const S = require(path.join(ROOT, 'shared', 'service-status.js'));

let failures = 0, passed = 0, queue = Promise.resolve();
function test(name, fn) {
  queue = queue.then(fn).then(() => { passed++; console.log('ok ' + name); }, (e) => { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n  ') : e)); });
}
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
const job = (o) => Object.assign({ id: 's_1', public_code: 'NT-4K7Q2M9X', stage: 'logged', web_state: 'new', customer_name: 'Arjun Menon', customer_phone: '9847012345', device_label: 'PC', reported_fault: "Won't turn on\nSince this morning", created_at: minsAgo(2) }, o);
const part = (o) => Object.assign({ id: 'rc_1', public_code: 'RM-9C3HT6WP', stage: 'logged', web_state: 'new', intake_id: 'ri_1', kind: 'gpu', brand: null, model: 'Zotac RTX 4060', fault: 'Lines on screen', owner_name: null, owner_phone: null, created_at: minsAgo(5) }, o);

function page(o) {
  o = Object.assign({ roles: { service: 'desk', rma: 'desk' }, jobs: [], units: [], intakes: { ri_1: { sender_name: 'Fathima K', sender_phone: '9847054321' } } }, o);
  const p = { toasts: [], calls: [], wa: [], opened: [], screens: [], asked: [], timers: [], sure: true, o };
  const on = {};
  let click = null;
  const win = {
    NeoQcData: { on: (ev, fn) => { (on[ev] = on[ev] || []).push(fn); }, isLoaded: () => o.loaded !== false, isDemo: () => !!o.demo, me: () => o.me === undefined ? { id: 'me' } : o.me,
      jobs: () => o.jobs, units: () => o.units, job: (id) => o.jobs.find((x) => x.id === id), unit: (id) => o.units.find((x) => x.id === id), intake: (id) => o.intakes[id] || null,
      settleWebRequest: async (kind, id, real) => { p.calls.push([kind, id, real]); if (o.fails) throw new Error(o.fails); } },
    NeoQcModules: { roleFor: (k) => o.roles[k] || null }, NeoQcCatalog: C, NeoQcService: S,
    NeoQcUI: { errText: (e) => e.message.replace(/^NEO_\w+: /, ''), waOpen: (ph, text) => { p.wa.push([ph, text]); return !!ph; } },
    NeoTicketSummary: { openJob: (id) => p.opened.push('job ' + id), openUnit: (id) => p.opened.push('unit ' + id) },
    showToast: (m, t, ms, x) => p.toasts.push({ m, t, title: x && x.title, act: x && x.action }), showConfirm: async (m, x) => { p.asked.push([m, x]); return p.sure; }, switchScreen: (m) => p.screens.push(m)
  };
  const doc = { readyState: 'complete', addEventListener: (ev, fn) => { if (ev === 'click') click = fn; }, querySelectorAll: () => [] };
  vm.runInNewContext(read('web-request.js'), { window: win, document: doc, console, Date, setTimeout: (fn) => { p.timers.push(fn); return p.timers.length; } });
  p.W = win.NeoWebRequest;
  p.press = async (act, kind, id) => { const b = { disabled: false, getAttribute: (k) => ({ 'data-web': act, 'data-web-kind': kind, 'data-web-id': id })[k], closest: () => b }; click({ target: b }); await new Promise((r) => setImmediate(r)); };
  p.change = (ev) => { (on[ev] || []).forEach((f) => f()); const t = p.timers.splice(0); t.forEach((f) => f()); };
  return p;
}

test('only a website ticket nobody has answered or started is marked', () => {
  const { W } = page();
  assert.ok(W.isNew(job()) && W.tag(job()).includes('Website') && W.cardClass(job()) === ' is-web');
  [job({ web_state: null }), job({ web_state: undefined }), job({ web_state: 'confirmed' }), job({ stage: 'received' }), job({ web_state: 'not_real', stage: 'closed' }), null].forEach((r) => {
    assert.strictEqual(W.isNew(r), false); assert.strictEqual(W.tag(r) + W.cardClass(r) + W.strip('service', r), '');
  });
});

test('the strip: when it came, what to do, and buttons only for people who may answer', () => {
  const desk = page().W.strip('service', job());
  assert.ok(desk.includes('Raised on the website, 2 minutes ago') && desk.includes('Nobody has spoken to this customer yet'));
  assert.deepStrictEqual(desk.match(/data-web="\w+"/g), ['data-web="yes"', 'data-web="wa"', 'data-web="no"']);
  const tech = page({ roles: { service: 'tech' } }).W;
  assert.deepStrictEqual(tech.strip('service', job()).match(/data-web="\w+"/g), ['data-web="yes"', 'data-web="no"'], 'a technician is not handed the phone number');
  assert.ok(!/data-web=/.test(tech.strip('rma', part())), 'no RMA role: words only');
  assert.ok(!/<b onx/.test(page().W.strip('service', job({ id: '"><b onx=1>' }))), 'escaped');
  const ago = (m) => page().W._ago(minsAgo(m), Date.now());
  assert.deepStrictEqual([ago(0), ago(1), ago(59), ago(61), ago(150), ago(1500), ago(4000)], ['just now', '1 minute ago', '59 minutes ago', '1 hour ago', '2 hours ago', '1 day ago', '2 days ago']);
});

test('I have confirmed it: one press, and a refusal is shown in plain words', async () => {
  const p = page({ jobs: [job()] });
  await p.press('yes', 'service', 's_1');
  assert.deepStrictEqual(p.calls, [['service', 's_1', true]]); assert.strictEqual(p.asked.length, 0); assert.ok(/Confirmed/.test(p.toasts[0].m));
  const q = page({ units: [part()], fails: 'NEO_STALE: Meera already answered this request.' });
  await q.press('yes', 'rma', 'rc_1');
  assert.deepStrictEqual(q.toasts.map((t) => [t.m, t.t]), [['Meera already answered this request.', 'error']]);
});

test('Not a real request: asks first, and Keep it changes nothing', async () => {
  const p = page({ jobs: [job()] });
  p.sure = false; await p.press('no', 'service', 's_1');
  assert.deepStrictEqual(p.calls, []); assert.ok(/NT-4K7Q2M9X will be closed/.test(p.asked[0][0]) && p.asked[0][1].danger);
  p.sure = true; await p.press('no', 'service', 's_1');
  assert.deepStrictEqual(p.calls, [['service', 's_1', false]]);
});

test('WhatsApp: the right number and words for a ticket and for a claim', async () => {
  const p = page({ jobs: [job()], units: [part()] });
  await p.press('wa', 'service', 's_1'); await p.press('wa', 'rma', 'rc_1');
  assert.deepStrictEqual(p.wa.map((w) => w[0]), ['9847012345', '9847054321']);
  assert.ok(/^Hi Arjun,\nThis is Neo Tokyo/.test(p.wa[0][1]) && p.wa[0][1].includes('your request from our website for your PC') && p.wa[0][1].includes('NT-4K7Q2M9X'), p.wa[0][1]);
  assert.ok(/^Hi Fathima,/.test(p.wa[1][1]) && p.wa[1][1].includes('your warranty claim from our website for your Zotac RTX 4060 graphics card') && p.wa[1][1].includes('RM-9C3HT6WP'), p.wa[1][1]);
  p.wa.forEach((w) => { assert.ok(w[1].length < 600); assert.ok(!/!|please|[\u{1F000}-\u{1FAFF}]/iu.test(w[1])); });
  const none = page({ jobs: [job({ customer_phone: '' })] });
  await none.press('wa', 'service', 's_1'); assert.strictEqual(none.toasts[0].t, 'warning');
});

test('a new request: one notice, once, that opens the ticket', () => {
  const p = page();
  p.change('jobs'); assert.strictEqual(p.toasts.length, 0, 'nothing waiting at sign-in');
  p.o.jobs = [job()]; p.change('jobs'); p.change('jobs'); p.change('units');
  assert.strictEqual(p.toasts.length, 1);
  assert.deepStrictEqual([p.toasts[0].title, p.toasts[0].m], ['New from the website', "Arjun Menon, PC: Won't turn on"]);
  p.toasts[0].act.fn(); assert.deepStrictEqual(p.opened, ['job s_1']);
  p.o.units = [part()]; p.change('units');
  assert.strictEqual(p.toasts[1].m, 'Fathima K, Zotac RTX 4060: Lines on screen');
  p.toasts[1].act.fn(); assert.strictEqual(p.opened[1], 'unit rc_1');
});

test('a claim that lands before its sender waits for the name, but never for ever', () => {
  const p = page({ intakes: {} }); p.change('jobs');
  p.o.units = [part()]; p.change('units'); assert.strictEqual(p.toasts.length, 0);
  p.o.intakes = { ri_1: { sender_name: 'Fathima K' } }; p.change('intakes'); assert.ok(/^Fathima K,/.test(p.toasts[0].m));
  const q = page({ intakes: {} }); q.change('jobs'); q.o.units = [part()];
  for (let i = 0; i < 8; i++) q.change('units');
  assert.strictEqual(q.toasts.length, 1); assert.ok(/^A customer,/.test(q.toasts[0].m));
});

test('at sign-in the ones already waiting come as one notice; the next person is told afresh', () => {
  const p = page({ jobs: [job(), job({ id: 's_2' })], units: [part()] });
  p.change('jobs'); p.change('units');
  assert.strictEqual(p.toasts.length, 1); assert.strictEqual(p.toasts[0].title, 'Waiting from the website'); assert.ok(/^3 customers are waiting/.test(p.toasts[0].m));
  p.toasts[0].act.fn(); assert.deepStrictEqual(p.screens, ['service']);
  p.o.me = null; p.change('access'); p.o.me = { id: 'other' }; p.change('access'); assert.strictEqual(p.toasts.length, 2);
  const r = page({ units: [part(), part({ id: 'rc_2' })] }); r.change('units'); r.toasts[0].act.fn(); assert.deepStrictEqual(r.screens, ['rma']);
});

test('no notice for a technician, in practice mode, or before the tickets are loaded', () => {
  [{ roles: { service: 'tech', rma: 'tech' } }, { demo: true }, { loaded: false }, { me: null }, { roles: {} }].forEach((o) => {
    const p = page(Object.assign({ jobs: [job()], units: [part()] }, o)); p.change('jobs'); assert.strictEqual(p.toasts.length, 0, JSON.stringify(o));
  });
  const p = page({ jobs: [job()], units: [part()], roles: { rma: 'desk' } }); p.change('jobs'); assert.ok(/^Fathima/.test(p.toasts[0].m), 'only the module they have');
});

test('every screen that shows a ticket is joined up', () => {
  const idx = read('index.html');
  assert.ok(idx.includes('<script src="web-request.js"></script>') && idx.includes('href="web-request.css"'));
  assert.ok(read('service.js').includes("strip('service', job)") && read('rma.js').includes("strip('rma', u)"));
  assert.ok(read('ticket-summary.js').includes("webStrip('service', job)") && read('ticket-summary.js').includes("webStrip('rma', u)"));
  assert.ok(/rpc\('web_request_settle', \{ p_kind: rma \? 'rma' : 'service', p_id: id, p_real: real === true \}\)/.test(read('ops-data.js')));
  assert.ok(/function public\.web_request_settle\(p_kind text, p_id text, p_real boolean\)/.test(read('sql/service-v2.31.sql')));
  assert.ok(/\['website', 'Website'\]/.test(read('rma.js')));
});

queue.then(() => { console.log((failures ? 'FAILED' : 'OK') + ' web-request: ' + passed + ' passed, ' + failures + ' failed'); process.exit(failures ? 1 : 0); });
