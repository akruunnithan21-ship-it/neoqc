/*
  Neo Service 1.20 — which string on a label is the serial number.
  Pure functions, no browser and no Node (tests/serial-model.test.js runs them).

  The engines (serial-reader.js) hand over what they saw in a photo: barcodes
  with their text and format, and lines of text with their words. This file
  picks the serial out of the part numbers, model names, EANs, dates and
  approval codes printed around it, and says how sure it is.

  It learns: learn() is given the serials the shop has already confirmed (the
  builds' scanned serials and the RMA parts') and keeps, per brand and kind,
  the shapes they have: length, where the letters and digits sit, how they
  start. A new reading that has a known shape scores higher, and a letter the
  text engine confuses with a digit (O and 0, I and 1…) is put right when only
  one reading has the known shape.

  window.NeoSerialModel (module.exports under Node).
*/
(function (root) {
  'use strict';

  function norm(s) { return String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  // What the text engine prints for a slashed or dotted zero and the like.
  function plain(s) {
    return String(s == null ? '' : s).replace(/[\u00d8\u00f8\u2205\u0398\u03b8\u00d6\u00f6\u00d4\u00f4]/g, '0').replace(/[\u00c5\u00c4\u00c0\u00c1]/g, 'A').replace(/[\u00c9\u00c8]/g, 'E').replace(/[\u0130\u00cd\u00cc]/g, 'I').replace(/\u00df/g, 'B').replace(/[\u2013\u2014]/g, '-');
  }
  function trim(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  // A letter or a digit, position by position: 'S5GYNJ0T' → 'ADAAAADA'.
  function maskOf(s) { return norm(s).replace(/./g, function (c) { return c >= '0' && c <= '9' ? 'D' : 'A'; }); }

  // What a text engine mixes up on small print. Letter → digit and back.
  var TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', J: '1', Z: '2', A: '4', S: '5', G: '6', T: '7', B: '8' };
  var TO_ALPHA = { 0: 'O', 1: 'I', 2: 'Z', 4: 'A', 5: 'S', 6: 'G', 7: 'T', 8: 'B' };
  var CLASS = { O: '0', Q: '0', D: '0', 0: '0', I: '1', L: '1', 1: '1', Z: '2', 2: '2', S: '5', 5: '5', G: '6', 6: '6', B: '8', 8: '8' };
  function looksAlike(a, b) { return a === b || (CLASS[a] !== undefined && CLASS[a] === CLASS[b]); }

  // ── comparing two readings of one serial ──────────────────────────────────
  // { same, almost, diffs: [index…] }: almost = same length and every
  // difference is a pair of characters that look alike.
  function compare(a, b) {
    var x = norm(a), y = norm(b), out = { same: x === y && x !== '', almost: false, diffs: [] };
    if (out.same || !x || !y || x.length !== y.length) return out;
    var alike = true;
    for (var i = 0; i < x.length; i++) {
      if (x.charAt(i) === y.charAt(i)) continue;
      out.diffs.push(i);
      if (!looksAlike(x.charAt(i), y.charAt(i))) alike = false;
    }
    out.almost = alike && out.diffs.length > 0 && out.diffs.length <= 4;
    return out;
  }
  function distance(a, b) {
    var x = norm(a), y = norm(b), prev = [], i, j;
    if (Math.abs(x.length - y.length) > 4) return 99;
    for (j = 0; j <= y.length; j++) prev[j] = j;
    for (i = 1; i <= x.length; i++) {
      var cur = [i];
      for (j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x.charAt(i - 1) === y.charAt(j - 1) ? 0 : 1));
      prev = cur;
    }
    return prev[y.length];
  }

  // ── what is a serial and what is not ──────────────────────────────────────
  // Labels printed before a serial, and before everything that is not one.
  var SN_LABEL = /(?:^|[^A-Z0-9])(?:S\s*[\/.|I1L!]?\s*N\s*[o0]?|SERIAL\s*(?:N[O0UMBER.]*|NUM\w*|#)?|SER\.?\s*N[O0]?\.?|S\.N\.?|SNID|SSN|S\s*[\/-]\s*NO|SERIAL)\s*[^A-Z0-9]*$/i;
  var NOT_LABEL = /(?:^|[^A-Z0-9])(?:P\s*[\/.|I1L!]?\s*N|PN|PART\s*N?\w*|MPN|MODEL\w*|M\/N|MN|TYPE|SKU|EAN|UPC|FCC(?:\s*ID)?|IC|CMIIT|KCC?|BSMI|RRL?|MAC|WWN|PSID|EUI|LBA|DATE|MFG|MFD|DOM|DPN|REV\w*|FW|F\/W|HW|H\/W|VER\w*|INPUT|OUTPUT|RATED|BATCH|SPEC|CAPACITY|SIZE|PID|VID|LOT|R-?\d{5,}|IMEI|ASSET|PO|WO|CSSD|VDS|S-?MARK)\s*[^A-Z0-9]*$/i;
  // Words that are on a label whatever it is: never a serial.
  var STOP = /^(?:WARRANTY|VOID|REMOVED?|MADEIN\w*|CHINA|TAIWAN|VIETNAM|KOREA|MALAYSIA|THAILAND|SOLIDSTATE\w*|INTERNAL|DESKTOP|MEMORY|POWERSUPPLY|GRAPHICS?|GEFORCE\w*|RADEON\w*|RYZEN\w*|INTELCORE|PRODUCT|IMPORTED|DC\d{1,3}V?|AC\d{1,3}V?|\d{1,3}V(?:\d{1,2}A)?|\d+(?:GB|TB|MB|HZ|MHZ|GHZ|MM|RPM|W|VA|MAH)|\d{1,2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2,4}|DDR[345]\w*|PCIE?\w*|NVME\w*|M2|SATA\w*|80PLUS\w*|ROHS|WEEE|HDMI\w*|DISPLAYPORT|USB\w*)$/;

  function eanOk(d) {
    if (!/^\d{8}$|^\d{12,14}$/.test(d)) return false;
    var s = 0, n = d.length;
    for (var i = 0; i < n - 1; i++) s += Number(d.charAt(n - 2 - i)) * (i % 2 === 0 ? 3 : 1);
    return (10 - (s % 10)) % 10 === Number(d.charAt(n - 1));
  }
  // Why a string cannot be a serial number, or ''.
  function refuse(text, format) {
    var t = trim(text), n = norm(t);
    if (n.length < 5) return 'too short';
    if (n.length > 34) return 'too long';
    if (!/\d/.test(n)) return 'no digit';
    if (/^(?:EAN|UPC|ISBN|DATABAR|ITF)/i.test(String(format || '').replace(/[^A-Za-z]/g, '')) && /^\d+$/.test(n)) return 'a shop barcode';
    if (!format && eanOk(n) && n.length >= 12 && /^(?:0|4|6|7|8|9)/.test(n)) return 'a shop barcode';
    if (/^https?:\/\//i.test(t) || /\.(?:COM|NET|ORG|IN)\b/i.test(t)) return 'a web address';
    if (/^(?:[0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/i.test(t)) return 'a MAC address';
    if (/^[0-9A-Z]{32}$/.test(n) && /^[0-9A-Z]{32}$/i.test(t)) return 'a PSID';
    if (/^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])$/.test(n)) return 'a date';
    if (/^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}$/.test(t) || /^\d{4}[\/.\-]\d{1,2}(?:[\/.\-]\d{1,2})?$/.test(t)) return 'a date';
    if (STOP.test(n)) return 'printed words';
    return '';
  }

  // ── QR and Data Matrix codes carry several fields ─────────────────────────
  // → [{ text, label }] in the order found.
  function splitPayload(text) {
    var t = String(text == null ? '' : text), out = [], seen = {};
    var push = function (v, label) { v = trim(v); var k = norm(v); if (!k || seen[k + label]) return; seen[k + label] = 1; out.push({ text: v, label: label }); };
    var m = /[?&#](?:sn|serial|serialno|serialnumber|s)=([^&#\s]+)/i.exec(t);
    if (m) { try { push(decodeURIComponent(m[1]), 'sn'); } catch (e) { push(m[1], 'sn'); } }
    // GS1: (21) is the serial. The group separator ends a field.
    var g = /\(21\)\s*([!-z]{4,20})/.exec(t) || /(?:^|\u001d)21([0-9A-Za-z\-\/.]{6,20})(?:\u001d|$)/.exec(t);
    if (g) push(g[1].replace(/\(\d{2,4}\).*$/, ''), 'sn');
    t.split(/[;,|\t\r\n\u001c-\u001f]+|\s{2,}/).forEach(function (f) {
      var kv = /^\s*(S\s*\/?\s*N|SN|SERIAL(?:\s*N\w*)?|SSN|S)\s*[:=]\s*(.+)$/i.exec(f);
      if (kv) { push(kv[2], 'sn'); return; }
      kv = /^\s*([A-Z][A-Z\/ .]{0,14})\s*[:=]\s*(.+)$/i.exec(f);
      if (kv) { push(kv[2], NOT_LABEL.test(kv[1]) ? 'other' : ''); return; }
      // ANSI MH10.8.2 data identifiers: S = serial, P / 1P = part number.
      if (/^S[0-9A-Z]{7,}$/.test(trim(f)) && /[;|\u001d\u001e]/.test(t)) push(trim(f).slice(1), 'sn');
      else if (/^1?P[0-9A-Z\-]{5,}$/.test(trim(f)) && /[;|\u001d\u001e]/.test(t)) push(trim(f).replace(/^1?P/, ''), 'other');
      else push(f, '');
    });
    if (!out.length) push(t, '');
    return out;
  }

  // ── learning the shapes ───────────────────────────────────────────────────
  function key(brand, kind) { return norm(brand) + '|' + norm(kind); }
  function learn(samples) {
    var m = { by: {}, n: 0 };
    (samples || []).forEach(function (s) {
      var v = norm(s && s.serial);
      if (v.length < 6 || v.length > 34 || !/\d/.test(v)) return;
      m.n++;
      [key(s.brand, s.kind), key(s.brand, ''), key('', s.kind)].forEach(function (k, i) {
        if (k === '|' || (i === 0 && (!norm(s.brand) || !norm(s.kind)))) return;
        var e = m.by[k] || (m.by[k] = { n: 0, masks: {}, lens: {}, pre: {} });
        e.n++;
        var mk = maskOf(v), l = v.length, p = v.slice(0, 2);
        e.masks[mk] = (e.masks[mk] || 0) + 1;
        e.lens[l] = (e.lens[l] || 0) + 1;
        e.pre[p] = (e.pre[p] || 0) + 1;
      });
    });
    return m;
  }
  // How well a string fits what is known for the brand and kind: 0…1.
  function fit(model, brand, kind, text) {
    if (!model || !model.by) return 0;
    var v = norm(text), best = 0;
    [[key(brand, kind), 1], [key(brand, ''), 0.8], [key('', kind), 0.45]].forEach(function (x) {
      var e = model.by[x[0]];
      if (!e || x[0] === '|') return;
      var s = 0, mk = maskOf(v);
      if (e.masks[mk]) s = 0.7 + 0.3 * Math.min(1, e.masks[mk] / 3);
      else if (e.lens[v.length]) s = 0.4;
      if (e.pre[v.slice(0, 2)]) s = Math.min(1, s + (e.lens[v.length] ? 0.3 : 0.2));
      best = Math.max(best, s * x[1]);
    });
    return best;
  }
  // Other readings with a look-alike put right, when they have a known shape.
  function repairs(model, brand, kind, text) {
    if (!model || !model.by) return [];
    var v = norm(text), out = [], seen = {};
    [key(brand, kind), key(brand, '')].forEach(function (k) {
      var e = model.by[k];
      if (!e) return;
      Object.keys(e.masks).forEach(function (mk) {
        if (mk.length !== v.length || mk === maskOf(v)) return;
        var r = '', changes = 0, ok = true;
        for (var i = 0; i < v.length && ok; i++) {
          var c = v.charAt(i), isD = /\d/.test(c), want = mk.charAt(i);
          if ((want === 'D') === isD) { r += c; continue; }
          var to = want === 'D' ? TO_DIGIT[c] : TO_ALPHA[c];
          if (!to) ok = false; else { r += to; changes++; }
        }
        if (ok && changes > 0 && changes <= 3 && !seen[r]) { seen[r] = 1; out.push({ text: r, changes: changes }); }
      });
    });
    return out;
  }

  // Where a printed reading could be a look-alike: [index…].
  function doubts(text) {
    var v = norm(text), out = [];
    for (var i = 0; i < v.length; i++) if (/[O0I1LQSZ52B8G6D]/.test(v.charAt(i)) && /[OILQSZBGD]/.test(v.charAt(i))) out.push(i);
      else if (/[015268]/.test(v.charAt(i)) && !/^\d+$/.test(v) && /[A-Z]/.test(v.charAt(i - 1) || '') && /[A-Z]/.test(v.charAt(i + 1) || '')) out.push(i);
    return out;
  }

  // ── picking the serial ────────────────────────────────────────────────────
  // "SN" + serial run together by the text engine.
  function tailAlike(longer, code) {
    var tail = longer.slice(longer.length - code.length), head = longer.slice(0, longer.length - code.length);
    return /^(?:S|5)(?:\/|I|1|L)?N|^SER/.test(head) && (tail === code || compare(tail, code).almost);
  }
  function centre(b) { return b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : null; }
  function near(a, b) {
    if (!a || !b) return false;
    var p = centre(a), q = centre(b);
    return Math.abs(p.x - q.x) < Math.max(a.w, b.w) * 0.9 && Math.abs(p.y - q.y) < Math.max(a.h, b.h) * 2.2 + 12;
  }
  // Text candidates: each line cut at its labels, then at wide gaps.
  function fromLines(lines) {
    var out = [];
    (lines || []).forEach(function (ln, li) {
      var t = trim(plain(ln.text));
      if (!t) return;
      var words = t.split(' '), before = '';
      for (var i = 0; i < words.length; i++) {
        var w = words[i];
        // "S/N:ABC123" in one word
        var glued = /^((?:S\s*[\/.|I1l!]?\s*N|SERIAL|SSN|P\s*[\/.|I1l!]?\s*N|MPN|MODEL|M\/N|FCC)[^A-Za-z0-9]+)([A-Za-z0-9].*)$/i.exec(w);
        var lab = before, body = w;
        if (glued) { lab = before + ' ' + glued[1]; body = glued[2]; }
        var label = SN_LABEL.test(lab) ? 'sn' : NOT_LABEL.test(lab) ? 'other' : '';
        // a label alone on the line above counts for the first word of this one
        if (!label && i === 0 && li > 0 && !/\d{3}/.test(trim(lines[li - 1].text))) {
          if (SN_LABEL.test(trim(lines[li - 1].text))) label = 'sn';
        }
        body = body.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
        if (norm(body).length >= 4) out.push({ text: body, label: label, source: 'text', box: ln.box || null, conf: ln.conf == null ? null : ln.conf, engine: ln.engine || '' });
        // the first character set apart by the text engine: "1 00GB2354F750528451809"
        if (norm(body).length === 1 && i + 1 < words.length && /^[A-Z0-9\-]{10,}$/.test(words[i + 1])) out.push({ text: body + words[i + 1], label: label, source: 'text', box: ln.box || null, conf: ln.conf == null ? null : ln.conf, grouped: true, engine: ln.engine || '' });
        // a serial printed in groups: "S5GY NJ0T 123456"
        if (norm(body).length >= 3 && /\d/.test(body)) {
          var j = i + 1, group = body, steps = 0;
          while (j < words.length && steps < 4 && /^[A-Z0-9]{2,8}$/.test(words[j]) && /^[A-Z0-9\-]{2,8}$/.test(body)) {
            group += ' ' + words[j]; j++; steps++;
            if (norm(group).length >= 8) out.push({ text: group, label: label, source: 'text', box: ln.box || null, conf: ln.conf == null ? null : ln.conf, grouped: true, engine: ln.engine || '' });
          }
        }
        before = (before + ' ' + w).slice(-28);
        if (label && norm(body).length >= 5 && /\d/.test(body)) before = '';
      }
    });
    return out;
  }

  // input: { barcodes: [{text, format, box}], lines: [{text, box, conf}] }
  // ctx:   { brand, kind, modelName, learned, known: [serials on the records] }
  // → { best, candidates } — a candidate: { serial, norm, score, method, why[], box, format }
  function pick(input, ctx) {
    ctx = ctx || {};
    var lines = ((input && input.lines) || []).map(function (l) { return Object.assign({}, l, { text: plain(l.text) }); }), codes = (input && input.barcodes) || [];
    var raw = [];
    codes.forEach(function (c) {
      var multi = /QR|MATRIX|AZTEC|PDF|MAXI/i.test(String(c.format || ''));
      (multi ? splitPayload(c.text) : [{ text: trim(c.text), label: '' }]).forEach(function (p) {
        raw.push({ text: p.text, label: p.label, source: 'barcode', box: c.box || null, format: c.format || '', multi: multi });
      });
    });
    raw = raw.concat(fromLines(lines));
    var textNorms = {};
    raw.forEach(function (r) { if (r.source === 'text') textNorms[norm(r.text)] = 1; });
    var allText = norm(lines.map(function (l) { return l.text; }).join(''));
    var skip = {};
    [ctx.brand, ctx.modelName].forEach(function (x) { var n = norm(x); if (n.length >= 3) skip[n] = 1; });
    var modelWords = trim(ctx.modelName).toUpperCase().split(/[^A-Z0-9\-]+/).map(norm).filter(function (w) { return w.length >= 5; });

    var modelNorm = norm(ctx.modelName);
    var by = {};
    raw.forEach(function (r) {
      var n = norm(r.text);
      var no = refuse(r.text, r.source === 'barcode' ? r.format : '');
      if (no || skip[n]) return;
      if (modelWords.some(function (w) { return n === w || (r.label !== 'sn' && n.length > 5 && compare(n, w).almost); })) return;
      if (modelNorm.length > 5 && r.label !== 'sn' && n.length > 4 && modelNorm.indexOf(n) !== -1) return;
      // some labels put the data identifier in front: "SN" + serial, "S" + serial
      var strip = /^(?:S\/?N|SERIAL)[:\s#]*([0-9A-Z][0-9A-Z\-]{5,})$/i.exec(trim(r.text));
      if (r.source === 'barcode' && strip) { r = Object.assign({}, r, { text: strip[1], label: 'sn' }); n = norm(r.text); }
      var s = 0, why = [];
      if (r.source === 'barcode') { s += r.multi && !r.label ? 0.3 : 0.45; why.push('barcode'); }
      else { s += 0.16; why.push('printed text'); }
      if (r.label === 'sn') { s += 0.38; why.push('next to “S/N”'); }
      if (r.label === 'other') { s -= 0.6; why.push('labelled as something else'); }
      if (r.source === 'barcode' && !r.label) {
        // the words printed beside the barcode say what it is
        var beside = lines.filter(function (l) { return near(l.box, r.box); }).map(function (l) { return trim(l.text); });
        if (beside.some(function (t) { var i = norm(t).indexOf(n); return (i > 0 || i === 0) && /S\s*\/?\s*N|SERIAL|SSN/i.test(t); }) ||
            beside.some(function (t) { return SN_LABEL.test(t); })) { s += 0.32; why.push('“S/N” printed beside it'); }
        else if (beside.some(function (t) { return norm(t).indexOf(n) !== -1 && NOT_LABEL.test(t.slice(0, Math.max(0, t.toUpperCase().indexOf(r.text.slice(0, 3).toUpperCase())))); })) { s -= 0.5; why.push('labelled as something else'); }
        if (textNorms[n] || (n.length >= 8 && allText.indexOf(n) !== -1)) { s += 0.22; why.push('the same text is printed'); }
      }
      if (r.source === 'text' && r.conf != null) s += (r.conf - 0.75) * 0.3;
      var f = fit(ctx.learned, ctx.brand, ctx.kind, n);
      if (f) { s += 0.34 * f; if (f >= 0.65) why.push('the shape this brand uses'); }
      if (/^\d+$/.test(n)) s -= n.length < 9 ? 0.22 : 0.05;
      else if (!/\d{2}/.test(n)) s -= 0.18;
      if (/^[A-Z]{2,}-?[A-Z0-9]*-[A-Z0-9-]+$/i.test(trim(r.text)) && r.label !== 'sn') s -= 0.12;   // looks like a model code
      if (n.length < 8) s -= 0.14;
      if (n.length >= 10 && n.length <= 25) s += 0.06;
      // a long run of letters and digits with no label: little else looks like that
      if (r.source === 'text' && !r.label && n.length >= 11 && /[A-Z]/.test(n) && (n.match(/\d/g) || []).length >= 7) s += 0.13;
      if (r.grouped) s -= 0.05;
      if ((ctx.known || []).some(function (k) { return norm(k) === n; })) { s += 0.4; why.push('matches what is on record'); }
      var e = by[n];
      var c = { serial: r.grouped ? n : trim(r.text), norm: n, score: s, method: r.source === 'barcode' ? 'barcode' : 'text', why: why, box: r.box, format: r.format || '', sources: 1 };
      if (!e) by[n] = c;
      else {
        var keep = c.score > e.score ? c : e, other = keep === c ? e : c;
        keep.sources = e.sources + 1;
        if (keep.method !== other.method) { keep.score += 0.14; if (keep.method === 'text') { keep.method = 'barcode'; keep.format = other.format; keep.box = other.box || keep.box; } if (keep.why.indexOf('barcode and text agree') === -1) keep.why.push('barcode and text agree'); }
        else if (c.method === 'text' && r.engine && e.engine && r.engine !== e.engine) keep.score += 0.12;
        by[n] = keep;
      }
      by[n].engine = r.engine || by[n].engine;
      if (r.label === 'sn') by[n].sn = true;
      if (r.label === 'other') by[n].other = true;
    });

    // A barcode is exact; the text printed under it is read by eye. Text that is
    // a look-alike of a barcode is that barcode, and what its label says goes
    // to the barcode.
    Object.keys(by).filter(function (k) { return by[k] && by[k].method === 'barcode'; }).forEach(function (bk) {
      var b = by[bk], told = { sn: !!b.sn, other: !!b.other, same: b.why.indexOf('the same text is printed') !== -1 || b.sources > 1 };
      Object.keys(by).forEach(function (tk) {
        var t = by[tk];
        if (!t || t === b || t.method !== 'text') return;
        var alike = compare(bk, tk).almost || (bk.length >= 8 && distance(bk, tk) <= 2) ||
          (bk.length >= 9 && tk.length > bk.length && tk.length <= bk.length + 8 && tailAlike(tk, bk));
        if (!alike) return;
        if (t.sn && !told.sn) { b.score += 0.36; b.why.push('next to “S/N”'); told.sn = true; b.sn = true; }
        if (t.other && !t.sn && !told.other && !told.sn) { b.score -= 0.5; b.why.push('labelled as something else'); told.other = true; }
        if (!told.same) { b.score += 0.2; b.why.push('the same text is printed'); told.same = true; }
        delete by[tk];
      });
    });

    // Look-alikes put right: only for text, only towards a known shape.
    Object.keys(by).forEach(function (n) {
      var c = by[n];
      if (c.method !== 'text' || c.score < 0.2) return;
      repairs(ctx.learned, ctx.brand, ctx.kind, n).forEach(function (r) {
        if (by[r.text]) return;
        var f = fit(ctx.learned, ctx.brand, ctx.kind, r.text), was = fit(ctx.learned, ctx.brand, ctx.kind, n);
        if (f <= was) return;
        by[r.text] = { serial: r.text, norm: r.text, score: c.score + 0.34 * (f - was) - 0.07 * r.changes, method: 'text', box: c.box, format: '', sources: 1,
          why: c.why.concat(['look-alike letters put right']), repairedFrom: n };
      });
    });

    var list = Object.keys(by).map(function (k) { return by[k]; }).filter(function (c) { return c.score > 0; })
      .sort(function (a, b) { return b.score - a.score || (b.method === 'barcode' ? 1 : 0) - (a.method === 'barcode' ? 1 : 0) || b.norm.length - a.norm.length; });
    // A shorter reading inside a longer one of the same kind is a fragment.
    list = list.filter(function (c, i) {
      return !list.some(function (d, j) { return j < i && d.norm !== c.norm && d.norm.indexOf(c.norm) !== -1; });
    });
    list.forEach(function (c) { c.score = Math.max(0, Math.min(1, c.score)); });
    var best = null;
    if (list.length) {
      var gap = list.length > 1 ? list[0].score - list[1].score : 1;
      // Sure enough to offer as the answer: strong by itself, or clearly ahead.
      if (list[0].score >= 0.62 || (list[0].score >= 0.45 && gap >= 0.12)) best = list[0];
    }
    // Print is never certain by itself: O and 0 look the same. It counts as sure
    // only when nothing in it could be read two ways, or its shape is the brand's.
    var sure = !!best && best.score >= 0.75 && (list.length < 2 || list[0].score - list[1].score >= 0.08);
    if (sure && best.method === 'text') sure = fit(ctx.learned, ctx.brand, ctx.kind, best.norm) >= 0.7 || !doubts(best.norm).length;
    list.forEach(function (c) { c.doubts = c.method === 'text' ? doubts(c.norm) : []; });
    return { best: best, sure: sure, candidates: list.slice(0, 6) };
  }

  // What the person typed against what the photo shows.
  // → { state: 'match' | 'almost' | 'near' | 'none', with, diffs }
  function checkTyped(typed, read) {
    var n = norm(typed);
    var all = ((read && read.candidates) || []).map(function (c) { return c.norm; });
    // whole words, and words run together: never a part of one
    if (read && read.lines) read.lines.forEach(function (l) {
      var w = plain(l.text).split(/\s+/).map(function (x) { return norm(x.replace(/^(?:S\/?N|SERIAL)\W+/i, '')); });
      for (var i = 0; i < w.length; i++) {
        var g = '';
        for (var j = i; j < w.length && j < i + 5; j++) { g += w[j]; if (g.length >= 5) all.push(g); }
      }
    });
    if (!n || !all.length) return { state: 'none', with: '', diffs: [] };
    if (all.indexOf(n) !== -1) return { state: 'match', with: n, diffs: [] };
    var best = null;
    all.forEach(function (a) {
      var c = compare(n, a);
      if (c.almost && (!best || best.state !== 'almost')) best = { state: 'almost', with: a, diffs: c.diffs };
      else if (!best && n.length >= 8 && distance(n, a) <= 2) best = { state: 'near', with: a, diffs: c.diffs };
    });
    return best || { state: 'none', with: '', diffs: [] };
  }

  var api = { norm: norm, maskOf: maskOf, compare: compare, distance: distance, refuse: refuse, eanOk: eanOk, splitPayload: splitPayload,
    learn: learn, fit: fit, repairs: repairs, pick: pick, doubts: doubts, checkTyped: checkTyped, looksAlike: looksAlike };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.NeoSerialModel = api;
})(typeof window !== 'undefined' ? window : null);
