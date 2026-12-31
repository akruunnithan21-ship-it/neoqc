/*
  modules.js access rules, run in a small fake window (no Electron, no
  network). Covers 1.14's phone-only technicians (server v2.10): a phone-only
  technician below tier 3 opens nothing and has no home screen; the same
  roles without the flag still land on Service; a lead (tier 3+) is never
  locked out by the flag; a malformed flag never blocks anyone.

  Run: node tests/modules-access.test.js
*/
'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var SRC = fs.readFileSync(path.join(__dirname, '..', 'modules.js'), 'utf8');

function load(answer) {
  var store = {};
  var ctx = {
    console: { warn: function () {}, log: function () {}, error: function () {} },
    localStorage: {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: function (k, v) { store[k] = String(v); },
      removeItem: function (k) { delete store[k]; }
    },
    CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
    setTimeout: setTimeout, clearTimeout: clearTimeout, Promise: Promise,
    currentProfile: null,
    supabaseClient: { rpc: function (name) {
      assert.strictEqual(name, 'my_modules');
      return Promise.resolve({ data: answer, error: null });
    } }
  };
  ctx.window = ctx;
  ctx.dispatchEvent = function () {};
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'modules.js' });
  return ctx;
}

async function as(profile, answer) {
  var ctx = load(answer);
  ctx.currentProfile = profile;
  await ctx.NeoQcModules.refreshAccess();
  return ctx.NeoQcModules;
}

var HARI = { id: 'u-hari', full_name: 'Hari', tier: 2, active: true };
var TECH = { service: 'tech', rma: null, qc: null, neohr: null, tier: 2,
             build_pool: false, service_pool: true, build_level: 'junior' };
function withFlag(base, v) { var o = JSON.parse(JSON.stringify(base)); o.phone_only = v; return o; }

var tests = [];
function test(name, fn) { tests.push({ name: name, fn: fn }); }

test('no_new_builds: QC opens and the bench opens, only creating is held; a lead by tier is never held', async function () {
  var QC = { service: 'tech', rma: 'desk', qc: 'lead', neohr: null, tier: 2, build_pool: true, service_pool: true, build_level: 'senior', no_new_builds: true };
  var M = await as(HARI, QC);
  assert.strictEqual(M.canOpen('staff'), true); assert.strictEqual(M.canOpen('bench'), true); assert.strictEqual(M.canOpen('rma'), true);
  assert.strictEqual(M.hasRole('qc', 'lead'), true); assert.strictEqual(M.canNewBuild(), false);
  var free = JSON.parse(JSON.stringify(QC)); free.no_new_builds = false; assert.strictEqual((await as(HARI, free)).canNewBuild(), true);
  free.no_new_builds = 'yes'; assert.strictEqual((await as(HARI, free)).canNewBuild(), true);
  assert.strictEqual((await as({ id: 'u-lead', tier: 4, active: true }, QC)).canNewBuild(), true);
  assert.strictEqual((await as(HARI, TECH)).canNewBuild(), false);   // no QC role: nothing to create with
});

test('phone-only technician: nothing opens, no home screen', async function () {
  var M = await as(HARI, withFlag(TECH, true));
  assert.strictEqual(M.phoneOnly(), true);
  assert.strictEqual(M.firstHome(), null);
  ['overview', 'service', 'rma', 'builds', 'bench', 'settings', 'staff', 'client'].forEach(function (id) {
    assert.strictEqual(M.canOpen(id), false, id + ' should not open for a phone-only technician');
  });
  // The roles and pool are still there (the phone app and assigning use them).
  assert.strictEqual(M.roleFor('service'), 'tech');
  assert.strictEqual(M.pools().service, true);
});

test('same roles without the flag still land on Service', async function () {
  var M = await as(HARI, TECH);
  assert.strictEqual(M.phoneOnly(), false);
  assert.strictEqual(M.firstHome(), 'service');
  assert.strictEqual(M.canOpen('service'), true);
  assert.strictEqual(M.canOpen('overview'), true);
});

test('flag false behaves like no flag', async function () {
  var M = await as(HARI, withFlag(TECH, false));
  assert.strictEqual(M.phoneOnly(), false);
  assert.strictEqual(M.firstHome(), 'service');
});

test('a malformed flag never blocks anyone', async function () {
  var vals = ['true', 1, 'yes', {}, null];
  for (var i = 0; i < vals.length; i++) {
    var M = await as(HARI, withFlag(TECH, vals[i]));
    assert.strictEqual(M.phoneOnly(), false, JSON.stringify(vals[i]));
    assert.strictEqual(M.firstHome(), 'service', JSON.stringify(vals[i]));
  }
});

test('tier 3+ is never phone-only on the desktop', async function () {
  var lead = { id: 'u-lead', full_name: 'Lead', tier: 3, active: true };
  var M = await as(lead, withFlag(TECH, true));
  assert.strictEqual(M.phoneOnly(), false);
  assert.strictEqual(M.firstHome(), 'overview');
  assert.strictEqual(M.canOpen('service'), true);
});

test('the flag is remembered on this PC (cached answer)', async function () {
  var ctx = load(withFlag(TECH, true));
  ctx.currentProfile = HARI;
  await ctx.NeoQcModules.refreshAccess();
  // The server then fails: the cached answer must still say phone-only.
  ctx.supabaseClient.rpc = function () { return Promise.resolve({ data: null, error: { message: 'offline' } }); };
  await ctx.NeoQcModules.refreshAccess();
  assert.strictEqual(ctx.NeoQcModules.accessSource(), 'cache');
  assert.strictEqual(ctx.NeoQcModules.phoneOnly(), true);
  assert.strictEqual(ctx.NeoQcModules.firstHome(), null);
});

// ── 1.18: the customer success edition ──────────────────────────────────────
var APARNA = { id: 'u-aparna', full_name: 'Aparna Paul', designation: 'Customer Success Executive', tier: 2, active: true };
var DESK = { service: 'desk', rma: 'desk', qc: null, neohr: null, tier: 2, build_pool: false, service_pool: false, build_level: null };

test('customer success lands on the Customer desk, with a short rail', async function () {
  var M = await as(APARNA, DESK);
  assert.strictEqual(M.edition(), 'care');
  assert.strictEqual(M.firstHome(), 'care');
  assert.strictEqual(M.canOpen('care'), true);
  ['care', 'service', 'rma', 'settings'].forEach(function (id) { assert.strictEqual(M.onRail(id), true, id); });
  ['overview', 'bench'].forEach(function (id) { assert.strictEqual(M.onRail(id), false, id); });
});
test('the edition opens no door the roles do not: builds stay closed', async function () {
  var M = await as(APARNA, DESK);
  assert.strictEqual(M.canOpen('staff'), false);
  assert.strictEqual(M.roleFor('qc'), null);
  assert.strictEqual(M.roleFor('service'), 'desk');
});
test('customer success without a Service or RMA role does not get the desk', async function () {
  var M = await as(APARNA, { tier: 2 });
  assert.strictEqual(M.canOpen('care'), false);
  assert.notStrictEqual(M.firstHome(), 'care');
});
test('other desk staff are unchanged: no Customer desk, same home', async function () {
  var M = await as({ id: 'u-anju', designation: 'RMA Coordinator & QC Lead', tier: 2, active: true }, Object.assign({}, DESK, { qc: 'lead' }));
  assert.strictEqual(M.edition(), 'standard');
  assert.strictEqual(M.canOpen('care'), false);
  assert.strictEqual(M.firstHome(), 'service');
  assert.strictEqual(M.onRail('overview'), true);
});
test('leads can open the Customer desk, and still land on Overview', async function () {
  var M = await as({ id: 'u-lead', designation: 'Service Head', tier: 3, active: true }, { tier: 3 });
  assert.strictEqual(M.canOpen('care'), true);
  assert.strictEqual(M.firstHome(), 'overview');
  assert.strictEqual(M.onRail('bench'), true);
});
// Neo OS: owners and super admins land on the ERP, on its Home.
test('owners land on the ERP and keep the Customer desk and Bench', async function () {
  var M = await as({ id: 'u-owner', designation: 'Owner', tier: 5, active: true }, { tier: 5 });
  assert.strictEqual(M.canOpen('care'), true);
  assert.strictEqual(M.canOpen('erp'), true);
  assert.strictEqual(M.firstHome(), 'erp');
  assert.strictEqual(M.onRail('bench'), true);
});
// Neo OS: the sales side lands on the ERP; the website decides which modules they have.
test('the sales side lands on the ERP; everyone else keeps their own screen', async function () {
  var sideDesignations = ['Sales Executive', 'Pre-Sales Executive', 'Sales Head', 'Accountant', 'Marketing Head', 'Solutions Engineer', 'CEO'];
  for (var i = 0; i < sideDesignations.length; i++) {
    var M = await as({ id: 'u-s' + i, designation: sideDesignations[i], tier: 1, active: true }, { tier: 1 });
    assert.strictEqual(M.firstHome(), 'erp', sideDesignations[i]);
  }
  var T = await as(Object.assign({}, APARNA, { designation: 'Technician' }), DESK);
  assert.strictEqual(T.firstHome(), 'service');
  var C = await as(APARNA, DESK);
  assert.notStrictEqual(C.firstHome(), 'erp');
});
// 26 Dec 2026: modules follow the designation.
test('one ERP button, for everyone signed in; Sales and Modules are no longer on the rail', async function () {
  var no = ['Procurement Head', 'Service Engineer', 'Logistics Associate', 'Creative Associate — Marketing', 'Customer Success Executive', 'RMA Coordinator & QC Lead'];
  for (var i = 0; i < no.length; i++) { var M = await as({ id: 'u-n' + i, designation: no[i], tier: 2, active: true }, { tier: 2 }); assert.strictEqual(M.canOpen('erp'), true, no[i]); assert.notStrictEqual(M.firstHome(), 'erp', no[i]); assert.strictEqual(M.canOpen('sales'), false); assert.strictEqual(M.canOpen('web'), false); }
  var C = await as({ id: 'u-cto', designation: 'CTO, Founder', tier: 4, active: true }, { tier: 4 });
  assert.strictEqual(C.canOpen('erp'), true); assert.strictEqual(C.firstHome(), 'overview');
  var D = await as({ id: 'u-dev', designation: 'ERP developer', tier: 5, active: true }, { tier: 5 });
  ['overview', 'care', 'builds', 'service', 'rma', 'erp', 'bench', 'superadmin'].forEach(function (id) { assert.strictEqual(D.canOpen(id), true, id); });
});
test('a lead whose designation says customer success keeps the full app', async function () {
  var M = await as(Object.assign({}, APARNA, { tier: 3 }), DESK);
  assert.strictEqual(M.edition(), 'standard');
  assert.strictEqual(M.firstHome(), 'overview');
});
test('an inactive account gets nothing', async function () {
  var M = await as(Object.assign({}, APARNA, { active: false }), DESK);
  assert.strictEqual(M.canOpen('care'), false);
  assert.strictEqual(M.firstHome(), null);
});

(async function () {
  var failed = 0;
  for (var i = 0; i < tests.length; i++) {
    try { await tests[i].fn(); console.log('  ok   ' + tests[i].name); }
    catch (e) { failed++; console.log('  FAIL ' + tests[i].name + '\n       ' + (e && e.message)); }
  }
  console.log((tests.length - failed) + '/' + tests.length + ' passed');
  if (failed) process.exit(1);
})();
