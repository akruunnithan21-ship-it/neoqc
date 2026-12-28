/*
  Which database the app uses (server-address.js, and currentServer in app.js):
  the shared address file, what happens without it, and what is never accepted.
  Run: node tests/server-address.test.js   — exits 1 on any failure.
*/
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createServerAddress, readServer, ALLOWED } = require('../server-address');
const ROOT = path.join(__dirname, '..'), read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const OLD = { url: ALLOWED[0], anonKey: 'old-key-0123456789-abcdef' }, NEW = { url: ALLOWED[1], anonKey: 'new-key-0123456789-abcdef' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-server-')); let n = 0;
const answer = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 404, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const down = async () => { throw new Error('offline'); };
function make(fetch, file) { const o = { builtin: OLD, file: file === undefined ? path.join(dir, 'a' + (++n)) : file, moved: [], back: 0, fetch: (...a) => o.net(...a), onMoved: (s) => o.moved.push(s.url), onBack: () => { o.back++; } }; o.net = fetch; o.a = createServerAddress(o); return o; }
const tests = {
  'no file on the site, or no internet: the built-in address': async () => {
    for (const f of [answer('Not found', false), down, answer('<!doctype html>'), answer('')]) assert.deepStrictEqual(await make(f).a.start(), OLD);
  },
  'the file moves the app, and is remembered when the site is down': async () => {
    const o = make(answer(NEW)); assert.deepStrictEqual(await o.a.start(), NEW);
    assert.deepStrictEqual(await make(down, o.file).a.start(), NEW);
    assert.deepStrictEqual(await make(answer(OLD), o.file).a.start(), OLD);   // and back again
    assert.deepStrictEqual(await make(down, o.file).a.start(), OLD);
  },
  'any other address is refused, from the site or from the PC': async () => {
    for (const url of ['https://evil.example', 'http://db.neotokyo.in', 'https://db.neotokyo.in.evil.example', 'https://db.neotokyo.in@evil.example', 'https://db.neotokyo.in/x', 'https://x.neotokyo.in', '']) {
      const o = make(answer({ url, anonKey: NEW.anonKey })); assert.deepStrictEqual(await o.a.start(), OLD, url); assert.ok(!fs.existsSync(o.file));
      fs.writeFileSync(o.file, JSON.stringify({ url, anonKey: NEW.anonKey })); assert.deepStrictEqual(await make(down, o.file).a.start(), OLD, url);
    }
    for (const anonKey of ['', 'short', 'has space 0123456789-abc', null, 5]) assert.strictEqual(readServer(JSON.stringify({ url: NEW.url, anonKey })), null);
    assert.deepStrictEqual(readServer('\uFEFF{"url":" ' + NEW.url + '/ ","anonKey":"' + NEW.anonKey + '\\n"}'), NEW);
  },
  'a slow site does not hold the app up; the late answer is told once': async () => {
    let go; const o = make(() => new Promise((r) => { go = async () => r(await answer(NEW)()); })); const t = Date.now();
    assert.deepStrictEqual(await o.a.start(60), OLD); assert.ok(Date.now() - t < 1000); assert.strictEqual(o.a.moved(), false);
    await go(); await new Promise((r) => setTimeout(r, 20)); assert.deepStrictEqual(o.moved, [NEW.url]); assert.strictEqual(o.a.moved(), true);
    assert.deepStrictEqual(await o.a.start(), OLD);                            // this run stays where it is
    assert.deepStrictEqual(await make(down, o.file).a.start(), NEW);           // the next one follows
  },
  'a move while running: told once, and quiet again if it goes back': async () => {
    const o = make(answer(OLD)); await o.a.start(); await o.a.recheck(); assert.deepStrictEqual(o.moved, []);
    o.net = answer(NEW); await o.a.recheck(); await o.a.recheck(); assert.deepStrictEqual(o.moved, [NEW.url]);
    o.net = down; await o.a.recheck(); assert.strictEqual(o.a.moved(), true);
    assert.strictEqual(o.back, 0);
    o.net = answer(OLD); await o.a.recheck(); await o.a.recheck(); assert.strictEqual(o.a.moved(), false); assert.deepStrictEqual([o.moved.length, o.back], [1, 1]);
    o.net = answer(NEW); await o.a.recheck(); assert.deepStrictEqual([o.moved.length, o.back], [2, 1]);   // a second move is said again
  },
  'Neo Probe leaves nothing on the PC': async () => { const before = fs.readdirSync(dir).length; assert.deepStrictEqual(await make(answer(NEW), null).a.start(), NEW); assert.strictEqual(fs.readdirSync(dir).length, before); },
  'a PC with the old address saved follows; one set by hand does not': async () => {
    const app = read('app.js'), a = app.indexOf('function hasOwnServer'), code = app.slice(a, app.indexOf('// Never switched', a));
    const pick = (settings, dbServer) => new Function('appState', 'dbServer', code + 'return currentServer();')({ settings }, dbServer);
    const moved = { ...NEW, builtinUrl: OLD.url }, today = { ...OLD, builtinUrl: OLD.url }, hand = { supabaseUrl: 'https://test.example/', supabaseAnonKey: 'k' };
    for (const s of [{}, { supabaseUrl: '', supabaseAnonKey: '' }, { supabaseUrl: OLD.url, supabaseAnonKey: OLD.anonKey }, { supabaseUrl: OLD.url + '/', supabaseAnonKey: 'x' }]) { assert.deepStrictEqual(pick(s, moved), NEW); assert.deepStrictEqual(pick(s, today), OLD); }
    assert.deepStrictEqual(pick(hand, moved), { url: 'https://test.example', anonKey: 'k' });
    assert.deepStrictEqual(pick({ supabaseUrl: OLD.url, supabaseAnonKey: OLD.anonKey }, { url: '', anonKey: '', builtinUrl: '' }), OLD);
  },
  'no PC is left behind when we move, go back, and move again': async () => {
    const app = read('app.js'), a = app.indexOf('function hasOwnServer'), code = app.slice(a, app.indexOf('// Never switched', a));
    const boot = (settings, shared) => new Function('appState', 'dbServer', code + 'forgetSharedServer(); return currentServer();')({ settings }, { ...shared, builtinUrl: OLD.url });
    const kinds = {
      fresh: {}, old: { supabaseUrl: OLD.url, supabaseAnonKey: OLD.anonKey },
      rehearsal: { supabaseUrl: NEW.url, supabaseAnonKey: NEW.anonKey }                          // typed by hand before the move
    };
    for (const [k, s] of Object.entries(kinds)) {
      assert.deepStrictEqual(boot(s, OLD), k === 'rehearsal' ? NEW : OLD, k + ', before');
      for (const shared of [NEW, OLD, NEW]) assert.deepStrictEqual(boot(s, shared), shared, k);
      assert.ok(!s.supabaseUrl && !s.supabaseAnonKey, k);
    }
    const hand = { supabaseUrl: 'https://test.example', supabaseAnonKey: 'k' };
    for (const shared of [OLD, NEW]) assert.strictEqual(boot(hand, shared).url, 'https://test.example');
    const lost = { ...kinds.old, supabaseUrl: OLD.url, supabaseAnonKey: OLD.anonKey };           // main.js gave no answer: nothing is forgotten
    new Function('appState', 'dbServer', code + 'forgetSharedServer();')({ settings: lost }, { url: '', anonKey: '', builtinUrl: '' }); assert.strictEqual(lost.supabaseUrl, OLD.url);
  },
  'the message about a move goes away when we go back, and uses a line icon': async () => {
    const app = read('app.js'), a = app.indexOf('const SERVER_ICON'), code = app.slice(a, app.indexOf('function showConflictBanner', a));
    let hear; const said = [], closed = []; let own = false;
    new Function('ipcRenderer', 'showToast', 'hasOwnServer', code)({ on: (c, f) => { assert.strictEqual(c, 'server:moved'); hear = f; } }, (m, t, ms, o) => { said.push([t, ms, /^<svg/.test(o.iconSvg)]); return () => closed.push(m); }, () => own);
    hear({}, true); hear({}, true); assert.deepStrictEqual(said, [['warning', 0, true]]); hear({}, false); hear({}, false); assert.strictEqual(closed.length, 1);
    hear({}, true); assert.strictEqual(said.length, 2); hear({}, false); own = true; hear({}, true); assert.strictEqual(said.length, 2);
    assert.ok(read('main.js').includes("send('server:moved', moved)"));
  },
  'the address is written in one place, and the site file is one the app accepts': async () => {
    const id = 'ggsxkhenzdhaachubrsc'; for (const f of ['app.js', 'index.html', 'preload.js', 'probe-main.js']) assert.ok(!read(f).includes(id), f);
    assert.strictEqual(read('main.js').split(id).length - 1, 1); assert.ok(readServer(read('dashboard/server.json')));
    assert.ok(read('preload.js').includes("'server:address'") && read('preload.js').includes("'server:moved'"));
  }
};
(async () => {
  let bad = 0;
  for (const [name, f] of Object.entries(tests)) { try { await f(); console.log('ok   ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n     ' + e.message.split('\n').slice(0, 6).join('\n     ')); } }
  fs.rmSync(dir, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})();
