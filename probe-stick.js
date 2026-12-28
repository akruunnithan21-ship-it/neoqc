/*
  Neo Service 1.26 — the ready-made Neo Probe stick (owner, 22 Dec 2026).

  Windows never starts a program from a USB stick by itself, and the owner does
  not want the probe inside Windows. So the app makes the stick as short a job
  as Windows allows: one file, "Start Neo Probe.exe", on a stick named
  NEO PROBE. Plug it in, double-click, Yes.

    look()        the USB sticks in this PC, and the probe each one carries
    latest()      the newest probe that has been released
    make(letter)  download it (once), check it, copy it to that stick, check the
                  copy, remove the older probe, name the stick
    cancel()      stop a make() and leave the stick as it was

  What it never does: format a stick, touch a drive that is not a removable USB
  stick, or delete a file that is not our own probe (the name AND the program's
  own product name must match).

  Trust: the file runs as administrator on customers' PCs, so it only ever comes
  from this project's GitHub releases over HTTPS, and its SHA-256 must be the one
  GitHub lists for it. Checked after the download, before every copy, and again
  on the stick. A release without a fingerprint is refused.

  createStick(deps) — everything outside this file comes from main.js, so the
  tests run on pretend sticks:
    psJson(script, {env, timeoutMs})  runs PowerShell, resolves { ok, data }
                     (service-qc-bench.js)
    letters()        the drive letters in use now, e.g. ['C','E'] (cheap)
    fetch(url, opts) a WHATWG fetch
    cacheDir         where the one downloaded probe is kept
    root(letter)     'E:\\'
    progress(p)      { letter, step, done, total }
    log              { info, warn }
*/
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = 'akruunnithan21-ship-it/neoqc';
const LATEST_URL = 'https://api.github.com/repos/' + REPO + '/releases/latest';
const DOWNLOAD_BASE = 'https://github.com/' + REPO + '/releases/download/';
const TAG = 'neo-os-';
const ASSET = /^Neo-Probe-(\d+\.\d+\.\d+)\.exe$/;
const STICK_FILE = 'Start Neo Probe.exe';     // "Probe" in the name is what starts probe mode (main.js PROBE_MODE)
const PART_FILE = 'Start Neo Probe.part';
const LABEL = 'NEO PROBE';                    // FAT32 allows 11 characters
const PRODUCT = 'Neo OS';                     // the exe's own product name
const OLD_PRODUCT = 'Neo Service';            // up to 1.27.1: always older than any Neo OS, whatever its number
const OUR_NAME = /^(start neo probe|neo[- ]probe(-\d+\.\d+\.\d+)?)( ?\(\d+\)| - copy)?\.exe$/i;
const SPARE = 16 * 1024 * 1024;               // left free on the stick
const LATEST_FOR = 10 * 60 * 1000;
const CHUNK = 1024 * 1024;

// Removable drives with a file system Windows can read. An empty card-reader
// slot has a letter but no size, so it is left out here.
const SCAN = `
$out = @()
foreach ($d in @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2')) {
  if (-not $d.Size) { continue }
  $files = @()
  foreach ($f in @(Get-ChildItem -LiteralPath ($d.DeviceID + '\\') -Filter '*probe*.exe' -File -Force -ErrorAction SilentlyContinue | Select-Object -First 20)) {
    $files += [pscustomobject]@{ name = $f.Name; size = [long]$f.Length; version = [string]$f.VersionInfo.ProductVersion; product = [string]$f.VersionInfo.ProductName }
  }
  $out += [pscustomobject]@{ letter = $d.DeviceID.Substring(0,1); label = [string]$d.VolumeName; fs = [string]$d.FileSystem; size = [long]$d.Size; free = [long]$d.FreeSpace; files = @($files) }
}
ConvertTo-Json -InputObject @{ sticks = @($out) } -Depth 5 -Compress
`;
// The letter arrives in the environment, never inside the script's text.
const RENAME = `
Set-Volume -DriveLetter $env:NEO_STICK -NewFileSystemLabel $env:NEO_LABEL -ErrorAction Stop
ConvertTo-Json -InputObject @{ ok = $true } -Compress
`;

function list(x) { return Array.isArray(x) ? x : (x ? [x] : []); }
function num(x) { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : 0; }
function version(s) { const m = /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(String(s || '')); return m ? m[1] + '.' + m[2] + '.' + m[3] : ''; }
function compareVersions(a, b) {
  const x = version(a).split('.').map(Number), y = version(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}
function mb(bytes) { return Math.ceil(num(bytes) / (1024 * 1024)); }

// An error whose text can be shown as it is.
class StickError extends Error { constructor(code, message) { super(message); this.code = code; this.plain = true; } }

function explain(e) {
  if (e && e.plain) return { code: e.code, error: e.message };
  const c = String((e && e.code) || '');
  if (e && e.name === 'AbortError') return { code: 'cancelled', error: 'Stopped. The stick is as it was.' };
  if (c === 'ENOSPC') return { code: 'space', error: 'The stick is full.' };
  if (c === 'EROFS' || c === 'EACCES' || c === 'EPERM') return { code: 'locked', error: 'Windows would not let the app write to the stick. If it has a lock switch, turn it off. If Neo Probe is open from this stick, close it.' };
  if (c === 'EBUSY') return { code: 'locked', error: 'The probe on this stick is in use. Close it and try again.' };
  if (['ENOENT', 'EIO', 'ENODEV', 'ENXIO', 'UNKNOWN', 'EINVAL'].indexOf(c) !== -1) return { code: 'gone', error: 'The stick stopped answering. Plug it in again and try once more.' };
  return { code: 'failed', error: 'That did not work. Try again.' };
}

function createStick(deps) {
  const log = deps.log || { info() {}, warn() {} };
  const root = deps.root || ((l) => l + ':\\');
  const now = deps.now || Date.now;
  let last = null;        // { key, sticks }
  let release = null;     // { at, version, size, sha256, url }
  let job = null;         // { letter, abort }

  // One probe per stick is what the screen talks about: the newest of ours.
  function shape(raw) {
    const ours = list(raw.files).filter((f) => f && OUR_NAME.test(String(f.name || '')) && [PRODUCT, OLD_PRODUCT].includes(String(f.product || '')))
      .map((f) => ({ name: f.name, size: f.size, version: String(f.product) === OLD_PRODUCT ? '0.' + version(f.version) : version(f.version), was: version(f.version) }));
    const best = ours.slice().sort((a, b) => compareVersions(b.version, a.version))[0] || null;
    return {
      letter: String(raw.letter || '').toUpperCase(), label: String(raw.label || ''), size: num(raw.size), free: num(raw.free),
      probe: best ? { name: String(best.name), version: best.was, size: num(best.size) } : null,
      rank: best ? best.version : '',
      ours: ours.map((f) => ({ name: String(f.name), size: num(f.size) }))
    };
  }
  async function scan() {
    const r = await deps.psJson(SCAN, { timeoutMs: 15000 });
    if (!r || !r.ok || !r.data) throw new Error('scan: ' + ((r && (r.error || r.stderr)) || 'no answer'));
    return list(r.data.sticks).map(shape).filter((s) => /^[A-Z]$/.test(s.letter)).sort((a, b) => (a.letter < b.letter ? -1 : 1));
  }
  // The screen asks every few seconds. The full look starts PowerShell, so it
  // only runs when the set of drive letters changed, or when forced.
  async function look(force) {
    let key = null;
    try { key = (await deps.letters()).join(''); } catch (e) { key = null; }
    if (!force && last && key !== null && last.key === key) return last.sticks;
    const sticks = await scan();
    last = { key, sticks };
    return sticks;
  }

  async function latest(force) {
    if (!force && release && now() - release.at < LATEST_FOR) return release;
    let body = null;
    try {
      const res = await deps.fetch(LATEST_URL, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Neo-OS' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      body = await res.json();
    } catch (e) {
      log.warn('[stick] release check failed: ' + (e && e.message));
      throw new StickError('offline', 'Could not reach the download page. Check the internet on this PC and try again.');
    }
    const a = list(body && body.assets).find((x) => x && ASSET.test(String(x.name || '')));
    if (!a) throw new StickError('none', 'The newest release has no Neo Probe yet. Try again in a while.');
    const v = ASSET.exec(a.name)[1];
    const sha = /^sha256:([0-9a-f]{64})$/i.exec(String(a.digest || ''));
    const url = String(a.browser_download_url || '');
    // The release's name: neo-os-1.1.2 (v1.27.1 and before for Neo Service; v1.1.2 was used long ago).
    if (!sha || !num(a.size) || ![TAG, 'v'].some((t) => url === DOWNLOAD_BASE + t + v + '/' + a.name)) {
      log.warn('[stick] release ' + v + ' cannot be checked (fingerprint, size or address).');
      throw new StickError('unsafe', 'This download cannot be checked, so it was not used. Tell the app\'s developer.');
    }
    release = { at: now(), version: v, size: num(a.size), sha256: sha[1].toLowerCase(), url };
    return release;
  }

  // What the screen shows for each stick.
  function withState(sticks, rel) {
    return sticks.map((s) => {
      let state = 'empty';
      if (s.probe) state = !rel ? 'unknown' : (compareVersions(s.rank, rel.version) < 0 ? 'old' : 'current');
      // A name that is not ours to double-click counts as something to tidy.
      const tidy = !!(s.probe && (s.probe.name !== STICK_FILE || s.ours.length > 1));
      return { letter: s.letter, label: s.label, size: s.size, free: s.free, probe: s.probe, state, tidy };
    });
  }

  function stopIf(signal) { if (signal.aborted) { const e = new Error('stopped'); e.name = 'AbortError'; throw e; } }

  async function hashFile(file, signal, onBytes) {
    const h = crypto.createHash('sha256');
    const fh = await fs.promises.open(file, 'r');
    try {
      const buf = Buffer.allocUnsafe(CHUNK);
      let done = 0;
      for (;;) {
        stopIf(signal);
        const { bytesRead } = await fh.read(buf, 0, CHUNK, null);
        if (!bytesRead) break;
        h.update(buf.subarray(0, bytesRead));
        done += bytesRead;
        if (onBytes) onBytes(done);
      }
    } finally { await fh.close(); }
    return h.digest('hex');
  }
  async function writeAll(fh, chunk) {
    let off = 0;
    while (off < chunk.length) { const { bytesWritten } = await fh.write(chunk, off, chunk.length - off, null); off += bytesWritten; }
  }
  const drop = (file) => fs.promises.rm(file, { force: true }).catch(() => {});

  // The probe on this PC, downloaded once and checked every time it is used.
  async function cached(rel, signal, step) {
    const file = path.join(deps.cacheDir, 'Neo-Probe-' + rel.version + '.exe');
    const part = file + '.part';
    await fs.promises.mkdir(deps.cacheDir, { recursive: true });
    const st = await fs.promises.stat(file).catch(() => null);
    if (st && st.size === rel.size && (await hashFile(file, signal)) === rel.sha256) return file;
    await drop(file);

    const h = crypto.createHash('sha256');
    let got = 0;
    try {
      let res;
      try { res = await deps.fetch(rel.url, { signal, cache: 'no-store', headers: { 'User-Agent': 'Neo-OS' } }); if (!res.ok || !res.body) throw new Error('HTTP ' + res.status); }
      catch (e) { stopIf(signal); throw e; }
      const fh = await fs.promises.open(part, 'w');
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          stopIf(signal);
          if (done) break;
          got += value.length;
          if (got > rel.size) throw new Error('larger than announced');
          h.update(value);
          await writeAll(fh, value);
          step('download', got, rel.size);
        }
        await fh.sync();
      } finally { await fh.close(); }
    } catch (e) {
      await drop(part);
      stopIf(signal);
      if (e && e.code === 'ENOSPC') throw new StickError('space', 'This PC has no room for the download. Free about ' + mb(rel.size) + ' MB and try again.');
      log.warn('[stick] download failed: ' + (e && e.message));
      throw new StickError('offline', 'The download stopped. Check the internet on this PC and try again.');
    }
    if (got !== rel.size || h.digest('hex') !== rel.sha256) {
      await drop(part);
      throw new StickError('damaged', 'The download arrived damaged, so it was not used. Try again.');
    }
    await fs.promises.rename(part, file);
    // Only the newest one is kept on this PC.
    for (const n of await fs.promises.readdir(deps.cacheDir)) {
      if (/^Neo-Probe-.*\.exe(\.part)?$/.test(n) && n !== path.basename(file)) await drop(path.join(deps.cacheDir, n));
    }
    return file;
  }

  async function make(letter) {
    const l = String(letter || '').toUpperCase();
    if (!/^[A-Z]$/.test(l)) return { ok: false, code: 'gone', error: 'Pick a stick from the list.' };
    if (job) return { ok: false, code: 'busy', error: 'A stick is already being made.' };
    const abort = new AbortController();
    const signal = abort.signal;
    job = { letter: l, abort };
    const step = (name, done, total) => { try { if (deps.progress) deps.progress({ letter: l, step: name, done: done || 0, total: total || 0 }); } catch (e) { /* the screen went away */ } };
    const at = (name) => path.join(root(l), name);
    let started = false, finished = false, cleared = false;
    try {
      step('start');
      // Looked up again now: the letter may belong to another drive since the
      // list was drawn, and only a removable stick may be written to.
      const stick = (await look(true)).find((s) => s.letter === l);
      if (!stick) throw new StickError('gone', 'That stick is no longer plugged in.');
      const rel = await latest();
      stopIf(signal);

      // A half file from a time the app was closed while copying: ours, and in the way.
      const left = await fs.promises.stat(at(PART_FILE)).catch(() => null);
      if (left) { await drop(at(PART_FILE)); stick.free += left.size; }

      const old = stick.ours;
      const need = rel.size + SPARE;
      const oldBytes = old.reduce((n, f) => n + f.size, 0);
      if (stick.free + oldBytes < need) {
        throw new StickError('space', 'Not enough room on the stick. It needs ' + mb(need) + ' MB free and has ' + Math.floor(stick.free / (1024 * 1024)) + ' MB.');
      }
      const file = await cached(rel, signal, step);
      stopIf(signal);

      // The old probe stays until the new one is proven, unless both do not fit.
      if (stick.free < need) for (const f of old) { await fs.promises.rm(at(f.name), { force: true }); cleared = true; }

      started = true;
      const from = await fs.promises.open(file, 'r');
      try {
        const to = await fs.promises.open(at(PART_FILE), 'w');
        try {
          const buf = Buffer.allocUnsafe(CHUNK);
          let done = 0;
          for (;;) {
            stopIf(signal);
            const { bytesRead } = await from.read(buf, 0, CHUNK, null);
            if (!bytesRead) break;
            await writeAll(to, buf.subarray(0, bytesRead));
            done += bytesRead;
            step('copy', done, rel.size);
          }
          await to.sync();          // on the stick, not only in Windows' memory
        } finally { await to.close(); }
      } finally { await from.close(); }

      const sha = await hashFile(at(PART_FILE), signal, (done) => step('check', done, rel.size));
      if (sha !== rel.sha256) throw new StickError('damaged', 'The copy on the stick does not match. The stick may be failing: try another one.');

      // From here it is quick, and stopping half-way would only leave a mess.
      step('finish');
      await fs.promises.rename(at(PART_FILE), at(STICK_FILE));
      finished = true;
      for (const f of old) if (f.name.toLowerCase() !== STICK_FILE.toLowerCase()) await drop(at(f.name));
      let named = stick.label === LABEL;
      if (!named) {
        const r = await deps.psJson(RENAME, { env: { NEO_STICK: l, NEO_LABEL: LABEL }, timeoutMs: 15000 }).catch((e) => ({ ok: false, error: e.message }));
        named = !!(r && r.ok && r.data && r.data.ok);
        if (!named) log.warn('[stick] could not name the stick: ' + ((r && (r.error || r.stderr)) || ''));
      }
      log.info('[stick] Neo Probe ' + rel.version + ' is on ' + l + ':');
      return { ok: true, letter: l, version: rel.version, file: STICK_FILE, named };
    } catch (e) {
      if (started && !finished) await drop(at(PART_FILE));
      const x = explain(e);
      if (x.code !== 'cancelled') log.warn('[stick] ' + x.code + ': ' + (e && e.message));
      let error = x.error;
      if (cleared && !finished) error = (x.code === 'cancelled' ? 'Stopped.' : error) + ' The old probe was already removed to make room, so this stick has none now.';
      return { ok: false, code: x.code, error };
    } finally {
      job = null;
      last = null;                 // the next look() reads the stick again
    }
  }

  // Everything one look at the screen needs. Works without internet: the sticks
  // still show, without "newest version" beside them. force reads the sticks
  // again; the newest version is asked for every ten minutes at most.
  async function status(force) {
    let sticks = [], rel = null, error = null;
    try { sticks = await look(!!force); } catch (e) { log.warn('[stick] look failed: ' + (e && e.message)); return { ok: false, sticks: [], latest: null, error: 'Could not read the USB sticks. Try again.' }; }
    try { rel = await latest(); } catch (e) { error = explain(e).error; }
    return { ok: true, sticks: withState(sticks, rel), latest: rel ? { version: rel.version, size: rel.size } : null, error, busy: job ? job.letter : null };
  }
  function cancel() { if (job) job.abort.abort(); return !!job; }

  return { look, latest, status, make, cancel };
}

module.exports = { createStick, compareVersions, STICK_FILE, LABEL, SCAN, RENAME };
