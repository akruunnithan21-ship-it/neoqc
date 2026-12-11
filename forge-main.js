/*
  Neo Service 1.21 — Neo Forge, the main-process side: test one part at a time
  (owner, 4 Dec 2026: "include an option in the bench to do specific tests for
  each component specifically like, cpu, ram, ssd, gpu etc and in every mode
  possible and call it a nice name with the neo in it").

  The full stress run (sys:run-diagnostics) loads everything at once. Neo Forge
  runs ONE tool in ONE mode against ONE part, so a technician can chase a
  doubt: a hot CPU, a GPU that artefacts, RAM that blue-screens, an SSD that
  slows down. The same real tools as the stress run, no made-up numbers:

    CPU   Cinebench R23 all cores · one core
          Prime95 Smallest FFTs · Small FFTs · Blend           (5–60 min)
    RAM   Neo RAM sweep (write and verify) · Prime95 Large FFTs
    GPU   FurMark donut / knot, OpenGL / Vulkan, 1920×1080       (2–60 min)
          FurMark video-memory test (2–24 GB)
    SSD   speed test of every SSD (DiskSpd, CrystalDiskMark profile)
          sustained write in 30-second slices (cache and heat throttling)
    PC    Neo Inferno: Prime95 Small FFTs + FurMark together

  Each run is journaled like the stress run (bench-journal.js, kind 'forge'),
  streams 'forge:log' lines and the usual 'sys:sensor-update' readings, can be
  stopped (sys:forge-stop), and resolves one result the page saves on the
  build. Prime95 runs in its own work folder (userData/forge/prime95, -W) with
  a prime.txt for the chosen mode, so the install folder is never written.

  register(ipcMain, deps) — deps from main.js: app, log, benchJournal,
  cinebenchLib, diagnosticsPath(), diskSpdExe, enumerateSsdVolumes,
  runDriveBenchmark, runDiskSpdPhase, mibToMB, parsePrime95Results,
  startDialogDismisser.
*/
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Worker } = require('worker_threads');

const TESTS = {
  'cpu-cb-multi':     { part: 'cpu', kind: 'cinebench', single: false, label: 'Cinebench R23 · all cores' },
  'cpu-cb-single':    { part: 'cpu', kind: 'cinebench', single: true,  label: 'Cinebench R23 · one core' },
  'cpu-p95-smallest': { part: 'cpu', kind: 'prime95', fft: [4, 21],     mem: 0,       label: 'Prime95 · Smallest FFTs' },
  'cpu-p95-small':    { part: 'cpu', kind: 'prime95', fft: [36, 248],   mem: 0,       label: 'Prime95 · Small FFTs' },
  'cpu-p95-blend':    { part: 'cpu', kind: 'prime95', fft: [4, 8192],   mem: 'blend', label: 'Prime95 · Blend' },
  'ram-neo':          { part: 'ram', kind: 'ram',                                     label: 'Neo RAM sweep' },
  'ram-p95-large':    { part: 'ram', kind: 'prime95', fft: [426, 8192], mem: 'large', label: 'Prime95 · Large FFTs' },
  'gpu-fm-gl':        { part: 'gpu', kind: 'furmark', demo: 'furmark-gl',      label: 'FurMark donut · OpenGL' },
  'gpu-fm-vk':        { part: 'gpu', kind: 'furmark', demo: 'furmark-vk',      label: 'FurMark donut · Vulkan' },
  'gpu-fm-knot':      { part: 'gpu', kind: 'furmark', demo: 'furmark-knot-gl', label: 'FurMark knot · OpenGL' },
  'gpu-fm-knot-vk':   { part: 'gpu', kind: 'furmark', demo: 'furmark-knot-vk', label: 'FurMark knot · Vulkan' },
  'gpu-vram':         { part: 'gpu', kind: 'vram',                              label: 'FurMark video-memory test' },
  'ssd-speed':        { part: 'ssd', kind: 'diskspd',                           label: 'SSD speed test' },
  'ssd-sustain':      { part: 'ssd', kind: 'sustain',                           label: 'SSD sustained write' },
  'sys-inferno':      { part: 'sys', kind: 'inferno',                           label: 'Neo Inferno · CPU + GPU' }
};

function clampMinutes(v, lo, hi, dflt) {
  const n = parseInt(v, 10);
  if (!isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}
function stats(arr) {
  const v = arr.filter(x => typeof x === 'number' && isFinite(x));
  if (!v.length) return null;
  return { min: Math.round(Math.min(...v)), max: Math.round(Math.max(...v)), avg: Math.round(v.reduce((a, b) => a + b, 0) / v.length), samples: v.length };
}

function register(ipcMain, deps) {
  const { app, log, benchJournal } = deps;
  const kids = new Set();          // processes of the run now going (for Stop)
  let stopRequested = false;
  let stopWorker = null;
  let stopCinebench = null;        // 1.23: Stop reaches Cinebench too

  // 1.23 — also on main.js's list, which ends every test process when the app quits.
  function track(p) { if (p) { kids.add(p); p.on('exit', () => kids.delete(p)); if (deps.trackChild) deps.trackChild(p); } return p; }
  function killTree(p) {
    try { p.kill(); } catch (e) { /* gone */ }
    if (p && p.pid && process.platform === 'win32') {
      try { spawn('taskkill', ['/F', '/T', '/PID', String(p.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch (e) { /* ignore */ }
    }
  }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  function startSensors(out, sink) {
    const dp = deps.diagnosticsPath();
    const script = path.join(dp, 'monitor.ps1');
    const dll = path.join(dp, 'LibreHardwareMonitor', 'LibreHardwareMonitorLib.dll');
    if (!fs.existsSync(script) || !fs.existsSync(dll)) { out.send('forge:log', '[SENSORS] LibreHardwareMonitor is missing — no temperatures this time.'); return null; }
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-dllPath', dll], { windowsHide: true });
    if (deps.trackChild) deps.trackChild(p);   // ended at quit (the run's finally ends it otherwise)
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n'); buf = lines.pop();
      for (const raw of lines) {
        const t = raw.trim();
        if (!(t.startsWith('{') && t.endsWith('}'))) continue;
        try {
          const j = JSON.parse(t);
          if (j.inventory) continue;
          // 1.22 — which graphics chip the GPU readings come from (the card, not
          // the CPU's built-in graphics); kept on the result.
          if (Object.prototype.hasOwnProperty.call(j, 'gpuPick')) {
            sink.gpuSensor = j.gpuPick || null;
            if (j.gpuPick) out.send('forge:log', `[SENSORS] GPU readings come from: ${j.gpuPick.name}${j.gpuPick.integrated ? ' (built into the CPU)' : ''}.`);
            continue;
          }
          const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };
          // 1.23.1 — only the CPU's own sensor counts (never a board thermal zone).
          if (j.cpuTemp != null && (!j.tempSource || j.tempSource === 'lhm')) { const v = num(j.cpuTemp); if (v != null) sink.cpu.push(v); }
          if (j.gpuTemp != null) { const v = num(j.gpuTemp); if (v != null) sink.gpu.push(v); }
          if (j.cpuClock != null) { const v = num(j.cpuClock); if (v) sink.cpuClock.push(v); }
          if (j.gpuClock != null) { const v = num(j.gpuClock); if (v) sink.gpuClock.push(v); }
          if (j.cpuLoad != null) { const v = num(j.cpuLoad); if (v != null) sink.cpuLoad.push(v); }
          if (j.gpuLoad != null) { const v = num(j.gpuLoad); if (v != null) sink.gpuLoad.push(v); }
          out.send('sys:sensor-update', j);
        } catch (e) { /* a partial line */ }
      }
    });
    p.on('error', () => {});
    return p;
  }

  // ── the tools ──────────────────────────────────────────────────────────────
  async function runCinebench(t, out) {
    const dp = deps.diagnosticsPath();
    const exe = path.join(dp, 'Cinebench', 'Cinebench.exe');
    if (!fs.existsSync(exe)) return { verdict: 'fail', summary: 'Cinebench is not installed on this PC.' };
    out.send('forge:log', `Cinebench R23, ${t.single ? 'one core' : 'all cores'}: one full pass (about 10 minutes). Close other programs first.`);
    const cb = await deps.cinebenchLib.run({
      exe, singleCore: !!t.single,
      logPath: path.join(app.getPath('logs'), 'cinebench-forge.log'),
      ceilingSec: 1800, startupSec: 240, retries: 1, graceSec: 15,
      onLog: (m) => out.send('forge:log', m), logger: log,
      onHandle: (h) => { stopCinebench = h && h.stop; if (stopRequested && stopCinebench) stopCinebench(); },
      onSpawn: deps.trackChild
    });
    stopCinebench = null;
    // 1.23 — a score Cinebench had already printed is kept even after Stop.
    if (stopRequested && cb.score == null) return { verdict: 'stopped', summary: 'Stopped before Cinebench gave a score.' };
    if (cb.score == null) return { verdict: 'fail', summary: 'Cinebench gave no score: ' + (cb.reason || 'see the log'), detail: { reason: cb.reason } };
    return { verdict: 'measured', score: cb.score, unit: 'pts', summary: `${cb.score} pts (${t.single ? 'one core' : 'all cores'})`, detail: { mode: t.single ? 'single' : 'multi', secs: cb.secs } };
  }

  function prime95Settings(t) {
    const lines = ['V24OptionsConverted=1', 'V30OptionsConverted=1', 'StressTester=1', 'UsePrimenet=0',
      `MinTortureFFT=${t.fft[0]}`, `MaxTortureFFT=${t.fft[1]}`, 'TortureTime=3'];
    if (t.mem === 'large' || t.mem === 'blend') {
      // Most of the free memory, leaving room for Windows and this app.
      const freeMB = Math.floor(os.freemem() / 1048576);
      const mb = Math.max(512, Math.floor(freeMB * (t.mem === 'large' ? 0.6 : 0.7)) - 2048);
      lines.push(`TortureMem=${mb}`);
    } else {
      lines.push('TortureMem=0');
    }
    return lines.join('\r\n') + '\r\n';
  }
  async function runPrime95(t, minutes, out) {
    const dp = deps.diagnosticsPath();
    const exe = path.join(dp, 'Prime95', 'prime95.exe');
    if (!fs.existsSync(exe)) return { verdict: 'fail', summary: 'Prime95 is not installed on this PC.' };
    const work = path.join(app.getPath('userData'), 'forge', 'prime95');
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, 'prime.txt'), prime95Settings(t));
    const workers = os.cpus().length;
    out.send('forge:log', `Prime95 ${t.label.replace('Prime95 · ', '')} (FFT ${t.fft[0]}K–${t.fft[1]}K${t.mem ? ', using RAM' : ''}) on ${workers} threads for ${minutes} min.`);
    const started = Date.now();
    const p = track(spawn(exe, ['-t', '-W' + work], { cwd: path.dirname(exe), windowsHide: true }));
    const until = started + minutes * 60000;
    await new Promise((resolve) => {
      let doneFlag = false;
      const finish = () => { if (!doneFlag) { doneFlag = true; clearInterval(tick); resolve(); } };
      const tick = setInterval(() => {
        if (stopRequested || Date.now() >= until) { killTree(p); finish(); return; }
        const left = Math.max(0, Math.round((until - Date.now()) / 1000));
        if (left % 60 < 5) out.send('forge:log', `Prime95 running — ${Math.ceil(left / 60)} min left.`);
      }, 5000);
      p.on('exit', finish);
      p.on('error', (e) => { out.send('forge:log', '[Error] Prime95 could not start: ' + e.message); finish(); });
    });
    await sleep(1500);
    const secs = Math.round((Date.now() - started) / 1000);
    let text = '';
    try { text = fs.readFileSync(path.join(work, 'results.txt'), 'utf8'); } catch (e) { text = ''; }
    const parsed = text ? deps.parsePrime95Results(text, workers) : { overallResult: 'pass', workers: [], errorSummary: [] };
    const errors = (parsed.workers || []).reduce((s, w) => s + (w.errors || 0), 0);
    const failed = parsed.overallResult === 'fail' || errors > 0 || /FATAL ERROR|HARDWARE ERROR|Rounding was .* expected less than/i.test(text);
    const early = !stopRequested && secs < minutes * 60 * 0.9;
    const result = { mode: t.label, fft: t.fft, durationActualSec: secs, workerCount: workers, errors, errorSummary: parsed.errorSummary || [] };
    if (failed) return { verdict: 'fail', summary: `Prime95 found ${errors || 'an'} error${errors === 1 ? '' : 's'} after ${Math.round(secs / 60)} min — the CPU or RAM is not stable.`, detail: result };
    if (stopRequested) return { verdict: 'stopped', summary: `Stopped after ${Math.round(secs / 60)} min with no errors so far.`, detail: result };
    if (early) return { verdict: 'fail', summary: `Prime95 closed by itself after ${Math.round(secs / 60)} min.`, detail: result };
    return { verdict: 'pass', summary: `${minutes} min, ${workers} threads, no errors.`, detail: result };
  }

  async function runFurmark(t, minutes, out, opts) {
    const dp = deps.diagnosticsPath();
    const exe = path.join(dp, 'FurMark', 'FurMark_win64', 'FurMark.exe');
    if (!fs.existsSync(exe)) return { verdict: 'fail', summary: 'FurMark is not installed on this PC.' };
    const dir = path.dirname(exe);
    const csv = path.join(dir, 'FurMark_GPU_Benchmark_Log.csv');
    try { if (fs.existsSync(csv)) fs.unlinkSync(csv); } catch (e) { /* ignore */ }
    const sec = Math.round(minutes * 60);
    const args = ['--demo', (opts && opts.demo) || t.demo, '--width', '1920', '--height', '1080', '--max-time', String(sec)];
    if (opts && opts.vramGb) args.push('--furmark-vram-test-gb', String(opts.vramGb));
    else args.push('--benchmark', '--no-score-box');
    const DEMO_NAMES = { 'furmark-gl': 'donut (OpenGL)', 'furmark-vk': 'donut (Vulkan)', 'furmark-knot-gl': 'knot (OpenGL)', 'furmark-knot-vk': 'knot (Vulkan)' };
    out.send('forge:log', opts && opts.vramGb
      ? `FurMark video-memory test: ${opts.vramGb} GB at 1920×1080 for ${minutes} min.`
      : `FurMark ${DEMO_NAMES[(opts && opts.demo) || t.demo] || t.demo} at 1920×1080 for ${minutes} min.`);
    const started = Date.now();
    let stdout = '';
    const p = track(spawn(exe, args, { cwd: dir }));
    p.stdout && p.stdout.on('data', d => { stdout += d.toString(); });
    p.stderr && p.stderr.on('data', d => { stdout += d.toString(); });
    await new Promise((resolve) => {
      let fin = false;
      const finish = () => { if (!fin) { fin = true; clearInterval(tick); clearTimeout(guard); resolve(); } };
      const tick = setInterval(() => { if (stopRequested) { killTree(p); finish(); } }, 1000);
      const guard = setTimeout(() => { killTree(p); finish(); }, (sec + 90) * 1000);
      p.on('exit', finish);
      p.on('error', (e) => { out.send('forge:log', '[Error] FurMark could not start: ' + e.message); finish(); });
    });
    const secs = Math.round((Date.now() - started) / 1000);
    let score = null;
    try {
      if (fs.existsSync(csv)) {
        for (const line of fs.readFileSync(csv, 'utf8').trim().split('\n').reverse()) {
          const cols = line.split(';');
          if (cols.length >= 9 && cols[0].trim().toUpperCase() === 'GPU') { const v = parseInt(cols[8], 10); if (v > 0) { score = v; break; } }
        }
      }
    } catch (e) { /* no score */ }
    if (score == null) { const m = stdout.match(/score[:\s=]+(\d+)/i); if (m) score = parseInt(m[1], 10); }
    const vramErr = /error|corrupt|mismatch/i.test(stdout) && opts && opts.vramGb ? stdout.split(/\r?\n/).filter(l => /error|corrupt|mismatch/i.test(l)).slice(0, 5) : [];
    if (stopRequested) return { verdict: 'stopped', summary: `Stopped after ${Math.round(secs / 60)} min.`, score, unit: score ? 'pts' : null };
    if (secs < sec * 0.9) return { verdict: 'fail', summary: `FurMark closed after ${Math.round(secs / 60)} of ${minutes} min — the graphics driver may have crashed.`, score, unit: score ? 'pts' : null };
    if (vramErr.length) return { verdict: 'fail', summary: 'The video-memory test reported errors.', detail: { lines: vramErr } };
    return { verdict: 'pass', score, unit: score ? 'pts' : null,
      summary: opts && opts.vramGb ? `${opts.vramGb} GB of video memory tested for ${minutes} min, no errors reported.` : `${minutes} min at 1920×1080${score ? ', ' + score + ' pts' : ''}.` };
  }

  async function runRam(minutes, percent, out) {
    const dp = deps.diagnosticsPath();
    const workerPath = path.join(dp, 'ram-stress-worker.js');
    const total = os.totalmem(), free = os.freemem();
    const keep = Math.max(2.5 * 1073741824, total * 0.08);
    const want = Math.floor(total * (percent / 100));
    const size = Math.max(512 * 1048576, Math.min(want, free - keep));
    out.send('forge:log', `Neo RAM sweep: ${Math.round(size / 1048576)} MB (asked ${percent}% of ${Math.round(total / 1073741824)} GB) for ${minutes} min, write and verify.`);
    return new Promise((resolve) => {
      let final = null, fin = false;
      const w = new Worker(workerPath, { workerData: { sizeBytes: size, durationSec: minutes * 60 } });
      stopWorker = () => { try { w.postMessage('stop'); } catch (e) { /* gone */ } };
      const guard = setTimeout(() => stopWorker(), (minutes * 60 + 10) * 1000);
      const finish = (r) => { if (!fin) { fin = true; clearTimeout(guard); stopWorker = null; resolve(r); } };
      w.on('message', (m) => {
        if (m.type === 'status') out.send('forge:log', '[RAM] ' + m.message);
        else if (m.type === 'progress' && m.iterations % 5 === 0) out.send('forge:log', `[RAM] pass ${m.iterations}, ${m.faults} fault(s).`);
        else if (m.type === 'result') final = m;
        else if (m.type === 'error') finish({ verdict: 'fail', summary: 'The RAM test could not run: ' + m.error });
        else if (m.type === 'done') {
          if (!final) return finish({ verdict: 'fail', summary: 'The RAM test gave no result.' });
          const d = { allocatedMB: final.allocatedMB, passes: final.iterations, faults: final.faults, seconds: final.seconds };
          if (final.faults > 0) return finish({ verdict: 'fail', summary: `${final.faults} memory fault(s) in ${final.allocatedMB} MB — the RAM is faulty or unstable.`, detail: d });
          if (stopRequested) return finish({ verdict: 'stopped', summary: `Stopped after ${final.iterations} passes over ${final.allocatedMB} MB, no faults.`, detail: d });
          finish({ verdict: 'pass', summary: `${final.allocatedMB} MB, ${final.iterations} passes, no faults.`, detail: d });
        }
      });
      w.on('error', (e) => finish({ verdict: 'fail', summary: 'The RAM test stopped: ' + e.message }));
    });
  }

  async function runSpeed(out) {
    const exe = deps.diskSpdExe();
    if (!exe) return { verdict: 'fail', summary: 'DiskSpd is not installed on this PC.' };
    const vols = await deps.enumerateSsdVolumes();
    if (!vols.length) return { verdict: 'fail', summary: 'No SSD found on this PC.' };
    const rows = [];
    for (let i = 0; i < vols.length && !stopRequested; i++) {
      const v = vols[i];
      out.send('forge:log', `[SSD] ${v.model} on ${v.drive} (${i + 1} of ${vols.length}) — sequential and random, CrystalDiskMark profile, about 2 min…`);
      const row = await deps.runDriveBenchmark(v, exe);
      rows.push(row);
      out.send('forge:log', row.verdict === 'RUN FAILED' ? `[SSD] ${v.drive} failed: ${row.error}` : `[SSD] ${v.drive}: read ${row.seqRead} MB/s, write ${row.seqWrite} MB/s, 4K read ${row.rnd4kRead} MB/s.`);
    }
    if (stopRequested) return { verdict: 'stopped', summary: `Stopped after ${rows.length} of ${vols.length} drives.`, detail: { drives: rows } };
    const bad = rows.filter(r => r.verdict === 'RUN FAILED');
    const first = rows.find(r => r.verdict !== 'RUN FAILED');
    return {
      verdict: bad.length === rows.length ? 'fail' : 'measured',
      score: first ? first.seqRead : null, unit: first ? 'MB/s read' : null,
      summary: rows.map(r => r.verdict === 'RUN FAILED' ? `${r.drive} failed` : `${r.drive} ${r.seqRead}/${r.seqWrite} MB/s`).join(' · '),
      detail: { drives: rows }
    };
  }

  async function runSustain(minutes, drive, out) {
    const exe = deps.diskSpdExe();
    if (!exe) return { verdict: 'fail', summary: 'DiskSpd is not installed on this PC.' };
    const vols = await deps.enumerateSsdVolumes();
    const v = vols.find(x => String(x.drive).toUpperCase() === String(drive || '').toUpperCase()) || vols[0];
    if (!v) return { verdict: 'fail', summary: 'No SSD found on this PC.' };
    if (v.freeGB != null && v.freeGB < 3) return { verdict: 'fail', summary: `${v.drive} has only ${v.freeGB} GB free; 3 GB is needed.` };
    const testFile = path.join(v.drive + '\\', 'neoqc_forge_sustain.tmp');
    const slices = Math.max(1, Math.round(minutes * 2));
    out.send('forge:log', `[SSD] Sustained write on ${v.model} (${v.drive}) for ${minutes} min, measured every 30 s — a drop shows the cache filling or the drive getting hot.`);
    const speeds = [];
    for (let i = 0; i < slices && !stopRequested; i++) {
      const r = await deps.runDiskSpdPhase({ exe, testFile, blockSize: '1M', queueDepth: 8, durationSec: 30, isWrite: true, random: false });
      const mb = r ? Math.round(deps.mibToMB(r.mibPerSec)) : null;
      speeds.push(mb);
      out.send('forge:log', `[SSD] ${Math.round((i + 1) / 2 * 10) / 10} min: ${mb != null ? mb + ' MB/s' : 'no reading'}`);
    }
    try { fs.unlinkSync(testFile); } catch (e) { /* ignore */ }
    const got = speeds.filter(x => x != null);
    if (!got.length) return { verdict: 'fail', summary: 'DiskSpd gave no readings.' };
    const firstMb = got[0], low = Math.min(...got), last = got[got.length - 1];
    const drop = firstMb ? Math.round((1 - low / firstMb) * 100) : 0;
    const detail = { drive: v.drive, model: v.model, slicesMBps: speeds, firstMBps: firstMb, lowestMBps: low, lastMBps: last, dropPct: drop };
    if (stopRequested) return { verdict: 'stopped', summary: `Stopped: ${firstMb} → ${last} MB/s.`, detail };
    return { verdict: drop >= 60 ? 'warn' : 'measured', score: Math.round(got.reduce((a, b) => a + b, 0) / got.length), unit: 'MB/s avg',
      summary: `${v.drive} ${firstMb} MB/s at the start, lowest ${low} MB/s (${drop}% drop), ${last} MB/s at the end.`, detail };
  }

  async function runInferno(minutes, out) {
    out.send('forge:log', `Neo Inferno: Prime95 Small FFTs and FurMark together for ${minutes} min — the most heat the cooling and the power supply will ever see.`);
    const [cpu, gpu] = await Promise.all([
      runPrime95(TESTS['cpu-p95-small'], minutes, out),
      runFurmark(TESTS['gpu-fm-gl'], minutes, out)
    ]);
    const bad = [cpu, gpu].filter(r => r.verdict === 'fail');
    const verdict = stopRequested ? 'stopped' : bad.length ? 'fail' : 'pass';
    return { verdict, summary: `CPU: ${cpu.summary} GPU: ${gpu.summary}`, score: gpu.score || null, unit: gpu.score ? 'pts' : null, detail: { cpu, gpu } };
  }

  // ── the IPC ────────────────────────────────────────────────────────────────
  ipcMain.handle('sys:forge-run', async (event, cfg) => {
    const testId = String((cfg && cfg.testId) || '');
    const t = TESTS[testId];
    if (!t) return { success: false, error: 'Unknown test.' };
    const minutes = clampMinutes(cfg && cfg.minutes, 1, 600, 10);
    const run = benchJournal.begin({ kind: 'forge', ticketId: (cfg && cfg.ticketId) || null, mode: testId, label: t.label });
    if (!run) return { success: false, busy: true, error: 'A test is already running on this PC.', running: benchJournal.active() };
    const out = benchJournal.sender(run);
    stopRequested = false;
    const sink = { cpu: [], gpu: [], cpuClock: [], gpuClock: [], cpuLoad: [], gpuLoad: [] };
    const startedAt = new Date().toISOString();
    const sensors = startSensors(out, sink);
    const dismisser = (t.kind === 'cinebench' || t.kind === 'furmark' || t.kind === 'inferno' || t.kind === 'vram') && deps.startDialogDismisser ? deps.startDialogDismisser() : null;
    const tempsTimer = setInterval(() => benchJournal.partial(run, 'temps', { cpu: stats(sink.cpu), gpu: stats(sink.gpu) }), 30000);
    let r;
    try {
      if (t.kind === 'cinebench') r = await runCinebench(t, out);
      else if (t.kind === 'prime95') r = await runPrime95(t, minutes, out);
      else if (t.kind === 'furmark') r = await runFurmark(t, minutes, out);
      else if (t.kind === 'vram') r = await runFurmark(t, minutes, out, { demo: 'furmark-gl', vramGb: Math.max(1, Math.min(48, parseInt(cfg && cfg.vramGb, 10) || 4)) });
      else if (t.kind === 'ram') r = await runRam(minutes, Math.max(25, Math.min(90, parseInt(cfg && cfg.percent, 10) || 80)), out);
      else if (t.kind === 'diskspd') r = await runSpeed(out);
      else if (t.kind === 'sustain') r = await runSustain(minutes, cfg && cfg.drive, out);
      else if (t.kind === 'inferno') r = await runInferno(minutes, out);
    } catch (e) {
      log.error('[forge] ' + testId + ' failed:', e);
      r = { verdict: 'fail', summary: 'The test stopped with an error: ' + e.message };
    } finally {
      clearInterval(tempsTimer);
      try { sensors && sensors.kill(); } catch (e) { /* ignore */ }
      try { dismisser && dismisser.kill(); } catch (e) { /* ignore */ }
      kids.forEach(killTree);
    }
    const temps = { cpu: stats(sink.cpu), gpu: stats(sink.gpu) };
    const res = Object.assign({
      success: true, runId: run.id, ticketId: run.ticketId, testId, part: t.part, label: t.label,
      minutes: ['cinebench', 'diskspd'].indexOf(t.kind) === -1 ? minutes : null,
      startedAt, finishedAt: new Date().toISOString(),
      durationSec: Math.round((Date.now() - Date.parse(startedAt)) / 1000),
      temps, clocks: { cpu: stats(sink.cpuClock), gpu: stats(sink.gpuClock) }, loads: { cpu: stats(sink.cpuLoad), gpu: stats(sink.gpuLoad) },
      gpuSensor: sink.gpuSensor || null
    }, r || { verdict: 'fail', summary: 'No result.' });
    // A hot part is a finding even when the tool passed.
    if (res.verdict === 'pass' && ((temps.cpu && temps.cpu.max >= 95) || (temps.gpu && temps.gpu.max >= 90))) {
      res.verdict = 'warn';
      res.summary += ` Ran hot: ${temps.cpu ? 'CPU ' + temps.cpu.max + '°C' : ''}${temps.cpu && temps.gpu ? ', ' : ''}${temps.gpu ? 'GPU ' + temps.gpu.max + '°C' : ''}.`;
    }
    out.send('forge:log', `Finished: ${res.verdict.toUpperCase()} — ${res.summary}`);
    benchJournal.finish(run, res);
    return res;
  });

  ipcMain.handle('sys:forge-stop', async () => {
    stopRequested = true;
    if (stopWorker) stopWorker();
    if (stopCinebench) stopCinebench();
    kids.forEach(killTree);
    return { ok: true };
  });

  ipcMain.handle('sys:forge-drives', async () => {
    try { return { ok: true, drives: await deps.enumerateSsdVolumes() }; } catch (e) { return { ok: false, drives: [] }; }
  });
}

module.exports = { register, TESTS };
