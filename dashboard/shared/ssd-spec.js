/*
  shared/ssd-spec.js — what an SSD is, and the speeds QC should hold it to
  (Neo Service 1.23).

  Developer, 7 Dec 2026: "get the ssd gen from the internet after the model or
  part number is fetched … and adjust the write and read speed accordingly so
  that a gen 3 ssd [is not] failing on gen 4 or gen 5's write read speeds".

  Before this, every drive was held to one flat minimum (3,000 read / 2,500
  write MB/s, Settings): a healthy Gen 3 drive could fail on write, every SATA
  SSD failed, and a Gen 5 drive running at half speed still passed.

    S.forName('Crucial P3 Plus 1TB')     // { gen: 4, read: 5000, write: 3600, label: 'NVMe PCIe 4.0', source: 'table' }
    S.forName('Kioxia Exceria Basic 1TB PCIe Gen4 NVMe')   // { gen: 4, read: null, … source: 'name' }
    S.fromListings(['… PCIe Gen4 … Up to 5000 MB/s …', …])   // the shops' titles (web-lookup.js)
    S.minimums({ name, online, health, settings })
      // { read, write, label, basis, note } — the QC minimum for THIS drive

  Pure functions; the app, the report (print-render.js) and the tests share it.
*/
(function (global) {
  'use strict';

  var LABEL = { sata: 'SATA SSD', hdd: 'hard disk', 3: 'NVMe PCIe 3.0', 4: 'NVMe PCIe 4.0', 5: 'NVMe PCIe 5.0' };
  // When a drive's own rating is not known: the floor for its generation, low
  // enough for the budget drives of that generation (DRAM-less, QLC).
  var FLOOR = { sata: [400, 350], hdd: [90, 80], 3: [1500, 1000], 4: [3000, 2000], 5: [6000, 5000] };
  var READ_SHARE = 0.75, WRITE_SHARE = 0.70;   // of the rated speed: the bench's test, not the box's best case

  // Rated sequential read / write in MB/s of the 1 TB model (makers' sheets).
  // [pattern, generation, read, write]. More specific patterns first.
  var TABLE = [
    [/\b990\s*evo\s*plus\b/i, 4, 7150, 6300], [/\b990\s*evo\b/i, 4, 5000, 4200], [/\b990\s*pro\b/i, 4, 7450, 6900],
    [/\b980\s*pro\b/i, 4, 7000, 5000], [/\b980\b/i, 3, 3500, 3000], [/\b970\s*evo\s*plus\b/i, 3, 3500, 3300],
    [/\b870\s*(evo|qvo)\b/i, 'sata', 560, 530], [/\b860\s*evo\b/i, 'sata', 550, 520],
    [/\bsn8100\b/i, 5, 14900, 14000], [/\bsn850x?\b/i, 4, 7300, 6300], [/\bsn770\b/i, 4, 5150, 4900], [/\bsn580\b/i, 4, 4150, 4150],
    [/\bsn570\b/i, 3, 3500, 3000], [/\bsa510\b/i, 'sata', 560, 520],
    [/\bt70[05]\b/i, 5, 11700, 9500], [/\bt500\b/i, 4, 7300, 6800], [/\bp5\s*plus\b/i, 4, 6600, 5000],
    [/\bp3\s*plus\b|\bct\d{3,4}p3pssd/i, 4, 5000, 3600], [/\bp3\b|\bct\d{3,4}p3ssd/i, 3, 3500, 3000],
    [/\bmx500\b/i, 'sata', 560, 510], [/\bbx500\b/i, 'sata', 540, 500],
    [/\bfury\s*renegade\b/i, 4, 7300, 6000], [/\bkc3000\b/i, 4, 7000, 6000], [/\bnv3\b|\bsnv3s/i, 4, 6000, 4000],
    [/\bnv2\b|\bsnv2s/i, 4, 3500, 2100], [/\bnv1\b|\bsnvs/i, 3, 2100, 1700], [/\ba400\b/i, 'sata', 500, 450],
    [/\bnm790\b/i, 4, 7400, 6500], [/\bnm710\b/i, 4, 5000, 4500], [/\bnm620\b/i, 3, 3300, 3000], [/\bns100\b/i, 'sata', 550, 450],
    [/\blegend\s*960\b/i, 4, 7400, 6000], [/\blegend\s*850\b/i, 4, 5000, 4500], [/\blegend\s*800\b/i, 4, 3500, 2800], [/\blegend\s*710\b/i, 3, 2400, 1800],
    [/\bs70\s*blade\b/i, 4, 7400, 5500], [/\bsx8200\s*pro\b/i, 3, 3500, 3000], [/\bsu6[35]0\b/i, 'sata', 520, 450],
    [/\bexceria\s*plus\s*g3\b/i, 4, 5000, 3900], [/\bexceria\s*(g2)?\s*\d/i, 3, 2100, 1700],
    [/\bspatium\s*m450\b/i, 4, 3600, 3000], [/\bfirecuda\s*530\b/i, 4, 7300, 6000], [/\bp300\b/i, 3, 2100, 1650]
  ];

  function capacityGB(name) {
    var m = String(name || '').match(/\b(\d+(?:\.\d+)?)\s*(tb|gb)\b/i);
    if (!m) return null;
    var n = parseFloat(m[1]);
    return /tb/i.test(m[2]) ? n * 1000 : n;
  }
  // The generation a name or a listing title states in words.
  function genFromWords(s) {
    s = String(s || '');
    if (/\b(hdd|hard\s*(disk|drive)|\d{4}\s*rpm|barracuda(?!\s*(q5|510|530))|skyhawk|ironwolf|wd\s*(purple|red\s*plus))\b/i.test(s) && !/\bssd\b/i.test(s)) return 'hdd';
    if (/\b(gen\s*5|pcie\s*(gen\s*)?5(\.0)?|pci-?e\s*5)\b/i.test(s)) return 5;
    if (/\b(gen\s*4|pcie\s*(gen\s*)?4(\.0)?|pci-?e\s*4)\b/i.test(s)) return 4;
    if (/\b(gen\s*3|pcie\s*(gen\s*)?3(\.0)?|pci-?e\s*3)\b/i.test(s)) return 3;
    if (/\bsata\b|\b2\.5\s*("|”|inch|in)\b/i.test(s) && !/\b(nvme|m\.?2\s*nvme|pcie)\b/i.test(s)) return 'sata';
    return null;
  }

  // What the drive is, from its name or part number.
  function forName(name) {
    var s = String(name || '');
    var out = { gen: null, read: null, write: null, label: null, capGB: capacityGB(s), source: null };
    for (var i = 0; i < TABLE.length; i++) {
      if (TABLE[i][0].test(s)) {
        out.gen = TABLE[i][1];
        // small drives write (and some read) much slower than the 1 TB rating
        if (!(out.capGB && out.capGB < 480)) { out.read = TABLE[i][2]; out.write = TABLE[i][3]; }
        out.source = 'table';
        break;
      }
    }
    if (out.gen == null) { out.gen = genFromWords(s); if (out.gen != null) out.source = 'name'; }
    out.label = out.gen != null ? LABEL[out.gen] : null;
    return out;
  }

  // The shops' listing titles for the drive (web-lookup.js): the generation
  // most of them state, and the read / write speeds they print.
  function speedsIn(title) {
    var t = String(title || '');
    var both = t.match(/(\d{3,5})\s*(?:\/|and|&)\s*(\d{3,5})\s*mb\s*\/?\s*s/i);
    if (both) return { read: +both[1], write: +both[2] };
    var r = t.match(/(?:read(?:\s*speed)?\s*(?:up\s*to)?|up\s*to)\s*:?\s*(\d{3,5})\s*mb\s*\/?\s*s/i);
    var w = t.match(/write(?:\s*speed)?\s*(?:up\s*to)?\s*:?\s*(\d{3,5})\s*mb\s*\/?\s*s/i);
    return { read: r ? +r[1] : null, write: w ? +w[1] : null };
  }
  function fromListings(titles) {
    var votes = {}, reads = [], writes = [];
    (titles || []).forEach(function (t) {
      var g = genFromWords(t);
      if (g != null) votes[g] = (votes[g] || 0) + 1;
      var sp = speedsIn(t);
      if (sp.read && sp.read >= 80 && sp.read <= 16000) reads.push(sp.read);
      if (sp.write && sp.write >= 80 && sp.write <= 16000) writes.push(sp.write);
    });
    var gen = null, best = 0;
    Object.keys(votes).forEach(function (k) { if (votes[k] > best) { best = votes[k]; gen = /^\d$/.test(k) ? +k : k; } });
    var median = function (a) { if (!a.length) return null; a = a.slice().sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; };
    return { gen: gen, read: median(reads), write: median(writes), label: gen != null ? LABEL[gen] : null, votes: best, source: gen != null ? 'online' : null };
  }

  // The QC minimum for this drive. Order of what we trust:
  //   1. its rating (the table, then the shops online),
  //   2. its generation (the name, the shops, then the bench's own link),
  //   3. the Settings minimum (nothing known).
  // A Gen 4 drive in a Gen 3 slot is held to Gen 3 (the slot is the limit;
  // the report says so).
  function minimums(o) {
    o = o || {};
    var st = o.settings || {};
    var fallback = [Number(st.minSsdRead || st.minSsdSpeed) || 3000, Number(st.minSsdWrite) || 2500];
    var spec = forName(o.name);
    var on = o.online || null;
    var gen = spec.gen != null ? spec.gen : (on && on.gen != null ? on.gen : null);
    var read = spec.read, write = spec.write, basis = spec.source;
    if (read == null && on && on.read && (on.gen == null || on.gen === gen) && !(spec.capGB && spec.capGB < 480)) { read = on.read; write = on.write || null; basis = 'online'; }
    var h = o.health || null;
    var bus = String((h && (h.busType || h.bus_type)) || '').toLowerCase();
    if (gen == null && h) {
      if (bus === 'sata' || bus === 'ata') gen = 'sata';
      else if (h.pcieMaxGen || h.pcieCurrentGen) gen = Number(h.pcieMaxGen || h.pcieCurrentGen);
      if (gen != null) basis = 'bench';
    }
    if (basis === 'name' && on && on.gen != null && spec.gen == null) basis = 'online';
    var note = '';
    var slot = h && h.pcieCurrentGen ? Number(h.pcieCurrentGen) : null;
    if (typeof gen === 'number' && slot && slot < gen) {
      note = 'The drive is ' + LABEL[gen] + ' but the slot ran at Gen ' + slot + ': held to Gen ' + slot + '. Use the M.2 slot wired to the CPU.';
      gen = slot; read = null; write = null;
    }
    if (gen == null) return { read: fallback[0], write: fallback[1], label: 'SSD (type not known)', basis: 'settings', note: note, gen: null };
    var f = FLOOR[gen] || null;
    // A drive under ~480 GB writes far slower than its family's floor (an
    // NV2 250 GB is rated 3,000 / 1,300): 80% of the read floor, half the write.
    if (f && spec.capGB && spec.capGB < 480 && gen !== 'hdd') f = [Math.round(f[0] * 0.8), Math.round(f[1] * 0.5)];
    var r = read ? Math.round(read * READ_SHARE) : (f ? f[0] : fallback[0]);
    var w = write ? Math.round(write * WRITE_SHARE) : (f ? f[1] : fallback[1]);
    return { read: r, write: w, label: LABEL[gen] || 'SSD', basis: read ? (basis === 'online' ? 'online' : 'rated') : 'generation',
      rated: read ? { read: read, write: write } : null, note: note, gen: gen };
  }

  var api = { forName: forName, fromListings: fromListings, minimums: minimums, genFromWords: genFromWords, FLOOR: FLOOR, READ_SHARE: READ_SHARE, WRITE_SHARE: WRITE_SHARE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') global.NeoSsdSpec = api;
})(typeof window !== 'undefined' ? window : this);
