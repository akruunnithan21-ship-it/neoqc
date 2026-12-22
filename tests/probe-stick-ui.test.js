/*
  Settings → Neo Probe (probe-stick-ui.js) with the real engine
  (probe-stick.js) behind it, joined the way preload.js and main.js join them.
  Pretend sticks and a pretend page; no Electron, no drives, no internet.
  Run: node tests/probe-stick-ui.test.js   — exits 1 on any failure.
*/
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const S = require(path.join(ROOT, 'probe-stick.js'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what) { const end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await wait(5); } throw new Error('timed out waiting for ' + what); }

let failures = 0, passed = 0, queue = Promise.resolve();
const rooms = [], timers = [];
function test(name, fn) {
  queue = queue.then(fn).then(() => { passed++; }, (e) => { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n  ') : e)); });
}

const MB = 1024 * 1024;
const PROBE = crypto.randomBytes(2 * MB + 5), SHA = crypto.createHash('sha256').update(PROBE).digest('hex');
const SRC = read('probe-stick-ui.js');

// One page with one PC behind it.
function app(opts) {
  opts = opts || {};
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-stick-ui-')); rooms.push(home);
  const a = { sticks: opts.sticks || {}, toasts: [], opened: [], calls: [], hold: null, htmls: [] };
  const plugIn = (l) => fs.mkdirSync(path.join(home, l), { recursive: true });
  Object.keys(a.sticks).forEach(plugIn);
  const on = {};
  const send = (ch, p) => (on[ch] || []).forEach((f) => f({}, p));
  const engine = S.createStick({
    cacheDir: path.join(home, 'cache'), root: (l) => path.join(home, l), letters: async () => ['C'].concat(Object.keys(a.sticks)),
    progress: (p) => send('stick:progress', p),
    psJson: async (script, o) => {
      if (script === S.RENAME) { a.sticks[o.env.NEO_STICK].label = o.env.NEO_LABEL; return { ok: true, data: { ok: true } }; }
      if (opts.scanFails) return { ok: false, error: 'timeout' };
      return { ok: true, data: { sticks: Object.keys(a.sticks).map((l) => ({ letter: l, label: a.sticks[l].label, size: 15461882265, free: 900 * MB,
        files: fs.existsSync(path.join(home, l, 'Start Neo Probe.exe')) ? { name: 'Start Neo Probe.exe', size: 9, version: '1.26.0', product: 'Neo Service' } : (a.sticks[l].files || []) })) } };
    },
    fetch: async (url) => {
      if (opts.offline) throw new Error('offline');
      if (/api\./.test(url)) return new Response(JSON.stringify({ assets: [{ name: 'Neo-Probe-1.26.0.exe', size: PROBE.length, digest: 'sha256:' + SHA, browser_download_url: 'https://github.com/akruunnithan21-ship-it/neoqc/releases/download/v1.26.0/Neo-Probe-1.26.0.exe' }] }));
      if (a.hold) await a.hold;
      return new Response(new Uint8Array(opts.badDownload ? PROBE.subarray(1) : PROBE));
    }
  });
  const handlers = { 'stick:status': (f) => engine.status(f === true), 'stick:make': (l) => engine.make(l), 'stick:cancel': () => engine.cancel() };

  // the page
  const cls = (init) => { const s = new Set(init); return { contains: (c) => s.has(c), add: (c) => s.add(c), remove: (c) => s.delete(c) }; };
  let click = null;
  const root = { _h: '', get innerHTML() { return this._h; }, set innerHTML(v) { this._h = v; a.htmls.push(v); }, contains: () => false, querySelector: () => null, querySelectorAll: () => [], scrollIntoView() {} };
  const els = { 'ps-root': root, 'settings-modal': { classList: cls([]), addEventListener: (t, f) => { click = f; } }, 'tab-updates': { classList: cls(['hidden']) } };
  const window = { showToast: (text, type, ms, o) => { const t = { text, type, o, gone: false }; a.toasts.push(t); return () => { t.gone = true; }; },
    NeoQcModules: { canOpen: (id) => (opts.may || ['bench']).includes(id) },
    openSettingsModal: () => { els['settings-modal'].classList.add('active'); els['tab-updates'].classList.add('hidden'); window.NeoProbeStick.open(); } };
  const tabBtn = { click: () => { els['tab-updates'].classList.remove('hidden'); click({ target: { closest: (q) => (/tab-updates/.test(q) ? tabBtn : null) } }); } };
  const document = { getElementById: (id) => els[id] || null, activeElement: null, querySelector: () => tabBtn };
  const require_ = () => ({ ipcRenderer: { invoke: async (ch, x) => { a.calls.push(ch); assert.ok(handlers[ch], ch); return handlers[ch](x); }, on: (ch, f) => { (on[ch] = on[ch] || []).push(f); } }, shell: { openExternal: (u) => a.opened.push(u) } });
  const every = (f, ms) => { const t = setInterval(f, ms); timers.push(t); return t; };
  new Function('window', 'document', 'require', 'setInterval', SRC)(window, document, require_, every);

  a.html = () => root.innerHTML;
  a.ui = window.NeoProbeStick; a.engine = engine; a.home = home; a.send = send; a.window = window;
  a.openSettings = () => { window.openSettingsModal(); tabBtn.click(); };
  a.close = () => { els['settings-modal'].classList.remove('active'); };
  a.press = (act, letter) => {
    const m = new RegExp('<button[^>]*data-ps="' + act + '"' + (letter ? ' data-ps-letter="' + letter + '"' : '') + '[^>]*>').exec(root.innerHTML);
    assert.ok(m, 'no button ' + act + ' ' + (letter || '') + ' in ' + root.innerHTML);
    const b = { disabled: / disabled/.test(m[0]), getAttribute: (k) => (k === 'data-ps' ? act : letter || '') };
    click({ target: { closest: (q) => (/#ps-root/.test(q) ? b : null) } });
    return b;
  };
  a.plug = (l, s) => { a.sticks[l] = s; plugIn(l); send('stick:plugged'); };
  return a;
}
const OLD = { label: 'NEO PROBE', files: [{ name: 'Neo-Probe-1.24.1.exe', size: 9, version: '1.24.1', product: 'Neo Service' }] };

test('no stick, then one is plugged in, made, and shown as ready', async () => {
  const a = app();
  a.openSettings();
  await until(() => /Plug in a USB stick/.test(a.html()), 'the empty screen');
  a.plug('E', { label: 'KINGSTON' });
  await until(() => /Make probe stick/.test(a.html()), 'the stick');
  assert.ok(/KINGSTON<small>Drive E, 14\.4 GB/.test(a.html()), a.html());
  a.press('make', 'E');
  await until(() => /Ready, with Neo Probe 1\.26\.0/.test(a.html()), 'ready');
  assert.ok(/NEO PROBE<small>/.test(a.html()), 'shown under its new name');
  assert.ok(/double-click <b>Start Neo Probe/.test(a.html()));
  const all = a.htmls.join('\n');
  for (const t of ['Getting ready', 'Downloading, ', 'Copying, ', 'Checking the copy, ', 'Cancel']) assert.ok(all.includes(t), 'never showed ' + t);
  assert.ok(fs.readFileSync(path.join(a.home, 'E', 'Start Neo Probe.exe')).equals(PROBE));
  assert.strictEqual(a.toasts.length, 0, 'no notice while Settings is open');
});

test('Cancel puts the stick back in the list, and it can be started again', async () => {
  const a = app({ sticks: { E: { label: 'KINGSTON' } } });
  let go; a.hold = new Promise((r) => { go = r; });
  a.openSettings();
  await until(() => /Make probe stick/.test(a.html()), 'the stick');
  a.press('make', 'E');
  await until(() => a.calls.includes('stick:make'), 'the start');
  a.press('cancel', 'E');
  assert.ok(/data-ps="cancel"[^>]* disabled/.test(a.html()), 'Cancel is pressed once');
  go(); a.hold = null;
  await until(() => /Stopped\. The stick is as it was\./.test(a.html()), 'stopped');
  a.press('make', 'E');
  await until(() => /Ready, with/.test(a.html()), 'ready');
});

test('a failure stays on its stick with Try again, and other sticks wait meanwhile', async () => {
  const a = app({ badDownload: true, sticks: { E: { label: 'KINGSTON' }, F: OLD } });
  a.openSettings();
  await until(() => /Has Neo Probe 1\.24\.1\. The newest is 1\.26\.0\./.test(a.html()), 'the old stick');
  a.press('make', 'E');
  assert.ok(a.press('make', 'F').disabled, 'one stick at a time');
  await until(() => /arrived damaged/.test(a.html()), 'the error');
  a.press('make', 'E');
  assert.strictEqual(a.calls.filter((c) => c === 'stick:make').length, 2);
  await until(() => /Try again/.test(a.html()), 'the second end');
});

test('an old probe stick on another screen: a notice, and Update does the rest', async () => {
  const a = app();
  a.plug('E', OLD);
  await until(() => a.toasts.length === 1, 'the notice');
  const t = a.toasts[0];
  assert.strictEqual(t.text, 'This probe stick has Neo Probe 1.24.1. The newest is 1.26.0.');
  assert.ok(/^<svg/.test(t.o.iconSvg), 'a line icon, not a symbol');
  t.o.action.fn();
  assert.ok(t.gone);
  await until(() => /Ready, with Neo Probe 1\.26\.0/.test(a.html()), 'the update');
});

test('no notice for an ordinary or current stick, without internet, or for other staff', async () => {
  for (const o of [{ s: { label: 'PHOTOS' } }, { s: { label: 'NEO PROBE', files: [{ name: 'Start Neo Probe.exe', version: '1.26.0', size: 9, product: 'Neo Service' }] } }, { s: OLD, offline: true }, { s: OLD, may: ['service', 'rma'] }]) {
    const a = app(o); a.plug('E', o.s); await wait(40);
    assert.strictEqual(a.toasts.length, 0, JSON.stringify(o));
    if (o.may) assert.deepStrictEqual(a.calls, [], 'their PC does not even look');
  }
});

test('the stick was swapped before Update was pressed: nothing is written', async () => {
  const a = app();
  a.plug('E', OLD);
  await until(() => a.toasts.length === 1, 'the notice');
  a.sticks.E = { label: 'HOLIDAY' };
  a.toasts[0].o.action.fn();
  await until(() => /HOLIDAY/.test(a.html()), 'the new list');
  await wait(20);
  assert.ok(!a.calls.includes('stick:make'));
});

test('Settings closed while it works: a notice says how it ended', async () => {
  const a = app({ sticks: { E: { label: 'KINGSTON' } } });
  a.openSettings();
  await until(() => /Make probe stick/.test(a.html()), 'the stick');
  a.press('make', 'E'); a.close();
  await until(() => a.toasts.length === 1, 'the notice');
  assert.ok(/ready, with Neo Probe 1\.26\.0/.test(a.toasts[0].text));
});

test('taking the stick out clears its row', async () => {
  const a = app({ sticks: { E: { label: 'KINGSTON' } } });
  a.openSettings();
  await until(() => /Make probe stick/.test(a.html()), 'the stick');
  a.press('make', 'E');
  await until(() => /Ready, with/.test(a.html()), 'ready');
  delete a.sticks.E; a.send('stick:plugged');
  await until(() => /Plug in a USB stick/.test(a.html()), 'the empty screen');
});

test('another stick under the same letter does not inherit "Ready" or an error', async () => {
  const a = app({ sticks: { E: { label: 'KINGSTON' } } });
  a.openSettings();
  await until(() => /Make probe stick/.test(a.html()), 'the stick');
  a.press('make', 'E');
  await until(() => /Ready, with/.test(a.html()), 'ready');
  fs.rmSync(path.join(a.home, 'E', 'Start Neo Probe.exe'));       // swapped between two looks
  a.plug('E', { label: 'SECOND' });
  await until(() => /SECOND/.test(a.html()), 'the second stick');
  assert.ok(/No Neo Probe on it yet/.test(a.html()) && !/Ready/.test(a.html()), a.html());
  const b = app({ badDownload: true, sticks: { E: { label: 'KINGSTON' } } });
  b.openSettings();
  await until(() => /Make probe stick/.test(b.html()), 'the stick');
  b.press('make', 'E');
  await until(() => /arrived damaged/.test(b.html()), 'the error');
  b.plug('E', { label: 'SECOND' });
  await until(() => /SECOND/.test(b.html()), 'the second stick');
  assert.ok(!/damaged/.test(b.html()));
});

test('offline: the sticks still show, with the reason and Check again', async () => {
  const a = app({ offline: true, sticks: { E: OLD } });
  a.openSettings();
  await until(() => /Could not check for a newer one/.test(a.html()), 'the stick');
  assert.ok(/Check the internet/.test(a.html()) && /Check again/.test(a.html()));
  const b = app({ scanFails: true });
  b.openSettings();
  await until(() => /Could not read the USB sticks/.test(b.html()), 'the failed look');
  assert.ok(!/Plug in a USB stick/.test(b.html()));
});

test('names from a stick are shown as text', () => {
  const h = app().ui.html({ job: null, results: {}, seen: {}, status: { ok: true, latest: { version: '1.26.0', size: 1 }, sticks: [{ letter: 'E', label: '<img src=x onerror=1>', size: 5e9, state: 'empty', probe: null }] } });
  assert.ok(h.includes('&lt;img') && !h.includes('<img'));
});

test('Download the file instead opens the releases page', async () => {
  const a = app(); a.openSettings();
  await until(() => /Plug in/.test(a.html()), 'the screen');
  a.press('page');
  assert.deepStrictEqual(a.opened, ['https://github.com/akruunnithan21-ship-it/neoqc/releases/latest']);
});

test('every message the screen uses is allowed by preload.js and handled by main.js', () => {
  const pre = read('preload.js'), main = read('main.js');
  const lists = (n) => pre.slice(pre.indexOf('const ' + n + ' = new Set(['), pre.indexOf(']);', pre.indexOf('const ' + n)));
  for (const ch of new Set(SRC.match(/invoke\('stick:[a-z]+'/g).map((x) => x.slice(8, -1)))) {
    assert.ok(lists('INVOKE').includes("'" + ch + "'"), ch + ' in preload');
    assert.ok(main.includes("ipcMain.handle('" + ch + "'"), ch + ' in main');
  }
  for (const ch of ['stick:progress', 'stick:plugged']) {
    assert.ok(lists('EVENTS').includes("'" + ch + "'"), ch);
    assert.ok(main.includes("send('" + ch + "'"), ch);
  }
  const html = read('index.html');
  for (const x of ['id="ps-root"', 'src="probe-stick-ui.js"', 'href="probe-stick.css"']) assert.ok(html.includes(x), x);
  assert.ok(read('settings-plus.js').includes('NeoProbeStick.open()'));
});

queue.then(() => {
  timers.forEach(clearInterval);
  for (const r of rooms) fs.rmSync(r, { recursive: true, force: true });
  console.log(passed + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
});
