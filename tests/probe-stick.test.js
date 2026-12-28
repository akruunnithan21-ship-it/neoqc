/*
  Unit tests for probe-stick.js: making a Neo Probe USB stick. The sticks are
  temporary folders, the download is made up, and PowerShell is replaced, so
  no real drive or internet is touched.
  Run: node tests/probe-stick.test.js   — exits 1 on any failure.
*/
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require(path.join(__dirname, '..', 'probe-stick.js'));

let failures = 0, passed = 0, queue = Promise.resolve();
const rooms = [];
function test(name, fn) {
  queue = queue.then(fn).then(() => { passed++; }, (e) => { failures++; console.error('FAIL ' + name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n  ') : e)); });
}

const MB = 1024 * 1024;
const PROBE = crypto.randomBytes(3 * MB + 17);          // a pretend Neo-Probe exe
const SHA = crypto.createHash('sha256').update(PROBE).digest('hex');
const BASE = 'https://github.com/akruunnithan21-ship-it/neoqc/releases/download/';

// A pretend PC. sticks: { E: { label, free, files: { name: { version, product, size } } } }
function pc(opts) {
  opts = opts || {};
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-stick-test-'));
  rooms.push(home);
  const p = { steps: [], scans: 0, renames: [], fetched: [], letters: ['C'], home, t: 1000 };
  p.sticks = opts.sticks || { E: { label: 'KINGSTON', free: 900 * MB, files: {} } };
  for (const l of Object.keys(p.sticks)) {
    fs.mkdirSync(path.join(home, l));
    p.letters.push(l);
    for (const n of Object.keys(p.sticks[l].files || {})) fs.writeFileSync(path.join(home, l, n), 'old ' + n);
    for (const n of p.sticks[l].other || []) fs.writeFileSync(path.join(home, l, n), 'mine');
  }
  p.release = Object.assign({ version: '1.26.0', digest: 'sha256:' + SHA, size: PROBE.length }, opts.release);
  p.body = opts.body || PROBE;
  p.ls = (l) => fs.readdirSync(path.join(home, l)).sort();
  p.cache = () => { try { return fs.readdirSync(path.join(home, 'cache')).sort(); } catch (e) { return []; } };
  p.api = S.createStick({
    cacheDir: path.join(home, 'cache'),
    root: (l) => path.join(home, l),
    now: () => p.t,
    letters: async () => p.letters.slice(),
    progress: (x) => { p.steps.push(x); if (opts.onStep) opts.onStep(x, p); },
    psJson: async (script, o) => {
      if (script === S.RENAME) { p.renames.push(o.env); return opts.noRename ? { ok: true, data: null, stderr: 'Access denied' } : { ok: true, data: { ok: true } }; }
      assert.strictEqual(script, S.SCAN);
      p.scans++;
      if (opts.scanFails) return { ok: false, error: 'timeout' };
      const rows = Object.keys(p.sticks).filter((l) => p.letters.includes(l)).map((l) => {
        const s = p.sticks[l];
        return { letter: l, label: s.label, fs: 'FAT32', size: 16000 * MB, free: s.free,
          files: Object.keys(s.files || {}).map((n) => Object.assign({ name: n, size: 1000, product: 'Neo OS' }, s.files[n])) };
      });
      // PowerShell hands back a bare object where a list has one item.
      return { ok: true, data: { sticks: rows.length === 1 ? rows[0] : rows } };
    },
    fetch: async (url, o) => {
      p.fetched.push(url);
      if (opts.offline) throw new Error('net::ERR_INTERNET_DISCONNECTED');
      if (/api\.github\.com/.test(url)) {
        const r = p.release, name = 'Neo-Probe-' + r.version + '.exe';
        const assets = [{ name: 'Neo-Service-Setup-' + r.version + '.exe', size: 5, digest: 'sha256:' + '0'.repeat(64), browser_download_url: BASE + 'x' }];
        if (!r.missing) assets.push({ name, size: r.size, digest: r.digest, browser_download_url: r.url || BASE + 'v' + r.version + '/' + name });
        return new Response(JSON.stringify({ tag_name: 'v' + r.version, assets }));
      }
      if (opts.cutOff) {
        let sent = false;
        return new Response(new ReadableStream({ pull(c) { if (!sent) { sent = true; c.enqueue(new Uint8Array(p.body.subarray(0, MB))); } else c.error(new Error('net::ERR_CONNECTION_RESET')); } }));
      }
      return new Response(new Uint8Array(p.body), { status: opts.status || 200 });
    }
  });
  return p;
}
const downloads = (p) => p.fetched.filter((u) => /releases\/download/.test(u)).length;

test('an empty stick gets one file, checked, and the stick is named', async () => {
  const p = pc({ sticks: { E: { label: 'KINGSTON', free: 900 * MB, other: ['photos.zip'] } } });
  const r = await p.api.make('e');
  assert.deepStrictEqual(r, { ok: true, letter: 'E', version: '1.26.0', file: 'Start Neo Probe.exe', named: true });
  assert.deepStrictEqual(p.ls('E'), ['Start Neo Probe.exe', 'photos.zip']);
  assert.ok(fs.readFileSync(path.join(p.home, 'E', 'Start Neo Probe.exe')).equals(PROBE));
  assert.deepStrictEqual(p.renames, [{ NEO_STICK: 'E', NEO_LABEL: 'NEO PROBE' }]);
  const order = p.steps.map((s) => s.step).filter((s, i, a) => s !== a[i - 1]);
  assert.deepStrictEqual(order, ['start', 'download', 'copy', 'check', 'finish']);
  const lastCopy = p.steps.filter((s) => s.step === 'copy').pop();
  assert.strictEqual(lastCopy.done, lastCopy.total);
});

test('the file name on the stick starts probe mode, and the label fits FAT32', () => {
  assert.ok(/probe/i.test(S.STICK_FILE));
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(main.includes('/probe/i.test(outer)'), 'main.js still decides probe mode by the file name');
  assert.ok(S.LABEL.length <= 11);
});

test('a second stick uses the same download', async () => {
  const p = pc({ sticks: { E: { label: '', free: 900 * MB }, F: { label: 'NEO PROBE', free: 900 * MB } } });
  assert.ok((await p.api.make('E')).ok);
  assert.ok((await p.api.make('F')).ok);
  assert.strictEqual(downloads(p), 1);
  assert.strictEqual(p.renames.length, 1, 'a stick already called NEO PROBE is not renamed');
});

test('a stored download that was changed on disk is thrown away and fetched again', async () => {
  const p = pc();
  await p.api.make('E');
  const f = path.join(p.home, 'cache', 'Neo-Probe-1.26.0.exe');
  const b = fs.readFileSync(f); b[5] ^= 255; fs.writeFileSync(f, b);
  assert.ok((await p.api.make('E')).ok);
  assert.strictEqual(downloads(p), 2);
  assert.ok(fs.readFileSync(path.join(p.home, 'E', 'Start Neo Probe.exe')).equals(PROBE));
});

test('an old probe is replaced; other files, and other programs named probe, stay', async () => {
  const p = pc({ sticks: { E: { label: 'NEO PROBE', free: 900 * MB, other: ['notes.txt'], files: {
    'Neo-Probe-1.24.1.exe': { version: '1.24.1.0' }, 'Neo-Probe-1.24.0 (1).exe': { version: '1.24.0' },
    'Neo-Probe-9.9.9.exe': { version: '9.9.9', product: 'Something else' }, 'Voltage probe.exe': { version: '2.0.0' } } } } });
  assert.ok((await p.api.make('E')).ok);
  assert.deepStrictEqual(p.ls('E'), ['Neo-Probe-9.9.9.exe', 'Start Neo Probe.exe', 'Voltage probe.exe', 'notes.txt']);
});

test('a stick made by Neo Service is older than any Neo OS, whatever its number', async () => {
  const url = BASE + 'neo-os-1.1.2/Neo-Probe-1.1.2.exe';
  const p = pc({ release: { version: '1.1.2', url }, sticks: { E: { label: 'NEO PROBE', free: 900 * MB, files: { 'Start Neo Probe.exe': { version: '1.27.1', product: 'Neo Service' } } },
    F: { label: 'NEO PROBE', free: 900 * MB, files: { 'Start Neo Probe.exe': { version: '1.1.2' } } } } });
  const st = (await p.api.status(true)).sticks;
  assert.deepStrictEqual(st.map((s) => [s.state, s.probe.version]), [['old', '1.27.1'], ['current', '1.1.2']]);
  assert.ok((await p.api.make('E')).ok);
});

test('the older download is removed from this PC when a newer probe comes out', async () => {
  const p = pc();
  await p.api.make('E');
  p.release.version = '1.27.0'; p.t += 11 * 60 * 1000;
  assert.strictEqual((await p.api.make('E')).version, '1.27.0');
  assert.deepStrictEqual(p.cache(), ['Neo-Probe-1.27.0.exe']);
});

test('what the screen shows: empty, old, current, and a name worth tidying', async () => {
  const p = pc({ sticks: {
    E: { label: 'A', free: 1 }, F: { label: 'B', free: 1, files: { 'Neo-Probe-1.24.1.exe': { version: '1.24.1' } } },
    G: { label: 'NEO PROBE', free: 1, files: { 'Start Neo Probe.exe': { version: '1.26.0.0' } } },
    H: { label: 'D', free: 1, files: { 'Neo-Probe-1.26.0.exe': { version: '1.26.0' } } } } });
  const s = await p.api.status();
  assert.deepStrictEqual(s.sticks.map((x) => [x.letter, x.state, x.tidy]), [['E', 'empty', false], ['F', 'old', true], ['G', 'current', false], ['H', 'current', true]]);
  assert.strictEqual(s.latest.version, '1.26.0');
  assert.strictEqual(s.sticks[1].probe.version, '1.24.1');
});

test('without internet the sticks still show, and nothing is called old', async () => {
  const p = pc({ offline: true, sticks: { E: { label: '', free: 1, files: { 'Neo-Probe.exe': { version: '1.24.0' } } } } });
  const s = await p.api.status();
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.sticks[0].state, 'unknown');
  assert.ok(/internet/.test(s.error));
  const r = await p.api.make('E');
  assert.strictEqual(r.code, 'offline');
  assert.deepStrictEqual(p.ls('E'), ['Neo-Probe.exe']);
});

test('PowerShell runs only when the drive letters change', async () => {
  const p = pc();
  await p.api.status(); await p.api.status(); await p.api.status();
  assert.strictEqual(p.scans, 1);
  p.letters = ['C'];
  assert.deepStrictEqual((await p.api.status()).sticks, []);
  assert.strictEqual(p.scans, 2);
  await p.api.status(true);
  assert.strictEqual(p.scans, 3);
});

test('a failed look says so instead of "no sticks"', async () => {
  const s = await pc({ scanFails: true }).api.status();
  assert.strictEqual(s.ok, false);
  assert.ok(s.error);
});

test('only a stick from a fresh look is written to', async () => {
  const p = pc();
  await p.api.status();
  p.letters = ['C'];                                  // pulled out after the list was drawn
  assert.strictEqual((await p.api.make('E')).code, 'gone');
  for (const bad of ['C', '', null, 'EE', '..', 'C:\\Windows']) assert.strictEqual((await p.api.make(bad)).code, 'gone', String(bad));
  assert.strictEqual(downloads(p), 0);
});

test('a download that does not match its fingerprint is never used', async () => {
  const bad = Buffer.from(PROBE); bad[100] ^= 1;
  const p = pc({ body: bad });
  const r = await p.api.make('E');
  assert.strictEqual(r.code, 'damaged');
  assert.deepStrictEqual(p.ls('E'), []);
  assert.deepStrictEqual(p.cache(), []);
});

test('a release without a fingerprint, or with another address, is refused', async () => {
  for (const release of [{ digest: null }, { digest: 'md5:abc' }, { size: 0 }, { url: 'https://example.com/Neo-Probe-1.26.0.exe' }, { url: BASE + 'v1.0.0/Neo-Probe-1.26.0.exe' }]) {
    const p = pc({ release });
    assert.strictEqual((await p.api.make('E')).code, 'unsafe', JSON.stringify(release));
    assert.strictEqual(downloads(p), 0);
  }
  assert.strictEqual((await pc({ release: { missing: true } }).api.make('E')).code, 'none');
});

test('a cut-off, refused or endless download leaves nothing behind', async () => {
  for (const o of [{ cutOff: true }, { status: 503 }, { body: Buffer.concat([PROBE, PROBE]) }]) {
    const p = pc(o);
    const r = await p.api.make('E');
    assert.strictEqual(r.code, 'offline');
    assert.deepStrictEqual(p.cache(), []);
    assert.deepStrictEqual(p.ls('E'), []);
  }
});

test('Cancel while copying: the old probe stays, no half file', async () => {
  const p = pc({ sticks: { E: { label: '', free: 900 * MB, files: { 'Neo-Probe-1.24.1.exe': { version: '1.24.1' } } } },
    onStep: (s, me) => { if (s.step === 'copy') me.api.cancel(); } });
  const r = await p.api.make('E');
  assert.strictEqual(r.code, 'cancelled');
  assert.ok(/as it was/.test(r.error));
  assert.deepStrictEqual(p.ls('E'), ['Neo-Probe-1.24.1.exe']);
  assert.strictEqual(p.renames.length, 0);
});

test('Cancel while downloading stops the download', async () => {
  const p = pc({ onStep: (s, me) => { if (s.step === 'download') me.api.cancel(); } });
  assert.strictEqual((await p.api.make('E')).code, 'cancelled');
  assert.deepStrictEqual(p.cache(), []);
});

test('a bad copy on the stick is found and removed', async () => {
  const p = pc({ onStep: (s, me) => {
    if (s.step !== 'copy' || s.done !== s.total) return;
    const fd = fs.openSync(path.join(me.home, 'E', 'Start Neo Probe.part'), 'r+');
    fs.writeSync(fd, Buffer.from([1, 2, 3, 4]), 0, 4, 9); fs.closeSync(fd);
  } });
  const r = await p.api.make('E');
  assert.strictEqual(r.code, 'damaged');
  assert.ok(/another one/.test(r.error));
  assert.deepStrictEqual(p.ls('E'), []);
});

test('too little room: said with numbers, before any download', async () => {
  const p = pc({ sticks: { E: { label: '', free: 2 * MB } } });
  const r = await p.api.make('E');
  assert.strictEqual(r.code, 'space');
  assert.ok(/needs 20 MB free and has 2 MB/.test(r.error), r.error);
  assert.strictEqual(downloads(p), 0);
});

test('room for one probe only: the old one goes first, and a stop says so', async () => {
  const sticks = () => ({ E: { label: '', free: 10 * MB, files: { 'Neo-Probe-1.24.1.exe': { version: '1.24.1', size: 300 * MB } } } });
  const p = pc({ sticks: sticks() });
  assert.ok((await p.api.make('E')).ok);
  assert.deepStrictEqual(p.ls('E'), ['Start Neo Probe.exe']);
  const q = pc({ sticks: sticks(), onStep: (s, me) => { if (s.step === 'copy') me.api.cancel(); } });
  const r = await q.api.make('E');
  assert.ok(/has none now/.test(r.error) && !/as it was/.test(r.error), r.error);
});

test('a half file left by a closed app is removed and its room counted', async () => {
  const p = pc({ sticks: { E: { label: '', free: 17 * MB, other: ['Start Neo Probe.part', 'mine.txt'] } } });
  fs.writeFileSync(path.join(p.home, 'E', 'Start Neo Probe.part'), Buffer.alloc(3 * MB));
  const r = await p.api.make('E');
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(p.ls('E'), ['Start Neo Probe.exe', 'mine.txt']);
});

test('another stick under the same letter is seen when a look is forced', async () => {
  const p = pc({ sticks: { E: { label: 'ONE', free: 1 } } });
  await p.api.status();
  p.sticks.E = { label: 'TWO', free: 1, files: { 'Neo-Probe-1.24.1.exe': { version: '1.24.1' } } };
  assert.strictEqual((await p.api.status(true)).sticks[0].state, 'old');
  assert.strictEqual(p.fetched.length, 1, 'a forced look does not ask GitHub again');
});

test('one stick at a time, and ready again afterwards', async () => {
  const p = pc();
  const a = p.api.make('E');
  assert.strictEqual((await p.api.make('E')).code, 'busy');
  assert.ok((await a).ok);
  assert.ok((await p.api.make('E')).ok);
  assert.strictEqual(p.api.cancel(), false);
});

test('a stick that cannot be renamed still works, and the answer says so', async () => {
  const r = await pc({ noRename: true }).api.make('E');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.named, false);
});

queue.then(() => {
  for (const r of rooms) fs.rmSync(r, { recursive: true, force: true });
  console.log(passed + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
});
