/*
  Neo Service 1.20 — reads the serial number out of a photo of a part's label.

  Offline, on this PC: nothing is sent anywhere.
    1. Barcodes (Code 128, Code 39, QR, Data Matrix, PDF417…) with ZXing
       (assets/ocr/zxing_reader.*).
    2. Printed letters and digits with the OCR built into Windows, and with
       tesseract.js when that is missing or unsure (main.js 'serial:ocr').
    3. serial-model.js picks the serial out of everything that was seen.

  NeoSerialReader
    load(blob)                      → { canvas, quality }
    read(blob|canvas, ctx, onStep)  → { best, sure, candidates, barcodes, lines, quality, canvas, rotated, ms }
    readRegion(canvas, rect, ctx)   → the same, for one part of the photo
    barcodes(canvasOrImageData)     → quick barcode pass (the webcam uses it)
    learned()                       → the shapes learned from the shop's serials
*/
(function () {
  'use strict';

  function M() { return window.NeoSerialModel; }
  function ipc() { try { return require('electron').ipcRenderer; } catch (e) { return null; } }
  var MAX_SIDE = 2600;

  // ── loading ───────────────────────────────────────────────────────────────
  async function load(blob) {
    if (blob && blob.getContext) return { canvas: blob, quality: quality(blob) };
    var bmp;
    try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
    catch (e) {
      throw new Error(/hei[cf]/i.test(String((blob && (blob.type || blob.name)) || '')) ? 'This photo is in iPhone HEIC format, which this PC cannot open. Send it as JPG, or use the webcam.' : 'This photo could not be opened.');
    }
    var k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    var c = canvasOf(Math.round(bmp.width * k), Math.round(bmp.height * k));
    var x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return { canvas: c, quality: quality(c) };
  }
  function canvasOf(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; }
  function rotated(c, deg) {
    if (!deg) return c;
    var side = deg % 180 !== 0;
    var o = canvasOf(side ? c.height : c.width, side ? c.width : c.height), x = o.getContext('2d', { willReadFrequently: true });
    x.translate(o.width / 2, o.height / 2); x.rotate(deg * Math.PI / 180); x.drawImage(c, -c.width / 2, -c.height / 2);
    return o;
  }
  // A crop, enlarged, flattened and sharpened for small print.
  function prepared(c, opt) {
    opt = opt || {};
    var r = opt.rect || { x: 0, y: 0, w: c.width, h: c.height };
    var k = opt.scale || 1;
    var o = canvasOf(Math.round(r.w * k), Math.round(r.h * k)), x = o.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(c, r.x, r.y, r.w, r.h, 0, 0, o.width, o.height);
    if (opt.flat) flatten(x, o.width, o.height, opt.invert);
    return o;
  }
  // Even out the light (each block against its own brightness), so glare and
  // shadow on a shiny label do not hide the print.
  function flatten(x, w, h, invert) {
    var img = x.getImageData(0, 0, w, h), d = img.data, n = w * h, g = new Float32Array(n), i;
    for (i = 0; i < n; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    var sat = new Float64Array((w + 1) * (h + 1)), yy, xx;
    for (yy = 0; yy < h; yy++) { var row = 0; for (xx = 0; xx < w; xx++) { row += g[yy * w + xx]; sat[(yy + 1) * (w + 1) + xx + 1] = sat[yy * (w + 1) + xx + 1] + row; } }
    var R = Math.max(12, Math.round(Math.min(w, h) / 24));
    for (yy = 0; yy < h; yy++) {
      var y0 = Math.max(0, yy - R), y1 = Math.min(h, yy + R + 1);
      for (xx = 0; xx < w; xx++) {
        var x0 = Math.max(0, xx - R), x1 = Math.min(w, xx + R + 1);
        var mean = (sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0]) / ((y1 - y0) * (x1 - x0));
        var v = 190 + (g[yy * w + xx] - mean) * 2.1;
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        if (invert) v = 255 - v;
        i = (yy * w + xx) * 4; d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
    x.putImageData(img, 0, 0);
  }

  // ── is the photo clear enough? ────────────────────────────────────────────
  function quality(c) {
    var k = Math.min(1, 1100 / Math.max(c.width, c.height)), s = canvasOf(Math.round(c.width * k), Math.round(c.height * k));
    var x = s.getContext('2d', { willReadFrequently: true });
    x.drawImage(c, 0, 0, s.width, s.height);
    var d = x.getImageData(0, 0, s.width, s.height).data, w = s.width, h = s.height, n = w * h, g = new Float32Array(n), i, sum = 0, dark = 0, hot = 0;
    for (i = 0; i < n; i++) { var v = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; g[i] = v; sum += v; if (v < 24) dark++; if (v > 251) hot++; }
    // Sharpness of the sharpest parts: a label is a small part of the photo.
    var B = 48, blocks = [];
    for (var by = 1; by + B < h; by += B) for (var bx = 1; bx + B < w; bx += B) {
      var m = 0, q = 0, c2 = 0;
      for (var yy = by; yy < by + B; yy += 2) for (var xx = bx; xx < bx + B; xx += 2) {
        i = yy * w + xx;
        var l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
        m += l; q += l * l; c2++;
      }
      blocks.push(q / c2 - (m / c2) * (m / c2));
    }
    blocks.sort(function (a, b) { return b - a; });
    var top = blocks.slice(0, Math.max(1, Math.round(blocks.length * 0.06)));
    var sharp = top.length ? top.reduce(function (a, b) { return a + b; }, 0) / top.length : 0;
    var mean = sum / n, tips = [];
    if (Math.max(c.width, c.height) < 700) tips.push('The photo is small. Use the phone’s normal camera, close to the label.');
    if (sharp < 160) tips.push('It looks blurry. Hold still, about a hand’s length from the label, and tap the label to focus.');
    if (mean < 52) tips.push('It is too dark. Turn on a light or the flash.');
    if (hot / n > 0.3 && mean > 215) tips.push('There is glare. Tilt the part a little.');
    return { width: c.width, height: c.height, sharp: Math.round(sharp), mean: Math.round(mean), clear: sharp >= 160 && mean >= 52, tips: tips };
  }

  // ── barcodes ──────────────────────────────────────────────────────────────
  var zx = null;
  function zxing() {
    if (zx) return zx;
    zx = (async function () {
      var Z = window.ZXingWASM;
      if (!Z) throw new Error('The barcode reader is missing from this build.');
      // Security #3: the window has no fs; the main process reads the engine
      // (asset:read serves only files on its allowlist) and sends its bytes.
      var i = ipc();
      var bin = i ? await i.invoke('asset:read', 'ocr/zxing_reader.wasm', 'bytes') : null;
      if (!bin || !bin.byteLength) throw new Error('The barcode reader is missing from this build.');
      await Z.prepareZXingModule({ overrides: { wasmBinary: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) }, fireImmediately: true });
      return Z;
    })();
    zx.catch(function () { zx = null; });
    return zx;
  }
  var FORMATS = ['Code128', 'Code39', 'Code93', 'Codabar', 'ITF', 'QRCode', 'MicroQRCode', 'rMQRCode', 'DataMatrix', 'Aztec', 'PDF417', 'EAN13', 'EAN8', 'UPCA', 'UPCE'];
  async function barcodes(c, opt) {
    var Z = await zxing();
    opt = opt || {};
    var img = c.getContext ? c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height) : c;
    var how = { formats: FORMATS, tryHarder: opt.quick !== true, tryRotate: true, tryInvert: opt.quick !== true, tryDownscale: true, maxNumberOfSymbols: 24 };
    if (opt.binarizer) how.binarizer = opt.binarizer;
    var res = await Z.readBarcodes(img, how);
    return (res || []).filter(function (r) { return r && r.isValid !== false && r.text; }).map(function (r) {
      var p = r.position || {}, xs = [], ys = [];
      ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].forEach(function (k) { if (p[k]) { xs.push(p[k].x); ys.push(p[k].y); } });
      var box = xs.length ? { x: Math.min.apply(null, xs), y: Math.min.apply(null, ys), w: Math.max.apply(null, xs) - Math.min.apply(null, xs), h: Math.max.apply(null, ys) - Math.min.apply(null, ys) } : null;
      return { text: String(r.text), format: String(r.format || r.symbology || ''), box: box };
    });
  }
  function mergeCodes(a, b) {
    var seen = {}, out = [];
    a.concat(b).forEach(function (c) { var k = c.text; if (!seen[k]) { seen[k] = 1; out.push(c); } });
    return out;
  }

  // ── printed text ──────────────────────────────────────────────────────────
  function pngOf(c) { return new Promise(function (res, rej) { c.toBlob(function (b) { if (!b) { rej(new Error('The photo could not be prepared.')); return; } b.arrayBuffer().then(function (ab) { res(new Uint8Array(ab)); }, rej); }, 'image/jpeg', 0.94); }); }
  async function ocr(canvases, engine, psm) {
    var i = ipc();
    if (!i) throw new Error('Text reading works in the installed app.');
    var imgs = [];
    for (var k = 0; k < canvases.length; k++) imgs.push(await pngOf(canvases[k]));
    var r = await i.invoke('serial:ocr', { engine: engine, images: imgs, psm: psm || '' });
    if (!r || !r.ok) throw new Error((r && r.error) || 'The text could not be read.');
    return r.images;
  }
  function toLines(res, engine, map) {
    return ((res && res.lines) || []).map(function (l) {
      var b = { x: l.x, y: l.y, w: l.w, h: l.h };
      return { text: l.text, conf: l.conf == null ? null : l.conf, box: map ? map(b) : b, engine: engine };
    });
  }
  // How much of it reads like print the right way up: whole words, whole codes,
  // and the words every label has. Text read upside down is a mix of cases.
  function letters(lines) {
    var n = 0;
    lines.forEach(function (l) {
      if (/\b(?:MODEL|P\s?\/?N|S\s?\/?N|SERIAL|MADE|IN|DC|FCC|WARRANTY|RATED|INPUT|DATE|MFG|CAPACITY|POWER|VOID|REMOVED|CHINA|TAIWAN)\b/i.test(l.text)) n += 12;
      l.text.split(/\s+/).forEach(function (w) {
        var c = w.replace(/[^A-Za-z0-9]/g, '');
        if (!c) return;
        n += /^[A-Z0-9]+$/.test(c) || /^[A-Z]?[a-z]{2,}$/.test(c) ? c.length : c.length * 0.25;
      });
    });
    return n;
  }
  // A box found in a turned photo, put back where it is in the photo itself.
  function unturn(deg, w, h) {
    if (!deg) return null;
    return function (b) {
      if (deg === 180) return { x: w - b.x - b.w, y: h - b.y - b.h, w: b.w, h: b.h };
      if (deg === 90) return { x: b.y, y: h - b.x - b.w, w: b.h, h: b.w };
      return { x: w - b.y - b.h, y: b.x, w: b.h, h: b.w };
    };
  }

  // ── what the shop's own serials look like ─────────────────────────────────
  var shapeCache = null, shapeAt = 0;
  function learned() {
    if (shapeCache && Date.now() - shapeAt < 300000) return shapeCache;
    var samples = [];
    try {
      var tickets = (typeof appState !== 'undefined' && appState && appState.tickets) || [];
      tickets.forEach(function (t) {
        var ser = t && t.serials;
        if (!ser || typeof ser !== 'object') return;
        Object.keys(ser).forEach(function (k) {
          var sp = (t.specs && t.specs[k === 'cabinet' ? 'case' : k === 'ssd' ? 'storage' : k]) || '';
          samples.push({ kind: k === 'cabinet' ? 'case' : k, brand: String(sp).split(/\s+/)[0] || '', serial: ser[k] });
        });
      });
    } catch (e) { /* no builds here */ }
    try {
      var d = window.NeoQcData;
      ((d && d.units && d.units()) || []).forEach(function (u) {
        if (!u.serial) return;
        // a confirmed one counts twice
        samples.push({ kind: u.kind, brand: u.brand, serial: u.serial });
        if (u.serial_method && u.serial_method !== 'none') samples.push({ kind: u.kind, brand: u.brand, serial: u.serial });
      });
    } catch (e) { /* signed out */ }
    shapeCache = M().learn(samples);
    shapeAt = Date.now();
    return shapeCache;
  }
  function forget() { shapeCache = null; }

  // ── reading ───────────────────────────────────────────────────────────────
  function context(ctx) { return Object.assign({ learned: learned() }, ctx || {}); }
  async function read(src, ctx, onStep) {
    var t0 = Date.now(), step = function (s) { if (onStep) { try { onStep(s); } catch (e) { /* only a message */ } } };
    ctx = context(ctx);
    step('Opening the photo…');
    var L = await load(src), c = L.canvas;
    var out = { canvas: c, quality: L.quality, barcodes: [], lines: [], best: null, sure: false, candidates: [], rotated: 0, errors: [] };
    var settle = function () { var p = M().pick(out, ctx); out.best = p.best; out.sure = p.sure; out.candidates = p.candidates; return p; };

    step('Looking for a barcode…');
    try { out.barcodes = await barcodes(c); } catch (e) { out.errors.push(e.message); }
    if (!out.barcodes.length) {
      // small or shiny barcodes: enlarged, with the light evened out
      try {
        var k = Math.min(2, 4200 / Math.max(c.width, c.height));
        out.barcodes = await barcodes(prepared(c, { scale: Math.max(1, k), flat: true }));
        var kk = Math.max(1, k);
        out.barcodes.forEach(function (b) { if (b.box) b.box = { x: b.box.x / kk, y: b.box.y / kk, w: b.box.w / kk, h: b.box.h / kk }; });
      } catch (e) { out.errors.push(e.message); }
    }
    settle();

    step('Reading the printed text…');
    var engine = 'windows', first;
    try {
      // As taken first; turned only when that gave little or nothing sure.
      var turns = [0], sets = [toLines((await ocr([c], engine))[0], 'windows', null)];
      out.lines = sets[0].slice(); settle();
      if (!out.sure) {
        var more = [90, 180, 270];
        var r = await ocr(more.map(function (t) { return rotated(c, t); }), engine);
        more.forEach(function (t, i) { turns.push(t); sets.push(toLines(r[i], 'windows', unturn(t, c.width, c.height))); });
        // the turn that gave the most text is the way up
        var bi = 0;
        sets.forEach(function (s, i) { if (letters(s) > letters(sets[bi]) * (i === 0 ? 1 : 1.15)) bi = i; });
        first = sets[bi]; out.rotated = turns[bi];
        out.lines = first.slice();
        // what another turn read counts too when it names a serial
        sets.forEach(function (s, i) { if (i !== bi) s.forEach(function (l) { if (/S\s*\/?\s*N|SERIAL/i.test(l.text) && /\d{3}/.test(l.text)) out.lines.push(l); }); });
      }
    } catch (e) { out.errors.push(e.message); engine = ''; }
    settle();

    // A soft photo: the print was found but not the barcode beside it. Each
    // place a serial was read is enlarged and looked at again, three ways.
    if (!(out.best && out.best.method === 'barcode')) {
      var spots = out.lines.filter(function (l) { return l.box && (/S\s*[\/.|I1l]?\s*N\b|SERIAL/i.test(l.text) || (out.best && M().norm(l.text).indexOf(out.best.norm.slice(0, 6)) !== -1)); }).slice(0, 3);
      if (spots.length) step('Looking closer for a barcode…');
      for (var si = 0; si < spots.length; si++) {
        var sb = spots[si].box, hh = Math.max(sb.h, 14);
        var area = { x: Math.max(0, sb.x - sb.w * 0.35), y: Math.max(0, sb.y - hh * 7) };
        area.w = Math.min(c.width - area.x, sb.w * 1.7 + hh * 6); area.h = Math.min(c.height - area.y, hh * 13);
        var zoom = Math.max(1, Math.min(4, 2600 / Math.max(area.w, area.h)));
        var found = [];
        var tries = [{ scale: zoom }, { scale: zoom, flat: true }, { scale: zoom * 0.6, flat: true }];
        for (var ti = 0; ti < tries.length && !found.length; ti++) {
          try {
            found = await barcodes(prepared(c, { rect: area, scale: tries[ti].scale, flat: tries[ti].flat }), { binarizer: ti === 1 ? 'GlobalHistogram' : '' });
            found.forEach(function (b) { if (b.box) b.box = { x: area.x + b.box.x / tries[ti].scale, y: area.y + b.box.y / tries[ti].scale, w: b.box.w / tries[ti].scale, h: b.box.h / tries[ti].scale }; });
          } catch (e) { out.errors.push(e.message); }
        }
        out.barcodes = mergeCodes(out.barcodes, found);
      }
      if (spots.length) settle();
    }

    // Unsure: the same photo with the light evened out, and a second engine.
    if (!out.sure) {
      step('Reading the small print…');
      var up = rotated(c, out.rotated), k2 = Math.min(2, 3400 / Math.max(up.width, up.height));
      var flat = prepared(up, { scale: Math.max(1, k2), flat: true }), s2 = Math.max(1, k2);
      var back = unturn(out.rotated, c.width, c.height);
      var map = function (b) { var z = { x: b.x / s2, y: b.y / s2, w: b.w / s2, h: b.h / s2 }; return back ? back(z) : z; };
      if (engine) { try { out.lines = out.lines.concat(toLines((await ocr([flat], 'windows'))[0], 'windows-flat', map)); } catch (e) { out.errors.push(e.message); } settle(); }
      if (!out.sure) { try { out.lines = out.lines.concat(toLines((await ocr([flat], 'tesseract'))[0], 'tesseract', map)); } catch (e) { out.errors.push(e.message); } settle(); }
    }
    out.ms = Date.now() - t0;
    return out;
  }

  // One part of the photo the person drew a box around: enlarged, read hard.
  async function readRegion(c, rect, ctx, onStep) {
    var t0 = Date.now();
    ctx = context(ctx);
    if (onStep) onStep('Reading the part you marked…');
    var pad = Math.round(Math.max(rect.w, rect.h) * 0.04);
    var r = { x: Math.max(0, rect.x - pad), y: Math.max(0, rect.y - pad) };
    r.w = Math.min(c.width - r.x, rect.w + pad * 2); r.h = Math.min(c.height - r.y, rect.h + pad * 2);
    var k = Math.max(1, Math.min(6, 1500 / Math.max(r.w, r.h)));
    var plain = prepared(c, { rect: r, scale: k }), flat = prepared(c, { rect: r, scale: k, flat: true });
    var out = { canvas: c, barcodes: [], lines: [], best: null, sure: false, candidates: [], errors: [], region: r };
    var map = function (b) { return { x: r.x + b.x / k, y: r.y + b.y / k, w: b.w / k, h: b.h / k }; };
    try { out.barcodes = mergeCodes(await barcodes(plain), await barcodes(flat)); out.barcodes.forEach(function (b) { if (b.box) b.box = map(b.box); }); } catch (e) { out.errors.push(e.message); }
    var tall = r.h > r.w * 1.6;
    var turns = tall ? [90, 270] : [0];
    try {
      var imgs = [];
      turns.forEach(function (t) { imgs.push(rotated(plain, t), rotated(flat, t)); });
      var res = await ocr(imgs, 'windows');
      res.forEach(function (x, i) { out.lines = out.lines.concat(toLines(x, i % 2 ? 'windows-flat' : 'windows', function () { return r; })); });
    } catch (e) { out.errors.push(e.message); }
    try { (await ocr(turns.map(function (t) { return rotated(flat, t); }), 'tesseract', r.h * 5 < r.w || r.w * 5 < r.h ? 'line' : '')).forEach(function (x) { out.lines = out.lines.concat(toLines(x, 'tesseract', function () { return r; })); }); } catch (e) { out.errors.push(e.message); }
    // A person pointed at it: what is there is the serial unless it is labelled otherwise.
    var p = M().pick({ barcodes: out.barcodes, lines: out.lines }, ctx);
    out.candidates = p.candidates; out.best = p.best || p.candidates[0] || null; out.sure = p.sure;
    out.ms = Date.now() - t0;
    return out;
  }

  window.NeoSerialReader = { load: load, read: read, readRegion: readRegion, barcodes: barcodes, quality: quality, learned: learned, forget: forget, rotated: rotated };
})();
