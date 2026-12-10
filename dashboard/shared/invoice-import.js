/*
  invoice-import.js — parse an invoice's extracted text and map its line items
  onto the eight Target Build Spec categories, matching each to the real
  component catalog so wording differences between the invoice and the catalog
  (or between the invoice and what the machine auto-detected) don't cause a
  mismatch.

  Loaded via <script> in index.html (renderer). Kept browser-safe with the
  both/and UMD pattern (v1.3.2) — window.NeoQcInvoiceImport is always set when a
  window exists, and module.exports still works for Node tests.

  The heavy lifting is delegated to the SAME token-weighted scorer the
  autocomplete uses (shared/matcher.js). Because every catalog SKU carries its
  true category, scoring a line against each category's catalog subset and
  taking the best-scoring category is a naturally correct classifier whenever
  the catalog contains the item — no brittle per-invoice-format rules needed.
  Keyword hints only break ties and cover the offline / not-in-catalog case.
*/
(function () {
  // Secondary signal only — the catalog match is primary. Patterns are
  // deliberately broad; overlaps (e.g. "rog strix" is both a board and a card
  // line) are resolved by the catalog scorer, not these.
  var CATEGORY_HINTS = {
    // NOTE: the bare model-number hint REQUIRES a CPU suffix (9700X, 12400F,
    // 14700K). A plain 4-digit number is NOT counted — GPU model numbers (5060,
    // 4070, 7900) are also 4 digits and were tying the card's line with CPU,
    // which dropped the GPU. Suffix-less CPUs still classify via ryzen/core/etc.
    cpu: [/\bryzen\b/i, /\bcore\s*i[3579]\b/i, /\bintel\s+core\b/i, /\bcore\s*ultra\b/i, /\bprocessor\b/i, /\bthreadripper\b/i, /\d{3,5}x3d\b/i, /\b\d{4,5}(kf|ks|k|f|xt|x|ge|g)\b/i, /\bpentium\b/i, /\bceleron\b/i, /\bathlon\b/i],
    gpu: [/\brtx\b/i, /\bgtx\b/i, /\bradeon\b/i, /\brx\s*\d{3,4}\b/i, /\bgeforce\b/i, /\bgraphics?\s*card\b/i, /\bventus\b/i, /\bwindforce\b/i, /\beagle\b/i, /\bgaming\s*oc\b/i, /\barc\s*[ab]\d{3}\b/i, /\bgddr\d?\b/i, /\btwin\s*x2\b/i, /\bgpu\b/i],
    motherboard: [/\bmotherboard\b/i, /\bmainboard\b/i, /\bmobo\b/i, /\b[abxzh]\d{3}[a-z]?\b/i, /\btuf\s*gaming\b/i, /\bmag\b/i, /\bmortar\b/i, /\btomahawk\b/i, /\baorus\b/i, /\bsteel\s*legend\b/i, /\bgaming\s*plus\b/i, /\bprime\s+[abxzh]\d/i],
    ram: [/\bddr[45]\b/i, /\bmemory\b/i, /\bdimm\b/i, /\bvengeance\b/i, /\bripjaws\b/i, /\btrident\b/i, /\bfury\b/i, /\b\d{1,3}\s*gb\b.*\b\d{4,5}\s*mhz\b/i, /\b(2\s*x\s*\d{1,2}gb|\d{1,2}gb\s*x\s*2)\b/i, /\bram\b/i],
    storage: [/\bssd\b/i, /\bnvme\b/i, /\bhdd\b/i, /\bm\.?2\b/i, /\bhard\s*(disk|drive)\b/i, /\bsata\s*ssd\b/i, /\b\d+\s*(gb|tb)\b.*\b(ssd|nvme|hdd|drive)\b/i, /\b(970|980|990)\s*(evo|pro)?\b/i, /\bsn\d{3}\b/i, /\bwd\s*(blue|black|green)\b/i],
    psu: [/\bpsu\b/i, /\bpower\s*supply\b/i, /\bsmps\b/i, /\b\d{3,4}\s*w(att)?\b/i, /\b80\s*\+?\s*plus\b/i, /\b(gold|bronze|platinum|titanium)\b/i, /\bmodular\b/i, /\brm\d{3,4}\b/i, /\bcv\d{3}\b/i, /\bmwe\b/i, /\b(mag|mpg)\s*a\d{3}\w{0,2}\b/i, /\ba\d{3}(gl|gf|gd|bn|bw|bp)\b/i],
    case: [/\bcabinet\b/i, /\bchassis\b/i, /\btower\b/i, /\batx\s*case\b/i, /\bmid[\s-]*tower\b/i, /\blian\s*li\b/i, /\bnzxt\b/i, /\bmeshify\b/i, /\blancool\b/i, /\bcase\b/i],
    cooler: [/\bcooler\b/i, /\baio\b/i, /\bliquid\s*(cooler|freezer)\b/i, /\bair\s*cooler\b/i, /\bhyper\s*212\b/i, /\bak\d{3}\b/i, /\bnh[\s-]*[du]\d{2}\b/i, /\bpeerless\b/i, /\bkraken\b/i, /\bml\d{3}\b/i, /\b(240|280|360|420)\s*mm\b/i, /\b(le|lt|ls|as)\d{3}\b/i, /\bassassin\b/i, /\bgammaxx\b/i, /\bfrost\s*flow\b/i, /\bcastle\b/i, /\bgalahad\b/i]
  };

  // STRONG hints = explicit category nouns that are near-certain on their own
  // ("Motherboard", "Power Supply", "SSD"). Weighted 3× the broad model/brand
  // patterns above so a decisive word always beats an incidental model-token
  // overlap (e.g. a board line that mentions "DDR5" must still classify as a
  // motherboard, not RAM). Kept deliberately tight — only unambiguous nouns.
  var STRONG_HINTS = {
    cpu: [/\bprocessor\b/i, /\bcpu\b/i, /\bthreadripper\b/i],
    gpu: [/\bgraphics?\s*card\b/i, /\bvideo\s*card\b/i, /\bgpu\b/i, /\bintel\s*arc\b/i, /\barc\s*[ab]\d{3}\b/i],
    // A desktop chipset code (B850, X670, Z790, B760, H610 …) is a near-certain
    // MOTHERBOARD signal that nothing else carries — so it is a STRONG hint. We
    // exclude the 'A' prefix on purpose: MSI's "A###" names a PSU (MAG A750) and
    // Intel's Arc "A###" is a GPU, so those stay disambiguated by their own STRONG
    // hints. (Socket/AM5/LGA were tried here but are NOT discriminative — they also
    // appear on CPU and cooler lines — so they were removed.)
    motherboard: [/\bmotherboard\b/i, /\bmainboard\b/i, /\bmobo\b/i, /\b[bxzh]\d{3}[a-z]?\b/i],
    // NOTE: DDR4/DDR5 is a memory *type* that also appears on motherboard and CPU
    // lines ("supports DDR5"), so it is NOT a decisive RAM noun — it stays only as
    // a weak CATEGORY hint. Without this, a board advertising DDR5 outscored its
    // own motherboard signal and got dropped when the real RAM claimed the slot.
    ram: [/\bmemory\b/i, /\bdimm\b/i, /\bram\b/i],
    storage: [/\bssd\b/i, /\bnvme\b/i, /\bhdd\b/i, /\bhard\s*(disk|drive)\b/i, /\bsolid[\s-]*state\b/i],
    // MSI's MAG/MPG "A###" prefix names a POWER SUPPLY (A750GL, A650BN), while
    // MSI's MAG *boards* are chipset-named (MAG B650). Treat "MAG A###" as a
    // decisive PSU signal so it outranks the incidental "mag" board hint.
    psu: [/\bpsu\b/i, /\bpower\s*supply\b/i, /\bsmps\b/i, /\b(mag|mpg)\s*a\d{3}\w{0,2}\b/i],
    case: [/\bcabinet\b/i, /\bchassis\b/i, /\b(mid|full)[\s-]*tower\b/i, /\bpc\s*case\b/i, /\bcase\b/i],
    cooler: [/\bcpu\s*cooler\b/i, /\bcooler\b/i, /\baio\b/i, /\bliquid\s*cool/i, /\bair\s*cool/i, /\bheat\s*sink\b/i]
  };

  var ALL_CATEGORIES = ['cpu', 'gpu', 'motherboard', 'ram', 'storage', 'psu', 'case', 'cooler'];

  // 1.23 — the RAM part-number reader (shared/ram-spec.js), for the serial
  // rule below and the RAM merge.
  var RamSpec = (typeof window !== 'undefined' && window.NeoRamSpec) ? window.NeoRamSpec
    : (typeof require === 'function' ? (function () { try { return require('./ram-spec.js'); } catch (e) { return null; } })() : null);

  // 1.23 — a serial number glued to the end of a product name (the shop's own
  // invoices print it there: "AMD Ryzen 5 7600X 9ALM538050185"). A serial is
  // one word of 8+ letters and digits with 4+ digits, or a run of 5+ digits;
  // never a part number the name needs (RAM kits, Kingston SNV2S/1000G, WD
  // WDS100T…, Crucial CT1000P3…, Samsung MZ-V9…), a spec or an HSN code.
  function maxDigitRun(t) { var m = String(t).match(/\d+/g) || []; return m.reduce(function (a, x) { return Math.max(a, x.length); }, 0); }
  function serialLike(tok) {
    var t = String(tok || '').replace(/[.,;:]+$/, '');
    if (t.length < 8 || t.length > 32) return false;
    if (!/^[A-Za-z0-9][A-Za-z0-9\-\/]*$/.test(t)) return false;
    var digits = (t.match(/\d/g) || []).length;
    if (digits < 4) return false;
    if (/^\d{6,9}$/.test(t)) return false;                                  // an HSN code
    if (/^\d+(\.\d+)?(gb|tb|mhz|ghz|w|mm|hz)$/i.test(t)) return false;      // a spec
    if (/^(rtx|gtx|rx|i[3579]|ryzen|ddr\d)/i.test(t)) return false;
    if (/^(s(nv|kc|fyr|a400)\w*\/\d+g|wds\d{3}t|ct\d{3,4}[a-z]|mz-[a-z0-9]{5,}|ws\d{3}t|hdwd\d)/i.test(t)) return false;
    if (RamSpec && RamSpec._fromPart && RamSpec._fromPart(t.toUpperCase())) return false;
    if (!/[A-Za-z]/.test(t)) return t.length >= 10;                          // digits only: long, or it is a number
    return maxDigitRun(t) >= 5 || (/[A-Za-z].*[A-Za-z]/.test(t) && digits >= 4);
  }
  // Pull serials off the end of a cleaned name: { name, serials }.
  function splitTrailingSerials(name) {
    var words = String(name || '').trim().split(/\s+/), serials = [];
    while (words.length > 2 && serialLike(words[words.length - 1])) serials.unshift(words.pop().replace(/[.,;:]+$/, ''));
    return { name: words.join(' '), serials: serials };
  }
  // A line that is only a serial (under the item it belongs to).
  function serialOnlyLine(line) {
    var t = String(line || '').trim().replace(/^\(?\s*(s\s*\/?\s*n|serial(\s*(no|number|#))?)\s*[:.#-]?\s*/i, '')
      .replace(/\s*\(?\s*\d{1,2}(\.\d+)?\s*%\s*\)?\s*$/, '');      // the tax rate printed beside it: "(18%)"
    return /^\S+$/.test(t) && serialLike(t) ? t.replace(/[.,;:]+$/, '') : null;
  }

  // 1.23 — the product lines a PC shop in India actually sells, so a line is
  // read by every word in it, not only by a category noun. Each is a weak
  // (+1) hint, like CATEGORY_HINTS; FAMILY_STRONG ones are near-certain (+3).
  // (A line like "Kingston NV2 1TB" or "DEEPCOOL AK620 G2 DUAL TOWER" names
  // no category at all: before this it scored nothing and was dropped.)
  var FAMILY_HINTS = {
    storage: [/\b\d+(\.\d+)?\s*tb\b/i, /\bgen\s*[345]\b/i, /\bpcie\s*[345](\.0)?\b/i,
      /\b(870|970|980|990)\s*(evo|pro|plus|qvo)\b/i, /\bwd\s*(blue|black|green|red|purple)\b/i, /\bsn\d{3,4}x?\b/i,
      /\bcrucial\s*(p[1-5]|t[5-7]\d{2}|mx500|bx500)\b/i, /\b(p3|p5)\s*plus\b/i, /\bkingston\s*(nv[1-3]|a400|a2000|kc\d{4}|fury\s*renegade)\b/i, /\bnv[23]\b/i,
      /\bkioxia\b/i, /\bexceria\b/i, /\blexar\s*(nm|ns|nq)\d{3}/i, /\b(xpg|adata)\s*(legend|gammix|sx\d{4}|su\d{3})/i, /\blegend\s*\d{3}\b/i, /\bgammix\b/i,
      /\b(barracuda|firecuda|ironwolf|skyhawk)\b/i, /\bsabrent\b/i, /\bsamsung\s*(t7|t9)\b/i],
    cooler: [/\b(single|dual|twin)[\s-]*tower\b/i, /\b(ak|ag)\d{3}\b/i, /\b(le|lt|ls|lq)\d{3}\b/i, /\bnh[\s-]*[dul]\d{1,2}\b/i,
      /\bliquid\s*freezer\b/i, /\b(dark|pure)\s*rock\b/i, /\b(silent|pure)\s*loop\b/i, /\bhyper\s*\d{3}\b/i, /\bmasterliquid\b/i,
      /\b(phantom\s*spirit|frozen\s*(prism|edge|notte)|peerless\s*assassin)\b/i, /\bse[\s-]*\d{3}\b/i, /\b(frozn|dashflow|zoomflow)\b/i,
      /\bh1[05]0i\b/i, /\bnautilus\b/i, /\bkraken\b/i, /\bgalahad\b/i, /\bradiator\b/i, /\bheat\s*sink\b/i],
    case: [/\blancool\b/i, /\bo11\b/i, /\bh[5-9]\s*(flow|elite)?\b/i, /\b[345]000d\b/i, /\bice[\s-]*\d{3}\b/i, /\bcrystal\s*x\d\b/i,
      /\bcg\d{3}\b/i, /\bch\d{3}\b/i, /\bmatrexx\b/i, /\bmacube\b/i, /\bpop\s*(air|silent)\b/i, /\bnr\d{3}\b/i, /\bmeshify\b/i,
      /\btg\b.*\b(atx|tower)\b/i, /\b(m-?atx|e-?atx|atx|itx)\s*(case|cabinet|tower)\b/i],
    psu: [/\b(rm|cx|hx|sf)\d{3,4}e?x?\b/i, /\bcv\d{3}\b/i, /\bmwe\b/i, /\bpk\d{3}d?\b/i, /\bpf\d{3}\b/i, /\bfocus\s*(gx|gm)\b/i, /\bsystem\s*power\b/i, /\bpure\s*power\b/i, /\bp\d{3}(gm|bm)\b/i, /\b(vs|fp)\d{3}\b/i, /\batx\s*3\.[01]\b/i],
    gpu: [/\b(rtx|gtx)\s*\d{4}/i, /\brx\s*\d{4}\s*(xt|xtx|gre)?\b/i, /\b(twin\s*edge|windforce|ventus|phoenix|dual\s*oc|tuf\s*gaming\s*(rtx|rx))\b/i],
    motherboard: [/\b(wifi|wi-fi)\s*6e?\b.*\b[abxzh]\d{3}/i, /\b[abxzh]\d{3}[a-z]?\s*(wifi|ds3h|plus|pro|elite|tomahawk|mortar|aorus|steel\s*legend)/i],
    cpu: [], ram: []
  };
  var FAMILY_STRONG = {
    cooler: [/\b(single|dual|twin)[\s-]*tower\b/i, /\b(aio|all[\s-]*in[\s-]*one)\b/i, /\bliquid\s*freezer\b/i],
    storage: [/\b\d+(\.\d+)?\s*tb\b.*\b(gen\s*[345]|pcie)\b/i]
  };
  // 1.23 — accessories are bought with a build but are none of its eight
  // parts: a "120mm Case fan" must never become the Case, a fan hub the
  // cooler, a cable the PSU. A line naming one of these is left out, unless
  // it ALSO names the part itself ("Mid Tower Cabinet with 4 ARGB fans").
  var ACCESSORY = /\b(fans?|fan\s*(hub|kit|pack|controller)|rgb\s*(controller|hub|strip)|thermal\s*(paste|pad|compound)|cables?|extension|riser|bracket|gpu\s*support|screws?|keyboard|mouse|mousepad|mouse\s*pad|monitor|display|headset|headphones?|speakers?|webcam|ups|surge|power\s*strip|wi-?fi\s*(adapter|card|dongle)|bluetooth|usb\s*(hub|drive|stick)|pen\s*drive|os|windows\s*1[01]|office|license|licence|labou?r|assembly\s*charges?|service\s*charges?|delivery|shipping|courier|installation|warranty\s*extension)\b/i;
  var ACCESSORY_UNLESS = {
    case: /\b(cabinet|chassis|(mid|full)[\s-]*tower|pc\s*case)\b/i,
    cooler: /\b(cpu\s*cooler|cooler|aio|liquid|radiator|(single|dual|twin)[\s-]*tower|heat\s*sink)\b/i,
    psu: /\b(psu|power\s*supply|smps|\d{3,4}\s*w(att)?)\b/i,
    gpu: /\b(graphics\s*card|rtx|gtx|rx\s*\d{4}|radeon)\b/i,
    storage: /\b(ssd|nvme|hdd|m\.?2|\d+\s*tb)\b/i,
    ram: /\b(ddr[45]|ram|memory|dimm)\b/i,
    motherboard: /\b(motherboard|mainboard|[bxzh]\d{3})\b/i,
    cpu: /\b(processor|ryzen|core\s*(i[3579]|ultra))\b/i
  };
  var ACCESSORY_G = new RegExp(ACCESSORY.source, 'ig');
  // Does an accessory-looking line still name part c itself? Judged on the
  // line with the accessory words taken out ("case fan" says what the fan is
  // for: it is removed whole).
  function namesPart(line, c) {
    var t = String(line).replace(/\b(case|cooler|cpu|chassis|cabinet)\s*fans?\b/ig, ' ').replace(ACCESSORY_G, ' ');
    if (ACCESSORY_UNLESS[c] && ACCESSORY_UNLESS[c].test(t)) return true;
    return (FAMILY_HINTS[c] || []).some(function (re) { return re.test(t); }) ||
      (FAMILY_STRONG[c] || []).some(function (re) { return re.test(t); });
  }

  // Brand guard — the catalog scorer matches on shared tokens (B850, Gaming,
  // WiFi6E, AM5, ATX…), so an "MSI B850M Gaming Pro" invoice line can score
  // 70%+ against a "Gigabyte B850 Gaming X" catalog row. That's a DIFFERENT
  // product. If both the invoice line and the catalog match name a recognized
  // brand and the brands disagree, we refuse to treat it as a confident match:
  // the invoice text becomes the spec name and the wrong catalog SKU is dropped.
  // ONLY manufacturer / board-partner brands — deliberately NOT chip vendors
  // (nvidia, geforce, radeon, amd, intel). A card is legitimately "Zotac
  // GeForce RTX 5080", so comparing chip vendors would false-flag a Zotac
  // invoice vs a bare-"GeForce" catalog hit. Multi-word aliases come first so
  // "cooler master" matches before a stray "master".
  var BRAND_ALIASES = [
    ['western digital', 'wd'], ['cooler master', 'coolermaster'], ['lian li', 'lianli'],
    ['g.skill', 'gskill'], ['g skill', 'gskill'], ['team group', 'teamgroup'],
    ['be quiet', 'bequiet'], ['silicon power', 'siliconpower'], ['sea gate', 'seagate'],
    ['msi', 'msi'], ['gigabyte', 'gigabyte'], ['asrock', 'asrock'], ['asus', 'asus'],
    ['zotac', 'zotac'], ['deepcool', 'deepcool'], ['corsair', 'corsair'], ['kingston', 'kingston'],
    ['samsung', 'samsung'], ['crucial', 'crucial'], ['seagate', 'seagate'],
    ['coolermaster', 'coolermaster'], ['nzxt', 'nzxt'], ['lianli', 'lianli'], ['evga', 'evga'],
    ['palit', 'palit'], ['galax', 'galax'], ['sapphire', 'sapphire'], ['powercolor', 'powercolor'],
    ['xfx', 'xfx'], ['pny', 'pny'], ['inno3d', 'inno3d'], ['gainward', 'gainward'],
    ['gskill', 'gskill'], ['adata', 'adata'], ['teamgroup', 'teamgroup'], ['tforce', 'teamgroup'],
    ['thermaltake', 'thermaltake'], ['bequiet', 'bequiet'], ['fractal', 'fractal'], ['antec', 'antec'],
    ['colorful', 'colorful'], ['biostar', 'biostar'], ['sandisk', 'sandisk'], ['kioxia', 'kioxia'],
    ['micron', 'micron'], ['patriot', 'patriot'], ['transcend', 'transcend'], ['wd', 'wd']
  ];
  function brandOf(str) {
    if (!str) return null;
    var s = ' ' + String(str).toLowerCase().replace(/[^a-z0-9. ]/g, ' ').replace(/\s+/g, ' ') + ' ';
    for (var i = 0; i < BRAND_ALIASES.length; i++) {
      var token = BRAND_ALIASES[i][0];
      if (s.indexOf(' ' + token + ' ') !== -1) return BRAND_ALIASES[i][1];
    }
    return null;
  }
  // true only when BOTH names carry a recognized brand AND they differ.
  function brandConflict(a, b) {
    var ba = brandOf(a), bb = brandOf(b);
    return !!(ba && bb && ba !== bb);
  }

  // Lines we never treat as a component: totals, taxes, addresses, headers.
  var NOISE_LINE = /(sub\s*total|grand\s*total|\btotal\b|\bgst\b|\bcgst\b|\bsgst\b|\bigst\b|\btax\b|invoice\s*(no|date|number)|\bhsn\b|\bqty\b|quantity|\bamount\b|\bdiscount\b|\bround\s*off\b|bill\s*to|ship\s*to|\bgstin\b|\bpan\b|terms\s*&|thank\s*you|authori[sz]ed|signature|\bemail\b|\bphone\b|\bmobile\b|www\.|@|payment|balance\s*due)/i;

  function normalizeLines(text) {
    if (!text) return [];
    // PDFs frequently glue columns with runs of spaces or split a row across
    // lines. Split on newlines first, then also on 3+ space runs which usually
    // separate description | qty | rate | amount columns.
    var rawLines = String(text).split(/\r?\n/);
    var out = [];
    rawLines.forEach(function (ln) {
      ln = ln.replace(/\t/g, ' ').replace(/\s{3,}/g, '  ').trim();
      if (!ln) return;
      out.push(ln);
    });
    return out;
  }

  function isCandidate(line) {
    if (!line) return false;
    var l = line.trim();
    if (l.length < 5 || l.length > 160) return false;
    if (NOISE_LINE.test(l)) return false;
    // Must contain at least one letter (product names have letters). Pure
    // number/price rows are skipped.
    if (!/[a-z]/i.test(l)) return false;
    // Strip leading serial numbers / bullets ("1.", "1)", "- ") so the matcher
    // sees the product text, not the row index.
    return true;
  }

  function stripRowNoise(line) {
    var l = line;
    l = l.replace(/^\s*\d{1,3}[\).\-]\s+/, '');          // leading "1. " / "1) "
    l = l.replace(/^[-*•]\s+/, '');                       // bullets
    l = l.replace(/\bhsn[:\s]*\d+/ig, ' ');               // HSN codes
    // Currency tokens ONLY as standalone words — \b so we don't eat the "rs"
    // inside "Corsair" or the "inr" inside a product name.
    l = l.replace(/₹/g, ' ');
    l = l.replace(/\b(?:rs|inr)\b\.?/ig, ' ');
    l = l.replace(/\b\d{1,3}(,\d{2,3})+(\.\d{1,2})?\b/g, ' '); // 1,23,456.00 amounts
    // Plain money WITHOUT comma grouping (sub-₹1000 tax/rate figures like
    // "990.31", "837.92"). A standalone number with exactly two decimals is a
    // price, never a spec — specs use one decimal or a unit (5.4GHz, 2.5").
    l = l.replace(/\b\d{1,6}\.\d{2}\b/g, ' ');
    l = l.replace(/\s{2,}/g, ' ').trim();
    return l;
  }

  // Clean the invoice line into a presentable SPEC NAME: strip the tabular
  // metadata that rides along when a PDF glues columns onto the description
  // (HSN codes, warranty, quantity, tax %). Preserves real spec tokens like
  // "16GB", "6000MHz", "2TB", "GDDR7" (those carry letters, HSN codes don't).
  function cleanInvoiceName(line) {
    var l = stripRowNoise(line);
    // 1.23 — "S/N: KF16A0012345" is the serial (extractSerial keeps it), not
    // part of the name; the same stick billed twice then reads as one name.
    l = l.replace(/\b(?:s\s*\/?\s*n|serial(?:\s*(?:no|number|#))?)\b\s*[:.#-]?\s*[A-Za-z0-9][A-Za-z0-9\-\/]{5,}/ig, ' ');
    // 1.12.5 — a leading quantity "2 x Corsair …" (extractQty reads it).
    l = l.replace(/^\s*\d{1,2}\s*[x×]\s+(?=[A-Za-z])/i, '');
    // Leading row index ("2 MSI …") — but never a spec unit ("16 GB …").
    // 1.23 — also before a word that starts with a number ("8 120mm Case fan",
    // "3 1TB Kioxia"); never when the number is itself the size ("16 GB …").
    l = l.replace(/^\s*\d{1,2}\s+(?!(?:gb|tb|mhz|ghz|w|watt|mm|x)\b)(?=[A-Za-z]|\d+(?:\.\d+)?\s*(?:gb|tb|mm|mhz|w)\b)/i, '');
    l = l.replace(/\bhsn\s*\/?\s*sac\b/ig, ' ');
    l = l.replace(/\(?\b\d{1,3}\s*%\)?/g, ' ');                 // tax "(18%)" / "18 %"
    l = l.replace(/\b\d{1,2}\s*(yrs?|years?|months?|mo)\b/ig, ' '); // warranty "3yr"
    l = l.replace(/\b\d{1,3}\s*(pcs?|nos?|units?|qty)\b/ig, ' ');   // qty "1 PCS"
    l = l.replace(/\b\d{6,9}\b/g, ' ');                          // bare HSN/SAC codes
    // 1.12.5 — 4-digit HSN headings for PC parts ("Cabinet 8473 1").
    l = l.replace(/\b(?:8471|8473|8504|8523|8528|8542|8544)\b/g, ' ');
    l = l.replace(/\s*[|/\\]\s*/g, ' ');                         // leftover column pipes
    l = l.replace(/\s{2,}/g, ' ').replace(/^[\s\-–,]+|[\s\-–,]+$/g, '').trim();
    // 1.12.5 — a quantity column glued after the product noun ("… DDR5 RAM 2").
    l = l.replace(/\b(ram|memory|ssd|nvme|hdd|cabinet|case|chassis|processor|cpu|card|gpu|psu|supply|cooler|motherboard|board|fans?|kit)\s+\d{1,2}$/i, '$1');
    return l;
  }

  // 1.12.5 — how many of this item the invoice line sells. Read from the
  // ORIGINAL line: "2 PCS" / "Qty: 2" / a leading "2 x", else the line total
  // divided by the unit rate (with or without GST), else a lone 1–2 digit
  // quantity column just before the first price. Defaults to 1.
  var GST_FACTORS = [1, 1.05, 1.12, 1.18, 1.28];
  function extractQty(orig, rate, total) {
    var s = String(orig || '');
    var m = s.match(/\b(\d{1,2})\s*(?:pcs?|nos?|units?)\b/i) ||
            s.match(/\bqty\.?\s*:?\s*(\d{1,2})\b/i) ||
            s.match(/^\s*(\d{1,2})\s*[x×]\s+[A-Za-z]/i);
    if (m) { var q = parseInt(m[1], 10); if (q >= 1 && q <= 20) return q; }
    if (rate && total && total > rate * 1.5) {
      for (var i = 0; i < GST_FACTORS.length; i++) {
        var r = total / (rate * GST_FACTORS[i]);
        var n = Math.round(r);
        if (n >= 2 && n <= 20 && Math.abs(r - n) < 0.005 * n) return n;
      }
    }
    var c = s.match(/[A-Za-z)]\s+(\d{1,2})\s+(?:₹|rs\.?\s*|inr\s*)?\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?/i);
    if (c) {
      var q2 = parseInt(c[1], 10);
      // 1.23 — a line whose total is its unit price sold one: the number is
      // the end of the name ("be quiet! Pure Rock 2"), not a quantity.
      if (q2 >= 2 && rate && total && total < rate * 1.5) return 1;
      if (q2 >= 1 && q2 <= 20) return q2;
    }
    return 1;
  }

  // Pull the money figures off an ORIGINAL invoice line (before stripRowNoise
  // removes them). Primary path requires Indian comma-grouping (e.g. 35,425 /
  // 6,351.3 / 1,52,499.78) so we never mistake an HSN code (84733010), a quantity
  // (1), a discount (140), a percentage (18), or a spec like "5.6Ghz" for a price.
  // FALLBACK for invoices that DON'T use thousands separators (e.g. "Rs 1200" or a
  // bare "850.00"): only when no grouped figure exists, accept high-confidence
  // amounts — a number carrying a ₹/Rs/INR cue, or a bare two-decimal amount (>=10,
  // so voltages/versions like 1.20 are ignored). This recovers prices that were
  // previously dropped without matching RAM speeds ("3200"), model numbers ("4060")
  // or HSN codes. Returns { rate, total }: first figure = unit rate, last = total.
  function extractPrices(originalLine) {
    var line = originalLine.replace(/\([^)]*%\)/g, ' '); // drop "(0.4%)" / "(18%)"
    var matches = line.match(/\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?/g) || [];
    var nums = matches.map(function (s) { return parseFloat(s.replace(/,/g, '')); })
                      .filter(function (n) { return !isNaN(n) && n > 0; });
    if (!nums.length) {
      var re = /(?:₹|rs\.?|inr)\s*(\d+(?:\.\d{1,2})?)|(\d+\.\d{2})\b/ig;
      var m;
      while ((m = re.exec(line)) !== null) {
        var cued = m[1], dec = m[2];
        var s = cued || dec;
        var v = parseFloat(s);
        if (isNaN(v) || v <= 0) continue;
        if (s.indexOf('.') === -1 && /^\d{6,}$/.test(s)) continue; // bare HSN/SAC/serial (no decimals)
        if (!cued && v < 10) continue;                     // ignore 1.20V / 5.60 specs
        nums.push(v);
      }
    }
    if (!nums.length) return { rate: null, total: null };
    return { rate: nums[0], total: nums[nums.length - 1] };
  }

  // Weighted keyword score for one (line, category): explicit STRONG nouns
  // count 3×, broad model/brand patterns 1×. A decisive noun (score >= 3)
  // therefore outranks any pile-up of incidental model-token overlaps.
  // Serial number printed on an invoice line. Indian retailer invoices label it
  // "S/N", "Serial No", "SL No", "IMEI/Serial" etc., usually followed by a long
  // alphanumeric run. We only accept a labelled serial — an unlabelled code is
  // far too easy to confuse with an HSN code, a part number or a quantity.
  var SERIAL_LABEL_RE = /\b(?:s\s*\/?\s*n|serial(?:\s*(?:no|number|#))?|sl\s*no)\b\s*[:.#-]?\s*([A-Za-z0-9][A-Za-z0-9\-\/]{5,})/i;

  function extractSerial(line) {
    if (!line) return null;
    var m = String(line).match(SERIAL_LABEL_RE);
    if (!m) return null;
    var s = (m[1] || '').trim().replace(/[.,;]+$/, '');
    // Reject pure-digit runs that are really HSN/SAC codes (6-9 digits).
    if (/^\d{6,9}$/.test(s)) return null;
    return s.length >= 6 ? s : null;
  }

  function keywordScore(line, category) {
    var strong = STRONG_HINTS[category] || [];
    var model = CATEGORY_HINTS[category] || [];
    var s = 0, i;
    for (i = 0; i < strong.length; i++) if (strong[i].test(line)) s += 3;
    for (i = 0; i < model.length; i++) if (model[i].test(line)) s += 1;
    return s;
  }

  // Rank every category for a line by weighted score (descending), keeping only
  // categories with any evidence.
  function rankCategories(line) {
    var scores = {};
    var accessory = ACCESSORY.test(line);
    ALL_CATEGORIES.forEach(function (c) {
      var s = keywordScore(line, c);
      // 1.23 — every word counts: the product families add to the nouns.
      (FAMILY_HINTS[c] || []).forEach(function (re) { if (re.test(line)) s += 1; });
      (FAMILY_STRONG[c] || []).forEach(function (re) { if (re.test(line)) s += 3; });
      // An accessory line is none of the eight parts, unless it names the part.
      if (accessory && s > 0 && !namesPart(line, c)) s = 0;
      scores[c] = s;
    });
    var ranked = ALL_CATEGORIES.filter(function (c) { return scores[c] > 0; })
      .sort(function (a, b) { return scores[b] - scores[a]; });
    return { scores: scores, ranked: ranked, topScore: ranked.length ? scores[ranked[0]] : 0 };
  }

  // (Removed in v1.5.0: bestCatalogMatch. Invoice lines are no longer scored
  // against the catalog — the invoice IS the source of truth for what the part
  // is. The catalog is grown FROM invoices instead; see
  // upsertInvoiceComponentsToCatalog() in app.js.)

  // A line that begins a new invoice row: a leading serial index ("1 ", "2)")
  // or a price on the line. A digit glued to a unit ("16GB", "2TB") is NOT a
  // serial. Used to know where one item ends and the next begins.
  function startsNewRow(line, hasPrice) {
    if (hasPrice) return true;
    return /^\s*\d{1,3}[\s\).\-]/.test(line) && !/^\s*\d{1,3}\s*(gb|tb|mhz|ghz|w|mm)\b/i.test(line);
  }

  // Reconstruct full item rows from possibly-wrapped PDF lines. A description
  // that wraps ("MSI B850M Gaming Pro" / "WIFI6E M-ATX Motherboard") arrives as
  // two physical lines — the continuation has no price and no serial index, so
  // we fold it back into its row. THIS is what stops a wrapped board name from
  // being split and mis-filed under Storage.
  // 1.23 — where the item table ends: the subtotal, the totals, the terms and
  // the bank details. Before this the reader dropped "SUBTOTAL" as noise and
  // glued every line under it ("received. Order: Confirmed orders cannot be
  // cancelled. Liability: …") onto the last item's name — a cooler became a
  // paragraph, and that paragraph went into the parts list.
  var ITEMS_END = /^\s*(sub[\s-]*total|total\s*(amount|value|qty)?\b|grand\s*total|taxable\s*(amount|value)|terms\s*(&|and)\s*conditions|bank\s*details|amount\s*(chargeable\s*)?\(?in\s*words|total\s*amount\s*\(in\s*words\)|declaration\b|for\s+neo\s*tokyo)/i;
  // Words of the footer and the payment block: never part of a product name.
  // 1.23 — is this fit for the shared parts list that every PC searches? A
  // product's name only: never footer or payment words, a money amount, or a
  // serial glued on the end. (1.22 added "MSI MAG Coreliquid E360 … received.
  // Order: Confirmed orders cannot be cancelled. … Liability …" and a payment line.)
  var NOT_A_PRODUCT = /\b(received|confirmed\s*orders?|cancell?ed|liability|force\s*majeure|warranty\s*:|payment|surcharge|quotation|valid\s*until|bank|ifsc|account\s*no|signature|rupees|balance|upi|neft|rtgs|transfer|place\s*of\s*supply|terms|conditions|sub\s*total|total|gst|hsn|private\s*limited|pvt\.?\s*ltd)\b/i;
  function looksLikeProductName(name) {
    var s = String(name || '').trim();
    if (s.length < 3 || s.length > 90) return false;
    if (s.split(/\s+/).length > 16) return false;
    if (NOT_A_PRODUCT.test(s)) return false;
    if (/₹|\brs\.?\s*\d|\d{1,3}(,\d{2,3})+(\.\d{1,2})?/i.test(s)) return false;     // a money amount
    if (serialLike(s.split(/\s+/).pop())) return false;                               // a serial on the end
    return true;
  }
  var FOOTER_WORDS = /\b(received|confirmed\s*orders?|cancell?ed|liability|liable|force\s*majeure|warranty\s*:|payment\s*:|payments?\s*attract|surcharge|quotation\s*validity|valid\s*until|advance\s*payment|bank\s*(name|details)|ifsc|account\s*(no|number)|signature|rupees|balance|upi\b|neft|rtgs|place\s*of\s*supply|original\s*for\s*recipient|authori[sz]ed\s*signatory|e\.?\s*&\s*o\.?\s*e)\b/i;

  function reconstructRows(text) {
    // The item table only: from the first line to where the table ends. A
    // numbered line with a price after the end (page 2 of a long invoice)
    // starts the items again.
    var all = normalizeLines(text), lines = [], ended = false, seenItem = false;
    all.forEach(function (l) {
      if (ITEMS_END.test(l)) { if (seenItem) ended = true; return; }
      var priced = extractPrices(l).rate != null;
      if (ended) {
        if (!(priced && /^\s*\d{1,3}[\s\).\-]+[A-Za-z]/.test(l))) return;
        ended = false;
      }
      if (!isCandidate(l)) return;
      if (priced && /[a-z]{3,}/i.test(l)) seenItem = true;
      lines.push(l);
    });
    var rows = [];
    var leading = [];   // continuation lines seen before the first real row
    lines.forEach(function (orig) {
      var pr = extractPrices(orig);
      var hasPrice = pr.rate != null;
      // 1.23 — a line that is only a serial ("602-V537-85SB2510002794") is the
      // serial of the item above it, not a new item (its "602-" looked like a
      // row number).
      var onlySerial = !hasPrice && serialOnlyLine(orig);
      if (onlySerial) {
        if (rows.length) (rows[rows.length - 1].serialLines = rows[rows.length - 1].serialLines || []).push(onlySerial);
        return;
      }
      // A line that carries a price but, once its HSN/qty/warranty/price columns
      // are stripped, has NO product words is the numeric TAIL of the item whose
      // name is above it (common when a long name wraps: the "HSN … Rate Tax
      // Total" columns land on their own physical line). It must feed its price
      // to the current row, NOT start a new one — otherwise the wrapped item
      // loses its price and the tail becomes a junk row. This is what dropped
      // the RAM/case/storage/GPU prices and hid the GPU entirely.
      var nameText = cleanInvoiceName(orig);
      var isMetaTail = !/[a-z]{2,}/i.test(nameText);
      // Leading item index ("1 AMD…", "9) INNO3D…") — the strongest new-row
      // signal. A number glued to a unit ("16GB", "2TB") is never an index.
      var hasIndex = /^\s*\d{1,3}[\).\-]\s*[A-Za-z]/.test(orig) ||
        (/^\s*\d{1,2}\s+[A-Za-z]/.test(orig) &&
          !/^\s*\d{1,3}\s*(gb|tb|mhz|ghz|w|watt|mm)\b/i.test(orig));

      var startNew;
      if (isMetaTail) startNew = false;         // numeric/HSN/price tail → attach
      else if (hasIndex) startNew = true;       // "N  Product…" → new item
      else if (!rows.length) startNew = true;   // first real product line
      else if (hasPrice) startNew = true;       // priced product line, no index → new item
      else startNew = false;                    // wrapped-name continuation

      if (startNew) {
        rows.push({ parts: [orig], rate: pr.rate, total: pr.total });
      } else if (rows.length) {
        // continuation of the current row. A wrapped NAME contributes its text;
        // a numeric TAIL contributes only its price (its HSN/qty digits must not
        // pollute the name — that's what left a stray "8471" on the case).
        var row = rows[rows.length - 1];
        // 1.23 — a "Serial: …" line under the item is kept with it (the name
        // cleanup drops the serial from the name; extractSerial reads it).
        // 1.23 — a line of the footer or the payment block never joins a name.
        if (FOOTER_WORDS.test(orig) && !extractSerial(orig)) return;
        if (!isMetaTail || extractSerial(orig)) row.parts.push(orig);
        if (row.rate == null && hasPrice) { row.rate = pr.rate; row.total = pr.total; }
      } else {
        leading.push(orig);
      }
    });
    if (leading.length && rows.length) rows[0].parts = leading.concat(rows[0].parts);
    // Materialize each row: cleaned display text + its quantity. 1.12.5 — an
    // identical line (the same RAM stick billed twice) adds its quantity to
    // the first instead of being dropped.
    var seen = {}; var out = [];
    rows.forEach(function (row) {
      var joined = row.parts.join(' ');
      var text2 = cleanInvoiceName(joined);
      if (text2.length < 3) return;
      var qty = extractQty(joined, row.rate, row.total);
      // 1.23 — the quantity column just before the price ("… 5600MHz 2
      // 5,084.75 10,169.50", maybe after an HSN code) is not part of the name.
      // Only when the line's money agrees it is the quantity.
      var colQ = joined.match(/\s(\d{1,2})\s+(?:₹|rs\.?\s*|inr\s*)?\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?/i);
      var mathQ = qty >= 2 && row.rate && row.total && GST_FACTORS.some(function (f) { return Math.abs(row.total / (row.rate * f) - qty) < 0.01 * qty; });
      if (colQ && +colQ[1] === qty && (qty === 1 || mathQ)) text2 = text2.replace(new RegExp('\\s' + qty + '$'), '').trim();
      // 1.23 — a bare number left at the end of the name that, in the line,
      // comes AFTER the first price is a money column (a tax amount printed
      // without a comma: "4,000 720 4,720"), not part of the name. A model
      // number ("Lancool 216") comes before the prices and is never touched.
      var firstPrice = joined.match(/\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?/);
      if (firstPrice) {
        var head = ' ' + joined.slice(0, firstPrice.index) + ' ', tail = ' ' + joined.slice(firstPrice.index) + ' ';
        var ws = text2.split(/\s+/);
        while (ws.length > 2 && /^\d{1,6}(\.\d{1,2})?$/.test(ws[ws.length - 1]) &&
               tail.indexOf(' ' + ws[ws.length - 1] + ' ') !== -1 && head.indexOf(' ' + ws[ws.length - 1] + ' ') === -1) ws.pop();
        text2 = ws.join(' ');
      }
      // 1.23 — serials glued to the end of the name go to the serial list.
      var split = splitTrailingSerials(text2);
      text2 = split.name;
      var sns = [];
      var add = function (x) { if (x && sns.indexOf(x) === -1) sns.push(x); };
      add(extractSerial(joined));
      split.serials.forEach(add);
      (row.serialLines || []).forEach(add);
      var k = text2.toLowerCase();
      if (seen[k] != null) {
        out[seen[k]].qty += qty;
        sns.forEach(function (x) { if (out[seen[k]].serials.indexOf(x) === -1) out[seen[k]].serials.push(x); });
        return;
      }
      seen[k] = out.length;
      out.push({ text: text2, orig: joined, rate: row.rate, total: row.total, qty: qty, serials: sns });
    });
    return out;
  }

  /*
    buildFromInvoice(text, catalogMatcher, opts) → INVOICE-FIRST (v1.4.11)

    The invoice is the source of truth. We do NOT rewrite component names from
    the catalog — the spec name is the customer's actual invoice line, in full
    (brand + model + specs). The catalog is only grown FROM invoices later
    (app.js upserts each result into component_prices, invoice price wins).

    Category assignment is keyword-only (no catalog scoring), which removed the
    class of bug where a wrapped/partial line scored against an unrelated SKU
    and landed in the wrong field.

    results[category] = { rawLine, matchedName, displayName, priceInr,
      invoicePriceInr, invoiceLineTotal, priceSource:'invoice', confidence,
      status:'matched'|'review', category }
      status: 'matched' when a category keyword clearly fits, else 'review'.
  */
  function buildFromInvoice(text, catalogMatcher, opts) {
    opts = opts || {};
    var cleanName = (typeof window !== 'undefined' && window.NeoQcMatcher && window.NeoQcMatcher.cleanName) || function (s) { return s; };

    var rows = reconstructRows(text);

    // Rank each ROW's candidate categories by weighted keyword score. Assigning
    // by row (argmax) — rather than by flat (row,category) tuples — is what
    // fixes the "wrong part under the wrong component" bug: previously a row
    // displaced from its true category (because a stronger row claimed it first)
    // was dumped into whatever weaker category was still open on a stray
    // model-token hit. Now a row only ever lands in its OWN best-fitting open
    // category, or a fallback that ITSELF has decisive (strong-noun) evidence —
    // otherwise it is left out rather than mis-filed.
    var rowInfos = rows.map(function (row) {
      var r = rankCategories(row.text);
      return { row: row, scores: r.scores, ranked: r.ranked, topScore: r.topScore };
    });
    // Most-confident rows claim their category first.
    rowInfos.sort(function (a, b) { return b.topScore - a.topScore; });

    var results = {};
    function ramSize(t) { var p = RamSpec ? RamSpec.parseName(t) : null; return p ? (p.perStickGB || null) : null; }

    // 1.23 — the best fit for the whole invoice, not first come first served.
    // Every row is scored for every part; we pick the combination (one row per
    // part, one part per row) with the highest total. Before this, the first
    // confident row took a part for good: a "Case fan" line took the Case and
    // the real cabinet was dropped. Two rules stay: a row takes a part that is
    // not its own best fit only on decisive evidence (score 3+), and a row of
    // more than 24 words (an address, the terms) is never a part. 8 parts make
    // 256 combinations of what is taken, so the search is exact and quick.
    function allowed(info, c) {
      var s = info.scores[c] || 0;
      if (s <= 0) return false;
      if (String(info.row.text).split(/\s+/).length > 24) return false;
      return c === info.ranked[0] || s >= 3;
    }
    var cats = ALL_CATEGORIES, K = cats.length, N = rowInfos.length, M = 1 << K;
    var dp = [], pick = [];
    for (var r0 = 0; r0 <= N; r0++) { dp.push(new Array(M)); pick.push(new Array(M)); }
    for (var m0 = 0; m0 < M; m0++) dp[N][m0] = 0;
    for (var ri = N - 1; ri >= 0; ri--) {
      for (var m = 0; m < M; m++) {
        var bestV = dp[ri + 1][m], bestK = -1;
        for (var k = 0; k < K; k++) {
          if (m & (1 << k) || !allowed(rowInfos[ri], cats[k])) continue;
          var v = rowInfos[ri].scores[cats[k]] + dp[ri + 1][m | (1 << k)];
          // on a tie the earlier (more confident) row takes it
          if (v > bestV || (v === bestV && bestK === -1)) { bestV = v; bestK = k; }
        }
        dp[ri][m] = bestV; pick[ri][m] = bestK;
      }
    }
    var chosenFor = new Array(N), used = 0;
    for (var rj = 0; rj < N; rj++) {
      var kk = pick[rj][used];
      chosenFor[rj] = kk >= 0 ? cats[kk] : null;
      if (kk >= 0) used |= (1 << kk);
    }

    rowInfos.forEach(function (info, idx) {
      var chosen = chosenFor[idx];
      if (!chosen) return;                             // safer to skip than mis-file
      var chosenScore = info.scores[chosen];
      var invoicePrice = info.row.rate != null ? info.row.rate : null;
      var invoiceName = cleanName(info.row.text);
      // 'matched' when the fit is decisive (an explicit noun, or two independent
      // model signals); otherwise 'review' so the tech eyeballs the assignment.
      var status = chosenScore >= 2 ? 'matched' : 'review';
      results[chosen] = {
        rawLine: info.row.text,
        matchedName: invoiceName,
        displayName: invoiceName,
        catalogName: null,
        brandConflict: false,
        sku: null,                                     // set by the catalog upsert in app.js
        priceInr: invoicePrice,
        invoicePriceInr: invoicePrice,
        invoiceLineTotal: info.row.total,
        // 1.12.5 — how many were bought (RAM: sticks = quantity × kit size).
        quantity: info.row.qty || 1,
        catalogPriceInr: null,
        priceSource: invoicePrice != null ? 'invoice' : 'none',
        confidence: Math.min(1, 0.55 + chosenScore * 0.1),
        status: status,
        category: chosen,
        // Serial printed on this invoice line (null when the invoice doesn't
        // carry one) — the technician's scan is matched against this.
        serial: extractSerial(info.row.orig) || extractSerial(info.row.text)
      };
      // 1.23 — every serial of this part (RAM: one per stick line).
      results[chosen].serials = (info.row.serials && info.row.serials.length) ? info.row.serials.slice() : (results[chosen].serial ? [results[chosen].serial] : []);
      if (!results[chosen].serial && results[chosen].serials.length) results[chosen].serial = results[chosen].serials[0];
    });

    // 1.23 — RAM sticks billed on separate lines (each with its own serial, or
    // a serial on the line under it) are one part: a RAM line left over adds
    // its quantity to the chosen one when the stick size is the same.
    if (results.ram) {
      rowInfos.forEach(function (info, idx) {
        if (chosenFor[idx] || info.ranked[0] !== 'ram') return;
        var a = ramSize(results.ram.rawLine), b = ramSize(info.row.text);
        if (!(a && b && a === b)) return;
        results.ram.quantity += info.row.qty || 1;
        (info.row.serials || []).forEach(function (sn) { if (results.ram.serials.indexOf(sn) === -1) results.ram.serials.push(sn); });
        if (results.ram.invoiceLineTotal != null && info.row.total != null) results.ram.invoiceLineTotal += info.row.total;
        results.ram.mergedLines = (results.ram.mergedLines || 1) + 1;
      });
    }
    // 1.23 — what was read but not used for a part, for the summary: a line
    // the shop should look at is never silently thrown away.
    var usedRows = {};
    rowInfos.forEach(function (info, idx) { if (chosenFor[idx]) usedRows[info.row.text] = 1; });
    var NOT_AN_ITEM = /\b(floor|arcade|road|nagar|p\.?\s*o\.?|pin\s*code|kerala|tamil\s*nadu|karnataka|cash|transfer)\b/i;
    var unused = rows.filter(function (r) { return !usedRows[r.text] && String(r.text).split(/\s+/).length <= 24 && !FOOTER_WORDS.test(r.text) && !NOT_AN_ITEM.test(r.text) &&!(results.ram && results.ram.rawLine !== r.text && ramSize(r.text) && ramSize(r.text) === ramSize(results.ram.rawLine)); })
      .map(function (r) { return r.text; });

    var filledCount = 0, reviewCount = 0;
    Object.keys(results).forEach(function (c) {
      filledCount++;
      if (results[c].status !== 'matched') reviewCount++;
    });

    return { results: results, filledCount: filledCount, reviewCount: reviewCount, candidateLines: rows, unused: unused };
  }

  // ── 1.23: the invoice's header and every product on it, for the RMA forms ──
  // An RMA needs the invoice number and date (the warranty runs from it), who
  // it was billed to, and the one part being claimed, which can be anything
  // on the bill (a second SSD, a monitor), not only the eight build parts.

  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  var DATE_RE = /\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})\b|\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})(?:st|nd|rd|th)?[\s\-]+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*[\s\-,]+(\d{4})\b/i;
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  // The first date in s as YYYY-MM-DD (Indian day-first order), or ''.
  function isoDateIn(s) {
    var m = String(s || '').match(DATE_RE);
    if (!m) return '';
    var d, mo, y;
    if (m[4]) { y = +m[4]; mo = +m[5]; d = +m[6]; }
    else if (m[7]) { d = +m[7]; mo = MONTHS[m[8].toLowerCase().slice(0, 4)] || MONTHS[m[8].toLowerCase().slice(0, 3)]; y = +m[9]; }
    else { d = +m[1]; mo = +m[2]; y = +m[3]; if (m[3].length === 2) y += 2000; }
    if (!(y >= 2000 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return '';
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCMonth() !== mo - 1) return '';                 // 31/02 and the like
    return y + '-' + pad2(mo) + '-' + pad2(d);
  }
  var INVOICE_NO_SAME_LINE = /\b(?:tax\s*)?invoice\s*(?:no|number|#)\.?\s*[:#\-]?\s*([A-Za-z0-9][A-Za-z0-9\/\-]{1,29})/i;
  var BILL_TO = /\b(?:bill(?:ed)?\s*to|buyer|sold\s*to|customer\s*(?:name|details)?\s*:)/i;
  var LABEL_WORD = /^(invoice|date|dated|no|number|bill|ship|to|buyer|customer|name|details|mobile|phone|gstin|place|state)$/i;
  // "Asha Menon Asha Menon" — the Bill To and Ship To columns side by side, same name.
  function dedupeColumns(s) {
    var w = String(s).trim().split(/\s+/);
    if (w.length >= 2 && w.length % 2 === 0) {
      var a = w.slice(0, w.length / 2).join(' '), b = w.slice(w.length / 2).join(' ');
      if (a.toLowerCase() === b.toLowerCase()) return a;
    }
    return w.join(' ');
  }
  function mobileIn(s) {
    var m = String(s || '').replace(/[()]/g, ' ').match(/(?:\+?91[\s\-]?)?\b([6-9]\d{4})[\s\-]?(\d{5})\b/);
    return m ? m[1] + m[2] : '';
  }
  function readInvoiceHeader(text) {
    var lines = normalizeLines(text);
    var out = { invoiceNo: '', date: '', customerName: '', customerPhone: '', fromNeoTokyo: false, proforma: false };
    if (!lines.length) return out;
    var billIdx = -1;
    for (var i = 0; i < Math.min(lines.length, 60); i++) { if (BILL_TO.test(lines[i])) { billIdx = i; break; } }
    var head = lines.slice(0, billIdx > 0 ? billIdx : Math.min(lines.length, 14)).join(' \n ');
    out.fromNeoTokyo = /\bneo\s*tokyo\b|neotokyo\.in/i.test(head);
    out.proforma = /\bpro\s*-?\s*forma\b/i.test(head);

    // Invoice number and date: on the label's own line ("Invoice No: 123"), or
    // in a row of values under a row of labels ("Invoice No. Invoice Date"
    // then "204492 23/09/2026"), as the shop's own template prints them.
    for (var j = 0; j < Math.min(lines.length, 40) && !(out.invoiceNo && out.date); j++) {
      var L = lines[j];
      if (!/invoice|bill\s*no|\bdate\b|\bdated\b/i.test(L)) continue;
      var same = L.match(INVOICE_NO_SAME_LINE);
      if (same && /\d/.test(same[1]) && !LABEL_WORD.test(same[1]) && !out.invoiceNo) out.invoiceNo = same[1].replace(/[\/\-]+$/, '');
      var dSame = L.match(/\b(?:invoice\s*date|dated|date)\b\s*[:\-]?\s*(.{6,20})/i);
      if (dSame && !out.date) out.date = isoDateIn(dSame[1]);
      if (/\b(?:invoice|bill)\s*(?:no|number|#)/i.test(L) && (!out.invoiceNo || !out.date)) {
        for (var k = j + 1; k <= j + 5 && k < lines.length; k++) {
          if (BILL_TO.test(lines[k])) break;
          var row = lines[k].match(/^\s*([A-Za-z]{0,6}[\-\/]?\d[A-Za-z0-9\/\-]{1,24})\s+(.+)$/);
          if (!row) continue;
          var dd = isoDateIn(row[2]);
          if (!dd) continue;
          if (!out.invoiceNo) out.invoiceNo = row[1];
          if (!out.date) out.date = dd;
          break;
        }
      }
    }
    if (!out.date) {                      // a lone date near the top
      for (var q = 0; q < Math.min(lines.length, billIdx > 0 ? billIdx + 1 : 15); q++) {
        var dq = isoDateIn(lines[q]);
        if (dq) { out.date = dq; break; }
      }
    }

    // Who it was billed to: after the label on its line, else the next line.
    if (billIdx >= 0) {
      var after = lines[billIdx].replace(/^.*?\b(?:bill(?:ed)?\s*to|buyer|sold\s*to|customer\s*(?:name|details)?)\s*[:\-]?\s*/i, '')
        .replace(/\bship(?:ped)?\s*to\b.*$/i, '').trim();
      var cand = after && /[a-z]{2,}/i.test(after) ? after : (lines[billIdx + 1] || '');
      cand = dedupeColumns(cand.replace(/\bship(?:ped)?\s*to\b.*$/i, '').replace(/^(?:name|m\/s|mr|mrs|ms)\.?\s*[:\-]?\s*/i, ''));
      // a name, not an address or a number
      if (/[a-z]{2,}/i.test(cand) && (cand.match(/\d/g) || []).length <= 2 && cand.split(/\s+/).length <= 8 && !NOISE_LINE.test(cand)) {
        out.customerName = cand.replace(/[,;:]+$/, '').trim();
      }
      for (var p = billIdx; p < Math.min(lines.length, billIdx + 9); p++) {
        if (/\b(?:place\s*of\s*supply|hsn|qty|items?\b)/i.test(lines[p]) && p > billIdx) break;
        var ph = mobileIn(lines[p]);
        if (ph) { out.customerPhone = ph; break; }
      }
    }
    return out;
  }

  // The RMA kind for an invoice part (rma.js KIND_ORDER).
  var KIND_OF_CATEGORY = { cpu: 'cpu', gpu: 'gpu', motherboard: 'motherboard', ram: 'ram', psu: 'psu', cooler: 'cooler' };
  function rmaKindOf(category, name) {
    var n = String(name || '');
    if (category === 'storage' || (!category && /\b(ssd|nvme|hdd|hard\s*(disk|drive))\b/i.test(n))) {
      return /\bhdd\b|hard\s*(disk|drive)|\b\d{4}\s*rpm\b|barracuda|ironwolf|skyhawk|\bwd\s*(purple|red)\b/i.test(n) && !/\b(ssd|nvme)\b/i.test(n) ? 'hdd' : 'ssd';
    }
    if (KIND_OF_CATEGORY[category]) return KIND_OF_CATEGORY[category];
    if (/\bmonitor\b|\bdisplay\b|\b\d{2}(\.\d)?\s*(?:"|inch|in\b)|\b\d{2,3}\s*hz\b.*\b(ips|va|oled|qhd|fhd|uhd)\b|\b(ips|va|oled|qhd|fhd|uhd)\b.*\b\d{2,3}\s*hz\b/i.test(n)) return 'monitor';
    if (/\b(keyboard|mouse|mice|headset|headphones?|earphones?|earbuds|webcam|speakers?|microphone|mic|gamepad|controller|mouse\s*pad|joystick)\b/i.test(n)) return 'peripheral';
    if (/\b(laptop|notebook)\b/i.test(n)) return 'laptop';
    return 'other';
  }

  // Charges, not parts: never offered as the part of an RMA.
  var NOT_A_PART = /\b(labou?r|service\s*charges?|installation|assembly|assembling|delivery|shipping|courier\s*charges?|packing|handling|freight|os\s*install(ation)?|windows\s*install(ation)?)\b/i;
  // Every product on the invoice, in the order printed, for "which part is
  // this RMA for?". The eight build parts come from buildFromInvoice (its
  // names and serials); every other priced product line is added after them.
  function invoiceItems(text, catalogMatcher) {
    var b = buildFromInvoice(text, catalogMatcher, {});
    var cleanName = (typeof window !== 'undefined' && window.NeoQcMatcher && window.NeoQcMatcher.cleanName) || function (s) { return s; };
    var order = {};
    (b.candidateLines || []).forEach(function (r, i) { if (order[r.text] == null) order[r.text] = i; });
    var items = [], used = {};
    Object.keys(b.results).forEach(function (c) {
      var r = b.results[c];
      used[r.rawLine] = 1;
      items.push({ category: c, kind: rmaKindOf(c, r.displayName), name: r.displayName, serial: r.serial || '',
                   serials: (r.serials || []).slice(), price: r.priceInr, qty: r.quantity || 1, at: order[r.rawLine] != null ? order[r.rawLine] : 999 });
    });
    (b.candidateLines || []).forEach(function (row, i) {
      if (used[row.text] || (row.rate == null && row.total == null)) return;
      if (NOISE_LINE.test(row.text) || FOOTER_WORDS.test(row.text) || NOT_A_PART.test(row.text)) return;
      var name = cleanName(row.text);
      if (!looksLikeProductName(name) || name.split(/\s+/).length > 24) return;
      var rk = rankCategories(row.text);
      var cat = rk.topScore > 0 ? rk.ranked[0] : null;
      if (cat === 'case' && !/\b(cabinet|chassis|tower|case)\b/i.test(name)) cat = null;
      var sns = (row.serials || []).slice();
      items.push({ category: cat, kind: rmaKindOf(cat, name), name: name, serial: sns[0] || '', serials: sns,
                   price: row.rate, qty: row.qty || 1, at: i });
    });
    items.sort(function (a, b2) { return a.at - b2.at; });
    items.forEach(function (it) { delete it.at; });
    return { header: readInvoiceHeader(text), items: items };
  }

  var api = {
    readInvoiceHeader: readInvoiceHeader,
    invoiceItems: invoiceItems,
    rmaKindOf: rmaKindOf,
    isoDateIn: isoDateIn,
    buildFromInvoice: buildFromInvoice,
    normalizeLines: normalizeLines,
    reconstructRows: reconstructRows,
    brandConflict: brandConflict,
    brandOf: brandOf,
    // exposed for unit tests / debugging
    _isCandidate: isCandidate,
    _stripRowNoise: stripRowNoise,
    _cleanInvoiceName: cleanInvoiceName,
    _extractQty: extractQty,
    _keywordScore: keywordScore,
    _rankCategories: rankCategories,
    _splitTrailingSerials: splitTrailingSerials,
    _serialLike: serialLike,
    looksLikeProductName: looksLikeProductName,
    extractSerial: extractSerial,
    ALL_CATEGORIES: ALL_CATEGORIES
  };

  if (typeof window !== 'undefined') window.NeoQcInvoiceImport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
