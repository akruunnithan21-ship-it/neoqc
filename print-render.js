/*
  print-render.js — populates the QC / stress / info report
  (#print-report-container in index.html, styled by print-report.css).

  Deliberately Electron-free (no require/ipcRenderer/appState): everything it
  needs is passed in, so the exact same code runs in a plain-browser test
  harness. app.js's populatePrintFields() is now a thin wrapper around
  NeoQcPrintRender.populate(ticket, settings).

  Report philosophy (what makes this report different):
    • Every number is labelled by origin — measured on THIS unit, shop QC
      policy threshold, or public reference data. Nothing is implied.
    • Nothing is ever silently guessed: sections without real data say so
      ("not run", "not scored") instead of showing an optimistic default.
    • The integrity code lets anyone re-print the same ticket and confirm
      the two documents describe the same results.
*/
(function (global) {
  'use strict';

  // 1.23: verdict() runs populate() without a page: every element lookup
  // returns this sink, which takes the writes and keeps nothing.
  var DRY = false;
  function noop() {}
  var SINK = { textContent: '', innerHTML: '', className: '', style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: function () { return false; } } };
  function $(id) { return DRY ? SINK : document.getElementById(id); }

  function setText(id, value) {
    var el = $(id);
    if (el) el.textContent = value;
  }

  function setAllByClass(cls, value) {
    if (DRY) return;
    var els = document.getElementsByClassName(cls);
    for (var i = 0; i < els.length; i++) els[i].textContent = value;
  }

  function show(id) { var el = $(id); if (el) el.classList.remove('hidden'); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtDate(v) {
    return v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '--';
  }

  function badge(pass) {
    return pass
      ? '<span class="print-pass-badge">&#x2713; PASS</span>'
      : '<span class="print-fail-badge">&#x2717; FAIL</span>';
  }

  // ─── Sparkline (unchanged from the old app.js implementation) ─────────

  function buildSparkline(data, threshold) {
    if (!data || data.length < 2) return '';
    var W = 300, H = 28, PAD = 4;
    var min = Math.min.apply(null, data) - 2;
    var max = Math.max.apply(null, data.concat([threshold])) + 2;
    var xStep = (W - PAD * 2) / (data.length - 1);
    var yScale = (H - PAD * 2) / (max - min);
    var pts = data.map(function (v, i) {
      var x = PAD + i * xStep;
      var y = H - PAD - (v - min) * yScale;
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    var ty = (H - PAD - (threshold - min) * yScale).toFixed(1);
    return '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="vertical-align:middle;">' +
      '<line x1="' + PAD + '" y1="' + ty + '" x2="' + (W - PAD) + '" y2="' + ty + '" stroke="#bbb" stroke-width="0.8" stroke-dasharray="4,3"/>' +
      '<polyline points="' + pts + '" fill="none" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/>' +
      '</svg>';
  }

  // ─── Ghosted measured-vs-reference horizontal bar ─────────────────────

  // ghost = the reference (threshold) drawn as a hatched underlay; fill = the
  // measured value. Both scale against the larger of the two so a big beat
  // and a big miss are both visible at a glance.
  function barRow(label, measured, reference, unit, pass) {
    var maxV = Math.max(measured, reference) * 1.1 || 1;
    var ghostPct = Math.min(100, reference / maxV * 100);
    var fillPct = Math.min(100, measured / maxV * 100);
    return '<div class="print-bar-row">' +
      '<span class="print-bar-label">' + esc(label) + '</span>' +
      '<span class="print-bar-track">' +
        '<span class="print-bar-ghost" style="width:' + ghostPct.toFixed(1) + '%"></span>' +
        '<span class="print-bar-fill' + (pass ? ' accent' : '') + '" style="width:' + fillPct.toFixed(1) + '%;opacity:0.85;"></span>' +
      '</span>' +
      '<span class="print-bar-value">' + measured.toLocaleString() + ' / ' + reference.toLocaleString() + ' ' + esc(unit) + '</span>' +
      '</div>';
  }

  // ─── FNV-1a 32-bit — report integrity code ────────────────────────────

  function fnv1a(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  // ─── Checklist ────────────────────────────────────────────────────────

  function checklistItems(ticket) {
    var getBuildCheck = function (p) { return (ticket.buildChecks && ticket.buildChecks[p]) || false; };
    var getQcCheck = function (p) { return (ticket.qcChecks && ticket.qcChecks[p]) || false; };
    return [
      { checked: getQcCheck('physCabinet'), label: 'Physical Condition Clean & Checked' },
      { checked: getQcCheck('physMobo'), label: 'Motherboard Socket & CPU Pins Checked' },
      { checked: getQcCheck('physRam'), label: 'RAM Modules Correctly Installed' },
      { checked: getBuildCheck('cooler'), label: 'CPU Cooler / AIO Thermal Assembly Secured' },
      { checked: getBuildCheck('cables'), label: 'Structural Cables Organized & Zip-tied' },
      { checked: getBuildCheck('posted'), label: 'System Posted successfully to BIOS' },
      { checked: getQcCheck('softWindows'), label: 'Windows OS Installed & Fully Licensed' },
      { checked: getQcCheck('softDrivers'), label: 'System Hardware Drivers Updated' },
      { checked: getQcCheck('softBios'), label: 'Motherboard BIOS Updated' },
      { checked: getQcCheck('portUsb'), label: 'Front/Rear USB Ports Functional' },
      { checked: getQcCheck('portVideo'), label: 'HDMI & DisplayPort Output Verified' },
      { checked: getQcCheck('portAudio'), label: 'Audio Port Sound Jack Checked' },
      { checked: getQcCheck('portWifi'), label: 'Wi-Fi Antenna Mounted & Calibrated' }
    ];
  }

  // ─── Serial numbers for the spec table ────────────────────────────────
  // A part's serial can sit in three places on a ticket:
  //   1. specs.__verify.components[key] — the technician's build-time scan in
  //      Component Verification: all eight parts, plus extra RAM sticks
  //      (extraScans);
  //   2. ticket.serials — the flat map. Up to 1.12.4 it only ever held five
  //      parts (motherboard, ram, gpu, ssd, cabinet);
  //   3. specs.__procurement.components[key].serial — the goods-in capture.
  // The report used to read only (2), and had no serial cell at all for the
  // CPU, cooler or PSU, so those serials never printed however they were
  // entered. Now every row reads (1) and (2) together, and falls back to (3)
  // when neither holds anything for that part.
  var SERIAL_ROWS = [
    { row: 'cpu',     verify: 'cpu',         flat: ['cpu'] },
    { row: 'gpu',     verify: 'gpu',         flat: ['gpu'] },
    { row: 'ram',     verify: 'ram',         flat: ['ram'] },
    { row: 'ssd',     verify: 'storage',     flat: ['ssd', 'storage'] },
    { row: 'mobo',    verify: 'motherboard', flat: ['mobo', 'motherboard'] },
    { row: 'cooler',  verify: 'cooler',      flat: ['cooler'] },
    { row: 'psu',     verify: 'psu',         flat: ['psu'] },
    { row: 'cabinet', verify: 'case',        flat: ['cabinet', 'case'] }
  ];

  // { cpu: ['ABC'], ram: ['S1', 'S2'], ... } — every row present, [] when none.
  function reportSerials(ticket) {
    var specs = (ticket && ticket.specs) || {};
    var flat = (ticket && ticket.serials) || {};
    var comps = (specs.__verify && specs.__verify.components) || {};
    var proc = (specs.__procurement && specs.__procurement.components) || {};
    var out = {};
    SERIAL_ROWS.forEach(function (r) {
      var list = [], seen = {};
      function add(v) {
        var s = String(v == null ? '' : v).trim();
        // Same serial, different punctuation or case, is still one serial.
        var k = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!k || seen[k]) return;
        seen[k] = true;
        list.push(s);
      }
      var c = comps[r.verify] || {};
      add(c.scan);
      if (Array.isArray(c.extraScans)) c.extraScans.forEach(add);
      // The flat map stores several RAM sticks as one comma-joined string.
      r.flat.forEach(function (key) {
        String(flat[key] == null ? '' : flat[key]).split(',').forEach(add);
      });
      if (!list.length) add((proc[r.verify] || {}).serial);
      out[r.row] = list;
    });
    return out;
  }

  // ═══ 1.22 — what the report can tell from the ticket ════════════════════
  // Owner, 4 Dec 2026, on ticket NDLNZ9's report: the iGPU line said
  // "None / Integrated" with an empty serial; the GPU ran FurMark at a flat
  // 600 MHz (the readings were the CPU's built-in graphics, not the RTX card);
  // the build "took 11573 min" (the timer was left running); a failed port sat
  // under a QC APPROVED stamp. The helpers below are pure, so tests can call
  // them (tests/print-report.test.js).

  // Graphics built into a CPU, by the name Windows or the sensor reader gives.
  var IGPU_NAME = /Radeon\s*(\(TM\))?\s*Graphics$|Radeon\s*(\(TM\))?\s*(Vega|\d{3,4}M)\b|Vega \d+ Graphics|Intel.*(UHD|Iris|HD Graphics)|^Intel\(R\) Graphics$|Arc\s*(\(TM\))?\s*Graphics$/i;
  function isIntegratedName(n) { return IGPU_NAME.test(String(n || '').trim()); }

  // Does this CPU model have graphics of its own? true / false / null (unknown).
  function cpuHasIgpu(cpuName) {
    var n = String(cpuName || '').toUpperCase().replace(/[®™]/g, '').replace(/\s+/g, ' ').trim();
    if (!n) return null;
    if (/THREADRIPPER|EPYC|XEON/.test(n)) return false;
    if (/RYZEN|ATHLON|\bAMD\b/.test(n)) {
      var r = n.match(/\b(\d{4})(X3D|XT|X|GT|GE|G|F|E)?\b/);
      if (!r) return null;
      var series = Math.floor(parseInt(r[1], 10) / 1000), suf = r[2] || '';
      if (suf === 'F') return false;              // 7500F, 8400F, 8700F
      if (/^G/.test(suf)) return true;            // 5600G, 8600G, 5600GT
      return series >= 7;                         // Ryzen 7000 / 9000: a small Radeon in every model
    }
    if (/INTEL|CORE|PENTIUM|CELERON|\bI[3579]\b|\bI[3579]-/.test(n)) {
      var u = n.match(/ULTRA \d+ (\d{3})([A-Z]{0,2})\b/) || n.match(/\b(\d{4,5})([A-Z]{0,3})\b/);
      if (!u) return null;
      return u[2].indexOf('F') === -1;            // 14400F, 13700KF, 265KF: no graphics
    }
    return null;
  }

  function inventoryGpus(ticket) {
    var inv = ticket && ticket.detectedSpecs && ticket.detectedSpecs.inventory;
    var d = (ticket && ticket.diagnostics) || {};
    var names = [];
    ((inv && inv.gpus) || []).forEach(function (g) { if (g && g.name) names.push(String(g.name)); });
    ((d.portScan && d.portScan.gpus) || []).forEach(function (g) { if (g && g.name && names.indexOf(String(g.name)) === -1) names.push(String(g.name)); });
    return names;
  }

  // The integrated-graphics line on page 1.
  function igpuInfo(ticket) {
    var specs = (ticket && ticket.specs) || {};
    var named = String(specs.igpu || '').trim();
    var seen = inventoryGpus(ticket).filter(isIntegratedName)[0] || null;
    var has = seen ? true : cpuHasIgpu(specs.cpu);
    if (named && /^(none|no|n\/?a|-+)$/i.test(named)) named = '';
    var name = named || (seen ? seen.replace(/\s*\(TM\)\s*/gi, ' ').replace(/\s+/g, ' ').trim() : '');
    if (has === true) {
      return { has: true, name: name || null,
        text: 'Supported — ' + (name ? name + ' in the CPU' : 'built into the CPU') + '; the PC can run without a graphics card.',
        serial: 'No serial — part of the CPU' };
    }
    if (has === false) {
      return { has: false, name: null, text: 'Not available — this CPU has no built-in graphics, so the PC needs its graphics card.', serial: 'Not applicable' };
    }
    return { has: null, name: named || null, text: named || '—', serial: named ? 'No serial — part of the CPU' : '—' };
  }

  // The build's graphics card, if it has one (specs or what Windows saw).
  function discreteGpu(ticket) {
    var specs = (ticket && ticket.specs) || {};
    var cards = inventoryGpus(ticket).filter(function (n) { return !isIntegratedName(n) && !/basic display|microsoft/i.test(n); });
    if (cards[0]) return cards[0];
    var g = String(specs.gpu || '').trim();
    // 1.23: "Radeon 760M" on an 8600G build is the CPU's own graphics, not a card.
    if (g && !/^(none|no|n\/?a|-+|integrated|igpu|onboard)/i.test(g) && !isIntegratedName(g)) return g;
    return null;
  }

  // Are the GPU temperature and clock really the graphics card's?
  //   { ok: true }                         — yes, or no way to tell
  //   { ok: false, chip, card, why }        — they came from the CPU's graphics
  function gpuReadingCheck(ticket) {
    var d = (ticket && ticket.diagnostics) || {};
    var over = (ticket && ticket.__overridden) || [];
    if (over.some(function (k) { return /^gpu(Temp|Clock)/.test(k); })) return { ok: true, overridden: true };
    var card = discreteGpu(ticket);
    var s = d.gpuSensor;
    if (s && s.name) {
      if (s.integrated && card) return { ok: false, chip: s.name, card: card, why: 'sensor' };
      return { ok: true, chip: s.name, tempSensor: s.tempSensor || null };
    }
    if (!card || (d.gpuTempMax == null && d.gpuClockMax == null)) return { ok: true };
    // Runs before 1.22 did not say which chip they read. The old reader took
    // the first chip LibreHardwareMonitor listed, and it lists AMD before
    // NVIDIA: on a Ryzen + NVIDIA PC that was the CPU's own Radeon.
    var igpu = inventoryGpus(ticket).filter(isIntegratedName)[0] || null;
    if (!igpu) return { ok: true };
    var log = Array.isArray(d.gpuClockLog) ? d.gpuClockLog.filter(function (v) { return typeof v === 'number'; }) : [];
    var flat = log.length >= 10 && (Math.max.apply(null, log) - Math.min.apply(null, log)) <= 25 && Math.max.apply(null, log) <= 1300;
    var firstGpu = null;
    (Array.isArray(d.consoleLog) ? d.consoleLog : []).some(function (l) {
      var txt = typeof l === 'string' ? l : (l && l.line) || '';
      if (txt.indexOf('[SENSORS]') === -1) return false;
      var m = txt.match(/\b(Gpu(?:Amd|Nvidia|Intel))\//);
      if (m) { firstGpu = m[1]; return true; }
      return false;
    });
    var igpuVendor = /radeon|amd/i.test(igpu) ? 'GpuAmd' : /intel/i.test(igpu) ? 'GpuIntel' : null;
    var cardVendor = /nvidia|geforce|rtx|gtx|quadro/i.test(card) ? 'GpuNvidia' : /radeon|\brx\b|amd/i.test(card) ? 'GpuAmd' : /arc|intel/i.test(card) ? 'GpuIntel' : null;
    var readIgpu = (firstGpu && igpuVendor && firstGpu === igpuVendor && cardVendor && cardVendor !== igpuVendor) || flat;
    if (!readIgpu) return { ok: true };
    return { ok: false, chip: igpu.replace(/\s*\(TM\)\s*/gi, ' ').replace(/\s+/g, ' ').trim(), card: card, why: firstGpu ? 'order' : 'flat' };
  }

  // Is the RAM running at the speed it is rated for (EXPO / XMP on)?
  function ramSpeedCheck(ticket) {
    var inv = ticket && ticket.detectedSpecs && ticket.detectedSpecs.inventory;
    var mods = (inv && inv.ramModules) || [];
    if (!mods.length) return null;
    var running = null;
    mods.forEach(function (m) {
      var v = Number(m.configuredMHz || m.speedMHz) || 0;
      if (v > 0 && (running == null || v < running)) running = v;
    });
    if (!running) return null;
    var rated = 0;
    var fromText = function (txt) {
      txt = String(txt || '');
      var m = txt.match(/\b(\d{4})\s*(?:MHz|MT\/?s)\b/i)
        || txt.match(/\bF[45]-(\d{4})/i)                  // G.Skill F5-6000J3636F32G
        || txt.match(/[A-Z](\d{4})C\d{2}/);               // Corsair …B6000C36
      var k = txt.match(/\bKF[45](\d{2})C\d{2}/i);       // Kingston FURY KF560C36 = 6000
      var v = m ? parseInt(m[1], 10) : (k ? parseInt(k[1], 10) * 100 : 0);
      return (v >= 2133 && v <= 10000) ? v : 0;
    };
    rated = fromText(ticket.specs && ticket.specs.ram);
    mods.forEach(function (m) {
      rated = Math.max(rated, fromText(m.partNumber), (Number(m.speedMHz) > running ? Number(m.speedMHz) : 0));
    });
    if (!rated) return { running: running, rated: null, ok: true };
    return { running: running, rated: rated, ok: rated <= running + 100 };
  }

  // "2 h 14 min" — the build-time line; null when the time cannot be right.
  var BUILD_TIME_MAX_MS = 16 * 3600 * 1000;
  function fmtBuildTime(ms) {
    if (!ms || ms < 60000 || ms > BUILD_TIME_MAX_MS) return null;
    var m = Math.round(ms / 60000), h = Math.floor(m / 60), mm = m % 60;
    return h ? h + ' h ' + (mm ? mm + ' min' : '') : mm + ' min';
  }

  function portIsAudio(p) { return /head|audio|jack|mic/i.test(String((p && p.label) || '')); }
  // A port result in words a technician can act on.
  function portWords(p) {
    var det = String((p && p.detail) || '');
    var rear = /back panel/i.test(det);
    det = det.replace(/\s*Windows lists this socket on the back panel[^.]*\./i, '').trim();
    var full = /not enough space|disk is full|space on the disk|test drive (is|was) full/i.test(det);
    if (full) det = 'Windows saw the drive in this port, but the test drive was full, so no data could be written.';
    return { detail: det, rear: rear && p.status === 'pass', full: full };
  }

  function n0(v) { return v == null ? '—' : Number(v).toLocaleString('en-US'); }
  function fmtDT(v) {
    try { return new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return String(v); }
  }

  // ─── The run chart: temperatures over the whole stress run ─────────────

  function downsample(arr, maxPts) {
    if (arr.length <= maxPts) return arr.slice();
    var out = [], step = arr.length / maxPts;
    for (var i = 0; i < maxPts; i++) {
      var a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step)), s = 0, c = 0;
      for (var j = a; j < b && j < arr.length; j++) { s += arr[j]; c++; }
      out.push(c ? s / c : arr[a]);
    }
    return out;
  }

  // series: [{ data, color, width, dash, label }]; bands: [{ from, to, label }]
  // as fractions of the run; limits: [{ value, color, label }].
  function lineChart(opts) {
    var W = 760, H = opts.height || 150, L = 34, R = W - 8, T = 16, B = H - 18;
    var all = [];
    opts.series.forEach(function (s) { all = all.concat(s.data); });
    (opts.limits || []).forEach(function (l) { all.push(l.value); });
    if (!all.length) return '';
    var lo = opts.min != null ? opts.min : Math.floor((Math.min.apply(null, all) - 4) / 10) * 10;
    var hi = opts.max != null ? opts.max : Math.ceil((Math.max.apply(null, all) + 4) / 10) * 10;
    if (hi - lo < 20) hi = lo + 20;
    var y = function (v) { return B - (v - lo) / (hi - lo) * (B - T); };
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" class="print-chart-svg" role="img" aria-label="' + esc(opts.aria || 'Chart') + '">';
    // phase bands
    (opts.bands || []).forEach(function (b, i) {
      var x1 = L + b.from * (R - L), x2 = L + b.to * (R - L);
      if (x2 - x1 < 2) return;
      svg += '<rect x="' + x1.toFixed(1) + '" y="' + T + '" width="' + (x2 - x1).toFixed(1) + '" height="' + (B - T) + '" fill="' + (b.fill || (i % 2 ? '#f4f4f6' : '#fbf3f6')) + '"/>';
      if (b.label && x2 - x1 > 40) svg += '<text x="' + ((x1 + x2) / 2).toFixed(1) + '" y="' + (T - 4) + '" text-anchor="middle" font-size="8.5" fill="#666">' + esc(b.label) + '</text>';
    });
    // grid
    var step = H < 100 ? 50 : (hi - lo) > 60 ? 20 : 10;
    for (var g = Math.ceil(lo / step) * step; g <= hi; g += step) {
      svg += '<line x1="' + L + '" y1="' + y(g).toFixed(1) + '" x2="' + R + '" y2="' + y(g).toFixed(1) + '" stroke="#e6e6e6" stroke-width="0.6"/>' +
        '<text x="' + (L - 4) + '" y="' + (y(g) + 3).toFixed(1) + '" text-anchor="end" font-size="8" fill="#888">' + g + (opts.unit || '') + '</text>';
    }
    (opts.limits || []).forEach(function (l) {
      svg += '<line x1="' + L + '" y1="' + y(l.value).toFixed(1) + '" x2="' + R + '" y2="' + y(l.value).toFixed(1) + '" stroke="' + l.color + '" stroke-width="0.9" stroke-dasharray="5,3"/>' +
        '<text x="' + (R - 2) + '" y="' + (y(l.value) - 3).toFixed(1) + '" text-anchor="end" font-size="7.5" fill="' + l.color + '">' + esc(l.label) + '</text>';
    });
    opts.series.forEach(function (s) {
      if (s.data.length < 2) return;
      var pts = downsample(s.data, 380);
      var path = pts.map(function (v, i) {
        return (i ? 'L' : 'M') + (L + i / (pts.length - 1) * (R - L)).toFixed(1) + ',' + y(v).toFixed(1);
      }).join('');
      svg += '<path d="' + path + '" fill="none" stroke="' + s.color + '" stroke-width="' + (s.width || 1.4) + '" stroke-linejoin="round"' + (s.dash ? ' stroke-dasharray="' + s.dash + '"' : '') + '/>';
    });
    // time axis
    if (opts.minutes) {
      var every = opts.minutes > 90 ? 20 : opts.minutes > 40 ? 10 : 5;
      for (var t = 0; t <= opts.minutes + 0.01; t += every) {
        var x = L + t / opts.minutes * (R - L);
        svg += '<text x="' + x.toFixed(1) + '" y="' + (B + 12) + '" text-anchor="middle" font-size="8" fill="#888">' + t + (t === 0 ? ' min' : '') + '</text>';
      }
    }
    svg += '<line x1="' + L + '" y1="' + B + '" x2="' + R + '" y2="' + B + '" stroke="#bbb" stroke-width="0.8"/>';
    return svg + '</svg>';
  }

  function legend(items) {
    return '<div class="print-chart-legend">' + items.map(function (i) {
      return '<span><i style="background:' + i.color + (i.dash ? ';background:repeating-linear-gradient(90deg,' + i.color + ' 0 4px,transparent 4px 7px)' : '') + '"></i>' + esc(i.label) + '</span>';
    }).join('') + '</div>';
  }

  // ─── What needs doing before handover ──────────────────────────────────
  // Each item: { level: 'fail' | 'retest' | 'check', test, found, fix }.
  //   fail   — a test failed: fix, then run it again (stamp: QC FAILED)
  //   retest — not measured, or measured wrongly (stamp: RE-TEST NEEDED)
  //   check  — passed, but look at this before handover

  // ─── Main populate ────────────────────────────────────────────────────

  function populate(ticket, settings) {
    settings = settings || {};
    var d = ticket.diagnostics || {};
    var specs = ticket.specs || {};
    var items = [];
    var add = function (level, test, found, fix) { items.push({ level: level, test: test, found: found, fix: fix }); };

    // ── Checklist (a failed port test outranks a tick) ──
    var ports = Array.isArray(d.casePorts) ? d.casePorts.filter(function (p) { return p && (p.status === 'pass' || p.status === 'fail'); }) : [];
    var usbFailed = ports.filter(function (p) { return !portIsAudio(p) && p.status === 'fail'; });
    var audioFailed = ports.filter(function (p) { return portIsAudio(p) && p.status === 'fail'; });
    var checklist = checklistItems(ticket);
    checklist.forEach(function (c) {
      if (c.label.indexOf('USB Ports') !== -1 && usbFailed.length) { c.checked = false; c.note = usbFailed.map(function (p) { return p.label; }).join(', ') + ' failed'; }
      if (c.label.indexOf('Audio Port') !== -1 && audioFailed.length) { c.checked = false; c.note = audioFailed.map(function (p) { return p.label; }).join(', ') + ' failed'; }
    });
    var qcContainer = $('print-checklist-container');
    if (qcContainer) {
      qcContainer.innerHTML = checklist.map(function (item) {
        return '<div class="print-chk-item' + (item.checked ? '' : ' is-open') + '"><span class="pci-mark">' + (item.checked ? '✔' : '✖') + '</span><span>' + esc(item.label) +
          (item.note ? ' <em>(' + esc(item.note) + ')</em>' : '') + '</span></div>';
      }).join('');
    }
    var openChecks = checklist.filter(function (c) { return !c.checked && !c.note; });

    // ── Warm build-time note (page 1) ──
    // Shown only when the technician ran the build timer and stopped it. The
    // phrase is chosen from the ticket id so a reprint always reads the same.
    // 1.22: "2 h 14 min", and nothing at all when the time cannot be a build
    // (a timer left running for days).
    (function () {
      var vf = specs.__verify || {};
      var note = $('print-craft-note'), txt = $('print-craft-text');
      if (!note || !txt) return;
      var human = vf.buildFinishedAt ? fmtBuildTime(vf.buildDurationMs) : null;
      if (!human) { note.style.display = 'none'; return; }
      var phrases = [
        'Masterfully crafted with the utmost care in ' + human + '.',
        'Hand-assembled and quality-checked in ' + human + '.',
        'Built with precision — every cable and screw set in ' + human + '.',
        'Assembled with care and attention to detail in ' + human + '.',
        'Your machine was brought to life in ' + human + ', then rigorously tested.'
      ];
      var h = 0, id = ticket.id || '';
      for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) & 0xffffffff;
      txt.textContent = phrases[Math.abs(h) % phrases.length];
      note.style.display = '';
    })();

    // ── Header ──
    var shortId = ticket.id.slice(-6).toUpperCase();
    setText('print-ticket-id', shortId);
    setAllByClass('print-ticket-id-echo', shortId);
    // Job type comes from the ticket's Type field (set at creation).
    var jobTypeLabel = ticket.type === 'build' ? 'New PC Build'
      : ticket.type === 'repair' ? 'Service / Repair'
      : (ticket.type || 'PC Assembly');
    setText('print-build-type', jobTypeLabel);
    setText('print-date', new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }));
    setText('print-tech', ticket.technician || '--');
    setText('print-shop-contact', settings.shopContact || '');

    // ── Customer & Job ──
    var STATUS_WORDS = { completed: 'Completed', qc_testing: 'QC testing', building: 'Being built', awaiting: 'Awaiting parts', delivered: 'Handed over', testing: 'Testing' };
    setText('print-customer-name', ticket.customerName || '--');
    setText('print-job-type', jobTypeLabel);
    setText('print-status', STATUS_WORDS[ticket.status] || ticket.status || '--');
    setText('print-created-at', fmtDate(ticket.createdAt));
    setText('print-deadline', fmtDate(ticket.deadline));
    setText('print-completed-at', fmtDate(ticket.completedAt));

    // ── Windows ──
    // 1.22: the bench saves the state as specs.windowsActivationState; the
    // report read two fields that are never written, so it always said "--".
    setText('print-win-status', specs.windowsActivationState || ticket.windowsActivation || d.windowsActivation || '--');
    // The customer's copy gets a MASKED key (it is transferable and the sheet
    // is photographed at handover); the full key stays on the ticket.
    var _rawKey = String((specs && specs.windowsKey) || '').trim();
    var _hasKey = _rawKey && _rawKey !== '--';
    var _maskedKey = '--';
    if (_hasKey) {
      _maskedKey = _rawKey.length > 8
        ? '•••••-•••••-•••••-•••••-' + _rawKey.slice(-5)
        : '••••• (on file)';
    }
    setText('print-win-key', _maskedKey);
    var _keyNote = $('print-win-key-note');
    if (_keyNote) _keyNote.style.display = _hasKey ? '' : 'none';
    if (/not activated/i.test(String(specs.windowsActivationState || ''))) {
      add('check', 'Windows', 'Windows is not activated on this PC.', 'Activate Windows (Settings → System → Activation), then capture the bench again.');
    }

    // ── Hardware Specs ──
    var cleanName = (typeof window !== 'undefined' && window.NeoQcMatcher && window.NeoQcMatcher.cleanName)
      ? window.NeoQcMatcher.cleanName : function (s) { return s; };
    var ig = igpuInfo(ticket);
    setText('print-spec-cpu', cleanName(specs.cpu) || '--');
    setText('print-spec-igpu', ig.text);
    setText('print-serial-igpu', ig.serial);
    var igRow = $('print-spec-igpu-row');
    if (igRow) igRow.classList.toggle('is-yes', ig.has === true);
    setText('print-spec-gpu', cleanName(specs.gpu) || (ig.has ? 'None — uses the CPU’s built-in graphics' : '--'));
    setText('print-spec-ram', cleanName(specs.ram) || '--');
    setText('print-spec-storage', cleanName(specs.storage) || '--');
    setText('print-spec-mobo', cleanName(specs.mobo || specs.motherboard) || '--');
    setText('print-spec-cooler', cleanName(specs.cooler || specs.coolerModel) || '--');
    setText('print-spec-psu', cleanName(specs.psu) || '--');
    setText('print-spec-case', cleanName(specs.case || specs.cabinet) || '--');

    var partSerials = reportSerials(ticket);
    SERIAL_ROWS.forEach(function (r) {
      setText('print-serial-' + r.row, partSerials[r.row].join(', ') || '—');
    });

    var missingParts = '';
    if (ticket.missingComponents) {
      if (typeof window !== 'undefined' && window.NeoQcFormatMissing) {
        missingParts = window.NeoQcFormatMissing(ticket.missingComponents);
      } else {
        missingParts = typeof ticket.missingComponents === 'string'
          ? ticket.missingComponents
          : JSON.stringify(ticket.missingComponents);
      }
    }
    missingParts = missingParts || ticket.missingParts || ticket.pendingParts || '';
    if (missingParts && $('print-missing-parts')) {
      setText('print-missing-parts-text', missingParts);
      show('print-missing-parts');
    }

    // ── Thresholds (shop QC policy, from settings) ──
    var cpuThresh = settings.cpuMaxTemp || 85;
    var gpuThresh = settings.gpuMaxTemp || 80;
    var cbMode = d.cinebenchMode === 'single' ? 'single' : 'multi';
    if (!d.cinebenchMode && d.cinebench != null && d.cinebench < 4000) cbMode = 'single';
    var cbThresh = cbMode === 'single'
      ? (settings.minCinebenchSingle || 1500)
      : (settings.minCinebench || 10000);
    var fmThresh = settings.minFurmark || 5000;
    // 1.23 — the SSD is held to ITS OWN speeds (shared/ssd-spec.js): its rating
    // when known, else its generation (SATA / Gen 3 / 4 / 5), else Settings.
    // Before this a healthy Gen 3 or SATA drive failed the one flat minimum.
    // (Settings saves the read minimum as minSsdSpeed; the report used to read
    // minSsdRead, so it always used 3,000.)
    var SsdSpec = (typeof window !== 'undefined' && window.NeoSsdSpec) ? window.NeoSsdSpec
      : (typeof require === 'function' ? (function () { try { return require('./shared/ssd-spec.js'); } catch (e) { return null; } })() : null);
    // The drive whose speeds are on the report (the first one benchmarked):
    // its size decides the minimum too (1.23.2, 500 / 512 GB drives).
    var benchRows = Array.isArray(d.driveBenchmarks) ? d.driveBenchmarks : [];
    var firstRow = benchRows.find ? benchRows.find(function (r) { return r && r.verdict !== 'RUN FAILED'; }) : null;
    var ssdMin = SsdSpec ? SsdSpec.minimums({ name: specs.storage, online: specs.__ssdSpec || null, health: d.ssdHealth || null,
      driveSizeGB: firstRow && firstRow.sizeGB, settings: settings }) : null;
    var readThresh = ssdMin ? ssdMin.read : (settings.minSsdRead || settings.minSsdSpeed || 3000);
    var writeThresh = ssdMin ? ssdMin.write : (settings.minSsdWrite || 2500);

    // ── The run, in one line ──
    var runs = Array.isArray(ticket.stressLog) ? ticket.stressLog : [];
    var lastRun = runs.length ? runs[runs.length - 1] : null;
    var br = d.benchRun || null;
    (function () {
      var el = $('print-run-line');
      if (!el) return;
      var bits = [];
      var from = (br && br.startedAt) || (lastRun && lastRun.startedAt);
      var to = (br && br.finishedAt) || (lastRun && lastRun.finishedAt);
      if (from) bits.push('<b>Last run</b> ' + esc(fmtDT(from)) + (to ? ' – ' + esc(new Date(to).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })) : ''));
      if (lastRun && lastRun.durationSec) bits.push(Math.round(lastRun.durationSec / 60) + ' min');
      if (br && (br.by || br.pc)) bits.push('by ' + esc(br.by || '—') + (br.pc ? ' on ' + esc(br.pc) : ''));
      if (runs.length > 1) bits.push(runs.length + ' runs, ' + Math.round((ticket.stressTotalSec || 0) / 60) + ' min under load in all');
      el.innerHTML = bits.join(' · ');
      el.classList.toggle('hidden', !bits.length);
    })();

    // ── Thermals ──
    var gcheck = gpuReadingCheck(ticket);
    var cpuMin = d.cpuTempMin != null ? d.cpuTempMin : null;
    var cpuMax = d.cpuTempMax != null ? d.cpuTempMax : null;
    var cpuAvg = d.cpuTempAvg != null ? d.cpuTempAvg : null;
    var gpuMin = gcheck.ok && d.gpuTempMin != null ? d.gpuTempMin : null;
    var gpuMax = gcheck.ok && d.gpuTempMax != null ? d.gpuTempMax : null;
    var gpuAvg = gcheck.ok && d.gpuTempAvg != null ? d.gpuTempAvg : null;

    var cpuPass = cpuMax !== null ? cpuMax <= cpuThresh : null;
    var gpuPass = gpuMax !== null ? gpuMax <= gpuThresh : null;
    var ramPass = d.ramStress === 'passed' || d.ramStress === true;
    var nmChip = '<span class="print-nm-chip">NOT MEASURED</span>';
    var wrongChip = '<span class="print-nm-chip is-wrong">RE-TEST</span>';
    var res = function (pass) { return pass === null ? nmChip : badge(pass); };
    var trow = function (name, sub, a, b, c, limit, result) {
      return '<tr><td><strong>' + esc(name) + '</strong>' + (sub ? '<div class="ptm-sub">' + sub + '</div>' : '') + '</td>' +
        '<td>' + a + '</td><td>' + b + '</td><td>' + c + '</td><td>' + limit + '</td><td>' + result + '</td></tr>';
    };
    var trowWide = function (name, sub, detail, limit, result) {
      return '<tr><td><strong>' + esc(name) + '</strong>' + (sub ? '<div class="ptm-sub">' + sub + '</div>' : '') + '</td>' +
        '<td colspan="3">' + detail + '</td><td>' + limit + '</td><td>' + result + '</td></tr>';
    };
    // 9 Dec 2026 (security): readings come from the cloud ticket, which any staff
    // account can write, so they are escaped like text before going into the table.
    var deg = function (v) { return v == null ? '—' : esc(v) + ' °C'; };
    var mhz = function (v) { return v == null ? '—' : n0(v) + ' MHz'; };
    var thermal = [];
    thermal.push(trow('CPU temperature', 'whole stress run' + (d.cpuPower && d.cpuPower.max ? ' · up to ' + esc(d.cpuPower.max) + ' W' : ''),
      deg(cpuMin), deg(cpuAvg), deg(cpuMax), '≤ ' + esc(cpuThresh) + ' °C', res(cpuPass)));
    var gpuName = (d.gpuSensor && d.gpuSensor.name) || discreteGpu(ticket) || '';
    if (gcheck.ok) {
      var gl = d.gpuUnderLoad || {};
      var gsub = 'under FurMark' + (gpuName ? ' · ' + esc(String(gpuName).replace(/\s*\(TM\)\s*/gi, ' ')) : '') +
        (d.gpuSensor && d.gpuSensor.tempSensor ? ' · ' + esc(String(d.gpuSensor.tempSensor).toLowerCase()) + ' sensor' : '');
      thermal.push(trow('GPU temperature', gsub, deg(gpuMin), deg(gpuAvg), deg(gpuMax), '≤ ' + esc(gpuThresh) + ' °C', res(gpuPass)));
      if (d.cpuClockMax != null) thermal.push(trow('CPU clock', 'fastest core', mhz(d.cpuClockMin), mhz(d.cpuClockAvg), mhz(d.cpuClockMax), '—', '<span class="ptm-sub">info</span>'));
      if (d.gpuClockMax != null) {
        var extra = [];
        if (gl.load && gl.load.avg != null) extra.push('load ' + esc(gl.load.avg) + '%');
        if (gl.power && gl.power.avg != null) extra.push(esc(gl.power.avg) + ' W');
        thermal.push(trow('GPU core clock', 'under FurMark' + (extra.length ? ' · ' + extra.join(' · ') : ''), mhz(d.gpuClockMin), mhz(d.gpuClockAvg), mhz(d.gpuClockMax), '—', '<span class="ptm-sub">info</span>'));
      }
    } else {
      thermal.push(trowWide('GPU temperature', 'under FurMark',
        '<span class="ptm-warn">Not shown: these readings came from ' + esc(gcheck.chip) + ' (built into the CPU), not the ' + esc(gcheck.card) + '.</span>',
        '≤ ' + esc(gpuThresh) + ' °C', wrongChip));
      if (d.cpuClockMax != null) thermal.push(trow('CPU clock', 'fastest core', mhz(d.cpuClockMin), mhz(d.cpuClockAvg), mhz(d.cpuClockMax), '—', '<span class="ptm-sub">info</span>'));
      add('retest', 'GPU temperature and clock', 'This run read ' + gcheck.chip + ', the graphics built into the CPU, instead of the ' + gcheck.card +
        (d.gpuClockMax != null ? ' (a flat ' + d.gpuClockMax + ' MHz the whole run)' : '') + '.',
        gcheck.why === 'sensor'
          ? 'The sensor reader did not see the graphics card: check its driver is installed and the monitor is plugged into the card, then run the stress test or Neo Forge → GPU FurMark again.'
          : 'Update Neo Service to 1.22 or later (it reads the graphics card), then run the stress test or Neo Forge → GPU FurMark again.');
    }
    // RAM: its own test, or (runs before 1.22) its line in the run's log.
    // 1.23: an owner's correction (Owner tools → RAM result) wins over both.
    var ramOver = ((ticket && ticket.__overridden) || []).some(function (k) { return k === 'ramStress' || k === 'ramDetail'; });
    var rt = ramOver ? null : (d.ramTest || null);
    if (!rt && !ramOver && Array.isArray(d.consoleLog)) {
      var lineOf = function (l) { return typeof l === 'string' ? l : (l && l.line) || ''; };
      var target = null, doneL = null;
      d.consoleLog.forEach(function (l) {
        var t2 = lineOf(l), m;
        if ((m = t2.match(/RAM stress test \(target ~(\d+) MB/))) target = parseInt(m[1], 10);
        if ((m = t2.match(/RAM stress complete: (\d+) MB tested, (\d+) pass\(es\), (\d+) fault/))) doneL = m;
      });
      if (doneL) rt = { passed: parseInt(doneL[3], 10) === 0, allocatedMB: parseInt(doneL[1], 10), targetMB: target,
        passes: parseInt(doneL[2], 10), faults: parseInt(doneL[3], 10), seconds: null, fromLog: true };
    }
    var p95 = d.prime95;
    var p95Ran = !!(p95 && p95.overallResult && p95.overallResult !== 'not-run');
    if (rt && rt.error) {
      thermal.push(trowWide('RAM test', 'write and verify', esc('Could not run: ' + rt.error), 'Must pass', badge(false)));
      add('fail', 'RAM test', 'The RAM test could not run: ' + rt.error + '.', 'Close other programs and run the stress test again; if it repeats, test the sticks one at a time.');
    } else if (rt && rt.allocatedMB != null) {
      var ramTxt = n0(rt.allocatedMB) + ' MB' + (rt.targetMB && rt.targetMB > rt.allocatedMB ? ' of ' + n0(rt.targetMB) + ' MB' : '') + ' written and checked' +
        (rt.passes != null ? ', ' + rt.passes + ' passes' : '') + ', ' + (rt.faults || 0) + ' error' + (rt.faults === 1 ? '' : 's') +
        (rt.seconds ? ' in ' + Math.round(rt.seconds / 60) + ' min' : '');
      thermal.push(trowWide('RAM test', 'write and verify', esc(ramTxt), 'Must pass', badge(!!rt.passed)));
      if (!rt.passed) add('fail', 'RAM test', (rt.faults || 0) + ' memory error(s) while writing and checking ' + n0(rt.allocatedMB) + ' MB.',
        'Reseat the RAM, turn EXPO/XMP off and test again; if errors repeat, test each stick alone and replace the faulty one.');
    } else if (d.ramStress !== undefined && (ramOver || !(p95Ran && /^Prime95/.test(String(d.ramDetail || ''))))) {
      thermal.push(trowWide('RAM test', 'write and verify', esc(d.ramDetail || String(d.ramStress)), 'Must pass', badge(ramPass)));
      if (!ramPass) add('fail', 'RAM test', String(d.ramDetail || 'The RAM test failed.'), 'Reseat the RAM and run the stress test again; test each stick alone if it repeats.');
    }
    var p95Pass = null;
    if (p95Ran) {
      p95Pass = p95.overallResult === 'pass';
      var errCount = (p95.workers || []).reduce(function (s, w) { return s + (w.errors || 0); }, 0);
      var warnCount = (p95.workers || []).reduce(function (s, w) { return s + (w.roundingWarnings || 0); }, 0);
      var p95Txt = (p95.durationActualSec ? Math.round(p95.durationActualSec / 60) + ' min' : '') +
        (p95.workerCount || (p95.workers || []).length ? ', ' + (p95.workerCount || (p95.workers || []).length) + ' workers' : '') +
        ', ' + errCount + ' error' + (errCount === 1 ? '' : 's') + ', ' + warnCount + ' warning' + (warnCount === 1 ? '' : 's') +
        (p95.overallResult === 'aborted' ? ' — stopped early' : '');
      thermal.push(trowWide('Prime95 Blend', 'CPU + RAM torture test', esc(p95Txt.replace(/^, /, '')), 'Must pass', badge(p95Pass)));
      if (!p95Pass) {
        add('fail', 'Prime95 Blend (CPU + RAM)', p95.overallResult === 'aborted' ? 'Prime95 stopped before the end.' :
          errCount + ' calculation error(s): the CPU or RAM made a mistake under load.' + ((p95.errorSummary || [])[0] ? ' ' + p95.errorSummary[0] : ''),
          'Check CPU temperature and cooler contact, load BIOS defaults (EXPO/XMP off, no undervolt), reseat the RAM, then run the stress test again.');
      }
    }
    if ($('print-thermal-body')) $('print-thermal-body').innerHTML = thermal.join('');
    if (cpuPass === false) add('fail', 'CPU temperature', 'Reached ' + cpuMax + ' °C under load; the QC limit is ' + cpuThresh + ' °C.',
      'Check the cooler is seated with paste and its fans run (pump on an AIO); improve case airflow; then run the stress test again.');
    if (gpuPass === false) add('fail', 'GPU temperature', 'Reached ' + gpuMax + ' °C under FurMark; the QC limit is ' + gpuThresh + ' °C.',
      'Check the card’s fans spin, nothing blocks its intake, and the case fans push air through; then run Neo Forge → GPU FurMark again.');
    if (cpuMax === null) add('retest', 'CPU temperature', 'No CPU temperature was recorded.', 'Run Neo Service as administrator (it needs the sensor driver), then run the stress test again.');
    if (gcheck.ok && gpuMax === null && discreteGpu(ticket)) add('retest', 'GPU temperature', 'No GPU temperature was recorded.', 'Run the stress test or Neo Forge → GPU FurMark again.');

    // ── The run chart ──
    (function () {
      var box = $('print-run-chart');
      if (!box) return;
      var cpuLog = (d.cpuTempLog || []).filter(function (v) { return typeof v === 'number'; });
      var gpuLog = gcheck.ok ? (d.gpuTempLog || []).filter(function (v) { return typeof v === 'number'; }) : [];
      if (cpuLog.length < 2 && gpuLog.length < 2) { box.classList.add('hidden'); return; }
      var rp = d.runPhases && Array.isArray(d.runPhases.list) ? d.runPhases : null;
      var total = rp && rp.samples ? rp.samples : Math.max(cpuLog.length, gpuLog.length);
      var NAMES = { cinebench: 'Cinebench', ssd: 'SSD test', stress: 'Stress: Prime95 + RAM + FurMark', furmark: 'FurMark' };
      var bands = rp ? rp.list.filter(function (p) { return p.name !== 'furmark'; }).map(function (p) {
        return { from: Math.max(0, p.from / total), to: Math.min(1, p.to / total), label: NAMES[p.name] || p.name };
      }) : [];
      var minutes = (lastRun && lastRun.durationSec) ? Math.round(lastRun.durationSec / 60) : null;
      var series = [];
      if (cpuLog.length > 1) series.push({ data: cpuLog, color: '#E7014E', width: 1.5 });
      if (gpuLog.length > 1) series.push({ data: gpuLog, color: '#222', width: 1.3 });
      var limits = [{ value: cpuThresh, color: '#E7014E', label: 'CPU limit ' + cpuThresh + ' °C' }];
      if (gpuLog.length > 1 && gpuThresh !== cpuThresh) limits.push({ value: gpuThresh, color: '#222', label: 'GPU limit ' + gpuThresh + ' °C' });
      var html = '<div class="print-chart-head"><span>Temperatures over the run</span>' +
        legend([{ color: '#E7014E', label: 'CPU °C' }].concat(gpuLog.length > 1 ? [{ color: '#222', label: 'GPU °C' }] : []).concat([{ color: '#999', label: 'QC limit', dash: true }])) + '</div>' +
        lineChart({ series: series, bands: bands, limits: limits, minutes: minutes, unit: '°', height: 150, aria: 'CPU and GPU temperature over the stress run' });
      var cl = (d.cpuLoadLog || []).filter(function (v) { return typeof v === 'number'; });
      var gld = gcheck.ok ? (d.gpuLoadLog || []).filter(function (v) { return typeof v === 'number'; }) : [];
      if (cl.length > 1 || gld.length > 1) {
        var ls = [];
        if (cl.length > 1) ls.push({ data: cl, color: '#E7014E', width: 1.1 });
        if (gld.length > 1) ls.push({ data: gld, color: '#222', width: 1.1 });
        html += '<div class="print-chart-head is-sub"><span>How hard the parts worked (load %)</span></div>' +
          lineChart({ series: ls, bands: bands.map(function (b) { return { from: b.from, to: b.to }; }), min: 0, max: 100, unit: '%', height: 64, aria: 'CPU and GPU load over the run' });
      }
      if (!rp) html += '<div class="print-chart-note">This run is from before Neo Service 1.22, so its phases are not marked.</div>';
      box.innerHTML = html;
      box.classList.remove('hidden');
    })();

    // ── Benchmarks ──
    var cb = d.cinebench != null ? d.cinebench : (d.cinebenchScore != null ? d.cinebenchScore : null);
    var fm = d.furmark != null ? d.furmark : (d.furmarkScore != null ? d.furmarkScore : null);
    var ssdR = d.ssdRead != null ? d.ssdRead : null;
    var ssdW = d.ssdWrite != null ? d.ssdWrite : null;
    var cbPass = cb !== null ? cb >= cbThresh : null;
    var fmPass = fm !== null ? fm >= fmThresh : null;
    // Within 3% of the minimum meets it, as the SSD grade below has since 1.22.
    var ssdTol = SsdSpec && SsdSpec.TOLERANCE != null ? SsdSpec.TOLERANCE : 0;
    var readPass = ssdR !== null ? ssdR >= readThresh * (1 - ssdTol) : null;
    var writePass = ssdW !== null ? ssdW >= writeThresh * (1 - ssdTol) : null;
    var margin = function (v, min) {
      if (v == null || !min) return '—';
      var r = v / min;
      return r >= 1.5 ? r.toFixed(1) + '×' : (r >= 1 ? '+' : '−') + Math.abs(Math.round((r - 1) * 100)) + '%';
    };
    var brow = function (name, sub, val, min, pass, measured, minimum) {
      return '<tr><td><strong>' + esc(name) + '</strong>' + (sub ? '<div class="ptm-sub">' + esc(sub) + '</div>' : '') + '</td><td><b>' + val + '</b></td><td>' + min + '</td><td>' +
        (pass === null ? '—' : margin(measured, minimum)) + '</td><td>' + res(pass) + '</td></tr>';
    };
    var fs = d.furmarkSettings || null;
    var benches = [
      brow('Cinebench R23', cbMode === 'single' ? 'CPU, one core' : 'CPU, all cores', cb !== null ? n0(cb) + ' pts' : '—', '≥ ' + n0(cbThresh) + ' pts', cbPass, cb, cbThresh),
      brow('FurMark 2', 'GPU' + (fs ? ', ' + fs.width + '×' + fs.height + ', ' + Math.round((fs.seconds || 0) / 60) + ' min' : ''), fm !== null ? n0(fm) + ' pts' : '—', '≥ ' + n0(fmThresh) + ' pts', fmPass, fm, fmThresh),
      brow('SSD sequential read', 'main drive', ssdR !== null ? n0(ssdR) + ' MB/s' : '—', '≥ ' + n0(readThresh) + ' MB/s', readPass, ssdR, readThresh),
      brow('SSD sequential write', 'main drive', ssdW !== null ? n0(ssdW) + ' MB/s' : '—', '≥ ' + n0(writeThresh) + ' MB/s', writePass, ssdW, writeThresh)
    ];
    if ($('print-bench-body')) $('print-bench-body').innerHTML = benches.join('');
    if (cbPass === false) add('fail', 'Cinebench R23', n0(cb) + ' pts, below the ' + n0(cbThresh) + ' pts minimum.', 'Check CPU temperature and power limits in the BIOS, close background programs, then run Neo Forge → CPU Cinebench again.');
    if (fmPass === false) add('fail', 'FurMark', n0(fm) + ' pts, below the ' + n0(fmThresh) + ' pts minimum.', 'Check the monitor is plugged into the graphics card (not the motherboard), the GPU driver is installed and the card has both power cables; then run Neo Forge → GPU FurMark.');
    if (ssdMin && ssdMin.note && (ssdR !== null || ssdW !== null)) add('check', 'SSD slot', ssdMin.note, 'Move the drive to the M.2 slot wired to the CPU (usually the top one), then run Neo Forge → SSD speed.');
    if (readPass === false || writePass === false) add('fail', 'SSD speed', 'Read ' + n0(ssdR) + ' MB/s, write ' + n0(ssdW) + ' MB/s; the minimum ' +
        (ssdMin && ssdMin.gen != null ? 'for this ' + ssdMin.label + ' drive ' : '') + 'is ' + n0(readThresh) + ' / ' + n0(writeThresh) + ' MB/s' +
        (ssdMin && ssdMin.rated ? ' (' + Math.round(SsdSpec.READ_SHARE * 100) + '% / ' + Math.round(SsdSpec.WRITE_SHARE * 100) + '% of its rated ' + n0(ssdMin.rated.read) + ' / ' + n0(ssdMin.rated.write) + ')' : '') + '.',
      'Put the drive in the M.2 slot wired to the CPU with its heatsink, update its firmware, then run Neo Forge → SSD speed.');
    if (cb === null && ticket.type === 'build') add('retest', 'Cinebench R23', 'No score was recorded.', 'Run Neo Forge → CPU Cinebench (about 10 minutes).');
    if (fm === null && ticket.type === 'build' && discreteGpu(ticket)) add('retest', 'FurMark', 'No score was recorded.', 'Run Neo Forge → GPU FurMark.');

    // ── SSD deep-dive (identity + PCIe link + generation-aware grade) ──
    // (`global` here is this file's own wrapper argument, not Node's global, so
    // outside the app window the grader is loaded the way SsdSpec is above.)
    var grader = (typeof window !== 'undefined' && window.NeoQcSsdGrade) ? window.NeoQcSsdGrade
      : (typeof require === 'function' ? (function () { try { return require('./ssd-grading.js'); } catch (e) { return null; } })() : null);
    var ssdAlone = firstRow ? (firstRow.alone === true ? true : false) : null;
    var ssdH = d.ssdHealth;
    if (ssdH && !ssdH.error) {
      show('print-ssd-health-section');
      setText('print-ssd-model', ssdH.model || '—');
      setText('print-ssd-size', ssdH.sizeGB ? ssdH.sizeGB + ' GB' : (ssdH.size ? Math.round(ssdH.size / 1e9) + ' GB' : '—'));
      var busLabel = ssdH.busType ? (ssdH.mediaType || 'SSD') + ' · ' + ssdH.busType : (ssdH.mediaType || '—');
      setText('print-ssd-type', busLabel);
      setText('print-ssd-firmware', ssdH.firmwareVersion || '—');
      setText('print-ssd-serial', ssdH.serialNumber || '—');
      var grade = grader ? grader.grade(ssdH, ssdR, ssdW, { alone: ssdAlone, min: ssdMin }) : null;
      setText('print-ssd-class', grade ? grade.classLabel : (ssdH.mediaType || '—'));
      var pcieText = '—';
      if (ssdH.pcieCurrentGen) {
        pcieText = 'Gen ' + ssdH.pcieCurrentGen + ' × ' + (ssdH.pcieCurrentWidth || '?');
        if (ssdH.pcieMaxGen && ssdH.pcieMaxGen > ssdH.pcieCurrentGen) pcieText += '  (max Gen ' + ssdH.pcieMaxGen + ')';
      } else if (ssdH.busType === 'SATA' || (ssdH.mediaType && ssdH.mediaType === 'SSD' && !ssdH.pcieCurrentGen)) {
        pcieText = 'SATA link (no PCIe reporting)';
      }
      setText('print-ssd-pcie', pcieText);
      setText('print-ssd-expected', ssdH.expectedMBps ? '~' + n0(ssdH.expectedMBps) + ' MB/s' : '—');
      setText('print-ssd-mread', ssdR != null ? n0(ssdR) + ' MB/s' : 'not measured');
      setText('print-ssd-mwrite', ssdW != null ? n0(ssdW) + ' MB/s' : 'not measured');
      setText('print-ssd-health', ssdH.healthStatus || '—');
      setText('print-ssd-life', ssdH.lifeRemaining != null ? ssdH.lifeRemaining + '%' : '—');
      var hoursText = '—';
      if (ssdH.powerOnHours != null && ssdH.powerOnHours > 0) {
        hoursText = n0(ssdH.powerOnHours) + ' hrs';
        if (ssdH.powerOnHoursSource === 'StorageNode(NVMe log 0x02)') hoursText += ' (NVMe log)';
      } else if (ssdH.powerOnHoursSource === 'not-exposed') {
        hoursText = 'Not reported by the drive';
      }
      setText('print-ssd-hours', hoursText);
      setText('print-ssd-rerr', ssdH.readErrors != null ? n0(ssdH.readErrors) : '—');
      setText('print-ssd-werr', ssdH.writeErrors != null ? n0(ssdH.writeErrors) : '—');
      if (grade && $('print-ssd-verdict-box')) {
        var badgeEl = $('print-ssd-verdict-badge');
        var summaryEl = $('print-ssd-verdict-summary');
        var lvl = grade.readVerdict == null ? 'none' : grade.level;
        var cls2 = lvl === 'pass' ? 'pass' : lvl === 'slight' ? 'mixed' : lvl === 'below' ? 'below' : 'mixed';
        var txt2 = lvl === 'pass' ? '✓ AT SPEC' : lvl === 'slight' ? '~ SLIGHTLY LOW' : lvl === 'below' ? '✗ BELOW SPEC' : '— NOT GRADED';
        if (badgeEl) { badgeEl.className = 'print-ssd-verdict-badge ' + cls2; badgeEl.textContent = txt2; }
        var pct = function (p) { return (p >= 0 ? '+' : '−') + Math.abs(p) + '%'; };
        var summary = grade.readOK
          ? 'Read ' + n0(ssdR) + ' MB/s against a ~' + n0(grade.readOK) + ' MB/s floor (' + pct(grade.readPct) + '), write ' + n0(ssdW) + ' MB/s against ~' + n0(grade.writeOK) + ' (' + pct(grade.writePct) + ') for a ' + grade.classLabel + ' drive.'
          : 'For a ' + grade.classLabel + ' drive.';
        if (summaryEl) summaryEl.textContent = summary;
        var reasonsEl = $('print-ssd-reasons');
        if (reasonsEl) reasonsEl.innerHTML = (grade.reasons || []).map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('');
        // (not when "SSD speed" above already failed: one line per problem)
        if ((lvl === 'slight' || lvl === 'below') && readPass !== false && writePass !== false) {
          add('check', 'SSD speed for its class', 'Read ' + n0(ssdR) + ' / write ' + n0(ssdW) + ' MB/s, under the usual ' + n0(grade.readOK) + ' / ' + n0(grade.writeOK) + ' MB/s for a ' + grade.classLabel + ' drive' + (ssdAlone === false ? ', measured during the stress test' : '') + '.',
            'Run Neo Forge → SSD speed (it runs alone). If still low: the CPU-wired M.2 slot, the heatsink, the drive’s firmware.');
        }
      }
    }

    // ── Drive Benchmark (per-SSD DiskSpd numbers) ──
    if (benchRows.length && $('print-drivebench-body')) {
      show('print-drivebench-section');
      $('print-drivebench-body').innerHTML = benchRows.map(function (row) {
        if (row.verdict === 'RUN FAILED') {
          return '<tr><td>' + esc(row.drive || '?') + ' — ' + esc(row.model || 'Unknown drive') + '</td>' +
            '<td colspan="5" style="color:#c00;">' + esc(row.error || 'Benchmark run failed') + '</td><td>--</td></tr>';
        }
        var pseudoHealth = { busType: row.busType, mediaType: row.mediaType || 'SSD', pcieCurrentGen: row.pcieGen, pcieCurrentWidth: row.pcieWidth, expectedMBps: row.expectedMBps };
        // Each drive against its own minimum: the report's drive uses the one
        // above; another drive goes by its Windows name and size.
        var rowMin = row === firstRow ? ssdMin : (SsdSpec ? SsdSpec.minimums({ name: row.model, settings: settings,
          health: { busType: row.busType, pcieCurrentGen: row.pcieGen, pcieCurrentWidth: row.pcieWidth },
          driveSizeGB: row.sizeGB || (ssdH && ssdH.model && ssdH.model === row.model ? ssdH.sizeGB : null) }) : null);
        var g2 = grader ? grader.grade(pseudoHealth, row.seqRead, row.seqWrite, { alone: row.alone === true, min: rowMin }) : null;
        var iface = row.busType === 'NVMe' && row.pcieGen ? 'NVMe Gen' + row.pcieGen + ' × ' + (row.pcieWidth || '?') : (row.busType || 'Unknown');
        var bt = '—', bc = '';
        if (g2 && g2.level) { bt = g2.level === 'pass' ? 'At spec' : g2.level === 'slight' ? 'Slightly low' : 'Below'; bc = g2.level === 'pass' ? 'pass' : g2.level === 'slight' ? 'mixed' : 'below'; }
        var iopsCell = function (mb, iops) {
          return n0(mb) + ' MB/s<br><span class="pdb-iops">' + (iops != null ? n0(iops) + ' IOPS' : '') + '</span>';
        };
        return '<tr><td><strong>' + esc(row.drive) + '</strong> ' + esc(row.model || '') + (row.alone ? '' : '<br><span class="pdb-iops">during the stress test</span>') + '</td>' +
          '<td>' + esc(iface) + '</td><td>' + n0(row.seqRead) + ' MB/s</td><td>' + n0(row.seqWrite) + ' MB/s</td>' +
          '<td>' + iopsCell(row.rnd4kRead, row.rnd4kReadIops) + '</td><td>' + iopsCell(row.rnd4kWrite, row.rnd4kWriteIops) + '</td>' +
          '<td><span class="print-ssd-verdict-badge ' + bc + '">' + bt + '</span></td></tr>';
      }).join('');
    }

    // ── Case port certification ──
    var cports = d.casePorts || [];
    if (cports.length && $('print-caseports-body')) {
      show('print-caseports-section');
      var rearPorts = [];
      $('print-caseports-body').innerHTML = cports.map(function (p) {
        var w = portWords(p);
        if (w.rear) rearPorts.push(p.label);
        var r = p.status === 'pass' ? badge(true) : p.status === 'fail' ? badge(false) : '<span class="print-nm-chip">NOT TESTED</span>';
        return '<tr><td><strong>' + esc(p.label || '') + '</strong></td><td>' + r + (w.rear ? '<div class="ptm-sub ptm-warn">rear port?</div>' : '') +
          '</td><td>' + esc(w.detail || '—') + '</td></tr>';
      }).join('');
      cports.forEach(function (p) {
        if (p.status !== 'fail') return;
        var w = portWords(p);
        add('fail', p.label || 'Case port', w.detail || 'The port test failed.', w.full
          ? 'Free at least 64 MB on the test drive (or use another pendrive), then Bench → Case ports → test ' + (p.label || 'this port') + ' again.'
          : 'Check the front-panel cable on the motherboard header, then Bench → Case ports → test ' + (p.label || 'this port') + ' again.');
      });
      if (rearPorts.length) add('check', 'Front ports', 'Windows lists the socket used for ' + rearPorts.join(' and ') + ' on the back panel.',
        'Make sure the test drive was in the front port; test it again if not.');
    }

    // ── Full hardware inventory: brand / model / part no. / SERIAL ──
    var inv = ticket.detectedSpecs && ticket.detectedSpecs.inventory;
    var rs = ramSpeedCheck(ticket);
    if (inv && $('print-inventory-body')) {
      show('print-inventory-section');
      var cs = ticket.customerSupplied || (ticket.specs && ticket.specs.__customerSupplied) || [];
      var tag = function (cat) { return cs.indexOf(cat) !== -1 ? ' <span class="inv-p-tag">CUSTOMER PART</span>' : ''; };
      var join = function (arr) { return esc(arr.filter(Boolean).join(' · ')); };
      var irows = [];
      var imb = inv.motherboard || {};
      if (imb.model || imb.manufacturer) irows.push(['Motherboard', join([imb.manufacturer, imb.model, imb.version]) + tag('motherboard'), imb.serial]);
      (inv.cpus || []).forEach(function (c) {
        irows.push(['CPU', join([c.name, c.socket, c.cores ? c.cores + 'C/' + c.threads + 'T' : '']) + tag('cpu'), c.processorId]);
      });
      (inv.gpus || []).forEach(function (g) {
        var integ = isIntegratedName(g.name);
        irows.push([integ ? 'Graphics (in CPU)' : 'Graphics card', join([g.name, g.vramGB && !integ ? g.vramGB + ' GB' : '', g.driverVersion ? 'driver ' + g.driverVersion : '']) + (integ ? '' : tag('gpu')),
          integ ? 'part of the CPU' : null]);
      });
      (inv.ramModules || []).forEach(function (m) {
        var spd = '';
        var run = m.configuredMHz || m.speedMHz;
        if (rs && rs.rated && !rs.ok) spd = run + ' MHz (rated ' + rs.rated + ' — EXPO/XMP off)';
        else if (m.configuredMHz && m.speedMHz && m.speedMHz !== m.configuredMHz) spd = m.configuredMHz + ' MHz (rated ' + m.speedMHz + ')';
        else if (run) spd = run + ' MHz';
        irows.push(['RAM · ' + (m.slot || 'DIMM'), join([m.manufacturer && !/^unknown$/i.test(m.manufacturer) ? m.manufacturer : '', m.partNumber, m.capacityGB ? m.capacityGB + ' GB' : '', m.ddrGen, spd]) + tag('ram'), m.serial]);
      });
      (inv.disks || []).forEach(function (dk) {
        // The pendrive used for the port test is not part of the PC.
        if (/^usb$/i.test(String(dk.busType || dk.interfaceType || ''))) return;
        irows.push(['Storage', join([dk.model, dk.sizeGB ? dk.sizeGB + ' GB' : '', dk.busType || dk.interfaceType, dk.healthStatus, dk.firmware ? 'fw ' + dk.firmware : '']) + tag('storage'), dk.serial]);
      });
      (inv.nics || []).forEach(function (nc) { irows.push(['Network', join([nc.name, nc.speedMbps ? nc.speedMbps + ' Mbps' : '']), nc.macAddress]); });
      var isys = inv.system || {};
      if (isys.serial) irows.push(['System', join([isys.manufacturer, isys.model]), isys.serial]);
      var ibios = inv.bios || {};
      if (ibios.version) irows.push(['BIOS', join([ibios.vendor, ibios.version, ibios.releaseDate]), null]);
      var ios = inv.os || {};
      if (ios.caption) irows.push(['Operating system', join([ios.caption, ios.buildNumber ? 'build ' + ios.buildNumber : '', ios.architecture]), ios.serial]);
      $('print-inventory-body').innerHTML = irows.map(function (r) {
        return '<tr><td><strong>' + esc(r[0]) + '</strong></td><td>' + r[1] + '</td><td class="inv-p-ser">' + esc(r[2] || '—') + '</td></tr>';
      }).join('');
      var noteEl = $('print-inventory-note');
      if (noteEl) {
        noteEl.textContent = 'Read from this PC' +
          (inv.capturedAt ? ' on ' + new Date(inv.capturedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '') +
          '. Serial numbers come from the hardware itself; "—" means the part does not report one to Windows (the label serials are in the table on page 1).';
      }
    }
    if (rs && !rs.ok) {
      add('check', 'RAM speed', 'The RAM runs at ' + rs.running + ' MHz; it is rated ' + rs.rated + ' MHz.',
        'Turn on EXPO (AMD) or XMP (Intel) in the BIOS, then run the RAM test and the stress test again.');
    }

    // ── Component passport ──
    var cp = d.componentPassport;
    if (cp && $('print-passport-body')) {
      show('print-passport-section');
      var prows = [];
      if (cp.cpu) prows.push(['CPU', (cp.cpu.model || '--') + ' — ' + (cp.cpu.cores || '?') + 'C/' + (cp.cpu.threads || '?') + 'T',
        cp.cpu.throttled ? 'THERMAL THROTTLE' : (cp.cpu.healthNote || (cp.cpu.tempMaxDuringTest != null ? 'OK, max ' + cp.cpu.tempMaxDuringTest + '°C under load' : 'Not tested'))]);
      if (cp.gpu) prows.push(['GPU', (cp.gpu.model || '--') + (cp.gpu.vram ? ' — ' + cp.gpu.vram : ''),
        !gcheck.ok ? 'Temperature not measured (read the CPU’s graphics) — re-test'
          : cp.gpu.throttled ? 'THERMAL THROTTLE' : (gpuMax != null ? 'OK, max ' + gpuMax + '°C under FurMark' : 'Not tested')]);
      if (cp.ram) {
        var mods = (cp.ram.modules || []).length;
        prows.push(['RAM', (cp.ram.totalGB || '?') + ' GB ' + (cp.ram.ddrGen || '') + ' (' + mods + ' module' + (mods === 1 ? '' : 's') + ')' + (rs && rs.running ? ' · ' + rs.running + ' MHz' : ''),
          cp.ram.errorsDuringPrime95 > 0 ? cp.ram.errorsDuringPrime95 + ' ERROR(S) in torture test'
            : (rs && !rs.ok ? 'No errors — but running below its rated ' + rs.rated + ' MHz' : (cp.ram.healthNote || 'Not tested'))]);
      }
      if (cp.storage) prows.push(['Storage', (cp.storage.model || '--') + ' — ' + (cp.storage.interface || cp.storage.mediaType || '') + ' ' + (cp.storage.sizeGB || '?') + ' GB',
        cp.storage.lifeRemaining != null ? (cp.storage.healthStatus || 'OK') + ', ' + cp.storage.lifeRemaining + '% life' + (cp.storage.powerOnHours != null ? ', ' + cp.storage.powerOnHours + ' h powered on' : '') : (cp.storage.healthStatus || '--')]);
      $('print-passport-body').innerHTML = prows.map(function (r) {
        return '<tr><td><strong>' + r[0] + '</strong></td><td>' + esc(r[1]) + '</td><td>' + esc(r[2]) + '</td></tr>';
      }).join('');
    }

    // ── Port & connectivity enumeration (passive) ──
    // 1.22: two entries a row (the "Detected: ✔ Yes" column said the same thing
    // on every line).
    var ps = d.portScan;
    if (ps && (ps.usbControllers || ps.audioEndpoints) && $('print-ports-body')) {
      show('print-ports-section');
      var cells = [];
      var usbGens = {};
      (ps.usbControllers || []).forEach(function (c) { usbGens[c.generation] = (usbGens[c.generation] || 0) + 1; });
      Object.keys(usbGens).forEach(function (g) { cells.push(['USB — ' + g, usbGens[g] + ' host controller' + (usbGens[g] === 1 ? '' : 's')]); });
      if (ps.usbDeviceCount != null) cells.push(['USB devices plugged in', (ps.usbDevices || []).slice(0, 4).join(', ') || 'none at scan time']);
      (ps.videoOutputs || []).forEach(function (o) { cells.push(['Display on ' + o.connection, o.monitor || 'connected display']); });
      (ps.gpus || []).forEach(function (g) { cells.push([isIntegratedName(g.name) ? 'Graphics (in CPU)' : 'Graphics card', g.name + (g.resolution ? ' @ ' + g.resolution : '')]); });
      (ps.audioEndpoints || []).forEach(function (e) { cells.push(['Sound output', e]); });
      var trs = [];
      for (var ci = 0; ci < cells.length; ci += 2) {
        var c1 = cells[ci], c2 = cells[ci + 1];
        trs.push('<tr><td><strong>' + esc(c1[0]) + '</strong></td><td>' + esc(c1[1]) + '</td>' +
          (c2 ? '<td><strong>' + esc(c2[0]) + '</strong></td><td>' + esc(c2[1]) + '</td>' : '<td></td><td></td>') + '</tr>');
      }
      $('print-ports-body').innerHTML = trs.join('') || '<tr><td colspan="4" class="dr-muted">No ports enumerated.</td></tr>';
    }

    // ── Checklist items nobody ticked ──
    if (openChecks.length) {
      add('check', 'QC checklist', 'Not ticked: ' + openChecks.map(function (c) { return c.label; }).join('; ') + '.',
        'Check each one on the PC and tick it on the build ticket.');
    }

    // ── When each test ran (and who ran it) ──
    (function () {
      var body = $('print-record-body');
      if (!body) return;
      var rows = [];
      var who = function (x) { return x ? esc(x) : '<span class="pdb-iops">—</span>'; };
      runs.forEach(function (r, i) {
        var isLast = i === runs.length - 1;
        rows.push({ at: r.startedAt || r.finishedAt, what: 'Stress test' + (r.mode ? ' (' + r.mode + ')' : '') + (r.durationSec ? ' · ' + Math.round(r.durationSec / 60) + ' min' : ''),
          result: r.interrupted ? 'Cut off — kept what finished' : 'Ran to the end', by: isLast && br ? (br.by || '') + (br.pc ? ' on ' + br.pc : '') : '' });
      });
      (Array.isArray(d.forgeTests) ? d.forgeTests : []).forEach(function (f) {
        rows.push({ at: f.startedAt || f.finishedAt, what: 'Neo Forge · ' + (f.label || f.testId), result: String(f.verdict || '').toUpperCase() + (f.summary ? ' — ' + f.summary : ''),
          by: (f.by || '') + (f.pc ? ' on ' + f.pc : '') });
      });
      cports.forEach(function (p) {
        if (!p.testedAt || (p.status !== 'pass' && p.status !== 'fail')) return;
        rows.push({ at: p.testedAt, what: 'Case port · ' + (p.label || ''), result: p.status === 'pass' ? 'PASS' : 'FAIL', by: '' });
      });
      var vf = specs.__verify || {};
      if (vf.buildStartedAt) rows.push({ at: vf.buildStartedAt, what: 'Build timer started', result: '', by: '' });
      if (vf.buildFinishedAt) rows.push({ at: vf.buildFinishedAt, what: 'Build timer stopped', result: fmtBuildTime(vf.buildDurationMs) || 'not a believable build time — left running', by: '' });
      var signed = (d.eventLog || []).filter(function (e) { return e && /signed off/i.test(e.event || ''); }).slice(-1)[0];
      if (signed) rows.push({ at: signed.timestamp, what: 'Stress testing signed off', result: '', by: signed.user || '' });
      // 1.23 — the Bench's spec-check override (Ctrl+Alt+G) is an audited sign-off.
      var ovr = specs.__specOverride;
      if (ovr && ovr.at) rows.push({ at: ovr.at, what: 'Part check overridden by hand', result: 'all parts passed by the technician', by: ovr.by || '' });
      rows = rows.filter(function (r) { return r.at && !isNaN(Date.parse(r.at)); }).sort(function (a, b) { return Date.parse(a.at) - Date.parse(b.at); });
      if (rows.length > 14) rows = rows.slice(-14);
      body.innerHTML = rows.map(function (r) {
        return '<tr><td class="pr-when">' + esc(fmtDT(r.at)) + '</td><td>' + esc(r.what) + '</td><td>' + esc(r.result) + '</td><td>' + who(r.by) + '</td></tr>';
      }).join('');
      var sec = $('print-record-section');
      if (sec) sec.classList.toggle('hidden', !rows.length);
    })();

    // ── Overall verdict ──
    var knownPasses = [];
    [cpuPass, gpuPass, cbPass, fmPass, readPass, writePass, p95Pass].forEach(function (p) { if (p !== null) knownPasses.push(p); });
    if (rt && rt.allocatedMB != null) knownPasses.push(!!rt.passed);
    else if (rt && rt.error) knownPasses.push(false);
    else if (d.ramStress !== undefined) knownPasses.push(ramPass);
    ports.forEach(function (p) { knownPasses.push(p.status === 'pass'); });
    var overallPass = knownPasses.length === 0 ? null : knownPasses.every(Boolean);
    var fails = items.filter(function (i) { return i.level === 'fail'; });
    var retests = items.filter(function (i) { return i.level === 'retest'; });
    var checks = items.filter(function (i) { return i.level === 'check'; });

    var verdictBanner = $('print-verdict-banner');
    var verdictIcon = $('print-verdict-icon');
    var verdictText = $('print-verdict-text');
    var stampBox = $('print-stamp-box');
    var stamp;
    if (overallPass === null) stamp = ['PENDING', 'stamp-pending', '◎', 'DIAGNOSTICS PENDING — AWAITING TEST COMPLETION', 'print-verdict-neutral'];
    else if (!overallPass || fails.length) stamp = ['QC FAILED', 'stamp-fail', '✗', 'ONE OR MORE CHECKS FAILED — REVIEW REQUIRED BEFORE HANDOFF', 'print-verdict-fail'];
    else if (retests.length) stamp = ['RE-TEST NEEDED', 'stamp-pending', '◎', 'SOME READINGS MUST BE TAKEN AGAIN BEFORE HANDOFF', 'print-verdict-neutral'];
    else stamp = ['QC APPROVED', 'stamp-pass', '✓', 'ALL QUALITY CHECKS PASSED — SYSTEM CLEARED FOR HANDOFF', 'print-verdict-pass'];
    if (verdictBanner) verdictBanner.className = 'print-verdict-banner ' + stamp[4];
    if (verdictIcon) verdictIcon.textContent = stamp[2];
    if (verdictText) verdictText.textContent = stamp[3];
    if (stampBox) { stampBox.textContent = stamp[0]; stampBox.className = 'stamp-box ' + stamp[1]; }

    // ── QC result: what failed and how to fix it (the end of the report) ──
    (function () {
      var box = $('print-qc-result');
      if (!box) return;
      var head, cls;
      if (fails.length) { head = 'QC FAILED — fix these, then run the tests again'; cls = 'is-fail'; }
      else if (retests.length) { head = 'Re-test needed — these readings are missing or wrong'; cls = 'is-retest'; }
      else if (checks.length) { head = 'Passed — check these before handover'; cls = 'is-check'; }
      else if (overallPass) { head = 'Every test passed. Nothing to fix.'; cls = 'is-pass'; }
      else { head = 'Tests not finished yet.'; cls = 'is-retest'; }
      var LV = { fail: 'FAILED', retest: 'RE-TEST', check: 'CHECK' };
      var order = fails.concat(retests, checks);
      box.className = 'print-qc-result ' + cls;
      box.innerHTML = '<div class="pqr-head">' + esc(head) + '</div>' + (order.length
        ? '<table class="pqr-table"><thead><tr><th style="width:15%">Test</th><th style="width:9%">Result</th><th style="width:38%">What was found</th><th>Fix, then re-run</th></tr></thead><tbody>' +
          order.map(function (i) {
            return '<tr class="lv-' + i.level + '"><td><strong>' + esc(i.test) + '</strong></td><td><span class="pqr-lv">' + LV[i.level] + '</span></td><td>' + esc(i.found) + '</td><td>' + esc(i.fix) + '</td></tr>';
          }).join('') + '</tbody></table>'
        : '');
    })();

    // ── Score strip (page 1, at-a-glance) ──
    var checked = checklist.filter(function (i) { return i.checked; }).length;
    setText('print-tile-qc', checked + ' / ' + checklist.length);
    var stressTotalSec = (ticket && ticket.stressTotalSec) || 0;
    var stressRunsN = (ticket && ticket.stressRuns) || 0;
    var stressTimeTxt = null;
    if (stressTotalSec > 0) {
      stressTimeTxt = (stressTotalSec >= 3600
        ? (Math.floor(stressTotalSec / 3600) + 'h ' + Math.round((stressTotalSec % 3600) / 60) + 'm')
        : (Math.max(1, Math.round(stressTotalSec / 60)) + ' min'))
        + ' under load' + (stressRunsN > 1 ? ' · ' + stressRunsN + ' runs' : '');
    }
    if (p95Ran) {
      setText('print-tile-stress', p95Pass ? 'PASS' : 'FAIL');
      setText('print-tile-stress-sub', (stressTimeTxt ? stressTimeTxt + ' · ' : '') + 'Prime95 Blend' + (p95.durationActualSec ? ' ' + Math.round(p95.durationActualSec / 60) + ' min' : ''));
    } else if (stressTimeTxt) {
      setText('print-tile-stress', 'RUN');
      setText('print-tile-stress-sub', stressTimeTxt);
    } else {
      setText('print-tile-stress', '—');
      setText('print-tile-stress-sub', 'not run');
    }
    var headrooms = [];
    if (cpuMax !== null) headrooms.push(cpuThresh - cpuMax);
    if (gpuMax !== null) headrooms.push(gpuThresh - gpuMax);
    if (headrooms.length) {
      var minHead = Math.min.apply(null, headrooms);
      setText('print-tile-thermal', (minHead >= 0 ? '+' : '') + minHead + ' °C');
      setText('print-tile-thermal-sub', gcheck.ok ? 'below QC limit under load' : 'CPU only — GPU to re-test');
    } else {
      setText('print-tile-thermal', '—');
      setText('print-tile-thermal-sub', 'not measured');
    }
    setText('print-tile-result', stamp[0] === 'QC APPROVED' ? 'APPROVED' : stamp[0] === 'QC FAILED' ? 'FAILED' : stamp[0] === 'RE-TEST NEEDED' ? 'RE-TEST' : 'PENDING');
    setText('print-tile-result-sub', fails.length ? fails.length + ' to fix — see the last page' : retests.length ? retests.length + ' to measure again' : checks.length ? checks.length + ' note' + (checks.length === 1 ? '' : 's') + ' on the last page' : 'every test passed');
    var tileRes = $('print-tile-result-box');
    if (tileRes) tileRes.className = 'print-score-tile tile-' + (stamp[1] || '');

    // ── Provenance ──
    var prov = [];
    var measured = [];
    if (cb !== null) measured.push('Cinebench R23');
    if (fm !== null) measured.push('FurMark');
    if (cpuMax !== null || gpuMax !== null) measured.push('load temperatures');
    if (ssdR !== null || ssdW !== null) measured.push('SSD speed');
    if (p95Ran) measured.push('Prime95 torture test');
    if (ssdH && !ssdH.error) measured.push('S.M.A.R.T. drive health');
    if (ps && (ps.usbControllers || ps.audioEndpoints)) measured.push('port & connectivity enumeration');
    prov.push('<strong>Measured on this exact unit</strong> by Neo Service diagnostics' + (br && br.app ? ' ' + esc(br.app) : '') + ': ' +
      (measured.length ? measured.join(', ') : 'no automated tests recorded') + '.');
    prov.push('<strong>Pass/fail thresholds</strong> are Neo Tokyo\'s own QC policy (configured in shop settings), not manufacturer marketing figures.');
    prov.push('<strong>Nothing on this report is auto-passed.</strong> Tests that were not run say "not run"; readings that could not be trusted say "re-test".');
    if ($('print-provenance')) $('print-provenance').innerHTML = prov.map(function (p) { return '<div style="margin-bottom:3px;">' + p + '</div>'; }).join('');

    // ── Integrity code ── (keys unchanged so earlier printouts still match)
    var canonical = JSON.stringify({
      id: ticket.id, cb: cb, fm: fm, ssdR: ssdR, ssdW: ssdW,
      cpuMax: cpuMax, gpuMax: d.gpuTempMax != null ? d.gpuTempMax : null, ram: d.ramStress != null ? d.ramStress : null,
      p95: p95 ? p95.overallResult : null,
      ppi: null,
      verdict: overallPass
    });
    var hh = fnv1a(canonical);
    setText('print-integrity-code', 'NT-' + hh.slice(0, 4).toUpperCase() + '-' + hh.slice(4).toUpperCase());

    // ── Footer ──
    setText('print-footer-tech', ticket.technician || '--');
    setText('print-footer-contact', settings.shopContact || 'Neo Tokyo Kochi QA Lab');

    // ── Where the customer follows this PC online (1.14.1) ──
    var trackBox = $('print-track');
    if (trackBox && !DRY) {
      var Cat = (typeof window !== 'undefined') ? window.NeoQcCatalog : null;
      var live = !!(Cat && typeof Cat.customerSiteLive === 'function' && Cat.customerSiteLive());
      var link = live ? Cat.trackLink(shortId) : '';
      var qr = $('print-track-qr');
      if (qr) qr.innerHTML = live && typeof Cat.qrSvg === 'function' ? Cat.qrSvg(link) : '';
      setText('print-track-link', link.replace(/^https:\/\//, ''));
      trackBox.classList.toggle('hidden', !live);
    }
    var ramOk = rt && rt.allocatedMB != null ? !!rt.passed : rt && rt.error ? false : d.ramStress !== undefined ? ramPass : null;
    return { items: items, stamp: stamp[0], gpuCheck: gcheck, igpu: ig, ramSpeed: rs, overall: overallPass,
      // 1.23: the same figures and limits for the build summary's tiles.
      tests: {
        cpuTemp: { max: cpuMax, avg: cpuAvg, min: cpuMin, limit: cpuThresh, pass: cpuPass },
        gpuTemp: { max: gpuMax, avg: gpuAvg, min: gpuMin, limit: gpuThresh, pass: gpuPass, wrong: !gcheck.ok },
        cinebench: { value: cb, min: cbThresh, mode: cbMode, pass: cbPass },
        furmark: { value: fm, min: fmThresh, pass: fmPass },
        ssd: { read: ssdR, write: ssdW, minRead: readThresh, minWrite: writeThresh,
          pass: readPass === false || writePass === false ? false : (readPass === null && writePass === null ? null : true), grade: grade || null,
          kind: ssdMin ? ssdMin.label : null, basis: ssdMin ? ssdMin.basis : 'settings', rated: ssdMin ? ssdMin.rated : null },
        ram: { pass: ramOk, test: rt || null },
        prime95: { pass: p95Ran ? p95Pass : null }
      } };
  }

  // The report's verdict and items for a ticket, without touching the page
  // (the build summary shows the same result the printed report would).
  function verdict(ticket, settings) {
    DRY = true;
    try { return populate(ticket, settings); }
    finally { DRY = false; }
  }

  var api = {
    populate: populate, verdict: verdict, buildSparkline: buildSparkline, reportSerials: reportSerials,
    igpuInfo: igpuInfo, cpuHasIgpu: cpuHasIgpu, gpuReadingCheck: gpuReadingCheck, ramSpeedCheck: ramSpeedCheck,
    fmtBuildTime: fmtBuildTime, portWords: portWords, isIntegratedName: isIntegratedName, lineChart: lineChart
  };
  // ALWAYS set the browser global when a window exists (Electron UMD gotcha
  // — see shared/matcher.js). The either/or version of this block is exactly
  // why installed v1.3.0 printed an all-dashes skeleton report: `module` is
  // defined in the Electron renderer, so window.NeoQcPrintRender was never
  // set and populatePrintFields() bailed out silently.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    global.NeoQcPrintRender = api;
  }
})(typeof window !== 'undefined' ? window : this);
