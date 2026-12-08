/*
  shared/ram-spec.js — how many RAM sticks a build has, and how big each one is
  (Neo OS 1.12.5).

  A RAM product name usually states the size of the box, not the build: a
  "16GB DDR5" line bought twice is 2 × 16 GB, and "32GB (2x16GB)" is a kit of
  two. The ticket keeps the answer as specs.ramSticks and specs.ramStickGB,
  filled from the invoice (name + quantity) or typed by the technician, and the
  Bench compares it with the sticks Windows reports (Win32_PhysicalMemory).

  Usage (window.NeoRamSpec in the app; require() in tests):
    R.parseName('Corsair Vengeance 32GB (2x16GB) DDR5')  // { sticks: 2, perStickGB: 16, totalGB: 32 }
    R.expected('Kingston Fury 16GB DDR5', 2)             // { sticks: 2, perStickGB: 16 }
    R.compare({ sticks: 2, perStickGB: 16 }, [{ capacityGB: 16 }, { capacityGB: 16 }])
      // { state: 'match' | 'mismatch' | 'unknown', expectedText, foundText }
    R.text(2, 16)                                        // '2 × 16 GB'
*/
(function (global) {
  'use strict';

  var NONE = { sticks: null, perStickGB: null, totalGB: null };

  function kit(n, per) {
    if (!(n >= 1 && n <= 8 && per >= 1 && per <= 256)) return NONE;
    return { sticks: n, perStickGB: per, totalGB: n * per };
  }

  // 1.23 — the maker's part number says how many sticks are in the box even
  // when the shop's name only gives the total ("32GB"). Returns { n, per }
  // or null. Read on the upper-cased name.
  function fromPart(u) {
    var m;
    // G.Skill DDR5: F5-6000J3636F16GX2-RS5K → 2 × 16; F5-6000J3636F32G → 1 × 32
    if ((m = u.match(/\bF[345]-\d{4}[A-Z0-9]*?[A-Z](\d{1,3})GX(\d)\b/))) return { n: +m[2], per: +m[1] };
    // G.Skill DDR4: F4-3200C16D-32GVK → D = dual (2), Q = quad (4), S = single; 32 = the box
    if ((m = u.match(/\bF[345]-\d{4}C\d{2}([SDQ])-(\d{1,3})G/))) { var nn = { S: 1, D: 2, Q: 4 }[m[1]]; return { n: nn, per: +m[2] / nn }; }
    if ((m = u.match(/\bF[345]-\d{4}[A-Z0-9]*?[A-Z](\d{1,3})G\b/))) return { n: 1, per: +m[1] };
    // Corsair: CMH32GX5M2E6000C36 → 32 GB in 2 modules; CMK16GX4M1… → one 16
    if ((m = u.match(/\bCM[A-Z]{1,4}(\d{1,3})GX[345]M(\d)[A-Z]/))) return { n: +m[2], per: +m[1] / +m[2] };
    // Kingston: KF556C40BBK2-32 / KVR48U40BS8K2-32 → kit of 2, 32 in all; KF432C16BB/16 → one 16
    if ((m = u.match(/\bK(?:F|VR)[A-Z0-9]*?K(\d)-(\d{1,3})\b/))) return { n: +m[1], per: +m[2] / +m[1] };
    if ((m = u.match(/\bKF\d{3}C\d{2}[A-Z]{1,5}[-\/](\d{1,3})\b/))) return { n: 1, per: +m[1] };
    // Crucial: CT2K16G56C46U5 → 2 × 16; CT16G56C46U5 → one 16
    if ((m = u.match(/\bCT(\d)K(\d{1,3})G\d/))) return { n: +m[1], per: +m[2] };
    if ((m = u.match(/\bCT(\d{1,3})G\d{2}/))) return { n: 1, per: +m[1] };
    // ADATA XPG: AX5U6000C3016G-DCLARBK → DC = dual-channel kit, 2 × 16; -S… one
    if ((m = u.match(/\bAX[45]U\d{4}C\d{2}(\d{1,3})G-(D|S)/))) return { n: m[2] === 'D' ? 2 : 1, per: +m[1] };
    // TeamGroup: FF3D532G6000HC38ADC01 → 32 GB, DC01 = dual-channel kit
    if ((m = u.match(/\b[A-Z]{1,3}\d?D[45](\d{1,3})G\d{4}HC\d{2}[A-Z]?DC0\d\b/))) return { n: 2, per: +m[1] / 2 };
    return null;
  }

  function parseName(name) {
    var s = String(name || '').toLowerCase();
    var m;
    // "2x16gb", "2 x 16 gb", "(2x16GB)", "2*16GB", "2x16G"
    if ((m = s.match(/\b(\d{1,2})\s*[x×*]\s*(\d{1,3})\s*gb?\b/))) return kit(+m[1], +m[2]);
    // "16gb x 2", "8GBx2", "32GB(16Gx2)" (1.23: "G" alone, from a shop invoice)
    if ((m = s.match(/\b(\d{1,3})\s*gb?\s*[x×*]\s*(\d{1,2})\b/))) return kit(+m[2], +m[1]);
    // 1.23 — the part number (see fromPart).
    var pn = fromPart(String(name || '').toUpperCase());
    if (pn && pn.n && pn.per && pn.per === Math.round(pn.per)) return kit(pn.n, pn.per);
    // 1.23 — a kit written without "GB": "32GB DDR5 (16x2)", "16GB (2x8)". Only
    // when the two numbers multiply to the size the name states, so "1920x1080"
    // or a model code is never read as a kit. The smaller number is the count.
    var tot = s.match(/\b(\d{1,3})\s*gb\b/);
    if (tot) {
      var re = /\(?\b(\d{1,3})\s*[x×*]\s*(\d{1,3})\b\)?/g, mm;
      while ((mm = re.exec(s))) {
        var a = +mm[1], b = +mm[2];
        if (a * b === +tot[1] && Math.min(a, b) <= 8) return kit(Math.min(a, b), Math.max(a, b));
      }
    }
    // "32GB kit of 2", "2 sticks", "dual channel kit (2 modules)". Not "2 PCS":
    // that is how many boxes were bought, which expected() takes separately.
    var k = s.match(/\bkit\s*(?:of\s*)?\(?\s*(\d)\b/) || s.match(/\b(\d)\s*(?:sticks?|modules?|dimms?)\b/);
    // 1.23 — kit words: "Dual Channel Kit", "dual kit", "twin kit", "kit of two" = 2; "quad kit" = 4.
    if (!k) {
      if (/\b(?:dual(?:[\s-]*channel)?[\s-]*(?:kit|pack)|twin[\s-]*(?:kit|pack)|kit\s*of\s*two)\b/.test(s)) k = [null, '2'];
      else if (/\b(?:quad(?:[\s-]*channel)?[\s-]*(?:kit|pack)|kit\s*of\s*four)\b/.test(s)) k = [null, '4'];
    }
    var g = s.match(/\b(\d{1,3})\s*gb\b/);
    if (k && g && +g[1] % +k[1] === 0) return kit(+k[1], +g[1] / +k[1]);
    if (g && +g[1] >= 1 && +g[1] <= 256) return { sticks: null, perStickGB: +g[1], totalGB: null };
    return NONE;
  }

  // What the build should have: a kit name times the quantity bought, or a
  // single-stick name times the quantity. Quantity unknown → sticks only when
  // the name states a kit.
  function expected(name, qty) {
    var p = parseName(name);
    var q = Math.round(Number(qty));
    var hasQty = isFinite(q) && q >= 1 && q <= 8;
    if (p.sticks) return { sticks: Math.min(8, p.sticks * (hasQty ? q : 1)), perStickGB: p.perStickGB };
    if (p.perStickGB) return { sticks: hasQty ? q : null, perStickGB: p.perStickGB };
    return { sticks: null, perStickGB: null };
  }

  function text(sticks, perGB) {
    if (!sticks || !perGB) return '';
    return sticks + ' × ' + (Math.round(perGB * 10) / 10) + ' GB';
  }

  // Detected modules → "2 × 16 GB" or "1 × 16 GB + 1 × 8 GB".
  function foundText(modules) {
    var groups = {}, order = [];
    (modules || []).forEach(function (m) {
      var gb = Math.round(Number(m && m.capacityGB) || 0);
      if (!gb) return;
      if (!groups[gb]) { groups[gb] = 0; order.push(gb); }
      groups[gb]++;
    });
    order.sort(function (a, b) { return b - a; });
    return order.map(function (gb) { return groups[gb] + ' × ' + gb + ' GB'; }).join(' + ');
  }

  function compare(exp, modules) {
    var e = exp || {};
    var mods = (modules || []).filter(function (m) { return m && Number(m.capacityGB) > 0; });
    var res = { state: 'unknown', expectedText: text(e.sticks, e.perStickGB), foundText: foundText(mods) };
    if (!e.sticks || !e.perStickGB || !mods.length) return res;
    var sizesOk = mods.every(function (m) { return Math.abs(Number(m.capacityGB) - e.perStickGB) <= 0.6; });
    res.state = (mods.length === e.sticks && sizesOk) ? 'match' : 'mismatch';
    return res;
  }

  var api = { parseName: parseName, expected: expected, compare: compare, text: text, foundText: foundText, _fromPart: fromPart };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    global.NeoRamSpec = api;
  }
})(typeof window !== 'undefined' ? window : this);
