// Security #3 (Dec 2026): this window has no Node. require() here is
// bridge-require.js: 'electron' gives the bridge-backed ipcRenderer, 'fuse.js'
// gives window.Fuse (vendor/fuse). Files come through the main process.
const { ipcRenderer } = require('electron');
const Fuse = require('fuse.js');

// Global safety net. An unhandled exception or promise rejection in the
// renderer can leave the UI wedged — and because this is a frameless window,
// a wedged renderer shows as an unresponsive WHITE screen with white window
// controls. Catch and log both (the main process mirrors renderer console to
// electron-log) so a single stray async failure never kills the session, and
// so we have a breadcrumb if it recurs.
window.addEventListener('error', (e) => {
  console.error('[GlobalError]', e.message, (e.filename || '') + ':' + (e.lineno || ''), e.error && e.error.stack);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  console.error('[UnhandledRejection]', r && (r.stack || r.message || String(r)));
});

// Component Autocomplete Database
//
// Primary source: a local cache of Supabase's component_prices table (5,000+
// real, priced parts scraped from pcstudio.in), matched via shared/matcher.js
// (the same token-weighted scorer ppi_sync.py uses — far better than generic
// string distance for spec text like "RTX 4060 Ventus 2X 8GB").
//
// Fallback: the old hand-curated assets/component-data/*.json name lists +
// Fuse.js, used only until the first successful catalog sync (or if the app
// is fully offline with no cache yet) — never worse than the pre-existing
// behavior, only strictly better once the real catalog is available.
let componentDB = {
  cpu: [],
  gpu: [],
  motherboard: [],
  ram: [],
  storage: [],
  psu: [],
  case: [],
  cooler: []
};
let fuseInstances = {};
let catalogMatcher = null;   // NeoQcMatcher.Matcher instance over the cached real catalog, once loaded
let catalogSyncedAt = null;

// The lists ship in assets/component-data. Security #3: the main process reads
// them (asset:read only serves files on its allowlist); they arrive a moment
// after start-up, which is fine for the type-ahead fallback that uses them.
function loadComponentDatabase() {
  const categories = ['cpu', 'gpu', 'motherboard', 'ram', 'storage', 'psu', 'case', 'cooler'];
  categories.forEach(async (cat) => {
    try {
      const text = await ipcRenderer.invoke('asset:read', `component-data/${cat}.json`, 'text');
      if (typeof text !== 'string') { console.warn(`Component database file not found: ${cat}.json`); return; }
      componentDB[cat] = JSON.parse(text);
      fuseInstances[cat] = new Fuse(componentDB[cat], {
        threshold: 0.4,
        distance: 100
      });
    } catch (e) {
      console.error(`Failed to load component data for ${cat}:`, e);
    }
  });
}

// Load whatever catalog cache is already on disk (instant, offline-capable —
// this is what most app launches will use, since the fresh sync below
// happens in the background and simply replaces this once it lands).
async function loadCatalogCacheFromDisk() {
  try {
    const cached = await ipcRenderer.invoke('catalog:read-cache');
    if (cached && Array.isArray(cached) && cached.length && window.NeoQcMatcher) {
      catalogMatcher = new window.NeoQcMatcher.Matcher(cached);
      console.log(`Catalog cache loaded from disk: ${cached.length} components.`);
    }
  } catch (e) {
    console.error('Failed to load catalog cache from disk:', e);
  }
}

// Pull the live component_prices table from Supabase and persist it locally.
// Runs in the background (not awaited at boot) so it never blocks the splash
// screen — the disk cache (or the assets/component-data fallback) covers the
// gap until this completes.
async function syncCatalogCache() {
  if (!supabaseClient) return;
  try {
    const all = [];
    let offset = 0;
    const PAGE = 1000;
    while (true) {
      const { data, error } = await supabaseClient
        .from('component_prices')
        .select('sku,name,category,price_inr')
        .range(offset, offset + PAGE - 1);
      if (error) throw error;
      if (!data || !data.length) break;
      all.push(...data);
      if (data.length < PAGE) break;
      offset += PAGE;
    }
    if (!all.length) return;

    await ipcRenderer.invoke('catalog:write-cache', all);
    if (window.NeoQcMatcher) {
      catalogMatcher = new window.NeoQcMatcher.Matcher(all);
    }
    catalogSyncedAt = new Date().toISOString();
    console.log(`Catalog cache synced from Supabase: ${all.length} components.`);
  } catch (e) {
    console.error('Catalog cache sync failed (using disk cache / bundled fallback instead):', e);
  }
}

// Track the resolved sku/price behind whatever text is currently sitting in
// each spec input — nothing writes this into ticket.specs yet (that stays a
// plain string, unchanged), but it's available in-memory for later use
// (e.g. a future "Search Online" flow, or richer PPI wiring) without a
// second lookup once a real catalog suggestion has been picked.
const specFieldMatches = {};

// ── v2.0.0 — build ownership + priority tiers ──────────────────────────────
// Every build belongs to the sales executive who closed it; the build priority
// (5 levels) classifies the ticket. Priority auto-sets from the build value and
// maps to an internal tier (never shown to staff). Stored in specs.__build so
// cross-machine sync carries it with no schema change.
const BUILD_TIER_BY_IMPORTANCE = { light: 1, medium: 2, important: 3, high_value: 4, exceptional: 5 };
let salesExecsCache = null;
let buildImportanceManual = false;   // true once the coordinator overrides the auto value

// Amount → priority: <1.5L Light, 1.5–2L Medium (2L inclusive), >2L Important.
// High Value / Exceptional are manual-only (the coordinator sets them).
function importanceFromAmount(total) {
  if (!total || total <= 0) return null;
  if (total < 150000) return 'light';
  if (total <= 200000) return 'medium';
  return 'important';
}

function computeBuildTotal() {
  let t = 0;
  Object.keys(specFieldMatches).forEach(k => {
    const m = specFieldMatches[k];
    if (m && typeof m.priceInr === 'number' && m.priceInr > 0) t += m.priceInr;
  });
  // On edit, this session has no fresh picks — fall back to the ticket's stored prices.
  if (t === 0 && editingTicketId) {
    const et = appState.tickets.find(x => x.id === editingTicketId);
    const sp = et && (et.specPrices || (et.specs && et.specs.__prices));
    if (sp) Object.values(sp).forEach(v => { if (typeof v === 'number' && v > 0) t += v; });
  }
  return t;
}

async function populateSalesExecs(selected) {
  const sel = document.getElementById('form-sales-exec');
  if (!sel) return;
  try {
    // v1.11 — people who have left (active = false) are no longer offered.
    // The cache is per sign-in (cleared at sign-in and sign-out), so a new or
    // renamed sales executive shows up without restarting the app.
    if (!salesExecsCache && supabaseClient) {
      const { data } = await supabaseClient.from('profiles')
        .select('full_name,email,designation').ilike('designation', '%Sales Executive%').eq('active', true);
      salesExecsCache = (data || []).filter(p => p.full_name).sort((a, b) => a.full_name.localeCompare(b.full_name));
    }
  } catch (e) { console.warn('sales execs load failed:', e && e.message); }
  const list = (salesExecsCache || []).slice();
  const cur = selected != null ? selected : sel.value;
  // The build's existing owner is always an option, even when they are not in
  // the list (left, re-designated, or stamped by the website's quote builder),
  // so it is shown and saving never silently changes it.
  if (cur && !list.some(p => String(p.email || '').toLowerCase() === String(cur).toLowerCase())) {
    list.push({ email: cur, full_name: cur + ' (not in the list)' });
  }
  sel.innerHTML = '<option value="">— Select who closed this sale —</option>' +
    list.map(p => `<option value="${escapeHtmlLite(p.email)}">${escapeHtmlLite(p.full_name)}</option>`).join('');
  if (cur) {
    const match = list.find(p => String(p.email || '').toLowerCase() === String(cur).toLowerCase());
    sel.value = match ? match.email : cur;
  }
}

// ══ COMPONENT VERIFICATION (v2.0.0 Chunk B) ═══════════════════════════════
// The first QC gate. For each component the technician scans the serial off the
// physical box; we compare it to the serial captured from that component's
// invoice line and record the box condition. Everything is stored in
// specs.__verify (JSONB) so cross-machine sync carries it with no schema change.
const CV_COMPONENTS = [
  { key: 'motherboard', label: 'Motherboard', specField: 'form-spec-mobo',         legacy: 'serial-motherboard' },
  { key: 'cpu',         label: 'Processor',   specField: 'form-spec-cpu',          legacy: null },
  { key: 'gpu',         label: 'Graphics Card', specField: 'form-spec-gpu',        legacy: 'serial-gpu' },
  { key: 'ram',         label: 'Memory (RAM)', specField: 'form-spec-ram',         legacy: 'serial-ram', multi: true },
  { key: 'storage',     label: 'Storage',     specField: 'form-spec-storage',      legacy: 'serial-ssd' },
  { key: 'psu',         label: 'Power Supply', specField: 'form-spec-psu',         legacy: null },
  { key: 'cooler',      label: 'Cooler',      specField: 'form-spec-cooler-model', legacy: null },
  { key: 'case',        label: 'Cabinet',     specField: 'form-spec-case',         legacy: 'serial-cabinet' }
];

// Every field a barcode scanner is ever pointed at, in document order:
// procurement (goods-in) first, then component verification (build time). Used by
// the ticket form's Enter guard to step from one scan box to the next. Keep this
// in sync if a new scan field is added, or Enter will simply stop advancing there.
const SCAN_FIELD_SEL = '.proc-partno, .proc-serial, .cv-scan, .cv-scan-extra';
let _lastScanAdvance = 0;   // debounces CR+LF scanners that send two Enters
let _lastScanEl = null;     // paired with the clock so CR+LF is told apart from a fast rescan

// The eleven QC checkboxes, in form order. This was a local array inside the
// "Check All" handler; the lock state and the new counter need the same list,
// and two copies would drift the moment a check is added.
const QC_CHECK_IDS = [
  'qc-phys-cabinet', 'qc-phys-motherboard', 'qc-phys-ram', 'qc-phys-screws',
  'qc-soft-windows', 'qc-soft-drivers', 'qc-soft-bios',
  'qc-port-usb', 'qc-port-video', 'qc-port-audio', 'qc-port-wifi'
];

// Live "N / 11" beside the QC heading. Assembly, Procurement and Component
// Verification all carried a count; QC — the longest list — carried none.
function refreshQcBadge() {
  const badge = document.getElementById('qc-status-badge');
  if (!badge) return;
  const done = QC_CHECK_IDS.filter(id => {
    const el = document.getElementById(id);
    return el && el.checked;
  }).length;
  badge.textContent = `${done} / ${QC_CHECK_IDS.length}`;
  badge.classList.toggle('green', done === QC_CHECK_IDS.length);
}

// Box condition on arrival — short labels, honest meanings.
const BOX_STATUSES = [
  { v: '',            t: '— Box condition —' },
  { v: 'sealed',      t: 'Sealed box' },
  { v: 'open',        t: 'Open box' },
  { v: 'box_damaged', t: 'Box damaged · component OK' },
  { v: 'minor_mark',  t: 'Minor mark · works fine' },
  { v: 'doa',         t: 'Damaged on arrival (DOA)' }
];

// Serials read off the invoice, per category: { cpu: 'ABC123', ... }
let invoiceSerials = {};
// Technician scans + box status: { cpu: { scan, box }, ... }
let cvState = {};

// Serials differ cosmetically between print and scan (spaces, dashes, case).
function normSerial(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
// 1.23 — an invoice line can carry several serials (RAM: one per stick),
// kept as "A / B". A scan matches any of them.
function invoiceSerialList(v) { return String(v || '').split(' / ').map(normSerial).filter(Boolean); }

function cvStatusFor(key) {
  const st = cvState[key] || {};
  const scan = normSerial(st.scan);
  const inv = invoiceSerialList(invoiceSerials[key]);
  if (!scan) return 'idle';
  if (!inv.length) return 'warn';    // nothing on the invoice to compare against
  return inv.indexOf(scan) !== -1 ? 'ok' : 'bad';
}

// QoL (v1.9.5) — has this serial already been recorded on a DIFFERENT ticket?
// Catches double-entry (same part logged on two builds). Checks both the legacy
// serials map and the newer component-verification scans. Warns, never blocks —
// a re-scan of a moved part is legitimate; the tech decides.
function serialExistsOnOtherTicket(val) {
  const v = String(val || '').trim().toLowerCase();
  if (v.length < 4) return false;
  return (appState.tickets || []).some(t => {
    if (t.id === editingTicketId) return false;
    if (t.serials && Object.values(t.serials).some(s => s && String(s).trim().toLowerCase() === v)) return true;
    const comps = t.specs && t.specs.__verify && t.specs.__verify.components;
    if (comps && Object.values(comps).some(c => c && c.scan && String(c.scan).trim().toLowerCase() === v)) return true;
    return false;
  });
}

function renderComponentVerify() {
  const wrap = document.getElementById('cv-rows');
  if (!wrap) return;
  const supplied = (typeof customerSuppliedSet !== 'undefined' && customerSuppliedSet) ? customerSuppliedSet : new Set();
  const awaiting = new Set((awaitingComponentsList || []).map(a => a.category));

  let html = '', total = 0, done = 0;
  CV_COMPONENTS.forEach(c => {
    const specEl = document.getElementById(c.specField);
    const specName = specEl ? (specEl.value || '').trim() : '';
    if (!specName) return;                       // only show components on this build
    total++;
    const st = cvState[c.key] || {};
    const status = cvStatusFor(c.key);
    if (status === 'ok' || status === 'warn') done++;
    const isAwaiting = awaiting.has(c.key);
    const isSupplied = supplied.has(c.key);
    const inv = invoiceSerials[c.key];
    html += `
      <div class="cv-row ${status}${serialExistsOnOtherTicket(st.scan) ? ' dup-serial' : ''}" data-key="${c.key}">
        <div class="cv-main">
          <div class="cv-cat">${escapeHtmlLite(c.label)}
            ${isAwaiting ? '<span class="cv-chip await">⏳ Awaiting</span>' : ''}
            ${isSupplied ? '<span class="cv-chip cust">♻ Customer part</span>' : ''}
          </div>
          <div class="cv-name" title="${escapeHtmlLite(specName)}">${escapeHtmlLite(specName)}</div>
        </div>
        <div class="cv-serials">
          <div class="cv-invoice" title="Serial captured from the invoice">
            <span class="cv-slabel">Invoice</span>
            <span class="cv-sval">${inv ? escapeHtmlLite(inv) : '—'}</span>
          </div>
          <input type="text" class="cv-scan" data-key="${c.key}" value="${escapeHtmlLite(st.scan || '')}"
                 placeholder="${c.multi ? 'Stick 1 serial' : 'Scan / type serial'}" autocomplete="off" spellcheck="false">
          ${c.multi ? `
          <div class="cv-extra-serials">
            ${((st.extraScans) || []).map((val, i) => `
              <div class="cv-extra-serial">
                <input type="text" class="cv-scan-extra" data-key="${c.key}" data-idx="${i}" value="${escapeHtmlLite(val || '')}"
                       placeholder="Stick ${i + 2} serial" autocomplete="off" spellcheck="false">
                <button type="button" class="cv-serial-remove" data-key="${c.key}" data-idx="${i}" title="Remove this serial">✕</button>
              </div>`).join('')}
            <button type="button" class="cv-serial-add" data-key="${c.key}">+ Add another serial</button>
          </div>` : ''}
        </div>
        <select class="cv-box" data-key="${c.key}">
          ${BOX_STATUSES.map(b => `<option value="${b.v}"${(st.box || '') === b.v ? ' selected' : ''}>${b.t}</option>`).join('')}
        </select>
        <span class="cv-status-ic" title="${status}">${status === 'ok' ? '✓' : status === 'bad' ? '✕' : status === 'warn' ? '!' : '·'}</span>
      </div>`;
  });

  wrap.innerHTML = html || '<div class="cv-empty">Add the target build specs above — components to verify will appear here.</div>';
  const badge = document.getElementById('cv-summary-badge');
  if (badge) badge.textContent = `${done} / ${total} verified`;

  const mismatches = CV_COMPONENTS.filter(c => cvStatusFor(c.key) === 'bad');
  const doa = CV_COMPONENTS.filter(c => (cvState[c.key] || {}).box === 'doa');
  const dups = CV_COMPONENTS.filter(c => serialExistsOnOtherTicket((cvState[c.key] || {}).scan));
  const note = document.getElementById('cv-gate-note');
  if (note) {
    if (mismatches.length) {
      note.className = 'cv-gate-note bad';
      note.textContent = '✕ Serial mismatch on: ' + mismatches.map(c => c.label).join(', ') +
        ' — the part that arrived is not the one on the invoice. Flag this before building.';
    } else if (dups.length) {
      note.className = 'cv-gate-note bad';
      note.textContent = '⚠ Serial already recorded on another ticket: ' + dups.map(c => c.label).join(', ') +
        ' — check you haven\'t double-entered a part.';
    } else if (doa.length) {
      note.className = 'cv-gate-note bad';
      note.textContent = '✕ Damaged on arrival: ' + doa.map(c => c.label).join(', ') + ' — raise a replacement.';
    } else if (total && done === total) {
      note.className = 'cv-gate-note ok';
      note.textContent = '✓ All components verified against the invoice. Cleared to build.';
    } else {
      note.className = 'cv-gate-note';
      note.textContent = total ? `${total - done} component(s) still to scan.` : '';
    }
  }
}

// Mirror scans into the legacy hidden serial inputs so every existing
// save/load/report path keeps working untouched.
function syncLegacySerialFields() {
  CV_COMPONENTS.forEach(c => {
    if (!c.legacy) return;
    const el = document.getElementById(c.legacy);
    if (!el) return;
    const st = cvState[c.key] || {};
    // For multi-unit components (RAM), record every stick's serial on the report,
    // comma-joined, so both serials appear on the certificate and in the serials map.
    if (c.multi && Array.isArray(st.extraScans) && st.extraScans.length) {
      el.value = [st.scan].concat(st.extraScans).filter(Boolean).join(', ');
    } else {
      el.value = st.scan || '';
    }
  });
}

function setupComponentVerify() {
  const wrap = document.getElementById('cv-rows');
  if (!wrap) return;
  // Keep the verification list in step with the target specs (a component only
  // appears once it's on the build). Debounced so typing stays smooth.
  let cvSpecTimer = null;
  CV_COMPONENTS.forEach(c => {
    const el = document.getElementById(c.specField);
    if (!el) return;
    el.addEventListener('input', () => {
      clearTimeout(cvSpecTimer);
      cvSpecTimer = setTimeout(renderComponentVerify, 250);
    });
  });
  wrap.addEventListener('input', (e) => {
    const inp = e.target.closest('.cv-scan');
    if (inp) {
      const k = inp.dataset.key;
      cvState[k] = cvState[k] || {};
      cvState[k].scan = inp.value;
      syncLegacySerialFields();
      // Repaint just this row's state so typing isn't interrupted by a re-render.
      const row = inp.closest('.cv-row');
      if (row) {
        const s = cvStatusFor(k);
        const dup = serialExistsOnOtherTicket(inp.value);
        row.className = 'cv-row ' + s + (dup ? ' dup-serial' : '');
        inp.title = dup ? 'This serial is already recorded on another ticket' : '';
        const ic = row.querySelector('.cv-status-ic');
        if (ic) ic.textContent = s === 'ok' ? '✓' : s === 'bad' ? '✕' : s === 'warn' ? '!' : '·';
      }
      updateCvSummaryOnly();
      return;
    }
    // Extra serials for multi-unit components (e.g. two RAM sticks). Stored in
    // cvState[key].extraScans, which round-trips through the same verify save path.
    const extra = e.target.closest('.cv-scan-extra');
    if (extra) {
      const k = extra.dataset.key, idx = parseInt(extra.dataset.idx, 10);
      cvState[k] = cvState[k] || {};
      cvState[k].extraScans = cvState[k].extraScans || [];
      cvState[k].extraScans[idx] = extra.value;
      syncLegacySerialFields();
    }
  });
  // Add / remove extra serial fields (multi-unit components like a 2-stick RAM kit).
  wrap.addEventListener('click', (e) => {
    const addBtn = e.target.closest('.cv-serial-add');
    if (addBtn) {
      const k = addBtn.dataset.key;
      cvState[k] = cvState[k] || {};
      cvState[k].extraScans = cvState[k].extraScans || [];
      cvState[k].extraScans.push('');
      renderComponentVerify();
      return;
    }
    const rmBtn = e.target.closest('.cv-serial-remove');
    if (rmBtn) {
      const k = rmBtn.dataset.key, idx = parseInt(rmBtn.dataset.idx, 10);
      if (cvState[k] && Array.isArray(cvState[k].extraScans)) {
        cvState[k].extraScans.splice(idx, 1);
        syncLegacySerialFields();
        renderComponentVerify();
      }
    }
  });
  wrap.addEventListener('change', (e) => {
    const sel = e.target.closest('.cv-box');
    if (!sel) return;
    const k = sel.dataset.key;
    cvState[k] = cvState[k] || {};
    cvState[k].box = sel.value;
    renderComponentVerify();
  });
}

function updateCvSummaryOnly() {
  let total = 0, done = 0;
  CV_COMPONENTS.forEach(c => {
    const el = document.getElementById(c.specField);
    if (!el || !(el.value || '').trim()) return;
    total++;
    const s = cvStatusFor(c.key);
    if (s === 'ok' || s === 'warn') done++;
  });
  const badge = document.getElementById('cv-summary-badge');
  if (badge) badge.textContent = `${done} / ${total} verified`;
}

// ══ PROCUREMENT (v1.9.7) — incoming parts check ═══════════════════════════
// Procurement records part numbers + serials when parts arrive (before the
// technician's build-time scan), plus a basic incoming-QC checklist. Stored in
// specs.__procurement so it syncs with no schema change, and kept SEPARATE from
// the technician's cvState scan so that later scan is a second verification.
let procState = { components: {}, received: false, undamaged: false, matches: false };

function renderProcurement() {
  const wrap = document.getElementById('procurement-rows');
  if (!wrap) return;
  let html = '', total = 0, done = 0;
  CV_COMPONENTS.forEach(c => {
    const specEl = document.getElementById(c.specField);
    const specName = specEl ? (specEl.value || '').trim() : '';
    if (!specName) return;                       // only components on this build
    total++;
    const st = procState.components[c.key] || {};
    if ((st.partNo || '').trim() || (st.serial || '').trim()) done++;
    html += `
      <div class="proc-row" data-key="${c.key}">
        <div class="proc-cat">
          <div class="proc-label">${escapeHtmlLite(c.label)}</div>
          <div class="proc-name" title="${escapeHtmlLite(specName)}">${escapeHtmlLite(specName)}</div>
        </div>
        <input type="text" class="proc-partno" data-key="${c.key}" value="${escapeHtmlLite(st.partNo || '')}" placeholder="Part number" autocomplete="off" spellcheck="false">
        <input type="text" class="proc-serial" data-key="${c.key}" value="${escapeHtmlLite(st.serial || '')}" placeholder="Serial number" autocomplete="off" spellcheck="false">
      </div>`;
  });
  wrap.innerHTML = html || '<div class="cv-empty">Add the target build specs above — components to record will appear here.</div>';
  const rec = document.getElementById('proc-check-received');
  const und = document.getElementById('proc-check-undamaged');
  const mat = document.getElementById('proc-check-matches');
  if (rec) rec.checked = !!procState.received;
  if (und) und.checked = !!procState.undamaged;
  if (mat) mat.checked = !!procState.matches;
  const badge = document.getElementById('procurement-summary-badge');
  if (badge) badge.textContent = total ? `${done}/${total} recorded` : 'Incoming QC';
}

function setupProcurement() {
  const wrap = document.getElementById('procurement-rows');
  if (!wrap) return;
  wrap.addEventListener('input', (e) => {
    const partEl = e.target.closest('.proc-partno');
    const serEl = e.target.closest('.proc-serial');
    const el = partEl || serEl;
    if (!el) return;
    const k = el.dataset.key;
    procState.components[k] = procState.components[k] || {};
    if (partEl) procState.components[k].partNo = partEl.value;
    if (serEl) procState.components[k].serial = serEl.value;
    const badge = document.getElementById('procurement-summary-badge');
    if (badge) {
      let total = 0, done = 0;
      CV_COMPONENTS.forEach(c => {
        const s = document.getElementById(c.specField);
        if (!s || !(s.value || '').trim()) return;
        total++;
        const st = procState.components[c.key] || {};
        if ((st.partNo || '').trim() || (st.serial || '').trim()) done++;
      });
      badge.textContent = total ? `${done}/${total} recorded` : 'Incoming QC';
    }
  });
  const bind = (id, key) => { const cb = document.getElementById(id); if (cb) cb.addEventListener('change', () => { procState[key] = cb.checked; }); };
  bind('proc-check-received', 'received');
  bind('proc-check-undamaged', 'undamaged');
  bind('proc-check-matches', 'matches');
  // Keep the procurement rows in step with the target specs (debounced), so a
  // component appears here as soon as it's added to the build.
  let procTimer = null;
  CV_COMPONENTS.forEach(c => {
    const el = document.getElementById(c.specField);
    if (!el) return;
    el.addEventListener('input', () => { clearTimeout(procTimer); procTimer = setTimeout(renderProcurement, 250); });
  });
}

// ══ BUILD TIMER (v2.0.0 Chunk B) ══════════════════════════════════════════
// Start when assembly begins, finish only once every assembly checkbox is
// ticked. Purely for data + the warm line on the QC report — never a stopwatch
// held over the technician.
let buildTimerState = { startedAt: null, finishedAt: null, pausedMs: 0, pausedAt: null };
let buildTimerTick = null;

function fmtDuration(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + 'h ' : '') + (h || m ? m + 'm ' : '') + sec + 's';
}

// Net active build time = wall time between start and (finish or now), minus any
// paused ("on break") spans. Works while running, paused, and after finishing.
function buildTimerElapsed() {
  const { startedAt, finishedAt, pausedMs, pausedAt } = buildTimerState;
  if (!startedAt) return 0;
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  let paused = pausedMs || 0;
  if (pausedAt && !finishedAt) paused += Date.now() - new Date(pausedAt).getTime();
  return Math.max(0, end - new Date(startedAt).getTime() - paused);
}

function renderBuildTimer() {
  const disp = document.getElementById('build-timer-display');
  const btn = document.getElementById('btn-build-timer');
  const pauseBtn = document.getElementById('btn-build-pause');
  if (!disp || !btn) return;
  const { startedAt, finishedAt, pausedAt } = buildTimerState;
  const stopTick = () => { if (buildTimerTick) { clearInterval(buildTimerTick); buildTimerTick = null; } };
  if (finishedAt && startedAt) {
    disp.textContent = '⏱ ' + fmtDuration(buildTimerElapsed());
    disp.classList.add('done'); disp.classList.remove('paused');
    btn.textContent = '✓ Build Finished';
    btn.disabled = true;
    if (pauseBtn) pauseBtn.style.display = 'none';
    stopTick();
  } else if (startedAt && pausedAt) {
    // Paused — freeze the display, offer Resume.
    disp.textContent = '⏸ ' + fmtDuration(buildTimerElapsed());
    disp.classList.remove('done'); disp.classList.add('paused');
    btn.textContent = '■ Finish Build';
    btn.disabled = false;
    if (pauseBtn) { pauseBtn.style.display = ''; pauseBtn.textContent = '▶ Resume'; }
    stopTick();
  } else if (startedAt) {
    // Running.
    disp.textContent = '⏱ ' + fmtDuration(buildTimerElapsed());
    disp.classList.remove('done'); disp.classList.remove('paused');
    btn.textContent = '■ Finish Build';
    btn.disabled = false;
    if (pauseBtn) { pauseBtn.style.display = ''; pauseBtn.textContent = '⏸ Pause'; }
    if (!buildTimerTick) buildTimerTick = setInterval(renderBuildTimer, 1000);
  } else {
    // Not started.
    disp.textContent = '—';
    disp.classList.remove('done'); disp.classList.remove('paused');
    btn.textContent = '▶ Start Build';
    btn.disabled = false;
    if (pauseBtn) pauseBtn.style.display = 'none';
    stopTick();
  }
}

function assemblyAllChecked() {
  return ['check-cpu-ram-ssd', 'check-mobo-case', 'check-cooler', 'check-cables', 'check-posted']
    .every(id => { const el = document.getElementById(id); return el && el.checked; });
}

// ── 1.22: a timer nobody stopped ─────────────────────────────────────────
// Owner, 4 Dec 2026 (ticket NDLNZ9): "the technician forgot to stop the build
// timer after starting the timer, give a confirmation message if the build
// time is started and the ticket is closed". The timer ran from 26 Nov to
// 4 Dec and the report said the PC was "brought to life in 11573 min".
//   • Start / pause / finish are saved on the build at once (they used to wait
//     for the whole ticket to be saved, and closing without saving lost them).
//   • Closing or saving the ticket, and the stress sign-off, ask about a timer
//     that is still running or paused.
//   • Finishing a timer that has run more than 12 hours asks when the build
//     really finished, offering the start of the first stress test.
const BUILD_TIMER_SUSPECT_MS = 12 * 3600 * 1000;

function pad2(n) { return String(n).padStart(2, '0'); }
function toLocalInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function fmtLongDuration(ms) {
  if (!ms || ms < 0) return '—';
  const m = Math.round(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d) return `${d} day${d === 1 ? '' : 's'} ${h} h`;
  if (h) return `${h} h ${mm} min`;
  return `${mm} min`;
}
function fmtWhenShort(iso) {
  try { return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return iso; }
}

// Writes buildTimerState onto the open build now, without saving the rest of
// the form.
function persistBuildTimer(why, ticketId) {
  const id = ticketId || editingTicketId;
  const t = id ? (appState.tickets || []).find(x => x && x.id === id) : null;
  if (!t) return;
  t.specs = t.specs || {};
  const v = Object.assign({}, t.specs.__verify || {});
  v.buildStartedAt = buildTimerState.startedAt || null;
  v.buildFinishedAt = buildTimerState.finishedAt || null;
  v.buildPausedMs = buildTimerState.pausedMs || 0;
  v.buildPausedAt = buildTimerState.pausedAt || null;
  v.buildDurationMs = (buildTimerState.startedAt && buildTimerState.finishedAt) ? buildTimerElapsed() : null;
  t.specs.__verify = v;
  t.updatedAt = new Date().toISOString();
  if (why) { try { addEventLog(t, why, benchActor()); } catch (e) { /* the log is a nicety */ } }
  try { saveDatabase(); } catch (e) { /* kept in memory; the next save writes it */ }
  // 1.23 — this PC's own change: its realtime echo is not "updated by another device".
  ownQueueActionAt[t.id] = Date.now();
  try { syncTicketToCloud(t); } catch (e) { /* the next sync carries it */ }
}

// The first stress test on this build: assembly was over by then.
function firstStressStartMs(t) {
  const log = t && Array.isArray(t.stressLog) ? t.stressLog : [];
  const starts = log.map(r => Date.parse(r && r.startedAt)).filter(Number.isFinite);
  return starts.length ? Math.min(...starts) : null;
}

// Finishes the timer. A run longer than 12 hours asks when the build really
// finished. Returns false when the person backs out.
async function finishBuildTimer(ticketId) {
  if (!buildTimerState.startedAt || buildTimerState.finishedAt) return true;
  const tid = ticketId || editingTicketId;
  const startMs = Date.parse(buildTimerState.startedAt);
  // 1.23 — the break so far is only added once the person goes ahead: backing
  // out of the question below leaves a paused timer paused.
  let pausedMs = buildTimerState.pausedMs || 0;
  if (buildTimerState.pausedAt) pausedMs += Date.now() - new Date(buildTimerState.pausedAt).getTime();
  let finishMs = Date.now();
  const ran = finishMs - startMs - pausedMs;
  if (ran > BUILD_TIMER_SUSPECT_MS) {
    const t = (appState.tickets || []).find(x => x && x.id === tid);
    const stress = firstStressStartMs(t);
    const suggest = stress && stress > startMs ? stress : finishMs;
    const ans = await askChoice(
      `This build timer was started ${fmtWhenShort(buildTimerState.startedAt)} and has run ${fmtLongDuration(ran)}. ` +
      'A build does not take that long, so the timer was probably left running. When did the assembly really finish?' +
      (stress && stress > startMs ? ' The first stress test started ' + fmtWhenShort(new Date(stress).toISOString()) + ', so it was finished by then.' : ''),
      { title: 'Build timer left running?',
        when: { label: 'Assembly finished at', value: toLocalInput(suggest), min: toLocalInput(startMs), max: toLocalInput(Date.now()) },
        choices: [
          { value: 'keep', label: `Keep ${fmtLongDuration(ran)}`, kind: '' },
          { value: 'set', label: 'Use this time', kind: 'primary' }
        ] });
    if (!ans) return false;
    if (ans.value === 'set') {
      const picked = Date.parse(ans.when);
      if (!Number.isFinite(picked) || picked <= startMs || picked > Date.now() + 60000) {
        showToast('That time is outside the build. Pick a time after the timer started and not in the future.', 'warning', 7000);
        return false;
      }
      finishMs = picked;
      // Breaks taken after the real finish do not count.
      if (pausedMs > finishMs - startMs) pausedMs = 0;
    }
  }
  buildTimerState.pausedMs = pausedMs;
  buildTimerState.pausedAt = null;
  buildTimerState.finishedAt = new Date(finishMs).toISOString();
  return true;
}

// Asked when the ticket closes, saves, or stress testing is signed off with
// the timer still going. Returns true to go on, false to stay on the ticket.
async function buildTimerGuard(when) {
  const st = buildTimerState;
  if (!st.startedAt || st.finishedAt) return true;
  // The build this is about, kept from the start: the answer can take a while.
  const tid = editingTicketId;
  const ran = buildTimerElapsed();
  const paused = !!st.pausedAt;
  const done = assemblyAllChecked();
  const where = when === 'signoff' ? 'Stress testing is being signed off' : when === 'save' ? 'You are saving this ticket' : 'You are closing this ticket';
  const msg = `${where}, but the build timer is still ${paused ? 'paused' : 'running'}: started ${fmtWhenShort(st.startedAt)}, ` +
    `${fmtLongDuration(ran)} of build time so far. If the assembly is finished, stop the timer now so the report shows the real build time.`;
  const choices = [];
  if (done) choices.push({ value: 'finish', label: 'Stop it — build finished', kind: 'primary' });
  if (!paused) choices.push({ value: 'pause', label: 'Pause it', kind: done ? '' : 'primary' });
  choices.push({ value: 'leave', label: paused ? 'Leave it paused' : 'Leave it running', kind: '' });
  const ans = await askChoice(msg, {
    title: 'Build timer still on', choices,
    note: done ? '' : 'Stopping it needs every assembly step ticked; pausing keeps the time without counting on.'
  });
  if (!ans) return false;
  if (ans.value === 'finish') {
    if (!(await finishBuildTimer(tid))) return false;
    renderBuildTimer();
    persistBuildTimer(`Build timer stopped: ${fmtLongDuration(buildTimerElapsed())} of build time`, tid);
    showToast(`Build timer stopped at ${fmtLongDuration(buildTimerElapsed())}.`, 'success', 6000);
  } else if (ans.value === 'pause') {
    buildTimerState.pausedAt = new Date().toISOString();
    renderBuildTimer();
    persistBuildTimer('Build timer paused', tid);
  } else {
    try { if (window.NeoActivity) window.NeoActivity.log('timer-left', `Build timer left ${paused ? 'paused' : 'running'} on close`, { ran_min: Math.round(ran / 60000), when }, tid); } catch (e) {}
  }
  return true;
}

function setupBuildTimer() {
  const btn = document.getElementById('btn-build-timer');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (!buildTimerState.startedAt) {
      buildTimerState.startedAt = new Date().toISOString();
      buildTimerState.pausedMs = 0;
      buildTimerState.pausedAt = null;
      persistBuildTimer('Build timer started');
      showToast('Build started — the clock is running. Stop it when the assembly is finished.', 'success');
    } else if (!buildTimerState.finishedAt) {
      if (!assemblyAllChecked()) {
        showToast('Tick every assembly step before finishing the build.', 'warning');
        return;
      }
      // If the timer is paused when finishing, bank the current break first so the
      // recorded total is active work time only (finishBuildTimer does this).
      if (!(await finishBuildTimer())) { renderBuildTimer(); return; }
      persistBuildTimer(`Build timer stopped: ${fmtLongDuration(buildTimerElapsed())} of build time`);
      showToast(`Build finished in ${fmtDuration(buildTimerElapsed())} of active work. Nice work.`, 'success', 7000);
    }
    renderBuildTimer();
  });

  // Pause / Resume — lets a technician stop the clock for a break without losing
  // the elapsed time. Paused spans are excluded from the recorded build duration.
  const pauseBtn = document.getElementById('btn-build-pause');
  if (pauseBtn) {
    pauseBtn.addEventListener('click', () => {
      if (!buildTimerState.startedAt || buildTimerState.finishedAt) return;
      if (buildTimerState.pausedAt) {
        buildTimerState.pausedMs = (buildTimerState.pausedMs || 0) + (Date.now() - new Date(buildTimerState.pausedAt).getTime());
        buildTimerState.pausedAt = null;
        persistBuildTimer('Build timer resumed');
        showToast('Timer resumed.', 'info');
      } else {
        buildTimerState.pausedAt = new Date().toISOString();
        persistBuildTimer('Build timer paused');
        showToast('Timer paused — take your break.', 'info');
      }
      renderBuildTimer();
    });
  }
}

// ══════════════════════════════════════════════════════════════════════════
//  WHO BUILDS IT — assigned by the Builds desk (1.12.3)
//  Owner decision 2026-11-13: builds left the technician queue. Nobody claims
//  a build and nothing is offered; the Builds desk (or a lead) gives each one
//  to a technician (rpc build_assign) and it is theirs at once. A build's
//  technician, technician_email, assigned_*, queued_at, offer_* and
//  declined_emails are SERVER-OWNED: written only by the work_* RPCs, never by
//  syncTicketToCloud (the tickets guard ignores them from a plain upsert), and
//  carried unchanged through every local save. These helpers read them.
// ══════════════════════════════════════════════════════════════════════════
// 1.23 — handedOverAt/By too: set by their own call (Mark handed over, or the
// website), never in the upsert. The form save rebuilt the ticket without them,
// so this PC's copy said "not handed over" after a save.
const SERVER_OWNED_TICKET_FIELDS = ['technician', 'technicianEmail', 'assignedVia', 'assignedAt', 'queuedAt', 'offer', 'declinedEmails',
  'handedOverAt', 'handedOverBy'];

function queueNowMs() {
  const Q = window.NeoQcQueue;
  if (Q && typeof Q.nowMs === 'function') { try { const n = Number(Q.nowMs()); if (Number.isFinite(n)) return n; } catch (e) {} }
  return Date.now();
}

function workFmtLeft(ms) {
  const W = window.NeoQcWork;
  if (W && typeof W.fmtLeft === 'function') { try { return W.fmtLeft(ms); } catch (e) {} }
  ms = Math.floor(Number(ms) || 0);
  if (ms <= 0) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
}

function ticketIsAssigned(t) {
  return !!(t && (t.technicianEmail || String(t.technician || '').trim()));
}

// In the build queue: nobody has it, it was sent to the floor, not finished.
function isQueuedBuildTicket(t) {
  const W = window.NeoQcWork;
  if (W && typeof W.isQueuedBuild === 'function') { try { return !!W.isQueuedBuild(t); } catch (e) {} }
  return !!t && !ticketIsAssigned(t) && !!t.queuedAt && t.status !== 'completed';
}

// A quote: nobody has it and it was never sent to the floor.
function isQuoteBuildTicket(t) {
  const W = window.NeoQcWork;
  if (W && typeof W.isQuoteBuild === 'function') { try { return !!W.isQuoteBuild(t); } catch (e) {} }
  return !!t && !ticketIsAssigned(t) && !t.queuedAt && t.status !== 'completed';
}

function ticketOfferLive(t, now) {
  if (!t || !t.offer || !t.offer.expiresAt) return false;
  const exp = Date.parse(t.offer.expiresAt);
  return Number.isFinite(exp) && exp > (now == null ? queueNowMs() : now);
}

// {label, tone} for the ticket modal, the Builds card chip, the hover peek
// and the Overview row. tone: 'ok' | 'warn' | 'late' | 'muted'.
function buildTechInfo(t) {
  if (!t) return { label: 'No technician yet', tone: 'warn' };
  const now = queueNowMs();
  const W = window.NeoQcWork;
  if (W && typeof W.buildAssignText === 'function') {
    try {
      const r = W.buildAssignText(t, now);
      if (r && r.label) return { label: String(r.label), tone: ['ok', 'warn', 'late', 'muted'].includes(r.tone) ? r.tone : 'muted' };
    } catch (e) { console.warn('buildAssignText failed:', e && e.message); }
  }
  const first = (s) => String(s || '').trim().split(/\s+/)[0] || '';
  const name = first(t.technician);
  if (t.status === 'completed') return { label: name ? name : 'Finished', tone: 'muted' };
  if (ticketOfferLive(t, now)) {
    return { label: `Offered to ${first(t.offer.toName) || t.offer.toEmail || 'someone'} · ${workFmtLeft(Date.parse(t.offer.expiresAt) - now)} left`, tone: 'warn' };
  }
  if (ticketIsAssigned(t)) {
    if (t.assignedVia === 'legacy' || !t.technicianEmail) return { label: `${name || t.technician} (old assignment)`, tone: 'muted' };
    let ago = '';
    if (t.assignedAt && window.NeoQcUI && typeof window.NeoQcUI.fmtRelative === 'function') {
      try { ago = ' · ' + window.NeoQcUI.fmtRelative(t.assignedAt, now); } catch (e) { ago = ''; }
    }
    return { label: `${t.assignedVia === 'claim' ? 'Claimed by' : 'Assigned to'} ${name || t.technicianEmail}${ago}`, tone: 'ok' };
  }
  return { label: 'No technician yet', tone: 'warn' };
}

function hasQcRole(min) {
  const M = window.NeoQcModules;
  if (!currentProfile) return false;
  if (M && typeof M.hasRole === 'function') { try { return !!M.hasRole('qc', min); } catch (e) { return false; } }
  return Number(currentProfile.tier) >= 3;   // no registry: the v1.9.6 rule, never wider
}

// 1.12.3 — the Builds desk role itself, or a lead (tier 3+ included). A
// technician outranks the desk but never assigns: that would be a claim.
function canAssignBuilds() {
  const M = window.NeoQcModules;
  if (!currentProfile) return false;
  if (M && typeof M.roleFor === 'function') {
    try { const r = M.roleFor('qc'); return r === 'desk' || r === 'lead'; } catch (e) { return false; }
  }
  return Number(currentProfile.tier) >= 3;
}

// 1.12.5 — manual assigning, as before the queue: anyone with a Builds role
// (desk, tech or lead) picks the technician in the ticket. canAssignBuilds()
// stays the desk/lead test the Bench uses to show the whole floor.
function canPickBuildTech() { return hasQcRole('desk'); }

// 1.23 — who may open and save the build form: the same rule as the QC screen
// (modules.js 'builds', mode 'staff') and the summary's Edit button. The form
// had no check of its own, so any other way in (the flag bell's Open, an old
// link) let anyone signed in, e.g. a sales executive, edit and save a build.
function canEditBuildForm() {
  if (!currentProfile) return false;
  const M = window.NeoQcModules;
  if (M && typeof M.canOpen === 'function') { try { return !!M.canOpen('staff'); } catch (e) { return false; } }
  return hasQcRole('desk');
}

// Server v2.33 — who may create a build ticket: the form's rule, less the people held from it (staff_work.no_new_builds).
function canCreateBuild() {
  const M = window.NeoQcModules;
  if (M && typeof M.canNewBuild === 'function') { try { return !!M.canNewBuild(); } catch (e) { return false; } }
  return canEditBuildForm();
}
function drawNewTicketButton() {
  const b = document.getElementById('btn-new-ticket');
  if (b) b.classList.toggle('hidden', !canCreateBuild());
}

function myWorkPools() {
  const M = window.NeoQcModules;
  if (M && typeof M.pools === 'function') {
    try { const p = M.pools(); if (p) return { build: !!p.build, service: !!p.service, level: p.level || null }; } catch (e) {}
  }
  return { build: false, service: false, level: null };
}

// ══════════════════════════════════════════════════════════════════════════
//  FLAGS & NOTIFICATIONS (v2.0.0 Chunk C)
//  A flag is raised from any segment of a build. Because the build belongs to
//  the sales executive who closed it, every flag is routed to them (for_email)
//  as well as showing in the bell here. Backed by public.ticket_flags.
// ══════════════════════════════════════════════════════════════════════════
const FLAG_SEGMENT_LABELS = {
  components: 'Component Verification',
  assembly: 'Assembly',
  qc: 'Quality Control',
  stress: 'Stress & Benchmarks',
  general: 'General'
};
let openFlags = [];
let flagModalSegment = null;

function openFlagModal(segment) {
  if (!editingTicketId) {
    showToast('Open the ticket you want to flag first.', 'warning');
    return;
  }
  flagModalSegment = segment || 'general';
  const t = appState.tickets.find(x => x.id === editingTicketId);
  const ctx = document.getElementById('flag-modal-context');
  if (ctx) {
    const owner = (t && t.specs && t.specs.__build && t.specs.__build.salesExec) || '';
    ctx.textContent = `${FLAG_SEGMENT_LABELS[flagModalSegment] || flagModalSegment} · ${t ? t.customerName : ''}` +
      (owner ? ` — goes to ${owner}` : ' — no sales executive set on this build yet');
  }
  const msg = document.getElementById('flag-message');
  if (msg) msg.value = '';
  const st = document.getElementById('flag-modal-status');
  if (st) st.textContent = '';
  document.getElementById('flag-modal').classList.add('active');
  setTimeout(() => { try { msg.focus(); } catch (e) {} }, 100);
}

async function submitFlag() {
  const t = appState.tickets.find(x => x.id === editingTicketId);
  const st = document.getElementById('flag-modal-status');
  const message = (document.getElementById('flag-message').value || '').trim();
  const severity = document.getElementById('flag-severity').value || 'warn';
  if (!message) { if (st) { st.textContent = 'Describe the issue first.'; st.style.color = 'var(--status-urgent)'; } return; }
  if (!supabaseClient) { if (st) { st.textContent = 'No cloud connection — flags need to reach the team.'; st.style.color = 'var(--status-urgent)'; } return; }
  const btn = document.getElementById('btn-submit-flag');
  if (btn) { btn.disabled = true; btn.textContent = 'Raising…'; }
  try {
    const owner = (t && t.specs && t.specs.__build && t.specs.__build.salesExec) || null;
    const { error } = await supabaseClient.from('ticket_flags').insert({
      ticket_id: editingTicketId,
      segment: flagModalSegment,
      severity: severity,
      message: message,
      status: 'open',
      raised_by: currentProfile ? currentProfile.email : null,
      raised_by_name: currentProfile ? currentProfile.full_name : null,
      for_email: owner,
      customer_name: t ? t.customerName : null
    });
    if (error) throw error;
    if (t) {
      addEventLog(t, `⚑ Flag raised (${FLAG_SEGMENT_LABELS[flagModalSegment] || flagModalSegment}): ${message}`,
        currentProfile ? currentProfile.full_name : 'Staff');
      await saveDatabase();
      await syncTicketToCloud(t);
    }
    document.getElementById('flag-modal').classList.remove('active');
    showToast('Flag raised' + (owner ? ' — ' + owner + ' has been notified.' : '.'), 'success');
    loadOpenFlags();
  } catch (e) {
    if (st) {
      st.textContent = /relation .* does not exist/i.test(e.message || '')
        ? 'The flags table isn\'t set up yet — run the ticket_flags SQL in Supabase.'
        : 'Could not raise the flag: ' + e.message;
      st.style.color = 'var(--status-urgent)';
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Raise flag'; }
  }
}

async function loadOpenFlags() {
  if (!supabaseClient) return;
  try {
    const { data, error } = await supabaseClient.from('ticket_flags')
      .select('*').eq('status', 'open').order('created_at', { ascending: false }).limit(50);
    if (error) throw error;
    openFlags = data || [];
  } catch (e) {
    // Table not created yet, or offline — the bell simply stays quiet.
    console.warn('flags unavailable:', e && e.message);
    openFlags = [];
  }
  renderNotifBell();
}

function renderNotifBell() {
  const badge = document.getElementById('notif-badge');
  const list = document.getElementById('notif-list');
  if (!badge || !list) return;
  const n = openFlags.length;
  badge.textContent = n > 9 ? '9+' : String(n);
  badge.classList.toggle('hidden', n === 0);
  const bell = document.getElementById('btn-notif-bell');
  if (bell) bell.classList.toggle('has-critical', openFlags.some(f => f.severity === 'critical'));

  if (!n) { list.innerHTML = '<div class="notif-empty">Nothing needs attention right now.</div>'; return; }
  list.innerHTML = openFlags.map(f => {
    const when = f.created_at ? new Date(f.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    return `<div class="notif-item sev-${escapeHtmlLite(f.severity || 'warn')}" data-flag-id="${escapeHtmlLite(String(f.id))}" data-ticket="${escapeHtmlLite(f.ticket_id || '')}">
      <div class="notif-item-head">
        <span class="notif-seg">${escapeHtmlLite(FLAG_SEGMENT_LABELS[f.segment] || f.segment || 'General')}</span>
        <span class="notif-when">${escapeHtmlLite(when)}</span>
      </div>
      <div class="notif-cust">${escapeHtmlLite(f.customer_name || f.ticket_id || '')}</div>
      <div class="notif-msg">${escapeHtmlLite(f.message || '')}</div>
      <div class="notif-actions">
        <button type="button" class="text-btn notif-open" data-ticket="${escapeHtmlLite(f.ticket_id || '')}">Open ticket</button>
        <button type="button" class="text-btn notif-resolve" data-flag-id="${escapeHtmlLite(String(f.id))}">Mark resolved</button>
      </div>
    </div>`;
  }).join('');
}

async function resolveFlag(id) {
  if (!supabaseClient) return;
  try {
    const { error } = await supabaseClient.from('ticket_flags')
      .update({ status: 'resolved', resolved_at: new Date().toISOString(),
                resolved_by: currentProfile ? currentProfile.email : null })
      .eq('id', id);
    if (error) throw error;
    openFlags = openFlags.filter(f => String(f.id) !== String(id));
    renderNotifBell();
    showToast('Flag resolved.', 'success');
  } catch (e) {
    showToast('Could not resolve the flag: ' + e.message, 'error');
  }
}

function setupFlagsAndBell() {
  // Flag buttons live in section headers throughout the ticket modal.
  document.addEventListener('click', (e) => {
    const fb = e.target.closest('.flag-btn');
    if (fb) { e.preventDefault(); openFlagModal(fb.getAttribute('data-flag-segment')); }
  });
  const closeFlag = () => document.getElementById('flag-modal').classList.remove('active');
  const cf = document.getElementById('btn-close-flag-modal');
  if (cf) cf.addEventListener('click', closeFlag);
  const cancel = document.getElementById('btn-cancel-flag');
  if (cancel) cancel.addEventListener('click', closeFlag);
  const submit = document.getElementById('btn-submit-flag');
  if (submit) submit.addEventListener('click', submitFlag);

  const bell = document.getElementById('btn-notif-bell');
  const panel = document.getElementById('notif-panel');
  if (bell && panel) {
    bell.addEventListener('click', (e) => {
      e.stopPropagation();
      panel.classList.toggle('hidden');
      if (!panel.classList.contains('hidden')) loadOpenFlags();
    });
    document.addEventListener('click', (e) => {
      if (!panel.classList.contains('hidden') && !panel.contains(e.target) && e.target !== bell) {
        panel.classList.add('hidden');
      }
    });
    panel.addEventListener('click', (e) => {
      const openBtn = e.target.closest('.notif-open');
      if (openBtn) {
        const tid = openBtn.getAttribute('data-ticket');
        panel.classList.add('hidden');
        if (tid) openTicketModal(tid);
        return;
      }
      const resBtn = e.target.closest('.notif-resolve');
      if (resBtn) resolveFlag(resBtn.getAttribute('data-flag-id'));
    });
  }
  const refresh = document.getElementById('btn-notif-refresh');
  if (refresh) refresh.addEventListener('click', loadOpenFlags);

  // Poll every 60s so a flag raised on another machine surfaces here too.
  loadOpenFlags();
  setInterval(loadOpenFlags, 60000);
}

function updateBuildPriorityAuto() {
  const sel = document.getElementById('form-build-importance');
  const hint = document.getElementById('build-priority-hint');
  if (!sel) return;
  const total = computeBuildTotal();
  if (!buildImportanceManual) {
    const imp = importanceFromAmount(total);
    if (imp) sel.value = imp;
  }
  const tier = BUILD_TIER_BY_IMPORTANCE[sel.value] || '';
  if (hint) {
    hint.textContent = total > 0
      ? `Build value ≈ ₹${total.toLocaleString('en-IN')} · internal tier T${tier} ${buildImportanceManual ? '(manual)' : '(auto)'}`
      : 'Auto-set from build value — change if needed.';
  }
}

// Track SKUs we've already tried to price this session so a quick pick →
// re-pick doesn't spam the retailer lookup for the same item.
const priceLookupTried = new Set();

// ── Awaiting Components v2 ──────────────────────────────────────────────
// In-memory list of parts the customer is still waiting for. Shape:
//   [{ category: 'gpu', note: 'Gigabyte RTX 4080 Super' | null }, ...]
// Persisted as the ticket's `missingComponents` field (JSON.stringify'd so
// the existing text column in Supabase carries it without a migration).
// Legacy ticket data (a plain string like "Gigabyte RTX 4080 Super") is
// normalised into a single {category:'other', note} entry on load.
const awaitingComponentsList = [];

// Component condition / damage report — [{ category, condition:'doa'|'damaged',
// note }]. Persisted on the ticket as `damagedComponents` and nested inside
// specs.__damaged so cross-machine Supabase sync carries it without a schema
// change (same trick as specs.__prices / specs.__detected).
const damagedComponentsList = [];
const DAMAGE_CATEGORY_LABEL = {
  cpu: 'CPU', gpu: 'GPU', ram: 'RAM', storage: 'Storage', psu: 'PSU',
  motherboard: 'Motherboard', cooler: 'Cooler', case: 'Case', other: 'Other'
};

// True if this ticket currently has any DOA/damaged parts flagged.
function hasDamagedComponents(ticket) {
  var list = ticket && (ticket.damagedComponents || (ticket.specs && ticket.specs.__damaged));
  return Array.isArray(list) && list.length > 0;
}

function renderDamagedComponents() {
  var listEl = document.getElementById('damage-list');
  var badge = document.getElementById('damage-status-badge');
  if (!listEl) return;
  listEl.innerHTML = '';
  damagedComponentsList.forEach(function (entry, idx) {
    var row = document.createElement('div');
    row.className = 'damage-item';
    var tagClass = entry.condition === 'doa' ? 'tag-doa' : 'tag-damaged';
    var tagText = entry.condition === 'doa' ? 'DOA' : 'DAMAGED';
    row.innerHTML =
      '<span class="damage-tag ' + tagClass + '">' + tagText + '</span>' +
      '<span class="damage-part">' + escapeHtmlLite(DAMAGE_CATEGORY_LABEL[entry.category] || entry.category) + '</span>' +
      '<span class="damage-desc">' + (entry.note ? escapeHtmlLite(entry.note) : '<em>no description</em>') + '</span>' +
      '<button type="button" class="damage-remove" data-idx="' + idx + '">Remove</button>';
    row.querySelector('.damage-remove').addEventListener('click', function () {
      damagedComponentsList.splice(idx, 1);
      renderDamagedComponents();
    });
    listEl.appendChild(row);
  });
  if (badge) badge.classList.toggle('hidden', damagedComponentsList.length === 0);
}

function escapeHtmlLite(s) {
  // 9 Dec 2026 (security): ' too, so the result is safe in any quoted attribute.
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// ---- Toast notifications -----------------------------------------------------
// Non-blocking replacement for native alert(). alert() freezes the frameless
// window (its own close/min buttons are HTML the renderer draws, so a blocking
// dialog locks the whole chrome) and looks dated. showToast() slides a glass
// card into the top-right stack and auto-dismisses. Message is set via
// textContent, so user-supplied text can never inject HTML. duration=0 = sticky.
// Returns a dismiss() function so callers can close a sticky toast early.
function showToast(message, type = 'info', duration = 5000, opts = {}) {
  let stack = document.getElementById('neo-toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'neo-toast-stack';
    document.body.appendChild(stack);
  }
  const toast = document.createElement('div');
  toast.className = 'neo-toast neo-toast-' + type;
  const icons = { info: 'ℹ️', success: '✅', warning: '⚠️', error: '⛔' };
  const icon = document.createElement('span');
  icon.className = 'neo-toast-icon';
  // 1.26: a caller can bring its own line icon (a fixed SVG from our own code, never data).
  if (opts && opts.iconSvg) { icon.innerHTML = opts.iconSvg; icon.classList.add('is-line'); }
  else icon.textContent = icons[type] || icons.info;
  const msg = document.createElement('span');
  msg.className = 'neo-toast-msg';
  msg.textContent = String(message);
  // 1.27: a short bold first line (e.g. "New from the website").
  if (opts && opts.title) {
    const head = document.createElement('b');
    head.className = 'neo-toast-title';
    head.textContent = String(opts.title);
    msg.prepend(head);
  }
  const closeBtn = document.createElement('button');
  closeBtn.className = 'neo-toast-close';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.innerHTML = '&times;';
  toast.append(icon, msg);
  // 1.23 — one action button (e.g. "Open" on a saved PDF).
  if (opts && opts.action && typeof opts.action.fn === 'function') {
    const act = document.createElement('button');
    act.type = 'button';
    act.className = 'neo-toast-action';
    act.textContent = opts.action.label || 'Open';
    act.addEventListener('click', () => { try { opts.action.fn(); } catch (e) { /* the action reports its own errors */ } });
    toast.append(act);
  }
  toast.append(closeBtn);

  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    toast.classList.remove('neo-toast-in');
    toast.classList.add('neo-toast-out');
    setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 300);
  };
  closeBtn.addEventListener('click', dismiss);
  stack.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('neo-toast-in'));
  if (duration > 0) setTimeout(dismiss, duration);
  return dismiss;
}

// 1.23 — "PDF saved" with an Open button (owner: "add an open button once the
// pdf is generated and downloaded in the selected location"). Used by the QC
// report here, the QC bench (qc-bench.js) and the delivery receipt (service.js).
// main.js opens only a PDF it saved itself (pdf:open).
window.neoPdfSaved = function (filePath, message) {
  showToast(message, 'success', 15000, { action: { label: 'Open', fn: async () => {
    try {
      const r = await ipcRenderer.invoke('pdf:open', filePath);
      if (r && r.ok === false) showToast('Could not open the PDF: ' + r.error, 'error', 8000);
    } catch (e) {
      showToast('Could not open the PDF: ' + (e && e.message ? e.message : e), 'error', 8000);
    }
  } } });
};

// ---- Confirm modal ----------------------------------------------------------
// Promise-based replacement for native confirm(). Resolves true on confirm,
// false on cancel / Escape / backdrop click. ALWAYS `await` this — an un-awaited
// call returns a Promise, which is truthy, so a missed await would silently
// auto-confirm a destructive action. Message/labels set via textContent.
// Each confirm still waiting for an answer is held in pendingConfirms (as its
// close function), so sign-out can answer it (dismissAllConfirms).
const pendingConfirms = new Set();
function showConfirm(message, opts = {}) {
  const { title = 'Please confirm', okText = 'Confirm', cancelText = 'Cancel', danger = false } = opts;
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'neo-confirm-overlay';
    const box = document.createElement('div');
    box.className = 'neo-confirm-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const h = document.createElement('h3');
    h.className = 'neo-confirm-title';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'neo-confirm-msg';
    p.textContent = message;
    const actions = document.createElement('div');
    actions.className = 'neo-confirm-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'neo-confirm-cancel';
    cancelBtn.textContent = cancelText;
    const okBtn = document.createElement('button');
    okBtn.className = 'neo-confirm-ok' + (danger ? ' danger' : '');
    okBtn.textContent = okText;
    actions.append(cancelBtn, okBtn);
    box.append(h, p, actions);
    overlay.appendChild(box);

    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    // now = remove the overlay at once, without the fade (sign-out).
    const close = (val, now) => {
      pendingConfirms.delete(close);
      document.removeEventListener('keydown', onKey);
      if (now) {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      } else {
        overlay.classList.remove('neo-confirm-in');
        overlay.classList.add('neo-confirm-out');
        setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 220);
      }
      resolve(val);
    };
    pendingConfirms.add(close);
    cancelBtn.addEventListener('click', () => close(false));
    okBtn.addEventListener('click', () => close(true));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('neo-confirm-in'));
    okBtn.focus();
  });
}

// 1.22 — like showConfirm, with up to three answers and an optional date-time
// box. Resolves { value, when } for the button pressed, or null on Escape /
// backdrop. choices: [{ value, label, kind: 'primary' | 'danger' | '' }]; the
// first primary is focused. when: { label, value: 'YYYY-MM-DDTHH:MM', min, max }.
function askChoice(message, opts = {}) {
  const { title = 'Please choose', choices = [], when = null, note = '' } = opts;
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'neo-confirm-overlay';
    const box = document.createElement('div');
    box.className = 'neo-confirm-box neo-choice-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const h = document.createElement('h3');
    h.className = 'neo-confirm-title';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'neo-confirm-msg';
    p.textContent = message;
    box.append(h, p);
    let input = null;
    if (when) {
      const lab = document.createElement('label');
      lab.className = 'neo-choice-when';
      const span = document.createElement('span');
      span.textContent = when.label || 'When';
      input = document.createElement('input');
      input.type = 'datetime-local';
      if (when.value) input.value = when.value;
      if (when.min) input.min = when.min;
      if (when.max) input.max = when.max;
      lab.append(span, input);
      box.appendChild(lab);
    }
    if (note) {
      const n = document.createElement('p');
      n.className = 'neo-choice-note';
      n.textContent = note;
      box.appendChild(n);
    }
    const actions = document.createElement('div');
    actions.className = 'neo-confirm-actions neo-choice-actions';
    let first = null;
    choices.forEach((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = c.kind === 'primary' ? 'neo-confirm-ok' : c.kind === 'danger' ? 'neo-confirm-ok danger' : 'neo-confirm-cancel';
      b.textContent = c.label;
      b.addEventListener('click', () => close({ value: c.value, when: input ? input.value : null }));
      actions.appendChild(b);
      if (!first && c.kind === 'primary') first = b;
    });
    box.appendChild(actions);
    overlay.appendChild(box);
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const close = (val, now) => {
      pendingConfirms.delete(close);
      document.removeEventListener('keydown', onKey);
      if (now) { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }
      else {
        overlay.classList.remove('neo-confirm-in');
        overlay.classList.add('neo-confirm-out');
        setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 220);
      }
      resolve(val && val !== false ? val : null);
    };
    pendingConfirms.add(close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('neo-confirm-in'));
    (first || actions.querySelector('button') || box).focus();
  });
}

// Answers every open confirm "Cancel" and takes it off the screen now. Used
// at sign-out: a question one person was asked (an ops form's "Accept without
// photos?") must not survive onto the login screen for the next person to
// answer, since the form that asked would then go on to save. Every caller
// already treats false as "do nothing", as it does for Escape. Overlays still
// fading out from an answered confirm go too, so none sits over the login form.
function dismissAllConfirms() {
  Array.from(pendingConfirms).forEach((close) => {
    try { close(false, true); }
    catch (e) { console.warn('A confirm did not close cleanly at sign-out:', e && e.message); }
  });
  pendingConfirms.clear();
  document.querySelectorAll('.neo-confirm-overlay').forEach((o) => {
    if (o.parentNode) o.parentNode.removeChild(o);
  });
}

// Which target-build-spec input matches each awaiting category. "other" has
// no spec field — those chips are informational only.
const AWAITING_CATEGORY_TO_SPEC = {
  cpu: 'form-spec-cpu',
  gpu: 'form-spec-gpu',
  ram: 'form-spec-ram',
  storage: 'form-spec-storage',
  psu: 'form-spec-psu',
  motherboard: 'form-spec-mobo',
  cooler: 'form-spec-cooler-model',
  case: 'form-spec-case'
};

// Human-readable rendering of a ticket's missingComponents value — accepts
// the new JSON-array shape, a legacy plain string, or empty. Used in the
// dashboard card and anywhere else the awaiting list surfaces.
window.NeoQcFormatMissing = formatMissingComponentsHuman;
function formatMissingComponentsHuman(raw) {
  const list = parseAwaitingComponents(raw);
  if (!list.length) return 'Parts unspecified';
  return list.map(a => {
    const cat = a.category === 'other' ? '' : a.category.toUpperCase();
    if (cat && a.note) return `${cat} — ${a.note}`;
    return cat || a.note || '';
  }).filter(Boolean).join(', ');
}

function parseAwaitingComponents(raw) {
  // Accepts: array (new shape), JSON-string of an array, plain legacy string.
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.filter(a => a && a.category).map(a => ({ category: a.category, note: a.note || null }));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.filter(a => a && a.category);
      } catch (_) {}
    }
    // Legacy free-text: preserve as a single "other" entry so nothing is lost.
    return [{ category: 'other', note: trimmed }];
  }
  return [];
}

function markSpecFieldAwaiting(category, note) {
  const fid = AWAITING_CATEGORY_TO_SPEC[category];
  if (!fid) return;
  const input = document.getElementById(fid);
  if (!input) return;
  input.dataset.awaiting = '1';
  input.disabled = true;
  input.removeAttribute('required');
  // Prefill the note as the intended-model spec value if the field is blank —
  // when the part arrives, technician removes the chip and the model is
  // already there. The pink "⏳ Awaiting" label badge is the visual cue.
  if (note && !input.value) input.value = note;
  // Label badge: find the sibling label and append a small pill if not there.
  const container = input.closest('.form-group');
  if (container) {
    let badge = container.querySelector('.awaiting-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'awaiting-badge';
      badge.style.cssText = 'display:inline-block;margin-left:6px;padding:1px 6px;background:rgba(231,1,78,0.15);color:var(--primary-pink);font-size:0.65rem;font-weight:700;letter-spacing:0.05em;border-radius:3px;text-transform:uppercase;';
      badge.textContent = '⏳ Awaiting';
      const label = container.querySelector('label');
      if (label) label.appendChild(badge);
    }
  }
}

function unmarkSpecFieldAwaiting(category) {
  const fid = AWAITING_CATEGORY_TO_SPEC[category];
  if (!fid) return;
  const input = document.getElementById(fid);
  if (!input) return;
  delete input.dataset.awaiting;
  input.disabled = false;
  // Re-add required on fields that were originally required (asterisked in HTML).
  const container = input.closest('.form-group');
  if (container) {
    const label = container.querySelector('label');
    if (label && label.textContent.includes('*')) input.setAttribute('required', 'required');
    const badge = container.querySelector('.awaiting-badge');
    if (badge) badge.remove();
  }
  // Do NOT auto-clear the prefilled note on removal — when the part arrives
  // the tech typically wants that value to become the actual spec. They can
  // clear it manually if they want to type something different.
}

function renderAwaitingChips() {
  const listEl = document.getElementById('awaiting-chips-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  // First reset every spec field so removals actually take effect
  Object.keys(AWAITING_CATEGORY_TO_SPEC).forEach(unmarkSpecFieldAwaiting);

  awaitingComponentsList.forEach((entry, idx) => {
    const chip = document.createElement('span');
    chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:3px 8px 3px 10px;background:rgba(231,1,78,0.12);color:var(--primary-pink);border-radius:12px;font-size:0.75rem;font-weight:600;';
    const label = entry.category.toUpperCase() + (entry.note ? ' — ' + entry.note : '');
    chip.textContent = label;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = '×';
    rm.title = 'Remove';
    rm.style.cssText = 'border:none;background:transparent;color:var(--primary-pink);font-size:1rem;line-height:1;cursor:pointer;padding:0 2px;';
    rm.addEventListener('click', () => {
      awaitingComponentsList.splice(idx, 1);
      renderAwaitingChips();
    });
    chip.appendChild(rm);
    listEl.appendChild(chip);
    markSpecFieldAwaiting(entry.category, entry.note);
  });

  // Sync the hidden legacy input so any code path that still reads
  // #form-missing-components as a string sees a sensible summary.
  const legacyInput = document.getElementById('form-missing-components');
  if (legacyInput) {
    legacyInput.value = awaitingComponentsList
      .map(a => (a.category === 'other' && a.note) ? a.note : a.category.toUpperCase() + (a.note ? ' (' + a.note + ')' : ''))
      .join(', ');
  }
}

// Fire a background web lookup for a catalog entry that has price_inr = null,
// upsert the found price back into Supabase, and update the local matcher +
// specFieldMatches so the ticket ends up carrying a real price. Fire-and-
// forget: never blocks the UI, silent on failure (the ticket still saves
// fine with a null price — this just enriches when it works).
async function fillMissingPrice(catalogHit, field) {
  if (!catalogHit || !catalogHit.matchedName || catalogHit.priceInr != null) return;
  if (priceLookupTried.has(catalogHit.sku)) return;
  priceLookupTried.add(catalogHit.sku);
  if (!window.NeoQcWebLookup || !supabaseClient) return;
  try {
    const result = await window.NeoQcWebLookup.lookup(
      catalogHit.matchedName,
      catalogHit.category,
      (url) => ipcRenderer.invoke('catalog:fetch-url', { url }),
      supabaseClient
    );
    if (!result || !result.found || result.price_inr == null) return;
    const foundPrice = Number(result.price_inr);
    if (!isFinite(foundPrice) || foundPrice <= 0) return;
    // Update the ORIGINAL row (by its real sku) with the found price,
    // separately from the WEB-<slug> row consolidate_and_upsert wrote.
    supabaseClient.from('component_prices')
      .update({ price_inr: foundPrice, updated_at: new Date().toISOString() })
      .eq('sku', catalogHit.sku)
      .then(({ error }) => { if (error) console.warn('price-fill update failed:', error.message); });
    // Keep local matcher entry consistent
    if (catalogMatcher && catalogMatcher._entries) {
      const entry = catalogMatcher._entries.find(e => e.sku === catalogHit.sku);
      if (entry) entry.priceInr = foundPrice;
    }
    // If the field still holds this pick, upgrade its stored price so the
    // ticket save carries it into the stored build value.
    const match = specFieldMatches[field.inputId];
    if (match && match.sku === catalogHit.sku) match.priceInr = foundPrice;
    console.log(`Price filled for ${catalogHit.sku}: ₹${foundPrice}`);
  } catch (e) {
    console.warn('fillMissingPrice failed:', e.message);
  }
}

// 1.21 — place a field's suggestion list right under its input, whatever else
// the field box holds or however tall its grid row makes it.
function anchorListToInput(input, list) {
  if (!input || !list || !input.offsetParent) return;
  list.style.top = (input.offsetTop + input.offsetHeight + 4) + 'px';
  list.style.left = input.offsetLeft + 'px';
  list.style.right = 'auto';
  list.style.width = input.offsetWidth + 'px';
}
function watchListAnchor(input, list) {
  const place = () => anchorListToInput(input, list);
  try {
    new MutationObserver(() => { if (list.childElementCount && !list.classList.contains('hidden')) place(); })
      .observe(list, { childList: true, attributes: true, attributeFilter: ['class'] });
  } catch (e) { /* old engine: the CSS default still applies */ }
  input.addEventListener('focus', place);
  window.addEventListener('resize', place);
}

// ══ 1.21 — what the parts list knows about each part on the build ═════════
// Under every part field: in the parts list (price, where it came from, when
// the price was checked, each shop's price, a link), added from the shops, typed
// by hand, or not in the list (with a button to search the shops).
const specInfoCache = {};          // sku → full component_prices row
const specInfoFields = [];         // the fields set up below
function specInfoMatch(field) {
  const input = document.getElementById(field.inputId);
  const val = input ? input.value.trim() : '';
  if (!val) return null;
  const m = specFieldMatches[field.inputId];
  // 1.23 — a name changed by hand after the invoice filled it is not the
  // invoice's any more: look it up in the parts list like any typed name.
  const editedAfterInvoice = m && m.fromInvoice && m.filledName && m.filledName !== val;
  if (m && !editedAfterInvoice && (m.sku || m.manualEntry)) return m;
  if (catalogMatcher && typeof catalogMatcher.suggest === 'function') {
    const r = catalogMatcher.suggest(val, field.category, 1)[0];
    const clean = (n) => (window.NeoQcMatcher && window.NeoQcMatcher.cleanName ? window.NeoQcMatcher.cleanName(n) : n);
    if (r && r.confidence >= 0.92 && clean(r.matchedName).toLowerCase() === val.toLowerCase()) {
      return { sku: r.sku, priceInr: r.priceInr, category: r.category, confidence: r.confidence, byName: true };
    }
  }
  return { none: true };
}
function refreshSpecInfo(field) {
  const input = document.getElementById(field.inputId);
  const list = document.getElementById(field.listId);
  if (!input || !list) return;
  let box = document.getElementById('spec-info-' + field.inputId);
  if (!box) {
    box = document.createElement('div');
    box.id = 'spec-info-' + field.inputId;
    box.className = 'spec-info';
    list.insertAdjacentElement('afterend', box);
    box.addEventListener('click', (e) => onSpecInfoClick(e, field));
  }
  const m = specInfoMatch(field);
  if (!m || input.classList.contains('hidden')) { box.innerHTML = ''; box.className = 'spec-info'; return; }
  const price = (v) => (v != null ? '₹' + Math.round(v).toLocaleString('en-IN') : '');
  if (m.none) {
    box.className = 'spec-info is-none';
    box.innerHTML = `<span class="si-chip">Not in the parts list</span>` +
      (input.value.trim().length >= 3 ? `<button type="button" class="si-link" data-si="search">Search the shops</button>` : '');
    return;
  }
  // 1.23 — a part the invoice filled said "Typed by hand" in 1.22.
  if (m.fromInvoice) {
    const openInv = !!m.sku && box.dataset.open === m.sku;
    box.className = 'spec-info is-in is-invoice';
    box.innerHTML = `<span class="si-chip">From the invoice</span>` +
      (m.priceInr != null ? `<span class="si-price">${price(m.priceInr)}</span>` : '') +
      (m.sku
        ? `<button type="button" class="si-link" data-si="details" aria-expanded="${openInv}">${openInv ? 'Hide details' : 'Details'}</button>`
        : `<span class="si-text">Not in the parts list yet.</span>`) +
      (openInv ? `<div class="si-panel" id="si-panel-${escapeHtmlLite(field.inputId)}">${specInfoPanel(m.sku)}</div>` : '');
    return;
  }
  if (m.manualEntry) {
    box.className = 'spec-info is-manual';
    box.innerHTML = `<span class="si-chip">Typed by hand</span><span class="si-text">Added to the parts list for the office to check.</span>`;
    return;
  }
  const open = box.dataset.open === m.sku;
  box.className = 'spec-info is-in' + (m.webLookup ? ' is-web' : '');
  box.innerHTML = `<span class="si-chip">${m.webLookup ? 'Added from the shops' : '✓ In the parts list'}</span>` +
    (m.priceInr != null ? `<span class="si-price">${price(m.priceInr)}</span>` : '<span class="si-text">no price yet</span>') +
    `<button type="button" class="si-link" data-si="details" aria-expanded="${open}">${open ? 'Hide details' : 'Details'}</button>` +
    (open ? `<div class="si-panel" id="si-panel-${escapeHtmlLite(field.inputId)}">${specInfoPanel(m.sku)}</div>` : '');
}
function specInfoPanel(sku) {
  const r = specInfoCache[sku];
  if (r === undefined) return '<div class="si-loading">Loading what the parts list knows…</div>';
  if (r === null) return '<div class="si-loading">This part is not in the shared parts list yet (it is saved with this build).</div>';
  const price = (v) => (v != null ? '₹' + Math.round(v).toLocaleString('en-IN') : '—');
  const when = (v) => { const t = v ? new Date(v) : null; return t && !isNaN(t) ? t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; };
  const src = { 'pcstudio.in': 'pcstudio.in price list', invoice: 'a customer invoice', 'manual-entry': 'typed by a technician', 'web-lookup': 'the shops online' }[r.source] || r.source || '—';
  const shops = Array.isArray(r.price_listings) ? r.price_listings : [];
  const link = (u, t) => (u && /^https:\/\//i.test(u) ? `<a href="#" data-si-url="${escapeHtmlLite(u)}">${escapeHtmlLite(t)}</a>` : escapeHtmlLite(t));
  return `<div class="si-name">${escapeHtmlLite(window.NeoQcMatcher && window.NeoQcMatcher.cleanName ? window.NeoQcMatcher.cleanName(r.name) : r.name)}</div>` +
    `<dl class="si-dl">` +
      `<dt>Price</dt><dd>${price(r.price_inr)}${r.price_sample_size > 1 ? ` (average of ${r.price_sample_size} shops)` : ''}</dd>` +
      `<dt>Price checked</dt><dd>${when(r.fetched_at || r.updated_at)}</dd>` +
      `<dt>From</dt><dd>${r.url ? link(r.url, src) : escapeHtmlLite(src)}</dd>` +
      `<dt>Category</dt><dd>${escapeHtmlLite(r.category || '—')}</dd>` +
      `<dt>Code</dt><dd class="si-code">${escapeHtmlLite(r.sku)}</dd>` +
    `</dl>` +
    (shops.length ? `<div class="si-shops">${shops.map(l => `<span>${link(l.url, String(l.source || '').replace(/^www\./, ''))} <b>${price(l.price_inr)}</b></span>`).join('')}</div>` : '') +
    (r.needs_review ? '<div class="si-review">The office has not checked this price yet.</div>' : '');
}
async function loadSpecInfo(sku) {
  if (!sku || specInfoCache[sku] !== undefined || !supabaseClient) return;
  try {
    const { data, error } = await supabaseClient.from('component_prices')
      .select('sku,name,category,price_inr,url,source,source_method,fetched_at,updated_at,needs_review,price_listings,price_sample_size')
      .eq('sku', sku).maybeSingle();
    specInfoCache[sku] = error ? undefined : (data || null);
  } catch (e) { /* stays unknown; the panel says loading until the next try */ }
}
async function onSpecInfoClick(e, field) {
  const a = e.target.closest('[data-si-url]');
  if (a) {
    e.preventDefault();
    const u = a.getAttribute('data-si-url');
    if (/^https:\/\//i.test(u)) { try { require('electron').shell.openExternal(u); } catch (x) {} }
    return;
  }
  const b = e.target.closest('[data-si]');
  if (!b) return;
  e.preventDefault();
  if (b.getAttribute('data-si') === 'search') {
    const input = document.getElementById(field.inputId);
    if (input && field.searchOnline) { input.focus(); field.searchOnline(input.value.trim()); }
    return;
  }
  const box = document.getElementById('spec-info-' + field.inputId);
  const m = specInfoMatch(field);
  if (!box || !m || !m.sku) return;
  box.dataset.open = box.dataset.open === m.sku ? '' : m.sku;
  refreshSpecInfo(field);
  if (box.dataset.open) { await loadSpecInfo(m.sku); refreshSpecInfo(field); }
}
function refreshAllSpecInfo() { specInfoFields.forEach(f => { const b = document.getElementById('spec-info-' + f.inputId); if (b) b.dataset.open = ''; refreshSpecInfo(f); }); }

function setupSpecsAutocomplete() {
  loadComponentDatabase(); // fallback lists — see loadCatalogCacheFromDisk()/syncCatalogCache() for the primary source

  const fields = [
    { inputId: 'form-spec-mobo', listId: 'autocomplete-mobo', category: 'motherboard' },
    { inputId: 'form-spec-cpu', listId: 'autocomplete-cpu', category: 'cpu' },
    { inputId: 'form-spec-gpu', listId: 'autocomplete-gpu', category: 'gpu' },
    { inputId: 'form-spec-ram', listId: 'autocomplete-ram', category: 'ram' },
    { inputId: 'form-spec-storage', listId: 'autocomplete-storage', category: 'storage' },
    { inputId: 'form-spec-psu', listId: 'autocomplete-psu', category: 'psu' },
    { inputId: 'form-spec-case', listId: 'autocomplete-case', category: 'case' },
    { inputId: 'form-spec-cooler-model', listId: 'autocomplete-cooler', category: 'cooler' }
  ];

  fields.forEach(field => {
    const input = document.getElementById(field.inputId);
    const list = document.getElementById(field.listId);
    if (!input || !list) return;
    // 1.21 — the list hangs from the INPUT, not from the bottom of its field
    // box. The box stretches to its grid row (the RAM field next to the GPU has
    // a sticks row, so the GPU box grows) and the list used to open far below
    // the field (owner's screenshot, 4 Dec 2026).
    watchListAnchor(input, list);

    const renderItem = (label, sub, onPick) => {
      const item = document.createElement('div');
      item.className = 'autocomplete-item';
      if (sub) {
        item.style.display = 'flex';
        item.style.justifyContent = 'space-between';
        item.style.alignItems = 'center';
        item.style.gap = '10px';
        const labelEl = document.createElement('span');
        labelEl.textContent = label;
        const subEl = document.createElement('span');
        subEl.textContent = sub;
        subEl.style.opacity = '0.65';
        subEl.style.fontSize = '0.72em';
        subEl.style.whiteSpace = 'nowrap';
        item.appendChild(labelEl);
        item.appendChild(subEl);
      } else {
        item.textContent = label;
      }
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        onPick();
        list.classList.add('hidden');
        refreshSpecInfo(field);
      });
      list.appendChild(item);
    };

    // 1.21 — searching the shops online (owner, 4 Dec 2026: "even if it
    // searches online for the option, there is nothing to select from, the
    // dropdown goes away and does nothing"). The shops are asked at the same
    // time, EVERY product found is offered (one row per product, each shop's
    // price), and the list stays open while it searches and until a pick, Esc
    // or a click elsewhere. The pick goes into the shared parts list.
    let webBusy = false;      // a shop search is running for this field
    let webOpen = false;      // its results are on screen
    const closeWeb = () => { webOpen = false; list.classList.add('hidden'); list.innerHTML = ''; };
    const searchOnline = async (query) => {
      if (!query || webBusy || !window.NeoQcWebLookup || typeof window.NeoQcWebLookup.searchGrouped !== 'function') return;
      webBusy = true; webOpen = true;
      list.innerHTML = '';
      const wait = document.createElement('div');
      wait.className = 'ac-web-wait';
      wait.innerHTML = `<span class="ac-spin" aria-hidden="true"></span><span>Searching ${window.NeoQcWebLookup.FALLBACK_SITES.length} shops for “${escapeHtmlLite(query)}”…</span>`;
      list.appendChild(wait);
      list.classList.remove('hidden');
      let res;
      try {
        res = await window.NeoQcWebLookup.searchGrouped(query, field.category, (url) => ipcRenderer.invoke('catalog:fetch-url', { url }));
      } catch (err) {
        res = { groups: [], error: err && err.message };
      }
      webBusy = false;
      if (!webOpen) return;                 // closed meanwhile (Esc, or a new search)
      renderWebResults(query, res || { groups: [] });
    };
    const renderWebResults = (query, res) => {
      list.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'ac-web-head';
      const groups = res.groups || [];
      head.textContent = groups.length
        ? `Found online — pick one to use it and add it to the parts list`
        : (res.error ? `The shops could not be searched: ${res.error}` : `No shop lists “${query}”. Try fewer words, or the model number.`);
      list.appendChild(head);
      const clean = (n) => (window.NeoQcMatcher && window.NeoQcMatcher.cleanName ? window.NeoQcMatcher.cleanName(n) : n);
      groups.forEach(g => {
        const item = document.createElement('div');
        item.className = 'autocomplete-item ac-web-item' + (g.strong ? '' : ' is-weak');
        const name = clean(g.name);
        const shops = g.listings.map(l => String(l.source || '').replace(/^www\./, '').replace(/\.(in|com)$/, '')).join(', ');
        const price = g.price_inr != null ? '₹' + Math.round(g.price_inr).toLocaleString('en-IN') + (g.price_sample_size > 1 ? ' avg of ' + g.price_sample_size : '') : 'no price listed';
        item.innerHTML = `<div class="ac-web-name">${escapeHtmlLite(name)}</div>` +
          `<div class="ac-web-meta"><b>${escapeHtmlLite(price)}</b><span>${escapeHtmlLite(shops)}</span>${g.strong ? '' : '<em>looser match</em>'}</div>`;
        item.addEventListener('mousedown', (e) => { e.preventDefault(); pickWeb(g, name); });
        list.appendChild(item);
      });
      const again = document.createElement('div');
      again.className = 'autocomplete-item ac-web-again';
      again.textContent = '↻ Search again with what is typed now';
      again.addEventListener('mousedown', (e) => { e.preventDefault(); searchOnline(input.value.trim()); });
      list.appendChild(again);
      if (query.length >= 3) renderManualRow(query);
      anchorListToInput(input, list);
    };
    const pickWeb = async (g, name) => {
      input.value = name;
      closeWeb();
      const slug = String(g.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
      specFieldMatches[field.inputId] = { sku: 'WEB-' + slug, priceInr: g.price_inr, category: field.category, confidence: 1, webLookup: true };
      if (catalogMatcher && catalogMatcher.addEntry) catalogMatcher.addEntry({ sku: 'WEB-' + slug, name: g.name, category: field.category, price_inr: g.price_inr });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      refreshSpecInfo(field);
      const saved = await window.NeoQcWebLookup.saveGroup(g, field.category, supabaseClient);
      if (specFieldMatches[field.inputId]) specFieldMatches[field.inputId].sku = saved.sku;
      specInfoCache[saved.sku] = saved.row;
      refreshSpecInfo(field);
      showToast(saved.upserted
        ? `“${name}” is in the parts list now, marked for the office to check the price.`
        : `Using “${name}”, but it could not be added to the parts list (${saved.error || 'unknown error'}).`, saved.upserted ? 'success' : 'warning', 7000);
    };
    const renderSearchOnlineRow = (query) => {
      const row = document.createElement('div');
      row.className = 'autocomplete-item autocomplete-search-online';
      row.innerHTML = `<span aria-hidden="true">🔍</span> Search the shops online for “${escapeHtmlLite(query)}”`;
      row.addEventListener('mousedown', (e) => { e.preventDefault(); searchOnline(query); });
      list.appendChild(row);
    };
    field.searchOnline = searchOnline;
    field.closeWeb = closeWeb;
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && webOpen) { e.preventDefault(); e.stopPropagation(); closeWeb(); } });
    document.addEventListener('mousedown', (e) => {
      if (!webOpen || webBusy) return;
      if (e.target === input || list.contains(e.target)) return;
      closeWeb();
    }, true);

    // Always-available manual entry. Two things happen on click:
    //   1. Immediate: field is filled with the typed text, dropdown closes
    //      — the technician is never blocked, editing continues instantly.
    //   2. Background (fire-and-forget): the typed part is upserted to
    //      Supabase `component_prices` as MANUAL-<slug> with needs_review=true
    //      and added to the in-memory catalogMatcher so it's immediately
    //      searchable this session. Next technician on any machine sees the
    //      new part in autocomplete without needing to type it again.
    const renderManualRow = (query) => {
      const row = document.createElement('div');
      row.className = 'autocomplete-item autocomplete-manual-entry';
      row.style.opacity = '0.85';
      row.style.borderTop = '1px dashed rgba(15, 23, 42, 0.15)';
      row.textContent = `✏️ Use "${query}" — add to catalog for next time`;
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        input.value = query;
        list.classList.add('hidden');
        list.innerHTML = '';
        const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
        const manualSku = 'MANUAL-' + slug;
        specFieldMatches[field.inputId] = {
          sku: manualSku, priceInr: null, category: field.category,
          confidence: 1, manualEntry: true
        };
        // Immediately add to the local matcher so this session sees it
        if (catalogMatcher && catalogMatcher.addEntry) {
          catalogMatcher.addEntry({ sku: manualSku, name: query, category: field.category, price_inr: null });
        }
        // Background upsert — never blocks the UI. Failure is logged but
        // silent (technician's ticket is fine either way).
        if (supabaseClient) {
          const now = new Date().toISOString();
          supabaseClient.from('component_prices').upsert({
            sku: manualSku, name: query, category: field.category,
            price_inr: null, source: 'manual-entry', source_method: 'technician-typed',
            fetched_at: now, updated_at: now, needs_review: true
          }, { onConflict: 'sku' }).then(({ error }) => {
            if (error) console.warn('manual-entry upsert failed:', error.message);
          });
        }
      });
      list.appendChild(row);
    };

    const updateSuggestions = () => {
      if (webBusy) return;                  // the shop search owns the list until it answers
      webOpen = false;
      const val = input.value.trim();
      list.innerHTML = '';
      if (!val) {
        list.classList.add('hidden');
        return;
      }
      const suggestThreshold = (window.NeoQcMatcher && window.NeoQcMatcher.SUGGEST_THRESHOLD) || 0.55;

      // Primary: the real, priced catalog (5,000+ pcstudio.in components),
      // matched with the same token-weighted scorer ppi_sync.py uses.
      if (catalogMatcher) {
        const results = catalogMatcher.suggest(val, field.category, 10);
        const bestConfidence = results.length ? results[0].confidence : 0;
        if (results.length > 0) {
          list.classList.remove('hidden');
          results.forEach(res => {
            // Display + store WITHOUT the manufacturer part code — nobody
            // wants "(100-100001277WOF)" on dropdowns, specs, or reports.
            // The SKU keeps the exact identity; matching handles clean names.
            const displayName = window.NeoQcMatcher && window.NeoQcMatcher.cleanName
              ? window.NeoQcMatcher.cleanName(res.matchedName) : res.matchedName;
            // ~780 catalog rows have price_inr = NULL (they were ₹0 / out of
            // stock at scrape time). Mark them clearly and trigger a
            // background web lookup when picked, so the ticket ends up with
            // a real price without the technician having to hit "Search
            // Online" manually.
            const priceLabel = res.priceInr != null
              ? `₹${Math.round(res.priceInr).toLocaleString('en-IN')}`
              : '🔎 price pending';
            renderItem(displayName, priceLabel, () => {
              input.value = displayName;
              specFieldMatches[field.inputId] = { sku: res.sku, priceInr: res.priceInr, category: res.category, confidence: res.confidence };
              if (res.priceInr == null) fillMissingPrice(res, field);
            });
          });
        }
        // 1.21 — the shops are always offered (the owner could not find a
        // variant the parts list did not have, because the row only showed when
        // nothing in the list came close).
        if (val.length >= 3) {
          list.classList.remove('hidden');
          renderSearchOnlineRow(val);
        }
        if (results.length > 0 || (val.length >= 3 && bestConfidence < suggestThreshold)) {
          if (val.length >= 3) renderManualRow(val);
          return;
        }
        // Catalog is loaded but genuinely has nothing close and the query is
        // too short to offer online search yet — fall through to the
        // bundled list rather than showing an empty dropdown.
      }

      // Fallback: bundled hand-curated list (used before the first catalog
      // sync completes, or if Supabase is unreachable).
      const fuse = fuseInstances[field.category];
      const fuseResults = fuse ? fuse.search(val).slice(0, 10) : [];
      if (fuseResults.length === 0 && !(val.length >= 3)) {
        list.classList.add('hidden');
        return;
      }
      list.classList.remove('hidden');
      fuseResults.forEach(res => {
        renderItem(res.item, '', () => {
          input.value = res.item;
          delete specFieldMatches[field.inputId];
        });
      });
      if (val.length >= 3) {
        renderSearchOnlineRow(val);
      }
      if (val.length >= 3) renderManualRow(val);
    };

    // Debounce keystrokes: scoring 8,000+ catalog entries on every character
    // (with re-render + DOM writes) made typing feel laggy. 120 ms is fast
    // enough that a natural pause after a word triggers results, and slow
    // enough that a burst of typing collapses to a single evaluation.
    let debounceTimer = null;
    const debounced = () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(updateSuggestions, 120);
    };
    input.addEventListener('input', debounced);
    input.addEventListener('focus', () => {
      // Focus should re-open a list only when there's already text — otherwise
      // just landing in the field fires the matcher over the whole catalog.
      if (input.value.trim()) updateSuggestions();
    });
    input.addEventListener('blur', () => {
      // Clear as well as hide: an empty list is display:none via the
      // :empty rule, so a stale hidden list can never paint its border
      // over a sibling field's open dropdown again.
      setTimeout(() => {
        if (webBusy || webOpen) return;     // 1.21: shop results stay until a pick
        list.classList.add('hidden');
        list.innerHTML = '';
        refreshSpecInfo(field);
      }, 200);
    });
    input.addEventListener('change', () => refreshSpecInfo(field));
    specInfoFields.push(field);
  });

  // Cooler-type radios → model input visibility. Until now ONLY the
  // edit-ticket load path toggled this field, so on a fresh ticket choosing
  // "Air Cooler" or "AIO Liquid Cooler" never revealed the model input at
  // all — there was literally no way to type the cooler model.
  document.querySelectorAll('input[name="form-spec-cooler-type"]').forEach(radio => {
    radio.addEventListener('change', () => {
      const modelEl = document.getElementById('form-spec-cooler-model');
      if (!modelEl) return;
      if (radio.value === 'stock') {
        modelEl.classList.add('hidden');
        modelEl.removeAttribute('required');
        modelEl.value = '';
        delete specFieldMatches['form-spec-cooler-model'];
      } else {
        modelEl.classList.remove('hidden');
        modelEl.setAttribute('required', 'required');
        modelEl.placeholder = `Search or type ${radio.value === 'aio' ? 'AIO liquid' : 'air'} cooler model...`;
        modelEl.focus();
      }
    });
  });
}

// 1.23 — an invoice for the RMA forms (rma.js): choose a PDF (the main
// process shows the picker and sends its BYTES: invoice:pick, security #3) or
// take a dropped File (opts.file), read its text the way the build form does
// (text first, then OCR for invoices with no text inside), and return what
// invoice-import.js finds: { name, file, header, items }. onStatus(text)
// reports the slow steps. Resolves null when the person cancels the picker.
window.NeoInvoiceRead = async function (opts) {
  opts = opts || {};
  const say = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
  let pdf = null;
  if (opts.file) {
    pdf = { name: opts.file.name || 'invoice.pdf', bytes: new Uint8Array(await opts.file.arrayBuffer()) };
  } else {
    pdf = await ipcRenderer.invoke('invoice:pick');
    if (!pdf) return null;
    if (pdf.error) throw new Error(pdf.error);
  }
  if (!window.NeoQcInvoiceImport || typeof window.NeoQcInvoiceImport.invoiceItems !== 'function') {
    throw new Error('The invoice reader is not loaded. Restart Neo OS.');
  }
  const name = pdf.name || 'invoice.pdf';
  const bytes = pdf.bytes instanceof Uint8Array ? pdf.bytes : new Uint8Array(pdf.bytes || []);
  // The PDF itself, for the part's photos (role "invoice"): made first, from a
  // copy, because pdf.js may hand the bytes over to its worker while reading.
  const file = opts.file || new File([bytes.slice()], name, { type: 'application/pdf' });
  say('Reading ' + name + '…');
  let text = '';
  const parsed = await ipcRenderer.invoke('invoice:parse-pdf', bytes);
  if (parsed && parsed.ok) text = parsed.text || '';
  else if (parsed && parsed.error && /30 MB|No PDF/.test(parsed.error)) throw new Error(parsed.error);
  const usable = window.NeoQcInvoiceOcr ? window.NeoQcInvoiceOcr.textIsUsable(text)
    : (text.replace(/[^A-Za-z0-9]/g, '').length >= 40);
  if (!usable) {
    if (!window.NeoQcInvoiceOcr) throw new Error('This PDF has no readable text and the OCR reader is not loaded.');
    say('This invoice has no text inside, so it is read from the page image (10–30 seconds)…');
    text = await window.NeoQcInvoiceOcr.extractTextByOcr(bytes, (status, progress) => {
      say('Reading the page image: ' + status + (progress != null ? ' ' + Math.round(progress * 100) + '%' : '') + '…');
    });
  }
  if (!text || !text.trim()) throw new Error('Could not read any text from this invoice, even from the page image. Try a clearer scan.');
  const r = window.NeoQcInvoiceImport.invoiceItems(text, catalogMatcher);
  return { name: name, file: file, header: r.header, items: r.items };
};

// ==========================================================================
// INVOICE IMPORT — fill Target Build Spec fields from a matched invoice build
// (see invoice-import.js for the parse + catalog-match logic).
// ==========================================================================
const CATEGORY_TO_SPEC_FIELD = {
  cpu: 'form-spec-cpu', gpu: 'form-spec-gpu', ram: 'form-spec-ram',
  storage: 'form-spec-storage', psu: 'form-spec-psu', motherboard: 'form-spec-mobo',
  case: 'form-spec-case', cooler: 'form-spec-cooler-model'
};

// 1.12.5 — the RAM stick fields. mode 'load': show what the ticket has;
// 'import': the invoice decides (it overwrites); 'auto': fill from the RAM name
// only what the technician hasn't typed. Auto-filled values stay replaceable.
function setRamSticksFields(sticks, gb, mode) {
  let changed = false;
  [['form-spec-ram-sticks', sticks], ['form-spec-ram-gb', gb]].forEach(([id, v]) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (mode === 'auto' && el.value !== '' && el.dataset.auto !== '1') return;
    if (mode === 'auto' && (v == null || v === '')) return;
    el.value = (v == null || v === '') ? '' : String(v);
    el.dataset.auto = (mode === 'load') ? '' : '1';
    changed = true;
  });
  // 1.23 — where the numbers came from, for the picker's line.
  const src = { import: 'invoice', auto: 'name', load: 'saved' }[mode];
  const sEl = document.getElementById('form-spec-ram-sticks');
  if (sEl && changed && src) sEl.dataset.src = src;
  renderRamPick();
}

// 1.23 — the SSD's generation and speeds (shared/ssd-spec.js). Known drives
// come from the parts table in ssd-spec.js; for any other drive the shops are
// searched online (web-lookup.js) and the generation and "up to … MB/s" most
// of their listings state is kept on the build (specs.__ssdSpec), so the
// bench and the report hold the drive to its own speeds.
let ssdOnline = null;   // { name, gen, read, write, label, listings, at }
function ssdOnlineFor(name) {
  const n = String(name || '').trim();
  return ssdOnline && n && ssdOnline.name === n ? ssdOnline : null;
}
function currentSsdHealth() {
  const t = editingTicketId ? (appState.tickets || []).find(x => x.id === editingTicketId) : null;
  return (t && t.diagnostics && t.diagnostics.ssdHealth) || null;
}
function ssdMinimumsForForm() {
  const S = window.NeoSsdSpec;
  const el = document.getElementById('form-spec-storage');
  const name = el ? el.value.trim() : '';
  if (!S) return null;
  return S.minimums({ name, online: ssdOnlineFor(name), health: currentSsdHealth(), driveSizeGB: currentSsdDriveGB(), settings: appState.settings || {} });
}
// 1.23.2 — the size of the drive the bench measured (the first one), so a
// 500 / 512 GB drive is held to that size's minimum, as on the report.
function currentSsdDriveGB() {
  const t = editingTicketId ? (appState.tickets || []).find(x => x.id === editingTicketId) : null;
  const rows = t && t.diagnostics && Array.isArray(t.diagnostics.driveBenchmarks) ? t.diagnostics.driveBenchmarks : [];
  const first = rows.find(r => r && r.verdict !== 'RUN FAILED');
  return (first && first.sizeGB) || null;
}
function renderSsdLine(busy) {
  const line = document.getElementById('ssd-spec-line');
  const el = document.getElementById('form-spec-storage');
  if (!line || !el) return;
  const name = el.value.trim();
  if (!name || !window.NeoSsdSpec) { line.textContent = ''; line.className = 'ssd-spec-line'; return; }
  if (busy) { line.textContent = 'Looking this drive up online…'; line.className = 'ssd-spec-line is-busy'; return; }
  const m = ssdMinimumsForForm();
  if (!m) return;
  const fmt = (n) => Number(n).toLocaleString('en-IN');
  const from = ({ rated: 'its rating in the parts table', online: 'the shops online', generation: 'its generation', settings: 'Settings (type not known)' }[m.basis] || '') +
    (m.size && m.basis !== 'settings' ? ` (${m.size})` : '');
  line.textContent = (m.gen != null ? m.label : 'Drive type not known') +
    (m.rated ? ` · rated ${fmt(m.rated.read)} / ${fmt(m.rated.write)} MB/s` : '') +
    ` · QC minimum ${fmt(m.read)} / ${fmt(m.write)} MB/s, from ${from}` + (m.note ? ' · ' + m.note : '');
  line.className = 'ssd-spec-line' + (m.gen == null ? ' is-warn' : '');
  try { validateDiagnosticsThresholds(); } catch (e) { /* the colours follow on the next change */ }
}
let ssdLookupTimer = 0;
function lookupSsdOnline(soon) {
  clearTimeout(ssdLookupTimer);
  ssdLookupTimer = setTimeout(async () => {
    const S = window.NeoSsdSpec, W = window.NeoQcWebLookup;
    const el = document.getElementById('form-spec-storage');
    const name = el ? el.value.trim() : '';
    renderSsdLine();
    if (!S || !W || name.length < 4) return;
    if (S.forName(name).read || ssdOnlineFor(name)) return;            // rated already, or looked up
    renderSsdLine(true);
    let titles = [];
    try {
      const query = name.replace(/\b(nvme|m\.?2|ssd|internal|solid\s*state\s*drive|pcie|gen\s*\d)\b/ig, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 60);
      const list = await W.searchFallbackSites(query, 'storage', (url) => ipcRenderer.invoke('catalog:fetch-url', { url }));
      // Only listings of this drive: they share its brand and model words.
      const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2 && !/^\d+(gb|tb)?$/.test(w));
      titles = (list || []).map(x => String((x && x.name) || '')).filter(t => {
        const tl = t.toLowerCase();
        return words.filter(w => tl.indexOf(w) !== -1).length >= Math.min(2, words.length);
      });
    } catch (e) { titles = []; }
    if (!el || el.value.trim() !== name) return;                        // changed meanwhile
    const sp = S.fromListings(titles);
    if (sp.gen != null) ssdOnline = Object.assign({ name, listings: titles.length, at: new Date().toISOString() }, sp);
    renderSsdLine();
  }, soon ? 50 : 700);
}

// 1.23 — the sticks × size picker under the RAM name: the buttons light up
// for the value in the boxes, and one line says what it adds up to, where it
// came from, and whether the RAM name agrees.
function renderRamPick() {
  const box = document.getElementById('ram-pick');
  const sEl = document.getElementById('form-spec-ram-sticks');
  const gEl = document.getElementById('form-spec-ram-gb');
  const sum = document.getElementById('ram-pick-sum');
  if (!box || !sEl || !gEl || !sum) return;
  const n = Number(sEl.value) > 0 ? Math.round(Number(sEl.value)) : null;
  const g = Number(gEl.value) > 0 ? Number(gEl.value) : null;
  box.querySelectorAll('[data-rp="sticks"] button').forEach(b => {
    const on = Number(b.dataset.v) === n; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  box.querySelectorAll('[data-rp="gb"] button').forEach(b => {
    const on = Number(b.dataset.v) === g; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const nameEl = document.getElementById('form-spec-ram');
  const name = nameEl ? nameEl.value.trim() : '';
  const p = (window.NeoRamSpec && name) ? window.NeoRamSpec.parseName(name) : {};
  const from = { invoice: 'Read from the invoice', name: 'Read from the RAM name', hand: 'Set by hand', saved: '' }[sEl.dataset.src || ''] || '';
  let text, tone = '';
  if (!n || !g) {
    text = !name ? 'Pick how many sticks and how big each one is.' : (p.sticks ? '' : 'The name does not say how many sticks: pick them here.');
    if (!text) text = 'Pick how many sticks and how big each one is.';
    tone = 'todo';
  } else {
    const total = Math.round(n * g * 10) / 10;
    text = `${n} × ${g} GB = ${total} GB in all`;
    let warn = '';
    if (p.sticks && p.perStickGB) {
      // A kit named in the RAM: the same size per stick, and whole kits.
      if (p.perStickGB !== g) warn = `The RAM name is a ${p.sticks} × ${p.perStickGB} GB kit.`;
      else if (n % p.sticks !== 0) warn = `The RAM name is a ${p.sticks}-stick kit; ${n} stick${n === 1 ? '' : 's'} is not a whole kit.`;
      else if (n > p.sticks) text += ` (${n / p.sticks} kits)`;
    } else if (p.perStickGB) {
      // Only a size in the name: it is either one stick's size or the whole box.
      if (p.perStickGB !== g && p.perStickGB !== total) warn = `The RAM name says ${p.perStickGB} GB.`;
    }
    if (warn) { text += ' · ' + warn + ' Check the sticks.'; tone = 'warn'; }
    else tone = 'ok';
  }
  sum.className = 'rp-sum' + (tone ? ' is-' + tone : '');
  sum.textContent = text + (from && n && g ? ' · ' + from : '');
}
function readRamSticksField(id, max) {
  const el = document.getElementById(id);
  const n = el ? Number(el.value) : NaN;
  return (isFinite(n) && n >= 1 && n <= max) ? Math.round(n * 10) / 10 : null;
}

// Fill one target spec field from an invoice match. Mirrors what an autocomplete
// pick does: sets input.value + specFieldMatches[fieldId]. Returns a status
// string ('filled' | 'skipped-awaiting' | 'no-field').
function fillTargetSpecFromInvoice(category, entry) {
  const fieldId = CATEGORY_TO_SPEC_FIELD[category];
  if (!fieldId) return 'no-field';
  const input = document.getElementById(fieldId);
  if (!input) return 'no-field';
  // Don't clobber a field the tech marked as "awaiting" (disabled) — the part
  // isn't in hand yet, even if it's on the invoice.
  if (input.disabled || input.getAttribute('data-awaiting') === '1') return 'skipped-awaiting';

  // Cooler: flip the type radio off "stock" so the model input is visible +
  // required before we fill it. AIO/liquid vs air inferred from the name.
  if (category === 'cooler') {
    const nm = (entry.matchedName || entry.rawLine || '');
    const isAio = /\b(aio|liquid|kraken|freezer|ml\d{3}|(240|280|360)\s*mm)\b/i.test(nm);
    const radio = document.querySelector(`input[name="form-spec-cooler-type"][value="${isAio ? 'aio' : 'air'}"]`);
    if (radio && !radio.checked) { radio.checked = true; radio.dispatchEvent(new Event('change')); }
  }

  input.value = entry.displayName || entry.matchedName || entry.rawLine;
  // 1.23 — an SSD: its generation and speeds (looked up online if needed).
  if (category === 'storage') lookupSsdOnline(true);
  // 1.12.5 — RAM: sticks = quantity bought × kit size, size per stick from the name.
  if (category === 'ram' && window.NeoRamSpec) {
    const exp = window.NeoRamSpec.expected(input.value, entry.quantity);
    if (exp.sticks || exp.perStickGB) setRamSticksFields(exp.sticks, exp.perStickGB, 'import');
  }
  // 1.23 — filledName: the label under the field says "From the invoice" only
  // while the field still holds what the invoice put there.
  if (entry.sku) {
    specFieldMatches[fieldId] = {
      sku: entry.sku, priceInr: entry.priceInr, category: category,
      confidence: entry.confidence, fromInvoice: true, filledName: input.value
    };
  } else {
    // No catalog SKU (keyword-only, or a dropped wrong-brand match) — keep the
    // invoice price if we have one so the build cost still reflects the invoice,
    // but never fabricate a SKU.
    specFieldMatches[fieldId] = {
      sku: null, priceInr: (entry.priceInr != null ? entry.priceInr : null),
      category: category, manualEntry: true, fromInvoice: true, filledName: input.value
    };
  }
  return 'filled';
}

// Background component-compatibility ("synergy") check. Reads the current target
// spec field values, runs the rules in compat-check.js, and renders any socket /
// RAM-generation disparities so the technician notices. Fully guarded — a fault
// here must never block the form.
function renderConfigSynergy() {
  try {
    const box = document.getElementById('config-synergy-warnings');
    if (!box || !window.NeoQcCompat) return;
    const get = (id) => { const el = document.getElementById(id); return el ? (el.value || '').trim() : ''; };
    const specs = {
      cpu: get('form-spec-cpu'),
      motherboard: get('form-spec-mobo'),
      ram: get('form-spec-ram')
    };
    const warnings = window.NeoQcCompat.check(specs) || [];
    if (!warnings.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    box.innerHTML =
      '<div class="synergy-title">⚡ Compatibility check</div>' +
      warnings.map(function (w) {
        const cls = w.level === 'error' ? 'synergy-error' : 'synergy-warn';
        const icon = w.level === 'error' ? '⛔' : '⚠️';
        return '<div class="synergy-item ' + cls + '">' + icon + ' <span>' + escapeHtmlLite(w.msg) + '</span></div>';
      }).join('');
  } catch (e) { console.warn('synergy check failed (non-fatal):', e); }
}

// Apply a full invoice build result to the form, return a summary for the UI.
function applyInvoiceBuild(build) {
  const summary = { filled: [], review: [], manual: [], skipped: [] };
  Object.keys(build.results).forEach(category => {
    const entry = build.results[category];
    const outcome = fillTargetSpecFromInvoice(category, entry);
    if (outcome === 'skipped-awaiting') { summary.skipped.push(category); return; }
    if (outcome !== 'filled') return;
    if (entry.status === 'matched') summary.filled.push({ category, entry });
    else if (entry.status === 'review') summary.review.push({ category, entry });
    else summary.manual.push({ category, entry });
  });
  return summary;
}

// v1.4.11 — grow the catalog FROM the invoice. Each imported component is
// upserted into component_prices; the invoice price + name win. We dedupe
// against what's already there (strong same-brand match) so re-importing or
// building the same rig twice updates the existing row instead of piling up
// duplicates. Fully background — never blocks the ticket.
// 1.23 — does this look like a product's name (fit for the shared parts list)?
// The rule lives in shared/invoice-import.js so the tests check the same one.
function isCatalogWorthyName(name) {
  const I = window.NeoQcInvoiceImport;
  if (I && typeof I.looksLikeProductName === 'function') return I.looksLikeProductName(name);
  const s = String(name || '').trim();
  return s.length >= 3 && s.length <= 90 && s.split(/\s+/).length <= 16;
}

async function upsertInvoiceComponentsToCatalog(build) {
  if (!supabaseClient || !build || !build.results) return;
  const now = new Date().toISOString();
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
  const brandConflict = (window.NeoQcInvoiceImport && window.NeoQcInvoiceImport.brandConflict) || (() => false);

  for (const category of Object.keys(build.results)) {
    const e = build.results[category];
    const name = e.displayName;
    if (!name || name.length < 3) continue;
    // 1.23 — only a product name joins the parts list that every PC searches:
    // never a line with the invoice's footer, payment words, a money amount or
    // a serial glued on. (A bad 1.22 import added "MSI MAG Coreliquid E360 …
    // received. Order: Confirmed orders cannot be cancelled. … Bank Details …".)
    if (!isCatalogWorthyName(name)) { console.warn('[invoice] not added to the parts list (does not look like a product name):', name.slice(0, 80)); continue; }
    try {
      // Dedupe: already in the catalog? (same category, strong match, same brand)
      let existing = null;
      if (catalogMatcher && typeof catalogMatcher.suggest === 'function') {
        const hits = catalogMatcher.suggest(name, category, 3) || [];
        existing = hits.find(h => h.confidence >= 0.8 && !brandConflict(name, h.matchedName)) || null;
      }
      let sku;
      if (existing && existing.sku) {
        // Update the existing row IN PLACE — invoice price wins, no duplicate.
        sku = existing.sku;
        if (e.priceInr != null) {
          await supabaseClient.from('component_prices')
            .update({ price_inr: e.priceInr, updated_at: now, source: 'invoice' })
            .eq('sku', sku);
          const mem = catalogMatcher._entries && catalogMatcher._entries.find(x => x.sku === sku);
          if (mem) mem.price_inr = e.priceInr;
        }
      } else {
        // New component — insert it so the catalog grows from real invoices.
        sku = 'INV-' + slug(name);
        await supabaseClient.from('component_prices').upsert({
          sku, name, category, price_inr: e.priceInr,
          source: 'invoice', source_method: 'invoice-import',
          fetched_at: now, updated_at: now, needs_review: false
        }, { onConflict: 'sku' });
        if (catalogMatcher && catalogMatcher.addEntry) {
          catalogMatcher.addEntry({ sku, name, category, price_inr: e.priceInr });
        }
      }
      // Attach the resolved SKU + invoice price to this ticket's spec match so
      // the build value uses the exact part the customer was invoiced for.
      const fieldId = CATEGORY_TO_SPEC_FIELD[category];
      if (fieldId && specFieldMatches[fieldId]) {
        specFieldMatches[fieldId].sku = sku;
        specFieldMatches[fieldId].manualEntry = false;     // 1.23 — it is in the parts list now
        if (specFieldMatches[fieldId].priceInr == null) specFieldMatches[fieldId].priceInr = e.priceInr;
      }
    } catch (err) {
      console.warn('invoice→catalog upsert failed for', category, err && err.message);
    }
  }
  try { refreshAllSpecInfo(); } catch (_) { /* the form may be closed by now */ }
}

// App Global State
let appState = {
  tickets: [],
  pendingQueueSends: [],
  settings: {
    supabaseUrl: "",
    supabaseAnonKey: "",
    pathHwInfo: "",
    pathCinebench: "",
    pathFurmark: "",
    pathPrime95: ""
  }
};

let currentMode = null; // "overview", "staff", "service", "rma", "client", "client-console" — set by switchScreen
let editingTicketId = null;
// Raw result of the LAST in-modal 🔍 Auto-Detect run (admin side). The save
// path merges this per-field with the ticket's stored detectedSpecs — the
// display divs are display-only now, never the source of truth.
let adminDetectedSpecs = null;

// ==========================================================================
// INITIALIZATION
// ==========================================================================
function setSplashStatus(text) {
  const el = document.getElementById('splash-status-text');
  if (el) el.textContent = text;
}

document.addEventListener('DOMContentLoaded', async () => {
  // Record when boot started so we can enforce a minimum splash display time
  const bootStart = Date.now();

  await loadDatabase();
  // Restore this PC's theme (Settings → Appearance; v1.10 adds "Match Windows").
  applyThemeChoice(themeChoiceFromSettings(appState.settings));
  // 1.16.1 — aurora, dots, glass, interface size, motion (settings-plus.js).
  try { if (window.NeoPrefs) window.NeoPrefs.apply(); } catch (e) { console.warn('appearance options failed:', e && e.message); }
  setSplashStatus('Preparing workspace…');
  setupEventListeners();
  startCustomerSiteCheck();
  setupAuthListeners();
  setupFlagsAndBell();
  setupBenchBoard();
  injectInlineIcons();
  setupSpecsAutocomplete();
  updateTimeDisplay();
  setInterval(updateTimeDisplay, 60000);

  // Hold splash for at least 2600ms so the loading screen's movement plays
  // out fully. If boot took longer than that already, we switch immediately.
  const elapsed = Date.now() - bootStart;
  const minSplash = 2600;
  if (elapsed < minSplash) {
    await new Promise(resolve => setTimeout(resolve, minSplash - elapsed));
  }

  // Gentle fade-out before handing over to the landing screen
  const splashEl = document.getElementById('splash-screen');
  if (splashEl) {
    splashEl.classList.add('splash-fade-out');
    await new Promise(resolve => setTimeout(resolve, 450));
  }

  // v2.0.0 P1 — the exe now requires a staff sign-in. If a Supabase Auth session
  // is already stored (persisted across launches), we route straight in by tier;
  // otherwise the login screen is shown. (v1.10: the old app-config.json /
  // "Master mode" boot hints are gone — sign-in alone decides the first screen.)
  await routeAfterAuth();
});

// Load DB from local Electron AppData Storage
async function loadDatabase() {
  setSplashStatus('Loading local database…');
  const dbData = await ipcRenderer.invoke('db:read');
  if (dbData) {
    appState = dbData;
  }

  // Surface local-DB health so a corrupt/lost file is never a silent blank slate.
  try {
    const health = await ipcRenderer.invoke('db:health');
    if (health && health.status === 'recovered') {
      showToast(health.message, 'warning', 14000);
    } else if (health && health.status === 'error') {
      showToast(health.message, 'error', 0); // sticky until dismissed
    }
  } catch (e) { /* older main process without db:health — ignore */ }

  // Securely initialize missing properties to prevent runtime script crashes
  if (!appState.tickets) appState.tickets = [];
  // v1.11 — builds this PC created whose build_queue_send has not landed yet
  // (WQ-C1). 1.12.3: builds have no queue, so anything left from 1.12.2 is
  // dropped; the Builds desk assigns those builds instead.
  appState.pendingQueueSends = [];
  // v1.11 — the per-PC technician list is gone (technicians claim from the
  // queue; people are managed in Settings → People). An old db.json may still
  // carry it; nothing reads it.

  // Database migration & normalization for new build checks
  let databaseNeedsSaving = false;
  
  if (appState.tickets && appState.tickets.length > 0) {
    appState.tickets.forEach(t => {
      if (t.buildChecks && t.buildChecks.posted === undefined) {
        t.buildChecks.posted = (t.status !== 'building' && t.status !== 'awaiting');
        databaseNeedsSaving = true;
      }
      if (t.diagnostics && t.diagnostics.furmark === undefined) {
        t.diagnostics.furmark = null;
        databaseNeedsSaving = true;
      }
    });
  }

  if (databaseNeedsSaving) {
    await saveDatabase();
  }
  if (!appState.settings) {
    appState.settings = { 
      supabaseUrl: "",   // blank = the shared address (currentServer)
      supabaseAnonKey: "",
      pathHwInfo: "", 
      pathCinebench: "",
      pathFurmark: "",
      pathPrime95: "",
      pathSsdUtility: "",
      isMaster: true,
      autoDetectHw: false,
      lockAdminMode: false,
      accentColor: "pink",
      cpuMaxTemp: 85,
      gpuMaxTemp: 80,
      minSsdSpeed: 3000,
      minSsdWrite: 2500,
      minCinebench: 10000,
      minFurmark: 5000,
      defaultTestDuration: "60",
      autoPdf: false,
      soundEnabled: true,
      disableQcLock: false,
      sortBy: "deadline",
      shopName: "Neo Tokyo Kochi",
      contactInfo: "kochi@neotokyo.in"
    };
  } else {
    if (!appState.settings.pathHwInfo) appState.settings.pathHwInfo = "";
    if (!appState.settings.pathCinebench) appState.settings.pathCinebench = "";
    if (!appState.settings.pathFurmark) appState.settings.pathFurmark = "";
    if (!appState.settings.pathPrime95) appState.settings.pathPrime95 = "";
    if (!appState.settings.pathSsdUtility) appState.settings.pathSsdUtility = "";
    if (appState.settings.isMaster === undefined) appState.settings.isMaster = true;
    if (appState.settings.autoDetectHw === undefined) appState.settings.autoDetectHw = false;
    if (appState.settings.lockAdminMode === undefined) appState.settings.lockAdminMode = false;
    if (!appState.settings.accentColor) appState.settings.accentColor = "pink";
    if (appState.settings.cpuMaxTemp === undefined) appState.settings.cpuMaxTemp = 85;
    if (appState.settings.gpuMaxTemp === undefined) appState.settings.gpuMaxTemp = 80;
    if (appState.settings.minSsdSpeed === undefined) appState.settings.minSsdSpeed = 3000;
    if (appState.settings.minSsdWrite === undefined) appState.settings.minSsdWrite = 2500;
    if (appState.settings.minCinebench === undefined) appState.settings.minCinebench = 10000;
    if (appState.settings.minFurmark === undefined) appState.settings.minFurmark = 5000;
    if (appState.settings.defaultTestDuration === undefined) appState.settings.defaultTestDuration = "60";
    if (appState.settings.autoPdf === undefined) appState.settings.autoPdf = false;
    if (appState.settings.soundEnabled === undefined) appState.settings.soundEnabled = true;
    if (appState.settings.disableQcLock === undefined) appState.settings.disableQcLock = false;
    if (appState.settings.sortBy === undefined) appState.settings.sortBy = "deadline";
    if (!appState.settings.shopName) appState.settings.shopName = "Neo Tokyo Kochi";
    if (!appState.settings.contactInfo) appState.settings.contactInfo = "kochi@neotokyo.in";
  }
  applyAccentColor(appState.settings.accentColor);

  setSplashStatus('Connecting to cloud sync…');
  await loadDbServer();
  if (forgetSharedServer()) await saveDatabase();
  if (dbServer.moved) sayServerMoved();
  initSupabase();

  setSplashStatus('Loading component catalog…');
  await loadCatalogCacheFromDisk();
  syncCatalogCache(); // background refresh — not awaited, never blocks boot

  // Seed mock tickets LOCALLY when the local db is empty, purely to showcase the UI
  // on a fresh/offline install. They are intentionally NOT pushed to Supabase — doing
  // so polluted the shared production database with "Test Build" rows on every fresh
  // install. syncFromCloud() below prunes local-only synced tickets, and these mocks
  // are never marked cloudSynced, so they simply stay local until real data loads.
  if (!appState.tickets || appState.tickets.length === 0) {
    seedMockTickets();
    await saveDatabase();
  }
  
  setSplashStatus('Syncing tickets…');
  await syncFromCloud();

  // Version check and Changelog Modal trigger
  const currentVersion = require('./package.json').version;
  stampAppVersion(currentVersion); // keep the changelog badge/button in sync with package.json — no more hand-editing
  if (appState.lastRunVersion !== currentVersion) {
    setTimeout(() => {
      const changelogModal = document.getElementById('changelog-modal');
      if (changelogModal) {
        changelogModal.classList.add('active');
      }
    }, 1000);
  }
}

// Stamp the running version into any element marked with data-app-version /
// data-app-version-label, from package.json. This is the single source of truth
// for the changelog badge, the "what's new in vX" sentence, and the
// "Launch Neo OS vX" button — the three spots the code review flagged as
// hand-maintained (and the exact fragility behind the v1.8.3 version-bump
// mojibake). The changelog bullet text stays a manual, per-release edit.
function stampAppVersion(version) {
  let v = version;
  if (!v) { try { v = require('./package.json').version; } catch (e) {} }
  if (!v) return;
  document.querySelectorAll('[data-app-version]').forEach(el => { el.textContent = 'v' + v; });
  document.querySelectorAll('[data-app-version-label]').forEach(el => { el.textContent = 'Launch Neo OS v' + v; });
}

// Save DB back to local storage. db:write is atomic and returns
// {success:false,error} on failure — surface that instead of silently
// pretending the save worked (a swallowed write error is how data quietly
// goes missing). Callers that wrap this in try/catch still work; it no
// longer throws for a write failure, it toasts and returns the result.
async function saveDatabase() {
  try {
    const res = await ipcRenderer.invoke('db:write', appState);
    if (res && res.success === false) {
      console.error('Local save failed:', res.error);
      showToast('Could not save to the local database: ' + (res.error || 'unknown error') +
        '. Your latest change may not survive a restart.', 'error', 10000);
    }
    return res;
  } catch (e) {
    console.error('saveDatabase invoke failed:', e);
    showToast('Could not save to the local database. Your latest change may not survive a restart.', 'error', 10000);
    return { success: false, error: e && e.message };
  }
}

// The only screens that are NOT office screens. Everything else switchScreen is
// asked to open must pass the module registry gate below.
const NON_OFFICE_MODES = ['client', 'client-console', 'selector'];

// Can the signed-in person open this office screen? Asks the module registry
// (modules.js), which decides from their tier AND their module roles. If the
// registry failed to load, fall back to the v1.9.6 rule (Overview, Builds and
// Service are tier 3+, nothing else opens) — never wider than before.
// SPEC-GAP: the spec assumes modules.js is always present; this is the
// conservative answer for when it is not.
function canOpenOfficeMode(mode) {
  if (!currentProfile) return false;
  const M = window.NeoQcModules;
  if (!M || typeof M.canOpen !== 'function') {
    return (mode === 'staff' || mode === 'service' || mode === 'overview') && Number(currentProfile.tier) >= 3;
  }
  try { return !!M.canOpen(mode, currentProfile); } catch (e) { console.warn('module gate failed:', e && e.message); return false; }
}

// Switch between screens
let lastActivityScreen = null;
const SCREEN_WORDS = { staff: 'QC (builds)', 'client-console': 'the QC bench', client: 'the testing client', overview: 'Overview', care: 'Customers',
  service: 'Service', rma: 'RMA', queue: 'Queue', neohr: 'NeoHR', selector: 'Home' };
function switchScreen(mode, selectedId = null) {
  // 1.24 — away from the testing console, stop following its probe here (the
  // probe and any test on it carry on; opening the build picks it up again).
  if (mode !== 'client-console' && window.NeoProbe && window.NeoProbe.active()) window.NeoProbe.detachLocal();
  // SECURITY (v1.10) — every office screen (Overview, Builds, Service, RMA) is
  // gated by the module registry (modules.js): NeoQcModules.canOpen() decides
  // from the signed-in profile's tier and their module roles (my_modules()).
  // This replaced the v1.9.6 "tier 3+ only" check, and keeps its reason: the
  // mode selector's "Admin" button has no check of its own, so a technician
  // could bounce through "Switch Mode" → selector → Admin. Any such path still
  // lands here and is refused → redirected to their own screen.
  // Builds stays tier 3+. Service and RMA open for anyone holding a role in
  // that module (desk, tech or lead; tier 3+ are leads everywhere), because a
  // tier-1 counter clerk now takes service tickets in — but they show customer
  // phone numbers and fault histories, so nobody without a role gets them.
  // DEFAULT-DENY: any mode that is not one of the three known non-office
  // screens must be in the registry AND openable, so a future screen cannot
  // join the office side without someone registering who may open it.
  // The server enforces the same rules (RLS: svc_reader / rma_reader); this
  // gate is what keeps the UI honest. (currentProfile null = offline/boot:
  // left alone, as before.)
  // v1.10 — no mode selector any more: 'selector' means "go home".
  if (mode === 'selector') { goHome(); return; }
  if (currentProfile && NON_OFFICE_MODES.indexOf(mode) === -1 && !canOpenOfficeMode(mode)) {
    let label = 'that screen';
    try {
      const M = window.NeoQcModules;
      const entry = M && typeof M.byMode === 'function' ? M.byMode(mode) : null;
      if (entry && entry.label) label = entry.label;
    } catch (e) {}
    showToast(`You don't have access to ${label}.`, 'warning');
    routeByTier();
    return;
  }
  // 1.23 — logged only once the screen really opens (a refused one used to be
  // logged as opened).
  if (mode !== lastActivityScreen && mode !== 'selector') {
    lastActivityScreen = mode;
    activity('screen', 'Opened ' + (SCREEN_WORDS[mode] || mode) + (mode === 'client-console' && selectedId ? ' for build ' + ticketCode(selectedId) : ''),
      { screen: mode }, mode === 'client-console' && selectedId ? String(selectedId) : null);
  }
  // Neo OS: back and forward between screens (title bar top left, Alt+Left/Right, the mouse's side buttons).
  const nav = screenNavState();
  if (!nav.moving && currentMode && currentMode !== mode && NON_OFFICE_MODES.indexOf(currentMode) === -1) {
    nav.back.push(currentMode); if (nav.back.length > 30) nav.back.shift(); nav.fwd = [];
  }
  nav.moving = false;
  currentMode = mode;
  updateScreenNav();
  // 1.21 — what the crash log says the app was doing, and where a crash returns to.
  try {
    ipcRenderer.send('crash:screen', mode + (mode === 'client-console' && selectedId ? ' (build ' + selectedId + ')' : ''));
    sessionStorage.setItem('neo.lastScreen', JSON.stringify({ mode: mode, id: selectedId || null }));
  } catch (e) { /* not fatal */ }

  // Programmatic scroll resets to prevent offsets
  window.scrollTo(0, 0);
  document.body.scrollTop = 0;
  document.documentElement.scrollTop = 0;

  document.querySelectorAll('.screen').forEach(screen => {
    screen.classList.remove('active');
  });

  // Keep the rail reflecting reality however this screen was reached — a deep
  // link, a tier redirect, or the mode selector — not only a rail click.
  if (window.NeoQcShell) { try { window.NeoQcShell.syncRail(mode); } catch (e) {} }

  if (mode === 'staff') {
    document.getElementById('staff-screen').classList.add('active');
    // v1.11 — no auto-assign drain any more: technicians claim builds from
    // the Queue, and the server offers what nobody claims.
    renderDashboard();

  } else if (mode === 'queue') {
    // v1.11 — the one work queue for builds and service. queue.js owns it;
    // the registry gate above has already decided this person may open it.
    document.getElementById('queue-screen').classList.add('active');
    if (window.NeoQcQueue && typeof window.NeoQcQueue.ensureLoaded === 'function') {
      Promise.resolve()
        .then(() => window.NeoQcQueue.ensureLoaded())
        .catch(e => console.warn('queue load failed:', e && e.message));
    }

  } else if (mode === 'neohr') {
    // v1.11 — NeoHR, the people side: Team today, Work logs, Field activity
    // and the NeoHR phone app. Read-only; neohr.js owns it, and the registry
    // gate above has already decided this person (tier 3+ or a NeoHR lead)
    // may open it.
    document.getElementById('neohr-screen').classList.add('active');
    if (window.NeoQcHr && typeof window.NeoQcHr.ensureLoaded === 'function') {
      Promise.resolve()
        .then(() => window.NeoQcHr.ensureLoaded())
        .catch(e => console.warn('neohr load failed:', e && e.message));
    }

  } else if (mode === 'overview') {
    // Builds and service in one list. Reads both caches; owns neither.
    document.getElementById('overview-screen').classList.add('active');
    if (window.NeoQcShell) {
      window.NeoQcShell.ensureOverviewLoaded()
        .catch(e => console.warn('overview load failed:', e && e.message));
    }
  } else if (mode === 'care') {
    // 1.18 — the Customer desk (care.js): what every customer should hear.
    document.getElementById('care-screen').classList.add('active');
    if (window.NeoCare && typeof window.NeoCare.ensureLoaded === 'function') {
      Promise.resolve()
        .then(() => window.NeoCare.ensureLoaded())
        .catch(e => console.warn('customer desk load failed:', e && e.message));
    }
  } else if (mode === 'service') {
    // Service ticketing. Anyone with a service role (the registry gate at the
    // top of this function has already run), and it owns its own tables, so
    // nothing here touches the build sync paths.
    document.getElementById('service-screen').classList.add('active');
    if (window.NeoQcServiceUI) {
      window.NeoQcServiceUI.ensureServiceLoaded()
        .catch(e => console.warn('service load failed:', e && e.message));
    }
  } else if (mode === 'erp') {
    // The ERP is the website's Home and modules, laid over the whole window by web-main.js. This screen only shows
    // underneath while it opens.
    document.getElementById('erp-screen').classList.add('active');
    if (window.NeoSplash) window.NeoSplash.erp();
    webToken().then((token) => ipcRenderer.send('web:open', { page: 'home', token }));
  } else if (mode === 'rma') {
    // RMA — parts on warranty claims. Anyone with an RMA role (the registry
    // gate above has run). Its own tables, its own module; no build sync path.
    document.getElementById('rma-screen').classList.add('active');
    if (window.NeoQcRmaUI) {
      Promise.resolve()
        .then(() => window.NeoQcRmaUI.ensureLoaded())
        .catch(e => {
          console.warn('rma load failed:', e && e.message);
          const msg = (window.NeoQcUI && typeof window.NeoQcUI.errText === 'function')
            ? window.NeoQcUI.errText(e) : ((e && e.message) || String(e));
          showToast('Could not load the RMA screen: ' + msg, 'error');
        });
    }
  } else if (mode === 'client') {
    document.getElementById('client-welcome-screen').classList.add('active');
    populateWelcomeTicketSelect();
    renderBenchBoard();
    placeNeoForge('bench');   // 1.23.3 — Neo Forge under the build cards
    // 1.24.1 — a probe I connected here with no build is picked up again
    if (window.NeoProbe) window.NeoProbe.attachFree().then(renderProbeStrip, renderProbeStrip);
    renderProbeStrip();

    // v1.10 — a bench technician who also works service tickets gets a door to
    // the queue from the bench (the rail then shows "Bench" to come back).
    // Shown for a service role of tech or lead only: claiming is what a
    // technician does there, and desk-only people never land on the bench.
    const welcomeServiceBtn = document.getElementById('btn-welcome-service');
    if (welcomeServiceBtn) {
      let svcRole = null;
      try { svcRole = window.NeoQcModules && typeof window.NeoQcModules.roleFor === 'function' ? window.NeoQcModules.roleFor('service') : null; } catch (e) { svcRole = null; }
      welcomeServiceBtn.classList.toggle('hidden', !((svcRole === 'tech' || svcRole === 'lead') && canOpenOfficeMode('service')));
    }

    // v1.10 — the old owner-only "Switch Mode" button is now "← <home>" (see
    // renderBenchBackButton). Where it leads is still decided by switchScreen's
    // module gate, so it can never open a screen the person may not see.
    renderBenchBackButton();
  } else if (mode === 'client-console') {
    document.getElementById('client-screen').classList.add('active');
    placeNeoForge('console');   // 1.23.3 — back under "Stress & Benchmark" for this build
    populateClientTicketSelect(selectedId);
    handleClientTicketSelect();
    // v1.10 — #btn-client-exit was the owner-only "Switch Mode"; it is now
    // "← My Bench" for everyone (back to the bench board, never past it).
  } else {
    // An unknown mode lands on the person's home screen — unless it IS their
    // home (a module with no screen yet), which would loop: show the notice.
    let home = null;
    try { home = currentProfile ? firstHomeMode(currentProfile) : null; } catch (e) { home = null; }
    if (home && home !== mode) goHome();
    else if (currentProfile) showTierNotice();
    else showLoginScreen();
  }
}

// v1.10 — the "Select Application Mode" page is gone. Anything that used to
// land on it (an old caller, the bench's back button) goes to the signed-in
// person's home screen instead — the same place sign-in sends them — and
// nobody signed in means the sign-in screen.
function goHome() {
  if (!currentProfile) { showLoginScreen(); return; }
  const home = preferredHome(currentProfile);
  if (!home || home === 'selector' || (NON_OFFICE_MODES.indexOf(home) === -1 && !canOpenOfficeMode(home))) {
    showTierNotice();
    return;
  }
  switchScreen(home);
  // Landing on your home screen is a natural pause point — re-check for OTA
  // updates (the main process rate-limits this to once per 10 minutes).
  try { ipcRenderer.send('update:check'); } catch (e) {}
}

// The bench's "← <home>" button: shown to people whose home is an office
// screen (they reached the bench from the rail), hidden for bench technicians
// — this board IS their home; they sign out from the name chip as before.
function renderBenchBackButton() {
  const btn = document.getElementById('btn-welcome-exit');
  if (!btn) return;
  let home = null;
  try { home = currentProfile ? firstHomeMode(currentProfile) : null; } catch (e) { home = null; }
  const show = !!home && NON_OFFICE_MODES.indexOf(home) === -1 && canOpenOfficeMode(home);
  btn.classList.toggle('hidden', !show);
  if (!show) return;
  let label = 'Home';
  try {
    const M = window.NeoQcModules;
    const entry = M && typeof M.byMode === 'function' ? M.byMode(home) : null;
    if (entry && entry.label) label = entry.label;
  } catch (e) {}
  btn.textContent = '← ' + label;
}

function updateTimeDisplay() {
  const options = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
  const timeStr = new Date().toLocaleDateString('en-US', options);
  // Add a nice status line if elements exist
}

// ==========================================================================
//  AUTHENTICATION & TIERS (v2.0.0 P1)
//  Staff sign in with email + PIN (Supabase Auth). Their profile row carries a
//  tier (1-5) that decides where they land and, later, what they can do. This
//  is ADDITIVE — it gates the exe but does not change how tickets are stored,
//  so machines still on 1.8.5 are unaffected until the 2.0.0 fleet cutover.
// ==========================================================================
let currentUser = null;      // Supabase auth user
let currentProfile = null;   // row from public.profiles (tier, name, designation…)


// Decide the initial screen: existing session → route by tier; else login.
async function routeAfterAuth() {
  try {
    if (supabaseClient && supabaseClient.auth) {
      const { data } = await supabaseClient.auth.getSession();
      if (data && data.session) {
        const ok = await loadCurrentProfile();
        if (ok) { routeByTier(); return; }
        // Session exists but no usable profile → sign out and fall through.
        // scope 'local': this PC only (see neoLogout).
        try { await supabaseClient.auth.signOut({ scope: 'local' }); } catch (e) {}
      }
    }
  } catch (e) {
    console.error('Auth session check failed:', e);
  }
  showLoginScreen();
}

// Load the signed-in user's profile row. Returns false if missing/deactivated.
// Falls back to a locally-cached copy when the network hiccups, so a tech who
// signed in earlier isn't locked out by an internet blip.
async function loadCurrentProfile() {
  try {
    if (!supabaseClient || !supabaseClient.auth) return loadCachedProfile();
    const { data: u } = await supabaseClient.auth.getUser();
    if (!u || !u.user) return loadCachedProfile();
    currentUser = u.user;
    const { data: p, error } = await supabaseClient
      .from('profiles').select('*').eq('id', u.user.id).single();
    if (error || !p) {
      console.error('Profile load failed, trying cache:', error && error.message);
      return loadCachedProfile(u.user.id);
    }
    if (p.active === false) return false; // explicitly deactivated → deny
    currentProfile = p;
    try { localStorage.setItem('neo_profile', JSON.stringify(p)); } catch (e) {}
    return true;
  } catch (e) {
    console.error('loadCurrentProfile error:', e);
    return loadCachedProfile();
  }
}

function loadCachedProfile(expectId) {
  try {
    const raw = localStorage.getItem('neo_profile');
    if (!raw) return false;
    const p = JSON.parse(raw);
    if (expectId && p.id !== expectId) return false;
    if (p.active === false) return false;
    currentProfile = p;
    return true;
  } catch (e) { return false; }
}

function showLoginScreen() {
  // Whatever brings the login screen up, nothing of the last session may stay
  // on top of it (closeSessionOverlays; a no-op when nothing is open).
  closeSessionOverlays();
  // Nobody is signed in now, so the website's modules sign out too (the next person on a shared PC must
  // never open the ERP as the last one), and the back/forward history starts again.
  try {
    ipcRenderer.send('web:signed-out');
    const nav = screenNavState(); nav.back = []; nav.fwd = []; nav.moving = true; updateScreenNav(); // moving: the next person's first screen records nothing
  } catch (e) { /* not fatal */ }
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const ls = document.getElementById('login-screen');
  if (ls) ls.classList.add('active');
  renderUserChip();
  const err = document.getElementById('login-error');
  if (err) { err.classList.add('hidden'); err.textContent = ''; }
  const pinEl = document.getElementById('login-pin');
  if (pinEl) pinEl.value = '';
  const emailEl = document.getElementById('login-email');
  if (emailEl) setTimeout(() => { try { emailEl.focus(); } catch (e) {} }, 120);
}

// Route by tier AND module role (v1.10). Where you land comes from the module
// registry, NeoQcModules.firstHome():
//   tier 3+                      → Overview (the first question anyone in the
//                                  office has is "what needs me today", across
//                                  every kind of work; the rest is on the rail)
//   tier 2 bench tech            → the Testing Client, as before — even with a
//                                  service tech role (the "Service queue"
//                                  button there is one click away)
//   a service / RMA role         → that module (a tier-1 counter clerk with a
//                                  desk role gets the app, not the notice)
//   a NeoHR lead with no work role → NeoHR (v1.11: HR below tier 3)
//   tier 1 with no role          → the friendly "use the web portal" notice.
// Module roles are asked for fresh at every sign-in (a grant takes effect at
// the next sign-in or restart), but that can never strand someone on the
// splash or login screen: after 4 s, or offline, the last answer this PC
// remembers is used, and the server's RLS still decides what they can read.
let routeSeq = 0;

function legacyHomeMode(profile) {
  const tier = profile ? Number(profile.tier) || 0 : 0;
  return tier >= 3 ? 'overview' : tier === 2 ? 'client' : null;
}

// 1.16.1 — Settings → General → Start screen: this PC's chosen first screen,
// when the signed-in person can open it; otherwise the automatic home. Bench
// technicians (home = the Testing Client) are never moved.
function preferredHome(profile) {
  const home = firstHomeMode(profile);
  try {
    const pick = appState.settings && appState.settings.startScreen;
    if (pick && pick !== 'auto' && home && home !== 'client' && canOpenOfficeMode(pick)) return pick;
  } catch (e) { /* keep the automatic home */ }
  return home;
}

function firstHomeMode(profile) {
  const M = window.NeoQcModules;
  if (M && typeof M.firstHome === 'function') {
    try { return M.firstHome(profile) || null; }
    catch (e) { console.warn('firstHome failed, routing by tier:', e && e.message); }
  }
  // SPEC-GAP: no registry → the v1.9.6 routing (tier only), never wider.
  return legacyHomeMode(profile);
}

// Resolves when my_modules() has answered, failed, or taken longer than `ms`.
// Never rejects. A late answer still lands in the registry's cache, and the
// rail is rebuilt when it does, so the next screen change uses it.
function refreshModuleAccess(ms) {
  const M = window.NeoQcModules;
  if (!M || typeof M.refreshAccess !== 'function') return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok); } };
    const timer = setTimeout(() => {
      console.warn(`my_modules() took longer than ${ms} ms — using the module access this PC remembers.`);
      finish(false);
    }, ms);
    Promise.resolve()
      .then(() => M.refreshAccess())
      .then(() => {
        if (settled && window.NeoQcShell && typeof window.NeoQcShell.refreshRail === 'function') {
          try { window.NeoQcShell.refreshRail(); } catch (e) {}
        }
        finish(true);
      }, (e) => {
        console.warn('my_modules() failed — using the module access this PC remembers:', e && e.message);
        finish(false);
      });
  });
}

async function routeByTier() {
  renderUserChip();
  const seq = ++routeSeq;
  const profile = currentProfile;
  try { if (profile && window.NeoActivity) window.NeoActivity.signedIn(profile, false); } catch (e) {}
  try {
    if (profile) {
      let fresh = await refreshModuleAccess(4000);
      // Signed out, or a newer route started, while we waited: that one wins.
      if (seq !== routeSeq || currentProfile !== profile) return;
      // refreshAccess() never rejects — it falls back to this PC's cache by
      // itself — so ask it where the answer came from.
      try {
        const M = window.NeoQcModules;
        if (fresh && M && typeof M.accessSource === 'function' && M.accessSource() !== 'server') fresh = false;
      } catch (e) {}
      // Tier 3+ are leads everywhere whatever the server says, so only a
      // module-role user needs to know their roles may be out of date.
      if (!fresh && Number(profile.tier) < 3) {
        showToast('Couldn’t confirm your module access just now — using what this PC remembers.', 'warning', 7000);
      }
    }
    const home = preferredHome(profile);
    // A home the gate would refuse would bounce straight back here; the tier
    // notice is the safe end of that road.
    if (!home || (NON_OFFICE_MODES.indexOf(home) === -1 && !canOpenOfficeMode(home))) {
      showTierNotice();
      return;
    }
    switchScreen(home);
    // 1.21 — after a crash the window comes back where it was; crash records
    // go to the server; a test that outlived the old page shows itself.
    try { afterStartRecovery(); } catch (e) { console.warn('afterStartRecovery failed:', e && e.message); }
    // v1.11 — the work queue's background pass (work_tick every minute, and
    // "new work for you" offers on any screen). Idempotent; it stops itself at
    // sign-out.
    startWorkQueueBackground();
    // Landing on your home screen is a natural pause point — re-check for OTA
    // updates (main rate-limits to once per 10 min). Until v1.10 this ran when
    // the mode selector was shown.
    try { ipcRenderer.send('update:check'); } catch (e) {}
  } catch (e) {
    console.error('routeByTier failed, routing by tier:', e);
    if (seq !== routeSeq || currentProfile !== profile) return;
    const home = legacyHomeMode(profile);
    if (home && (NON_OFFICE_MODES.indexOf(home) !== -1 || canOpenOfficeMode(home))) switchScreen(home);
    else showTierNotice();
  }
}

function showTierNotice() {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById('tier-notice-screen');
  if (el) el.classList.add('active');
  const nameEl = document.getElementById('tier-notice-name');
  if (nameEl && currentProfile) nameEl.textContent = (currentProfile.full_name || 'staff').split(' ')[0];
  // 1.14 — a phone-only technician (modules.js phoneOnly) is sent to the
  // phone app, not to the web portal.
  let phone = false;
  try { phone = !!(currentProfile && window.NeoQcModules && window.NeoQcModules.phoneOnly(currentProfile)); } catch (e) { phone = false; }
  const webMsg = document.getElementById('tier-notice-msg');
  const phoneMsg = document.getElementById('tier-notice-phone');
  if (webMsg) webMsg.classList.toggle('hidden', phone);
  if (phoneMsg) phoneMsg.classList.toggle('hidden', !phone);
}
// 1.14 — an access answer that arrives after the first screen (a slow
// my_modules at sign-in) and says phone-only takes the person off it.
window.addEventListener('neo-modules-changed', () => {
  drawNewTicketButton();
  try {
    const M = window.NeoQcModules;
    if (currentProfile && M && M.phoneOnly(currentProfile)) showTierNotice();
  } catch (e) {}
});

// The titlebar chip: avatar + name; opens the account menu. Shown on every
// screen once signed in; hidden on the login screen itself.
function renderUserChip() {
  const chip = document.getElementById('titlebar-user');
  // v1.15 the Jidoka orb sits beside the chip and shows with it.
  const jdk = document.getElementById('jidoka');
  if (jdk) jdk.classList.toggle('hidden', !currentProfile);
  if (!chip) return;
  if (!currentProfile) { chip.classList.add('hidden'); return; }
  chip.classList.remove('hidden');
  const nameEl = document.getElementById('tbu-name');
  const avEl = document.getElementById('tbu-avatar');
  const first = (currentProfile.full_name || currentProfile.email || '?').trim();
  if (nameEl) nameEl.textContent = first.split(' ')[0];
  // Tier is an internal differentiator only — never shown to the user.
  if (avEl) {
    if (currentProfile.avatar_url) {
      avEl.style.backgroundImage = `url("${currentProfile.avatar_url}")`;
      avEl.textContent = '';
    } else {
      avEl.style.backgroundImage = '';
      // 1.23: the app's one initials rule (ops-ui.js), as in the account menu
      // and My profile (it showed "A" beside their "AR"); an email gives the
      // letters before the @.
      const bare = first.replace(/@.*$/, '').trim();
      const U = window.NeoQcUI;
      avEl.textContent = (U && U.initials) ? U.initials(bare) : (bare || '?').charAt(0).toUpperCase();
    }
  }
}

// Sign-out closes whatever is open without saving it (closeSessionOverlays),
// so when something is open, this is the one place that says so.
async function confirmSignOut() {
  const open = sessionOverlayOpen();
  const msg = open
    ? 'Sign out of Neo OS? The open ticket or form will be closed, and anything not saved in it will be lost.'
    : 'Sign out of Neo OS?';
  if (await showConfirm(msg, { title: 'Sign out', okText: 'Sign out', danger: open })) neoLogout();
}

async function neoLogout() {
  if (window.NeoAccount) window.NeoAccount.close();
  try { if (window.NeoActivity) await window.NeoActivity.signingOut(); } catch (e) { /* the queue keeps it */ }
  // First, not after signOut(): that can take seconds on a slow line, and an
  // open ticket (or a webcam) must not wait for it.
  closeSessionOverlays();
  resetSessionCaches();
  resetAdminLockState();
  // v1.11 — scope 'local' ends THIS PC's session only. supabase-js@2's
  // signOut() defaults to 'global', which revokes every refresh token of the
  // account: the same person's NeoHR phone (which now signs in with this
  // login and is how work offers reach them), the website and other PCs would
  // all be signed out at their next refresh. A shared PC signs in and out all
  // day.
  try { if (supabaseClient && supabaseClient.auth) await supabaseClient.auth.signOut({ scope: 'local' }); }
  catch (e) { console.error('signOut failed:', e); }
  currentUser = null;
  currentProfile = null;
  showLoginScreen();
}

// v1.11 — per-person state that must not outlive a sign-in on a shared PC:
// the sales-executive list.
function resetSessionCaches() {
  salesExecsCache = null;
}

function startWorkQueueBackground() {
  // 1.12.5 — no queue: nothing ticks offers or polls the queue any more.
  return;
  const Q = window.NeoQcQueue;
  if (!currentProfile || !Q || typeof Q.startBackground !== 'function') return;
  try { Q.startBackground(); } catch (e) { console.warn('work queue background failed to start:', e && e.message); }
}

// ── Sign-out closes the session's overlays (v1.10) ────────────────────────────
// Swapping .screen elements is not enough. The titlebar chip sits above every
// overlay, so it can be pressed with a service ticket, an RMA part, an intake
// form, an ops dialog or the photo viewer open, each showing a customer's
// phone, address and photos. The counter PC is shared, and the next person to
// sit down may have no service role at all. So every overlay that holds one
// person's work is shut, without asking: the sign-out confirm has already said
// that unsaved work goes.
// Each ops module closes its own, which drops its state and destroys its photo
// trays, so a webcam goes off with them. An overlay a module could not close
// is hidden here anyway. A tray inside a hidden overlay turns its own camera
// off within a second (photo-tray.js), so the light never stays on.
// The build-side modals are closed too: the ticket form, God Mode and the flag
// form show a build, and Settings shows the staff list (Module access).
const BUILD_SESSION_MODAL_IDS = ['ticket-modal', 'godmode-modal', 'flag-modal', 'settings-modal'];

// Built when called: OPS_MODAL_IDS is declared further down this file.
function sessionOverlayIds() {
  return OPS_MODAL_IDS.concat(['ops-lightbox'], BUILD_SESSION_MODAL_IDS);
}

function sessionOverlayOpen() {
  const UI = window.NeoQcUI;
  if (UI && typeof UI.isOverlayOpen === 'function') {
    try { if (UI.isOverlayOpen()) return true; } catch (e) {}
  }
  return sessionOverlayIds().some(id => {
    const m = document.getElementById(id);
    return !!(m && m.classList.contains('active'));
  });
}

function closeSessionOverlays() {
  // One module failing to close must never stop the rest, or the sign-out.
  const run = (what, fn) => {
    try {
      const r = fn();
      if (r && typeof r.then === 'function') {
        r.then(null, (e) => console.warn(what + ' did not close cleanly at sign-out:', e && e.message));
      }
    } catch (e) { console.warn(what + ' did not close cleanly at sign-out:', e && e.message); }
  };

  // Top-most of all: a confirm still waiting for an answer is answered
  // "Cancel" (dismissAllConfirms), so the form that asked does not save.
  run('A confirm', () => dismissAllConfirms());

  // Then the ops dialogs and the photo viewer. closeAll() shuts
  // every dialog, parked ones and busy ones included, without asking.
  const UI = window.NeoQcUI;
  if (UI && typeof UI.closeAll === 'function') run('The ops dialog', () => UI.closeAll());
  // An ops-ui.js without closeAll(), or one whose closeAll() failed: the
  // dialog's own × closes it the way Cancel does. A nested dialog uncovers the
  // one under it, hence the loop; a busy one (× disabled) stops it. Without
  // this, ops-ui would go on trapping Tab inside a dialog nobody can see, on
  // the login form.
  const dialogOpen = () => {
    try { return !!(UI && typeof UI.isDialogOpen === 'function' && UI.isDialogOpen()); }
    catch (e) { return false; }
  };
  for (let i = 0; i < 10 && dialogOpen(); i++) {
    const x = document.querySelector('#ops-dialog-root .ops-dialog-x');
    if (!x || x.disabled) break;
    try { x.click(); }
    catch (e) { console.warn('The ops dialog did not close cleanly at sign-out:', e && e.message); break; }
  }
  if (UI && typeof UI.closeLightbox === 'function') run('The photo viewer', () => UI.closeLightbox());

  // The panels and forms underneath. With force, none of these asks anything,
  // and each is a no-op when it is not open.
  const SI = window.NeoQcServiceIntake;
  if (SI && typeof SI.close === 'function') run('The service intake form', () => SI.close({ force: true }));
  const SV = window.NeoQcServiceUI;
  if (SV && typeof SV.closePanelNow === 'function') run('The service ticket', () => SV.closePanelNow());
  const R = window.NeoQcRmaUI;
  if (R && typeof R.closeIntake === 'function') run('The RMA form', () => R.closeIntake(true));
  if (R && typeof R.closeUnit === 'function') run('The RMA part', () => R.closeUnit(true));
  // v1.11 — the work queue: its timers (the 1 s countdowns, the 30 s poll,
  // the 60 s background pass), its "new work for you" toasts and the last
  // person's feed all go. Its dialogs are ops dialogs, closed above.
  const Q = window.NeoQcQueue;
  if (Q && typeof Q.reset === 'function') run('The work queue', () => Q.reset());
  // v1.11 — NeoHR: everyone's logs and the team view go, and its refresh
  // timer stops.
  const HR = window.NeoQcHr;
  if (HR && typeof HR.reset === 'function') run('NeoHR', () => HR.reset());
  // 1.23 — the build summary, the QC bench, and the owner's panels and unlock:
  // the next person to sign in on this PC must not find the last one's build
  // open on screen, or the owner's password unlock still running.
  const BS = window.NeoBuildSummary;
  if (BS && typeof BS.close === 'function') run('The build summary', () => BS.close());
  const QB = window.NeoQcBench;
  if (QB && typeof QB.close === 'function') run('The QC bench', () => QB.close());
  const SA = window.NeoSuperAdmin;
  if (SA && typeof SA.close === 'function') run('Super admin', () => SA.close());
  const AV = window.NeoActivityView;
  if (AV && typeof AV.close === 'function') run('The activity log', () => AV.close());
  const OT = window.NeoOwnerTools;
  if (OT && typeof OT.lock === 'function') run('Owner tools', () => OT.lock());
  if (techAreaTimer) { clearInterval(techAreaTimer); techAreaTimer = null; }

  // The build ticket form, closed the way requestCloseTicketModal does after
  // "Discard".
  const tModal = document.getElementById('ticket-modal');
  if (tModal && tModal.classList.contains('active')) {
    editingTicketId = null;
    ticketFormDirty = false;
    try { hideConflictBanner(); } catch (e) {}
  }
  try { closeTicketPeek(); } catch (e) {}
  // A staff list still loading must not land in the closed Settings.
  opsSettingsSeq++;

  // Then hide whatever is still showing.
  sessionOverlayIds().forEach(id => {
    const m = document.getElementById(id);
    if (m) m.classList.remove('active');
  });
}

function setupAuthListeners() {
  const form = document.getElementById('login-form');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const emailEl = document.getElementById('login-email');
      const pinEl = document.getElementById('login-pin');
      const errEl = document.getElementById('login-error');
      const btn = document.getElementById('login-submit');
      const email = (emailEl && emailEl.value || '').trim().toLowerCase();
      const pin = (pinEl && pinEl.value || '').trim();
      const showErr = (m) => { if (errEl) { errEl.textContent = m; errEl.classList.remove('hidden'); } };
      if (errEl) errEl.classList.add('hidden');
      if (!email || !pin) { showErr('Enter your email and PIN.'); return; }
      if (!supabaseClient || !supabaseClient.auth) { showErr('No cloud connection — check your internet and restart.'); return; }
      const old = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = 'Signing in…'; }
      try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password: pin });
        if (error || !data || !data.user) {
          showErr('Incorrect email or PIN.');
          if (btn) { btn.disabled = false; btn.textContent = old; }
          return;
        }
        const ok = await loadCurrentProfile();
        if (!ok) {
          showErr('Your account isn’t set up yet or has been deactivated. Contact the admin.');
          // scope 'local': this PC only (see neoLogout).
          try { await supabaseClient.auth.signOut({ scope: 'local' }); } catch (e) {}
          if (btn) { btn.disabled = false; btn.textContent = old; }
          return;
        }
        resetSessionCaches();
        if (pinEl) pinEl.value = '';
        if (btn) { btn.disabled = false; btn.textContent = old; }
        try { if (window.NeoActivity) window.NeoActivity.signedIn(currentProfile, true); } catch (e) {}
        routeByTier();
      } catch (ex) {
        showErr('Sign-in failed: ' + (ex && ex.message ? ex.message : ex));
        if (btn) { btn.disabled = false; btn.textContent = old; }
      }
    });
  }
  const chip = document.getElementById('titlebar-user');
  // 1.19: the pill opens the account menu (account-menu.js), with Sign out in it.
  if (chip) chip.addEventListener('click', () => {
    if (window.NeoAccount) window.NeoAccount.toggle(chip);
    else confirmSignOut();
  });
  const tierLogout = document.getElementById('btn-tier-logout');
  if (tierLogout) tierLogout.addEventListener('click', neoLogout);
}

// ==========================================================================
// DROPDOWN POPULATORS & RENDERING
// ==========================================================================
// v1.11 — the Builds technician filter is built from the tickets themselves
// (no per-PC technician list): every technician name on a build, plus the two
// unassigned states. Rebuilt only when the options change, and the current
// choice is kept.
const TECH_FILTER_QUEUE = '__queue__';
const TECH_FILTER_QUOTE = '__quote__';

function populateTechFilter() {
  const sel = document.getElementById('filter-tech');
  if (!sel) return;
  const names = Array.from(new Set((appState.tickets || [])
    .map(t => String((t && t.technician) || '').trim())
    .filter(Boolean)))
    .sort((a, b) => a.localeCompare(b));
  const opts = [['all', 'All Technicians']].concat(names.map(n => [n, n]),
    [[TECH_FILTER_QUEUE, 'No technician yet']]);
  const sig = opts.map(o => o[0]).join('\u0001');
  const cur = sel.value || 'all';
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.textContent = '';
    opts.forEach(([value, label]) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      sel.appendChild(o);
    });
  }
  sel.value = opts.some(o => o[0] === cur) ? cur : 'all';
}

function ticketMatchesTechFilter(t, f) {
  if (!f || f === 'all') return true;
  if (f === TECH_FILTER_QUEUE || f === TECH_FILTER_QUOTE) {
    return !!t && !ticketIsAssigned(t) && t.status !== 'completed';
  }
  return String((t && t.technician) || '').trim() === f;
}

// ══ 1.23 — the bench opens a build only when its checklist is ticked ════════
// Owner, 7 Dec 2026: "only after all the checklists in qc including bios
// version update checked can anyone open that ticket in the bench to stress
// test … greyed out in the bench until all the checklist gets properly
// ticked". Every check a person ticks in the build form must be done: the
// five assembly checks, the four physical ones, Windows, drivers, BIOS and the
// Wi-Fi antenna. USB, audio and video stay open: the bench's own port test
// and port scan tick those, so they cannot be ticked before the bench.
const BENCH_LOCK_CHECKS = [
  ['buildChecks', 'cpuRamSsd', 'CPU, RAM and SSD seated'], ['buildChecks', 'moboCase', 'Motherboard in the case'],
  ['buildChecks', 'cooler', 'Cooler installed'], ['buildChecks', 'cables', 'Cable management'], ['buildChecks', 'posted', 'Posted to BIOS'],
  ['qcChecks', 'physCabinet', 'Cabinet scratch-free'], ['qcChecks', 'physMobo', 'Socket and pins OK'],
  ['qcChecks', 'physRam', 'RAM checked and clean'], ['qcChecks', 'physScrews', 'All screws secured'],
  ['qcChecks', 'softWindows', 'Windows activated'], ['qcChecks', 'softDrivers', 'Drivers installed'],
  ['qcChecks', 'softBios', 'BIOS updated'], ['qcChecks', 'portWifi', 'Wi-Fi antenna']
];
// null when the build may open on the bench; else { missing: [labels] }.
function benchLockOf(t) {
  if (!t) return null;
  const missing = BENCH_LOCK_CHECKS.filter(([group, key]) => !(t[group] && t[group][key])).map(c => c[2]);
  return missing.length ? { missing } : null;
}
function benchLockSentence(lock) {
  const m = lock.missing;
  return m.slice(0, 4).join(', ') + (m.length > 4 ? ` and ${m.length - 4} more` : '');
}
function explainBenchLock(t, lock) {
  showToast(`${t.customerName || 'This build'} cannot be opened on the bench yet: tick ${benchLockSentence(lock)} in the build form first.`, 'warning', 9000);
}

function populateClientTicketSelect(selectedId = null) {
  const select = document.getElementById('client-ticket-select');
  if (select) {
    select.innerHTML = '<option value="">-- Choose Ticket --</option>';
    // Filter active builds/repairs only
    const activeTickets = appState.tickets.filter(t => t.status !== 'completed');
    activeTickets.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      const lock = benchLockOf(t);
      opt.textContent = (lock ? '🔒 ' : '') + `[${t.type.toUpperCase()}] ${t.customerName} - Deadline: ${formatDateShort(t.deadline)}` +
        (lock ? ` — ${lock.missing.length} check${lock.missing.length === 1 ? '' : 's'} to tick` : '');
      // 1.23 — shown, but not pickable, until its checklist is ticked.
      if (lock) opt.disabled = true;
      if (selectedId && t.id === selectedId && !lock) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });
  }
}

function populateWelcomeTicketSelect() {
  const select = document.getElementById('welcome-ticket-select');
  if (select) {
    select.innerHTML = '<option value="">-- Choose Active Ticket --</option>';
    const activeTickets = appState.tickets.filter(t => t.status !== 'completed');
    activeTickets.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      const lock = benchLockOf(t);
      opt.textContent = (lock ? '🔒 ' : '') + `[${t.type.toUpperCase()}] ${t.customerName} - Deadline: ${formatDateShort(t.deadline)}` +
        (lock ? ` — ${lock.missing.length} check${lock.missing.length === 1 ? '' : 's'} to tick` : '');
      if (lock) opt.disabled = true;
      select.appendChild(opt);
    });
  }
}

// ══════════════════════════════════════════════════════════════════════════
//  THE BENCH (v2.0.0 Chunk E) — the Testing Client's own board.
//  A technician signs in and sees the builds that are actually theirs. Tickets
//  store a SHORT technician name ("Asif") while profiles carry the full name
//  ("Asif Varma"), so the two are matched on shared name tokens rather than
//  string equality. Service heads and above see everything — they supervise.
// ══════════════════════════════════════════════════════════════════════════

function technicianMatchesProfile(techName, profile) {
  if (!techName || !profile) return false;
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(w => w.length > 2);
  const a = norm(techName), b = norm(profile.full_name || '');
  if (!a.length || !b.length) return false;
  return a.some(w => b.includes(w));
}

// v1.11 — a build is on someone's bench when its technician_email is theirs
// (set by the server when they claim it or accept an offer). Old builds that
// carry only a name fall back to the name match. Builds leads (tier 3+ are
// leads) see the whole floor; "Show all" is theirs alone.
function benchIsLead(profile) {
  if (!profile) return false;
  if (Number(profile.tier) >= 3) return true;
  // 1.12.4 — QC tests every build: the Builds desk role and QC leads see the
  // whole floor on the Bench, not only the builds given to them.
  return profile === currentProfile && canAssignBuilds();
}

function benchTicketsFor(profile) {
  const active = (appState.tickets || []).filter(t => t && t.status !== 'completed');
  if (!profile) return active;
  const lead = benchIsLead(profile);
  if (lead) return active;   // leads see the floor (so the old "Show all" button could add nothing; removed)
  const me = String(profile.email || '').trim().toLowerCase();
  return active.filter(t => {
    const e = String(t.technicianEmail || '').trim().toLowerCase();
    if (e) return !!me && e === me;
    return technicianMatchesProfile(t.technician, profile);
  });
}

// 1.23.3 — Neo Forge on My Bench, builds or not (owner, 12 Dec 2026: "i want
// the neo forge there even if there is no build"). There is one #neo-forge
// card: on My Bench it sits under the build cards and tests this PC (results
// shown, not saved); in a build's console it goes back to its place under
// "Stress & Benchmark" and saves on that build. neo-forge.js tells the two
// apart by where the card is.
let neoForgeHome = null;
function placeNeoForge(where) {
  const f = document.getElementById('neo-forge');
  if (!f) return;
  if (!neoForgeHome) neoForgeHome = { parent: f.parentNode, next: f.nextSibling };
  if (where === 'bench') {
    const slot = document.getElementById('bench-forge-slot');
    if (slot && f.parentNode !== slot) slot.appendChild(f);
  } else if (neoForgeHome.parent && f.parentNode !== neoForgeHome.parent) {
    const next = neoForgeHome.next && neoForgeHome.next.parentNode === neoForgeHome.parent ? neoForgeHome.next : null;
    neoForgeHome.parent.insertBefore(f, next);
  }
  if (window.NeoForge) window.NeoForge.render();
}

function renderBenchBoard() {
  const grid = document.getElementById('bench-grid');
  const empty = document.getElementById('bench-empty');
  const countEl = document.getElementById('bench-count');
  const subEl = document.getElementById('bench-subtitle');
  if (!grid || !empty) return;

  const q = ((document.getElementById('bench-search') || {}).value || '').trim().toLowerCase();
  let list = benchTicketsFor(currentProfile);
  if (q) list = list.filter(t => {
    const sp = t.specs || {};
    return [t.customerName, t.id, t.technician, sp.cpu, sp.gpu]
      .filter(Boolean).some(v => String(v).toLowerCase().includes(q));
  });
  list = list.sort((a, b) => new Date(a.deadline || 0) - new Date(b.deadline || 0));
  if (countEl) countEl.textContent = String(list.length);
  const benchLead = benchIsLead(currentProfile);
  if (subEl) {
    subEl.textContent = (benchLead || !currentProfile)
      ? 'All active builds on the floor.'
      : `Builds given to ${(currentProfile.full_name || '').split(' ')[0] || 'you'}.`;
  }

  empty.classList.toggle('hidden', list.length > 0);
  grid.innerHTML = list.map(t => {
    const b = (t.specs && t.specs.__build) || {};
    const specs = t.specs || {};
    const buildPct = Math.round(calculateBuildPercentage(t) || 0);
    const qcPct = Math.round(calculateQcPercentage(t) || 0);
    const urgent = checkIsUrgent(t.deadline);
    const dRisk = t.status === 'completed' ? '' : deadlineRisk(t.deadline);
    const stage = isQueuedBuildTicket(t) ? 'Queued'
      : buildPct < 100 ? 'Assembly'
      : qcPct < 100 ? 'QC & Testing'
      // 1.23 — Ready only once the stress test is signed off (the finish rule);
      // every check ticked but no sign-off used to read "Ready" here while the
      // summary said it was waiting for the sign-off.
      : t.stressSignedOff ? 'Ready' : 'Sign-off due';
    // 1.23 — greyed out until its checklist is ticked (benchLockOf).
    const lock = benchLockOf(t);
    const lockTitle = lock ? 'Locked until these are ticked in the build form: ' + lock.missing.join(', ') : '';
    return `<button type="button" class="bench-card ${urgent ? 'urgent' : ''}${lock ? ' is-locked' : ''}" data-ticket="${escapeHtmlLite(t.id)}"${lock ? ` aria-disabled="true" title="${escapeHtmlLite(lockTitle)}"` : ''}>
      <div class="bench-card-top">
        <span class="bench-stage">${escapeHtmlLite(stage)}</span>
        <span class="bench-cid">#${escapeHtmlLite((t.id || '').slice(-6))}</span>
      </div>
      <div class="bench-cust">${escapeHtmlLite(t.customerName || '')}</div>
      <div class="bench-specline">${escapeHtmlLite([specs.cpu, specs.gpu].filter(Boolean).join('  ·  ') || 'Specs not set')}</div>
      <div class="bench-bars">
        <div class="bench-bar"><span>Build</span><div class="bench-track"><i style="width:${buildPct}%"></i></div><b>${buildPct}%</b></div>
        <div class="bench-bar"><span>QC</span><div class="bench-track"><i class="qc" style="width:${qcPct}%"></i></div><b>${qcPct}%</b></div>
      </div>
      <div class="bench-card-foot">
        <span class="bench-deadline ${urgent ? 'urgent' : ''}${dRisk ? ' risk-' + dRisk : ''}">📅 ${escapeHtmlLite(deadlineCountdown(t.deadline) || formatDateShort(t.deadline))}</span>
        ${lock
          ? `<span class="bench-go bench-lock">🔒 ${lock.missing.length} check${lock.missing.length === 1 ? '' : 's'} to tick</span>`
          : '<span class="bench-go">Open bench →</span>'}
      </div>
      ${lock ? `<div class="bench-lock-list">Tick first: ${escapeHtmlLite(benchLockSentence(lock))}</div>` : ''}
    </button>`;
  }).join('');
}

function setupBenchBoard() {
  const grid = document.getElementById('bench-grid');
  if (grid) grid.addEventListener('click', (e) => {
    const card = e.target.closest('.bench-card');
    if (!card) return;
    const id = card.getAttribute('data-ticket');
    if (!id) return;
    // 1.23 — a locked build says what is missing instead of opening.
    const lt = appState.tickets.find(x => x.id === id);
    const lock = benchLockOf(lt);
    if (lock) { explainBenchLock(lt, lock); return; }
    // Keep the legacy select in step, then open the console for that build.
    const sel = document.getElementById('welcome-ticket-select');
    if (sel) sel.value = id;
    switchScreen('client-console', id);
  });
  // 1.23.3 — the button jumps to Neo Forge, which sits under the build cards.
  const forgeBtn = document.getElementById('btn-bench-forge');
  if (forgeBtn) forgeBtn.addEventListener('click', () => {
    placeNeoForge('bench');
    const f = document.getElementById('neo-forge');
    if (f) f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const refresh = document.getElementById('btn-bench-refresh');
  if (refresh) refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    try { await syncFromCloud({ full: true }); } catch (e) { console.warn('bench refresh failed:', e && e.message); }
    renderBenchBoard();
    refresh.disabled = false;
  });
  const search = document.getElementById('bench-search');
  if (search) search.addEventListener('input', renderBenchBoard);
}

function formatDateShort(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '';
  // 1.19: a deadline is a moment in time, shown in this PC's time like every
  // other time in the app and on the customer's page. It used to be shown and
  // saved as if UTC, so the default 6:00 pm read 12:30.
  const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()];
  const year = d.getFullYear() === new Date().getFullYear() ? '' : ' ' + d.getFullYear();
  const h = d.getHours();
  return `${d.getDate()} ${mon}${year}, ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

// Render Dashboard Grid & Completed List
function renderDashboard() {
  const grid = document.getElementById('tickets-grid');
  const archiveTable = document.getElementById('archive-table-body');
  
  if (!grid || !archiveTable) return;

  const searchQuery = document.getElementById('search-input').value.toLowerCase();
  const filterStatus = document.getElementById('filter-status').value;
  populateTechFilter();
  const filterTech = document.getElementById('filter-tech').value;

  grid.innerHTML = '';
  archiveTable.innerHTML = '';

  // v1.4.5 — LIVE recompute of ticket.status from its checks on every render.
  // v1.4.4's completion fix only ran inside handleTicketFormSubmit, so any
  // legacy ticket that already had status='qc_testing' stored stayed there
  // forever unless the tech re-opened + re-saved it. Now: if every QC + build
  // check is ticked, promote to 'completed' automatically here (and persist,
  // so the promotion sticks across restarts). Same logic as the submit path
  // but applied to every ticket in memory. Read-only for tickets whose checks
  // aren't all done — never demotes a ticket from completed.
  var _promotedTickets = [];
  appState.tickets.forEach(function (t) {
    if (!t || !t.buildChecks || !t.qcChecks) return;
    if (t.status === 'completed') return;
    // v1.9.8 — stress testing is a separate phase that ends with an explicit
    // technician sign-off; readyToFinish needs it as well as every check.
    // 1.23 — a finish that could not sync (finishUnsynced) waits for a person
    // to sign off or save again: promoting it here put a build the cloud never
    // saw back in Finished builds on this PC only.
    if (t.finishUnsynced) return;
    if (readyToFinish(t)) {
      _promotedTickets.push({ t: t, prevCompletedAt: t.completedAt || null });
      t.status = 'completed';
      if (!t.completedAt) t.completedAt = new Date().toISOString();
      t.updatedAt = new Date().toISOString();
    }
  });
  if (_promotedTickets.length) {
    // Persist promotions locally + push to cloud so they survive restart and
    // reach the customer dashboard immediately. One that does not sync goes
    // back to active builds (syncTicketToCloud answers false, never throws).
    saveDatabase().catch(function (e) { console.warn('Auto-complete local persist failed:', e); });
    _promotedTickets.forEach(function (p) {
      syncTicketToCloud(p.t).then(function (ok) {
        if (ok) return;
        holdUnsyncedFinish(p.t, p.prevCompletedAt);
        saveDatabase().catch(function () {});
        showToast((p.t.customerName || 'A build') + ': every check is done, but it could not sync, so it stays in active builds. Sign it off again once the connection is back.', 'warning', 10000);
        renderDashboard();
      });
    });
  }

  const activeTickets = appState.tickets.filter(t => t.status !== 'completed');
  const completedTickets = appState.tickets.filter(t => t.status === 'completed');

  // Filter Active Tickets
  const filteredActive = activeTickets.filter(t => {
    if (!t || !t.id || !t.customerName) return false;
    const matchesSearch = t.customerName.toLowerCase().includes(searchQuery) ||
                          t.id.toLowerCase().includes(searchQuery) ||
                          (t.technician && t.technician.toLowerCase().includes(searchQuery)) ||
                          (t.serials && Object.values(t.serials).some(v => v && v.toLowerCase().includes(searchQuery)));
    
    const matchesStatus = filterStatus === 'all' || t.status === filterStatus;
    const matchesTech = ticketMatchesTechFilter(t, filterTech);

    return matchesSearch && matchesStatus && matchesTech;
  });

  // Sort Active Tickets dynamically
  const sortBy = appState.settings.sortBy || 'deadline';
  filteredActive.sort((a, b) => {
    if (sortBy === 'deadline') {
      const dateA = a.deadline ? new Date(a.deadline) : new Date('9999-12-31');
      const dateB = b.deadline ? new Date(b.deadline) : new Date('9999-12-31');
      return dateA - dateB;
    } else if (sortBy === 'createdAt') {
      const dateA = a.createdAt ? new Date(a.createdAt) : new Date(0);
      const dateB = b.createdAt ? new Date(b.createdAt) : new Date(0);
      return dateB - dateA;
    } else if (sortBy === 'customerName') {
      return (a.customerName || '').localeCompare(b.customerName || '');
    } else if (sortBy === 'status') {
      const statusWeight = { 'awaiting': 1, 'building': 2, 'waiting_qc': 3, 'qc_testing': 4 };
      const weightA = statusWeight[a.status] || 99;
      const weightB = statusWeight[b.status] || 99;
      return weightA - weightB;
    }
    return 0;
  });

  // Render Active Cards
  if (filteredActive.length === 0) {
    grid.innerHTML = `<div class="empty-state"><p>No active builds matching filters.</p></div>`;
  } else {
    filteredActive.forEach(t => {
      // Calculate percentages
      const buildPct = calculateBuildPercentage(t);
      const qcPct = calculateQcPercentage(t);
      // Stress progress on the card: the same number as the build form's bar
      // (stressProgressPercent: time under load, run count for old tickets).
      const stressPct = stressProgressPercent(t);
      const isAwaitingParts = t.missingComponentsToggle;
      
      const isUrgent = checkIsUrgent(t.deadline);
      const dRisk = t.status === 'completed' ? '' : deadlineRisk(t.deadline);
      const statusText = getStatusLabelText(t.status);

      const damaged = hasDamagedComponents(t);
      const damagedCount = damaged ? (t.damagedComponents || (t.specs && t.specs.__damaged) || []).length : 0;
      const techInfo = buildTechInfo(t);

      // 1.16.1 — the card in Neo Glass (qc-builds.css): who, code and stage
      // first, then the parts line, anything blocking, the three progress bars,
      // and the technician and deadline at the foot. A click opens the build
      // summary (build-summary.js); Edit there opens this ticket's form.
      const card = document.createElement('div');
      card.className = `qb-card s-${t.status} ${isUrgent ? "urgent" : ""} ${dRisk ? "risk-" + dRisk : ""} ${damaged ? "has-damage" : ""}`;
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-label', `Open the summary for ${t.customerName}`);
      card.dataset.ticket = t.id;
      const specLine = [t.specs && t.specs.cpu, t.specs && t.specs.gpu].filter(Boolean).join('  ·  ');
      const qbBar = (label, pct) => `
          <div class="qb-bar${pct >= 100 ? ' is-done' : ''}${pct <= 0 ? ' is-zero' : ''}">
            <div class="qb-bar-h"><span>${label}</span><b>${pct}%</b></div>
            <div class="qb-track"><i style="width:${pct}%"></i></div>
          </div>`;
      const queries = ticketQueryCounts[t.id] || 0;
      card.innerHTML = `
        <div class="qb-card-top">
          <div class="qb-who">
            <h3 class="qb-cust">${escapeHtmlLite(t.customerName)}</h3>
            <div class="qb-meta"><span class="qb-code">#${escapeHtmlLite(t.id.slice(-6))}</span><span class="qb-type">${t.type === 'build' ? 'Build' : 'Repair'}</span></div>
          </div>
          <span class="qb-stage s-${escapeHtmlLite(t.status)}">${statusText}</span>
        </div>
        <div class="qb-specs" title="${escapeHtmlLite(specLine)}">${escapeHtmlLite(specLine || 'Specs not set')}</div>
        ${damaged ? `<div class="qb-note bad"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.3"/></svg><span>DOA / damaged parts (${damagedCount})</span></div>` : ''}
        ${isAwaitingParts ? `<div class="qb-note warn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5v-9Z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/></svg><span><strong>Awaiting:</strong> ${escapeHtmlLite(formatMissingComponentsHuman(t.missingComponents))}</span></div>` : ''}
        ${queries ? `<button type="button" class="qb-note query qb-query"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16v10H9l-5 4v-14Z"/></svg><span>${queries} question${queries > 1 ? 's' : ''} waiting for a reply</span><b>Reply ›</b></button>` : ''}
        ${window.NeoCareBits ? window.NeoCareBits.line('build', t.id) : ''}
        <div class="qb-bars">${qbBar('Assembly', buildPct)}${qbBar('QC', qcPct)}${qbBar('Stress', stressPct)}
        </div>
        <div class="qb-card-foot">
          <div class="qb-foot-who">
            <span class="tech-chip qb-tech q-tone-${techInfo.tone}" title="${escapeHtmlLite(techInfo.label)}"><span class="tech-chip-dot"></span><span class="qb-tech-l">${escapeHtmlLite(techInfo.label)}</span></span>
            ${canPickBuildTech() && t.status !== 'completed' && !ticketIsAssigned(t) ? '<button type="button" class="secondary-btn card-assign-btn qb-assign">Assign…</button>' : ''}
          </div>
          ${t.deadline
            ? `<span class="qb-due${dRisk ? ' risk-' + dRisk : ''}" title="Deadline ${escapeHtmlLite(formatDateShort(t.deadline))}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg><b>${escapeHtmlLite(deadlineCountdown(t.deadline))}</b><span>${escapeHtmlLite(formatDateShort(t.deadline))}</span></span>`
            : '<span class="qb-due none">No deadline</span>'}
        </div>
      `;

      const openBuildSummary = () => {
        const S = window.NeoBuildSummary;
        if (S && typeof S.open === 'function') S.open(t.id);
        else openTicketModal(t.id);
      };
      card.addEventListener('click', openBuildSummary);
      card.addEventListener('keydown', (e) => {
        if (e.target !== card || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        openBuildSummary();
      });
      // Sales queries are answered in the ticket's form.
      const queryBtn = card.querySelector('.qb-query');
      if (queryBtn) queryBtn.addEventListener('click', (e) => { e.stopPropagation(); openTicketModal(t.id); });
      // 1.12.5 — assign straight from the list (Builds desk / lead).
      const assignBtn = card.querySelector('.card-assign-btn');
      if (assignBtn) assignBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const Q = window.NeoQcQueue;
        if (!Q || typeof Q.buildAction !== 'function') { showToast('Assigning is not available on this PC — restart Neo OS.', 'error'); return; }
        Promise.resolve(Q.buildAction('assign', t.id))
          .then(ok => ok ? refreshTicketFromCloud(t.id).catch(() => {}).then(() => renderDashboard()) : null)
          .catch(err => showToast('That did not work: ' + opsErrText(err), 'error', 8000));
      });
      attachTicketPeek(card, t);
      grid.appendChild(card);
    });
  }

  // Render Completed / Passed Archive
  const filteredCompleted = completedTickets.filter(t => {
    if (!t || !t.id || !t.customerName) return false;
    const matchesSearch = t.customerName.toLowerCase().includes(searchQuery) ||
                          t.id.toLowerCase().includes(searchQuery) ||
                          (t.technician && t.technician.toLowerCase().includes(searchQuery));
    const matchesTech = ticketMatchesTechFilter(t, filterTech);
    return matchesSearch && matchesTech;
  });

  if (filteredCompleted.length === 0) {
    archiveTable.innerHTML = `<tr><td colspan="7" class="text-center">No completed system logs found.</td></tr>`;
  } else {
    filteredCompleted.forEach(t => {
      const row = document.createElement('tr');
      row.innerHTML = `
        <td class="font-mono">#${escapeHtmlLite(t.id.slice(-6))}</td>
        <td><strong>${escapeHtmlLite(t.customerName)}</strong></td>
        <td>${escapeHtmlLite(t.technician)}</td>
        <td>${escapeHtmlLite(t.specs ? (window.NeoQcMatcher && window.NeoQcMatcher.cleanName ? window.NeoQcMatcher.cleanName(t.specs.cpu || 'System Build') : (t.specs.cpu || 'System Build')) : 'N/A')}</td>
        <td class="font-mono">${t.diagnostics && t.diagnostics.cinebench ? escapeHtmlLite(t.diagnostics.cinebench) + ' pts' : 'Not measured'}</td>
        <td>${t.completedAt ? new Date(t.completedAt).toLocaleDateString() : 'N/A'}</td>
        <td class="archive-actions">
          <button class="text-btn print-row-btn">🖨️ Print</button>
          <button class="text-btn pdf-row-btn">💾 PDF</button>
          <button class="text-btn edit-row-btn">✏️ Edit</button>
        </td>
      `;

      row.querySelector('.print-row-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        triggerPrintReport(t.id);
      });
      row.querySelector('.pdf-row-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        triggerSavePdf(t.id);
      });
      row.querySelector('.edit-row-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        openTicketModal(t.id);
      });
      // A click on the row (not its buttons) opens the build summary, like a card.
      row.classList.add('archive-row-open');
      row.tabIndex = 0;
      row.title = 'Open the summary';
      const openRowSummary = () => {
        const S = window.NeoBuildSummary;
        if (S && typeof S.open === 'function') S.open(t.id);
        else openTicketModal(t.id);
      };
      row.addEventListener('click', openRowSummary);
      row.addEventListener('keydown', (e) => {
        if (e.target !== row || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        openRowSummary();
      });

      archiveTable.appendChild(row);
    });
  }

  // Update counts
  document.getElementById('active-count').textContent = activeTickets.length;
  document.getElementById('completed-count').textContent = completedTickets.length;

  // Update premium stats pills
  const inQc = activeTickets.filter(t => t.status === 'qc_testing' || t.status === 'waiting_qc').length;
  const urgentCount = activeTickets.filter(t => isAtRisk(t.deadline)).length;   // includes overdue — see isAtRisk
  const el = (id) => document.getElementById(id);
  if (el('stat-active')) el('stat-active').textContent = activeTickets.length;
  if (el('stat-completed')) el('stat-completed').textContent = completedTickets.length;
  if (el('stat-qc')) el('stat-qc').textContent = inQc;
  if (el('stat-urgent')) el('stat-urgent').textContent = urgentCount;
}

function calculateBuildPercentage(t) {
  if (!t || !t.buildChecks) return 0;
  let count = 0;
  if (t.buildChecks.cpuRamSsd) count++;
  if (t.buildChecks.moboCase) count++;
  if (t.buildChecks.cooler) count++;
  if (t.buildChecks.cables) count++;
  if (t.buildChecks.posted) count++;
  return Math.round((count / 5) * 100);
}

function calculateQcPercentage(t) {
  if (!t || !t.qcChecks) return 0;
  let count = 0;
  const qcKeys = [
    'physCabinet', 'physMobo', 'physRam', 'physScrews',
    'softWindows', 'softDrivers', 'softBios',
    'portUsb', 'portVideo', 'portAudio', 'portWifi'
  ];
  qcKeys.forEach(k => {
    if (t.qcChecks[k]) count++;
  });
  return Math.round((count / qcKeys.length) * 100);
}

// ══════════════════════════════════════════════════════════════════════════
//  HOVER-TO-PEEK (v2.0.0 Chunk D)
//  Rest on a ticket card and a summary rises into view — the Instagram
//  press-and-hold idea: you get a proper look WITHOUT entering the ticket.
//  Moving the pointer away dismisses it; clicking still opens the ticket.
//  TUNING: PEEK_DELAY_MS is the hold time before the preview appears.
// ══════════════════════════════════════════════════════════════════════════
const PEEK_DELAY_MS = 700;
let peekTimer = null;
let peekEl = null;

function closeTicketPeek() {
  if (peekTimer) { clearTimeout(peekTimer); peekTimer = null; }
  if (peekEl) { peekEl.remove(); peekEl = null; }
}

function showTicketPeek(card, t) {
  closeTicketPeek();
  const b = (t.specs && t.specs.__build) || {};
  const v = (t.specs && t.specs.__verify) || {};
  const specs = t.specs || {};
  const pct = (n) => Math.max(0, Math.min(100, Math.round(n || 0)));
  const buildPct = pct(calculateBuildPercentage(t));
  const qcPct = pct(calculateQcPercentage(t));
  const row = (label, value) => value
    ? `<div class="peek-row"><span>${escapeHtmlLite(label)}</span><strong>${escapeHtmlLite(value)}</strong></div>` : '';

  const el = document.createElement('div');
  el.className = 'ticket-peek';
  el.innerHTML =
    `<div class="peek-head">
       <span class="peek-name">${escapeHtmlLite(t.customerName || '')}</span>
       <span class="peek-id">#${escapeHtmlLite((t.id || '').slice(-6))}</span>
     </div>
     <div class="peek-bars">
       <div class="peek-bar"><span>Assembly</span><div class="peek-track"><i style="width:${buildPct}%"></i></div><b>${buildPct}%</b></div>
       <div class="peek-bar"><span>QC</span><div class="peek-track"><i class="qc" style="width:${qcPct}%"></i></div><b>${qcPct}%</b></div>
     </div>
     <div class="peek-specs">
       ${row('CPU', specs.cpu)}
       ${row('GPU', specs.gpu)}
       ${row('RAM', specs.ram)}
       ${row('Storage', specs.storage)}
     </div>
     <div class="peek-foot">
       ${row('Technician', buildTechInfo(t).label)}
       ${row('Sales', b.salesExec)}
       ${row('Deadline', formatDateShort(t.deadline) + ' · ' + deadlineCountdown(t.deadline))}
       ${v.summary && v.summary.scanned ? row('Serials verified', v.summary.matched + ' / ' + v.summary.scanned) : ''}
     </div>
     <div class="peek-hint">Click to open the full ticket</div>`;

  document.body.appendChild(el);
  peekEl = el;

  // Position beside the card, flipping/clamping so it never leaves the window.
  const r = card.getBoundingClientRect();
  const pw = el.offsetWidth, ph = el.offsetHeight;
  let left = r.right + 12;
  if (left + pw > window.innerWidth - 8) left = r.left - pw - 12;
  if (left < 8) left = Math.max(8, (window.innerWidth - pw) / 2);
  let top = r.top;
  if (top + ph > window.innerHeight - 8) top = Math.max(8, window.innerHeight - ph - 8);
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  requestAnimationFrame(() => el.classList.add('show'));
}

function attachTicketPeek(card, t) {
  card.addEventListener('mouseenter', () => {
    if (peekTimer) clearTimeout(peekTimer);
    peekTimer = setTimeout(() => showTicketPeek(card, t), PEEK_DELAY_MS);
  });
  card.addEventListener('mouseleave', closeTicketPeek);
  // Any click, scroll or key dismisses it — it must never linger or block work.
  card.addEventListener('click', closeTicketPeek);
}
document.addEventListener('scroll', closeTicketPeek, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTicketPeek(); });

// 1.23 — a person as the screens show them: a name stays a name; an email
// becomes the staff member's name, or the part before the @ as words.
function staffDisplayName(v) {
  const s = String(v || '').trim();
  if (s.indexOf('@') === -1) return s;
  try {
    const n = window.NeoQcData && window.NeoQcData.nameOf ? window.NeoQcData.nameOf(s) : '';
    if (n && String(n).indexOf('@') === -1) return n;
  } catch (e) { /* the address below */ }
  return s.split('@')[0].split(/[._-]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// Short, human countdown for the prominent deadline pill on ticket cards.
function deadlineCountdown(deadlineStr) {
  if (!deadlineStr) return '';
  const d = new Date(deadlineStr);
  if (isNaN(d.getTime())) return '';
  // 1.23 — past the deadline always says Overdue (whole days once a day has
  // gone), and the days left count calendar days on this PC. Math.ceil on
  // hours said "Due today" for a build 3 hours overdue (ceil(-0.1) is -0) and
  // "1 day left" for one due in 3 hours.
  const msLeft = d.getTime() - Date.now();
  if (msLeft <= 0) {
    const late = Math.floor(-msLeft / 86400000);
    return late >= 1 ? `Overdue ${late}d` : 'Overdue';
  }
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  const dueDay = new Date(d.getTime()); dueDay.setHours(0, 0, 0, 0);
  const days = Math.round((dueDay.getTime() - day0.getTime()) / 86400000);
  if (days <= 0) return 'Due today';
  if (days === 1) return '1 day left';
  return `${days} days left`;
}

function checkIsUrgent(deadlineStr) {
  if (!deadlineStr) return false;
  const diffMs = new Date(deadlineStr) - new Date();
  return diffMs > 0 && diffMs < 24 * 60 * 60 * 1000; // Less than 24 hours
}

// QoL (v1.9.5): deadline risk level for colour cues.
//   'overdue' → red (past due), 'soon' → amber (< 24h left), '' → normal.
// Call sites suppress it for completed builds (a shipped PC isn't "overdue").
function deadlineRisk(deadlineStr) {
  if (!deadlineStr) return '';
  const diffMs = new Date(deadlineStr) - new Date();
  if (isNaN(diffMs)) return '';
  if (diffMs <= 0) return 'overdue';
  if (diffMs < 24 * 60 * 60 * 1000) return 'soon';
  return '';
}

// "At risk" = due soon OR already blown. checkIsUrgent() above deliberately
// returns false for an overdue build (diffMs > 0), which is correct for its own
// callers but made the dashboard lie: a card's red tint switched OFF at the
// exact moment the deadline passed, and the Urgent pill counted DOWN as builds
// slipped — a floor with five overdue machines and nothing due in 24 hours read
// "Urgent: 0". Left checkIsUrgent alone; other call sites depend on its meaning.
function isAtRisk(deadlineStr) {
  const r = deadlineRisk(deadlineStr);
  return r === 'soon' || r === 'overdue';
}

function getStatusLabelText(status) {
  switch (status) {
    case 'awaiting': return 'Awaiting Components';
    case 'building': return 'Build Commenced';
    case 'waiting_qc': return 'Awaiting QC';
    case 'qc_testing': return 'QC Stress Testing';
    case 'completed': return 'QC Pass / Completed';
    default: return 'Pending';
  }
}

function isI514thGen(cpuStr) {
  if (!cpuStr) return false;
  const s = cpuStr.toLowerCase();
  return s.includes('i5') && (s.includes('14400') || s.includes('14500') || s.includes('14600') || s.includes('14th') || s.includes('14900') || s.includes('14700') || (s.includes('14') && s.includes('gen')));
}

// ==========================================================================
// TICKET FORM & MODAL ACTIONS (STAFF PORTAL)
// ==========================================================================


// QoL (v1.9.5) — track unsaved edits so closing the ticket with unfinished
// work asks before discarding. Flipped true by any input/change inside the
// modal; reset on open (deferred past programmatic population) and on save.
let ticketFormDirty = false;
async function requestCloseTicketModal() {
  if (!(await buildTimerGuard('close'))) return;
  if (ticketFormDirty) {
    const ok = await showConfirm('You have unsaved changes on this ticket. Discard them and close?',
      { title: 'Unsaved changes', okText: 'Discard', danger: true });
    if (!ok) return;
  }
  document.getElementById('ticket-modal').classList.remove('active');
  editingTicketId = null;
  ticketFormDirty = false;
  hideConflictBanner();
}

function openTicketModal(ticketId = null) {
  // 1.23 — no QC role: a build opens its read-only summary instead of the form.
  if (!canEditBuildForm()) {
    const S = window.NeoBuildSummary;
    if (ticketId && S && typeof S.open === 'function') S.open(ticketId);
    else showToast('Only the QC team can change a build ticket.', 'info');
    return;
  }
  // Server v2.33 — this person tests every build but does not create one.
  if (!ticketId && !canCreateBuild()) { showToast('Only the QC desk creates new build tickets.', 'info'); return; }
  editingTicketId = ticketId;
  {
    const ot = ticketId ? (appState.tickets || []).find(x => x && x.id === ticketId) : null;
    activity('ticket-open', ticketId ? `Opened build ${ticketCode(ticketId)}${ot && ot.customerName ? ' (' + ot.customerName + ')' : ''}` : 'Opened a new build ticket',
      ot ? { status: ot.status || null } : null, ticketId);
  }
  // Reset AFTER this synchronous open (and any change events it dispatches
  // during programmatic population) so the modal never opens already "dirty".
  setTimeout(() => { ticketFormDirty = false; }, 0);
  adminDetectedSpecs = null;   // fresh modal — stale detect runs must not leak between tickets
  hideConflictBanner();
  const modal = document.getElementById('ticket-modal');
  const form = document.getElementById('ticket-form');
  form.reset();

  // v1.4.10 — clear session-scoped invoice/autocomplete state so a previous
  // ticket's invoice import (its auto-fill banner + matched SKUs/prices) never
  // bleeds into another ticket. specFieldMatches is a const object, so wipe its
  // keys in place rather than reassigning.
  Object.keys(specFieldMatches).forEach(k => delete specFieldMatches[k]);
  const invoiceStatusEl = document.getElementById('invoice-import-status');
  if (invoiceStatusEl) { invoiceStatusEl.classList.add('hidden'); invoiceStatusEl.innerHTML = ''; }
  const coolerModelReset = document.getElementById('form-spec-cooler-model');
  if (coolerModelReset) coolerModelReset.value = '';

  // Reset collapsible activity log to closed by default
  const eventLogSection = document.querySelector('.event-log-section');
  if (eventLogSection) {
    eventLogSection.classList.add('collapsed');
  }

  const coolerModelInput = document.getElementById('form-spec-cooler-model');
  if (coolerModelInput) {
    coolerModelInput.classList.add('hidden');
    coolerModelInput.removeAttribute('required');
  }

  // Reset the awaiting-components state so a stale chip list from a previous
  // ticket doesn't bleed into a fresh one.
  awaitingComponentsList.length = 0;
  const awaitingEditor = document.getElementById('awaiting-components-editor');
  if (awaitingEditor) awaitingEditor.classList.add('hidden');
  renderAwaitingChips();

  // Reset the damage report too (stale entries must not carry over).
  damagedComponentsList.length = 0;
  renderDamagedComponents();

  const printBtn = document.getElementById('btn-print-report');
  const deleteBtn = document.getElementById('btn-delete-ticket');
  const title = document.getElementById('modal-title');

  // Enable/Disable component locks initially
  updateFormLockStates(0);

  // Clear manual inputs for new ticket
  document.getElementById('form-spec-mobo').value = '';
  document.getElementById('form-spec-cpu').value = '';
  document.getElementById('form-spec-gpu').value = '';
  document.getElementById('form-spec-ram').value = '';
  setRamSticksFields(null, null, 'load');
  ssdOnline = null;          // 1.23 — a new form starts with no online SSD lookup
  document.getElementById('form-spec-storage').value = '';
  document.getElementById('form-spec-psu').value = '';
  document.getElementById('form-spec-case').value = '';
  document.getElementById('modal-spec-cpu').textContent = '--';
  document.getElementById('modal-spec-igpu').textContent = '--';
  document.getElementById('modal-spec-gpu').textContent = '--';
  document.getElementById('modal-spec-ram').textContent = '--';
  document.getElementById('modal-spec-storage').textContent = '--';

  // v2.0.0 Chunk B — reset component verification + build timer for a fresh modal
  invoiceSerials = {};
  cvState = {};
  procState = { components: {}, received: false, undamaged: false, matches: false };
  buildTimerState = { startedAt: null, finishedAt: null, pausedMs: 0, pausedAt: null };
  if (buildTimerTick) { clearInterval(buildTimerTick); buildTimerTick = null; }
  syncLegacySerialFields();
  renderComponentVerify();
  renderProcurement();
  renderBuildTimer();

  // v2.0.0 — reset sales-exec ownership + build priority (auto until overridden)
  buildImportanceManual = false;
  const impSelReset = document.getElementById('form-build-importance');
  if (impSelReset) {
    impSelReset.value = 'light';
    if (!impSelReset._wired) {
      impSelReset._wired = true;
      impSelReset.addEventListener('change', () => { buildImportanceManual = true; updateBuildPriorityAuto(); });
    }
  }
  populateSalesExecs('');

  // v1.11 — who builds it is the work queue's business: the box shows where
  // the build stands and offers the actions this person may take on it.
  resetTechPicker();
  renderTicketTechArea(ticketId);
  loadTicketQueueHistory(ticketId);
  // 1.21 — the journey, the activity and the notes (build-journal.js).
  if (window.NeoBuildJournal) window.NeoBuildJournal.open(ticketId);
  // 1.21 — the line under each part: in the parts list, from the shops, typed by hand.
  setTimeout(refreshAllSpecInfo, 0);

  if (ticketId) {
    const ticket = appState.tickets.find(t => t.id === ticketId);
    // 1.23 — this form is for builds (Service tickets have their own panel).
    title.textContent = ticket && ticket.type === 'repair' ? 'Edit Repair Ticket' : 'Edit Build Ticket';
    if (ticket) {
      document.getElementById('form-ticket-id').value = ticket.id;
      document.getElementById('form-created-at').value = ticket.createdAt;
      document.getElementById('form-customer-name').value = ticket.customerName;
      setCustomerPhoneField(ticket.customerPhone || '', false);
      document.getElementById('form-deadline').value = formatDateTimeLocal(ticket.deadline);
      document.getElementById('form-deadline').disabled = true;
      document.getElementById('btn-change-deadline').style.display = hasQcRole('lead') ? 'block' : 'none';
      document.getElementById('form-ticket-type').value = ticket.type;

      // v2.0.0 — load saved sales-exec owner + build priority (keep the saved
      // value; don't let the auto-recalc override an intentional setting).
      const _b = (ticket.specs && ticket.specs.__build) || {};
      buildImportanceManual = true;
      const _impSel = document.getElementById('form-build-importance');
      if (_impSel) _impSel.value = _b.importance || 'light';
      populateSalesExecs(_b.salesExec || '');
      updateBuildPriorityAuto();

      // v2.0.0 Chunk B — restore component verification + build timer.
      // Fall back to the legacy flat serials so pre-2.0 tickets show their scans.
      const _v = (ticket.specs && ticket.specs.__verify) || {};
      invoiceSerials = _v.invoiceSerials || {};
      cvState = _v.components || {};
      if (!Object.keys(cvState).length && ticket.serials) {
        const legacyMap = { motherboard: 'motherboard', cpu: 'cpu', gpu: 'gpu', ram: 'ram', storage: 'ssd', psu: 'psu', cooler: 'cooler', case: 'cabinet' };
        Object.keys(legacyMap).forEach(k => {
          const val = ticket.serials[legacyMap[k]];
          if (val) cvState[k] = { scan: val, box: '' };
        });
      }
      buildTimerState = {
        startedAt: _v.buildStartedAt || null,
        finishedAt: _v.buildFinishedAt || null,
        pausedMs: _v.buildPausedMs || 0,
        pausedAt: _v.buildPausedAt || null
      };
      const _p = (ticket.specs && ticket.specs.__procurement) || {};
      procState = {
        components: _p.components || {},
        received: !!_p.received,
        undamaged: !!_p.undamaged,
        matches: !!_p.matches
      };


      // Load target specs into manual inputs
      document.getElementById('form-spec-mobo').value = ticket.specs ? (ticket.specs.mobo || '') : '';
      document.getElementById('form-spec-cpu').value = ticket.specs ? (ticket.specs.cpu || '') : '';
      document.getElementById('form-spec-gpu').value = ticket.specs ? (ticket.specs.gpu || '') : '';
      document.getElementById('form-spec-ram').value = ticket.specs ? (ticket.specs.ram || '') : '';
      setRamSticksFields(ticket.specs && ticket.specs.ramSticks, ticket.specs && ticket.specs.ramStickGB, 'load');
      // 1.23 — what the shops said about this build's SSD, and its line.
      ssdOnline = (ticket.specs && ticket.specs.__ssdSpec) || null;
      setTimeout(() => { try { renderSsdLine(); } catch (e) { /* the line is a nicety */ } }, 0);
      document.getElementById('form-spec-storage').value = ticket.specs ? (ticket.specs.storage || '') : '';
      document.getElementById('form-spec-psu').value = ticket.specs ? (ticket.specs.psu || '') : '';
      document.getElementById('form-spec-case').value = ticket.specs ? (ticket.specs.case || '') : '';
      
      const coolerType = ticket.specs ? (ticket.specs.coolerType || 'stock') : 'stock';
      const coolerRadio = document.querySelector(`input[name="form-spec-cooler-type"][value="${coolerType}"]`);
      if (coolerRadio) coolerRadio.checked = true;
      
      const coolerModelEl = document.getElementById('form-spec-cooler-model');
      if (coolerModelEl) {
        if (coolerType === 'stock') {
          coolerModelEl.classList.add('hidden');
          coolerModelEl.removeAttribute('required');
          coolerModelEl.value = '';
        } else {
          coolerModelEl.classList.remove('hidden');
          coolerModelEl.setAttribute('required', 'true');
          coolerModelEl.value = ticket.specs ? (ticket.specs.coolerModel || '') : '';
        }
      }

      // Load detected specs into readout
      document.getElementById('modal-spec-cpu').textContent = ticket.detectedSpecs ? (ticket.detectedSpecs.cpu || '--') : '--';
      document.getElementById('modal-spec-igpu').textContent = ticket.detectedSpecs ? (ticket.detectedSpecs.igpu || 'None') : 'None';
      document.getElementById('modal-spec-gpu').textContent = ticket.detectedSpecs ? (ticket.detectedSpecs.gpu || '--') : '--';
      document.getElementById('modal-spec-ram').textContent = ticket.detectedSpecs ? (ticket.detectedSpecs.ram || '--') : '--';
      document.getElementById('modal-spec-storage').textContent = ticket.detectedSpecs ? (ticket.detectedSpecs.storage || '--') : '--';
      
      // Reset rival pulled banner
      const rivalBanner = document.getElementById('modal-rival-pulled-banner');
      if (rivalBanner) {
        rivalBanner.classList.add('hidden');
        rivalBanner.innerHTML = '';
      }

      const partsToggle = document.getElementById('form-missing-components-toggle');
      partsToggle.checked = ticket.missingComponentsToggle;
      // Load the multi-part awaiting list (parses both new array shape and
      // legacy string). Repaints chips + syncs target spec fields.
      awaitingComponentsList.length = 0;
      const parsed = parseAwaitingComponents(ticket.missingComponents);
      parsed.forEach(entry => awaitingComponentsList.push(entry));
      const editor = document.getElementById('awaiting-components-editor');
      if (editor) editor.classList.toggle('hidden', !ticket.missingComponentsToggle);
      renderAwaitingChips();

      // Load the damage report for this ticket (damagedComponents field, or the
      // specs.__damaged mirror that cross-machine sync carries).
      damagedComponentsList.length = 0;
      const dmg = ticket.damagedComponents || (ticket.specs && ticket.specs.__damaged);
      if (Array.isArray(dmg)) dmg.forEach(e => damagedComponentsList.push(e));
      renderDamagedComponents();

      // Set physical checkboxes
      document.getElementById('check-cpu-ram-ssd').checked = ticket.buildChecks.cpuRamSsd;
      document.getElementById('check-mobo-case').checked = ticket.buildChecks.moboCase;
      document.getElementById('check-cooler').checked = ticket.buildChecks.cooler;
      document.getElementById('check-cables').checked = ticket.buildChecks.cables;
      document.getElementById('check-posted').checked = ticket.buildChecks.posted || false;

      // Lock triggers check
      const buildPct = calculateBuildPercentage(ticket);
      updateFormLockStates(buildPct);

      // Set QC Checks
      document.getElementById('qc-phys-cabinet').checked = ticket.qcChecks.physCabinet;
      document.getElementById('qc-phys-motherboard').checked = ticket.qcChecks.physMobo;
      document.getElementById('qc-phys-ram').checked = ticket.qcChecks.physRam;
      document.getElementById('qc-phys-screws').checked = ticket.qcChecks.physScrews;
      document.getElementById('qc-soft-windows').checked = ticket.qcChecks.softWindows;
      document.getElementById('qc-soft-drivers').checked = ticket.qcChecks.softDrivers;
      document.getElementById('qc-soft-bios').checked = ticket.qcChecks.softBios;
      document.getElementById('qc-port-usb').checked = ticket.qcChecks.portUsb;
      document.getElementById('qc-port-video').checked = ticket.qcChecks.portVideo;
      document.getElementById('qc-port-audio').checked = ticket.qcChecks.portAudio;
      document.getElementById('qc-port-wifi').checked = ticket.qcChecks.portWifi;
      


      // Diagnostics & Serials
      // v1.9.8 — replay the stored diagnostics console so the admin sees exactly
      // what the technician's run printed, instead of the idle placeholder.
      renderStoredConsole('modal-console-box', ticket.diagnostics.consoleLog);
      document.getElementById('form-cpu-temp-min').value = ticket.diagnostics.cpuTempMin || '';
      document.getElementById('form-cpu-temp-max').value = ticket.diagnostics.cpuTempMax || '';
      document.getElementById('form-cpu-temp-avg').value = ticket.diagnostics.cpuTempAvg || '';
      document.getElementById('form-gpu-temp-min').value = ticket.diagnostics.gpuTempMin || '';
      document.getElementById('form-gpu-temp-max').value = ticket.diagnostics.gpuTempMax || '';
      document.getElementById('form-gpu-temp-avg').value = ticket.diagnostics.gpuTempAvg || '';
      document.getElementById('form-cinebench-score').value = ticket.diagnostics.cinebench || '';
      document.getElementById('form-furmark-score').value = ticket.diagnostics.furmark || '';
      document.getElementById('form-ssd-read').value = ticket.diagnostics.ssdRead || '';
      document.getElementById('form-ssd-write').value = ticket.diagnostics.ssdWrite || '';
      // v1.8.2 — populate the HUD temperature cards from saved diagnostics so
      // the admin sees the peak temps the Testing Client recorded (previously
      // only the min/max/avg inputs loaded; the big HUD value stayed "--°C").
      if (typeof updateTempBar === 'function') {
        updateTempBar('modal-hud-cpu-temp-val', 'modal-hud-cpu-temp-bar', ticket.diagnostics.cpuTempMax);
        updateTempBar('modal-hud-gpu-temp-val', 'modal-hud-gpu-temp-bar', ticket.diagnostics.gpuTempMax);
      }
      restoreHudFromDiagnostics('modal-', ticket.diagnostics);
      document.getElementById('serial-motherboard').value = ticket.serials.motherboard || '';
      document.getElementById('serial-ram').value = ticket.serials.ram || '';
      document.getElementById('serial-gpu').value = ticket.serials.gpu || '';
      document.getElementById('serial-ssd').value = ticket.serials.ssd || '';
      document.getElementById('serial-cabinet').value = ticket.serials.cabinet || '';

      // Run duplicate check on load
      document.querySelectorAll('.serial-field').forEach(field => verifyFieldDuplicate(field));

      // Windows Activation tracker
      const winKey = ticket.specs ? (ticket.specs.windowsKey || '') : '';
      const winState = ticket.specs ? (ticket.specs.windowsActivationState || 'Unverified') : 'Unverified';
      document.getElementById('modal-activation-os').textContent = 'Windows';
      const statusBadge = document.getElementById('modal-activation-status');
      statusBadge.textContent = winState;
      statusBadge.className = `badge ${winState === 'Activated' ? 'green' : (winState === 'Not Activated' ? 'red' : '')}`;
      document.getElementById('modal-activation-key').textContent = winKey || '--';

      if (winState === 'Activated') {
        document.getElementById('qc-soft-windows').checked = true;
      }

      printBtn.classList.remove('hidden');
      document.getElementById('btn-save-pdf').classList.remove('hidden');
      // v1.11 — deleting a build is for Builds leads only (tier 3+ are leads).
      deleteBtn.classList.toggle('hidden', !hasQcRole('lead'));
      refreshCustomerButtons();
      updateModalDiagnosticsStatus();

      // Populate Client Telemetry elements removed (redundant telemetry sections deleted in v1.0.9)

      // Render event log timeline
      renderEventLog(ticket);

      // Saved diagnostics panels (passport / Prime95)
      renderSavedDiagnosticsPanels(ticket);
      loadTicketQueries(ticket.id);
      renderInventoryPanel(ticket);
      renderStressProgress(ticket);
      renderCustomerSupplied(ticket.customerSupplied || (ticket.specs && ticket.specs.__customerSupplied) || []);
      // Chunk B — paint verification rows + timer once specs/awaiting/supplied are loaded
      syncLegacySerialFields();
      renderComponentVerify();
      renderProcurement();
      renderBuildTimer();
    }
  } else {
    hideTicketQueriesSection();
    renderInventoryPanel(null);
    renderStressProgress(null);
    renderCustomerSupplied([]);
    title.textContent = 'Create Build Ticket';
    document.getElementById('form-ticket-id').value = '';
    document.getElementById('form-created-at').value = '';
    setCustomerPhoneField('', true);

    // Clear diagnostics panels from any previously opened ticket
    renderSavedDiagnosticsPanels(null);

    // Reset specs
    document.getElementById('modal-spec-cpu').textContent = '--';
    document.getElementById('modal-spec-gpu').textContent = '--';
    document.getElementById('modal-spec-ram').textContent = '--';
    document.getElementById('modal-spec-storage').textContent = '--';

    // Reset Client Telemetry elements removed (redundant telemetry sections deleted in v1.0.9)
    
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(18, 0, 0, 0);
    document.getElementById('form-deadline').value = formatDateTimeLocal(tomorrow.toISOString());
    document.getElementById('form-deadline').disabled = false;
    document.getElementById('btn-change-deadline').style.display = 'none';
    
    document.getElementById('modal-activation-os').textContent = 'Windows';
    const statusBadge = document.getElementById('modal-activation-status');
    statusBadge.textContent = 'Unverified';
    statusBadge.className = 'badge';
    document.getElementById('modal-activation-key').textContent = '--';

    printBtn.classList.add('hidden');
    document.getElementById('btn-save-pdf').classList.add('hidden');
    deleteBtn.classList.add('hidden');
    refreshCustomerButtons();
    updateModalDiagnosticsStatus();

    // Auto-detect system specs if option is enabled
    if (appState.settings.autoDetectHw) {
      setTimeout(() => {
        const btn = document.getElementById('btn-modal-detect-hw');
        if (btn) btn.click();
      }, 50);
    }
  }

  // Validate diagnostics thresholds to update input border styles (red/green)
  validateDiagnosticsThresholds();

  // Show any component-compatibility disparities for the loaded specs.
  renderConfigSynergy();

  // Header context + focused create-mode (must run after the branches above so
  // it reflects the values they just loaded).
  updateTicketModalChrome(ticketId);

  // AFTER the QC checkboxes have been populated. updateFormLockStates runs twice
  // during open (once at reset, once with the real build %), but both fire BEFORE
  // the boxes are filled in, and setting .checked in code raises no change event —
  // so the counter read 0 / 11 on every existing ticket until someone touched a box.
  refreshQcBadge();

  modal.classList.add('active');

  // Land on the stage the build is actually at, rather than the top of a
  // ~3,800px form. Runs after .active so the modal has layout to scroll.
  initJourneyNav();
  scrollModalToCurrentStage();
}

/*
  updateTicketModalChrome(ticketId)

  Two jobs:
  1. Fill the header strip — customer, priority, owner, deadline — and light up
     the build-journey stepper, so the ticket's context stays visible while you
     scroll a long form.
  2. Toggle focused CREATE mode. When there is no ticket yet, the workflow
     panels (verification, assembly, QC, diagnostics, inventory) are hidden
     entirely rather than shown locked — creating a build becomes a short,
     obvious task instead of a wall of greyed-out panels.
*/
function updateTicketModalChrome(ticketId) {
  const modal = document.getElementById('ticket-modal');
  if (!modal) return;
  const isNew = !ticketId;
  modal.classList.toggle('is-new-ticket', isNew);
  const hint = document.getElementById('new-ticket-hint');
  if (hint) hint.classList.toggle('hidden', !isNew);

  const t = ticketId ? appState.tickets.find(x => x.id === ticketId) : null;
  const set = (id, text, show) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('hidden', !show);
  };

  set('tmh-customer', t ? (t.customerName || '') : 'New build', true);

  const b = (t && t.specs && t.specs.__build) || {};
  const IMP_LABEL = { light: 'Light', medium: 'Medium', important: 'Important',
                      high_value: 'High Value', exceptional: 'Exceptional' };
  const prEl = document.getElementById('tmh-priority');
  if (prEl) {
    const imp = b.importance;
    prEl.textContent = imp ? IMP_LABEL[imp] || imp : '';
    prEl.className = 'tmh-chip prio-' + (imp || 'light') + (imp ? '' : ' hidden');
  }
  set('tmh-owner', b.salesExec ? '👤 ' + staffDisplayName(b.salesExec) : '', !!b.salesExec);
  // 1.23 — a finished build shows when it finished, not "Overdue 8d".
  if (t && t.status === 'completed') set('tmh-deadline', t.completedAt ? '✓ Finished ' + formatDateShort(t.completedAt) : '✓ Finished', true);
  else set('tmh-deadline', t && t.deadline ? '📅 ' + deadlineCountdown(t.deadline) : '', !!(t && t.deadline));
  const dlEl = document.getElementById('tmh-deadline');
  if (dlEl) {
    const r = (t && t.deadline && t.status !== 'completed') ? deadlineRisk(t.deadline) : '';
    dlEl.classList.remove('risk-soon', 'risk-overdue');
    if (r) dlEl.classList.add('risk-' + r);
  }

  // Journey stepper: mark every stage up to the current one as reached.
  // 1.12.6 — the Procurement stage is gone (indexes follow the buttons).
  const order = ['awaiting', 'building', 'qc', 'completed'];
  let reachedIdx = 0;
  if (t) {
    const buildPct = calculateBuildPercentage(t) || 0;
    const qcPct = calculateQcPercentage(t) || 0;
    if (t.status === 'completed') reachedIdx = 3;
    else if (qcPct > 0 || buildPct >= 100) reachedIdx = 2;
    else if (buildPct > 0 || t.status === 'building') reachedIdx = 1;
    else reachedIdx = 0;                  // ticket created → parts on the way
  }
  document.querySelectorAll('#tmh-journey .tmj-step').forEach((el, i) => {
    el.classList.toggle('done', !!t && i < reachedIdx);
    el.classList.toggle('current', !!t && i === reachedIdx);
    el.classList.toggle('idle', !t);
  });
  _tmjReachedIdx = reachedIdx;
}

// ══ The ticket's technician box (v1.11) ════════════════════════════════════
// Replaces the old "Assigned Technician" dropdown. It says where the build
// stands (claimed, offered, in the queue, not sent to the floor) and offers
// the actions this person may take. Every action is an RPC on the SAVED
// ticket (NeoQcQueue.buildAction → NeoQcData.work*), never part of Save, and
// the server re-checks it; the box refreshes from the server afterwards.
let techAreaTimer = null;
let techActionBusy = false;
let techHistorySeq = 0;
const TECH_BTN_ACT = {
  'btn-tech-claim': 'claim', 'btn-tech-offer': 'assign', 'btn-tech-withdraw': 'withdraw',
  'btn-tech-release': 'release', 'btn-tech-send': 'send'
};
const TECH_SAVE_FIRST = 'Save the build first, then assign a technician.';
// When this PC itself just changed a build through the queue, the realtime
// echo of that change is not "another device" (no conflict banner).
const ownQueueActionAt = {};
const WORK_WHY_SELF = {
  not_staff: "You don't have an active staff account.",
  no_role: "You don't have the Builds technician role.",
  no_pool: "You aren't in the build pool.",
  senior: 'This is a high-value build — only senior builders can take it.'
};

function workWhySentence(code, self) {
  const W = window.NeoQcWork;
  if (W && typeof W.whySentence === 'function') { try { const s = W.whySentence(code, 'build', self); if (s) return s; } catch (e) {} }
  return WORK_WHY_SELF[code] || '';
}

function buildTierOfTicket(t) {
  const W = window.NeoQcWork;
  if (W && typeof W.buildTier === 'function') { try { return Number(W.buildTier((t && t.specs) || {})) || 1; } catch (e) {} }
  const n = Math.round(Number(t && t.specs && t.specs.__build && t.specs.__build.tier) || 1);
  return Math.min(5, Math.max(1, n));
}

// The server's _work_why_not for the signed-in person (the server decides;
// this only greys the button out with the reason).
function myBuildWhyNot(tier) {
  if (!currentProfile) return 'not_staff';
  const M = window.NeoQcModules;
  let qcRole = null;
  try { qcRole = M && typeof M.roleFor === 'function' ? M.roleFor('qc') : null; } catch (e) { qcRole = null; }
  const pools = myWorkPools();
  const person = {
    email: currentProfile.email, name: currentProfile.full_name, tier: Number(currentProfile.tier) || 0,
    active: currentProfile.active !== false, is_staff: currentProfile.is_staff !== false,
    qc_role: qcRole, build_pool: pools.build, service_pool: pools.service, build_level: pools.level
  };
  const W = window.NeoQcWork;
  if (W && typeof W.whyNot === 'function') { try { return W.whyNot(person, 'build', tier) || null; } catch (e) {} }
  if (!person.active || !person.is_staff) return 'not_staff';
  if (!['tech', 'lead'].includes(person.tier >= 3 ? 'lead' : qcRole)) return 'no_role';
  if (!person.build_pool) return 'no_pool';
  if (tier >= 4 && person.build_level !== 'senior') return 'senior';
  return null;
}

function techBtn(id, show, opts) {
  const b = document.getElementById(id);
  if (!b) return;
  opts = opts || {};
  b.classList.toggle('hidden', !show);
  b.disabled = !!opts.disabled || techActionBusy;
  b.title = opts.title || '';
  if (opts.label) b.textContent = opts.label;
}

function techClock(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function renderTicketTechArea(ticketId) {
  const statusEl = document.getElementById('form-tech-status');
  if (!statusEl) return;
  const noteEl = document.getElementById('form-tech-note');
  const say = (text) => { if (noteEl) { noteEl.textContent = text || ''; noteEl.classList.toggle('hidden', !text); } };
  ensureTechAreaTimer();
  const t = ticketId ? (appState.tickets || []).find(x => x.id === ticketId) : null;
  if (!t) {
    statusEl.textContent = ticketId ? 'This build is no longer on this PC.' : 'New build — assign a technician after you save.';
    statusEl.dataset.tone = 'muted';
    Object.keys(TECH_BTN_ACT).forEach(id => techBtn(id, false));
    techBtn('btn-tech-test', false);
    fillTechPicker(null, !ticketId);
    say('');
    return;
  }
  const info = buildTechInfo(t);
  statusEl.textContent = info.label;
  statusEl.dataset.tone = info.tone;

  const now = queueNowMs();
  const me = String((currentProfile && currentProfile.email) || '').trim().toLowerCase();
  const done = t.status === 'completed';
  const live = ticketOfferLive(t, now);
  const toMe = live && String(t.offer.toEmail || '').trim().toLowerCase() === me;
  const assigned = ticketIsAssigned(t);
  const mine = !!t.technicianEmail && String(t.technicianEmail).trim().toLowerCase() === me;
  const lead = hasQcRole('lead');
  const assigner = canAssignBuilds();

  // 1.12.3: no claiming and no offers. A build left over with a live offer
  // from 1.12.2 can still be accepted by that person or withdrawn by a lead.
  techBtn('btn-tech-claim', !done && toMe, { label: 'Accept offer' });
  // 1.12.5 — the Assigned Technician dropdown (sent on Save) assigns and
  // changes who builds it, for anyone with a Builds role.
  fillTechPicker(t, canPickBuildTech() && !done && !live);
  techBtn('btn-tech-offer', false);
  techBtn('btn-tech-withdraw', lead && !done && live, { label: 'Withdraw offer' });
  techBtn('btn-tech-release', !done && assigned && (mine || lead), { label: mine ? 'Hand back…' : 'Take it back…' });
  techBtn('btn-tech-send', false);
  // 1.12.4 — QC (or the build's own technician) opens the Bench test console
  // on this build. The tests measure the PC Neo OS runs on: the build PC.
  techBtn('btn-tech-test', !done && (benchIsLead(currentProfile) || mine), {
    title: 'Opens the test bench for this build. Run it on the build PC itself.'
  });

  let note = '';
  if (toMe) note = `Offered to you — accept by ${techClock(t.offer.expiresAt)}, or decline it from the Queue.`;
  else if (!assigned && !done && !canPickBuildTech()) note = 'No technician yet.';
  else if (live && t.offer.reason && lead) note = `Offer reason: ${t.offer.reason}`;
  say(note);
}

// 1.12.5 — the Technician picker in the ticket (Builds desk / lead). Filled
// once per modal open from build_tech_list; the choice goes to build_assign
// after the build reaches the cloud (assignPickedTech), because the server
// owns who builds it. Greyed-out people can't take this build (the reason is
// on their line); the server re-checks either way.
let techPickSeq = 0;
function resetTechPicker() {
  const sel = document.getElementById('form-tech-pick');
  if (!sel) return;
  techPickSeq++;
  sel.dataset.loaded = '';
  sel.innerHTML = '';
  sel.classList.add('hidden');
}

async function fillTechPicker(t, show) {
  const sel = document.getElementById('form-tech-pick');
  if (!sel) return;
  show = !!show && canPickBuildTech();
  sel.classList.toggle('hidden', !show);
  const manage = document.getElementById('btn-tech-roster');
  if (manage) manage.classList.toggle('hidden', !show || !window.NeoTechRoster);
  if (!show || sel.dataset.loaded) return;
  sel.dataset.loaded = 'loading';
  const seq = ++techPickSeq;
  sel.innerHTML = '<option value="">Loading technicians…</option>';
  let people = [];
  try {
    const D = window.NeoQcData;
    const res = D && typeof D.buildTechList === 'function' ? await D.buildTechList() : null;
    people = ((res && res.people) || []).filter(p => p && p.email);
  } catch (e) {
    if (seq !== techPickSeq) return;
    sel.dataset.loaded = '';
    sel.innerHTML = '<option value="">Could not load the technicians — reopen the build</option>';
    return;
  }
  if (seq !== techPickSeq) return;
  sel.dataset.loaded = '1';
  const W = window.NeoQcWork;
  const imp = (document.getElementById('form-build-importance') || {}).value;
  const tier = t ? buildTierOfTicket(t) : (BUILD_TIER_BY_IMPORTANCE[imp] || 1);
  const opts = people.map(p => {
    let why = null;
    if (W && typeof W.whyNot === 'function') { try { why = W.whyNot(p, 'build', tier) || null; } catch (e) {} }
    // Manual assigning: the build pool and senior-only rules no longer block a choice.
    if (why === 'no_pool' || why === 'senior') why = null;
    const level = p.build_level ? ' — ' + p.build_level : '';
    const whyText = why ? ' — ' + (workWhySentence(why, false) || why) : '';
    return `<option value="${escapeHtmlLite(String(p.email).toLowerCase())}"${why ? ' disabled' : ''}>${escapeHtmlLite((p.name || p.email) + level + whyText)}</option>`;
  });
  sel.innerHTML = `<option value="">${people.length ? '— Choose a technician —' : 'No technicians found'}</option>` + opts.join('');
  const cur = String((t && t.technicianEmail) || '').trim().toLowerCase();
  if (cur && people.some(p => String(p.email).toLowerCase() === cur)) sel.value = cur;
}

// After Save: give the build to the technician picked in the ticket.
async function assignPickedTech(id, email, uploaded, current) {
  if (!uploaded) {
    showToast('The technician was not set: the build has not reached the cloud yet. Open it and choose them again once it has.', 'warning', 9000);
    return;
  }
  const D = window.NeoQcData;
  if (!D || typeof D.buildAssign !== 'function') { showToast('The technician was not set — restart Neo OS and try again.', 'error'); return; }
  try {
    ownQueueActionAt[id] = Date.now();
    const res = await D.buildAssign(id, email, current ? 'Changed in the build ticket' : '', current || '');
    if (res && res.ok === false) {
      showToast('The technician was not set: someone else assigned this build first.', 'warning', 8000);
    } else {
      showToast('✓ Technician assigned.', 'success');
    }
    try { await refreshTicketFromCloud(id); } catch (e) {}
    renderDashboard();
  } catch (e) {
    showToast('The technician was not set: ' + opsErrText(e), 'error', 9000);
  }
}

// While the ticket is open its countdown text stays current; the timer stops
// itself when the modal closes (and at sign-out).
function ensureTechAreaTimer() {
  if (techAreaTimer) return;
  techAreaTimer = setInterval(() => {
    const m = document.getElementById('ticket-modal');
    if (!m || !m.classList.contains('active') || !currentProfile) {
      clearInterval(techAreaTimer);
      techAreaTimer = null;
      return;
    }
    renderTicketTechArea(editingTicketId);
  }, 30000);
}

async function onTechButton(act) {
  const id = editingTicketId;            // the ticket this click is about — bound before any await
  if (!id) { showToast(TECH_SAVE_FIRST, 'info'); return; }
  if (techActionBusy) return;
  const Q = window.NeoQcQueue;
  if (!Q || typeof Q.buildAction !== 'function') {
    showToast('Assigning is not available on this PC — restart Neo OS.', 'error');
    return;
  }
  techActionBusy = true;
  Object.keys(TECH_BTN_ACT).forEach(bid => { const b = document.getElementById(bid); if (b) b.disabled = true; });
  ownQueueActionAt[id] = Date.now();
  let ok = false;
  try {
    ok = !!(await Q.buildAction(act, id));
  } catch (e) {
    showToast('That did not work: ' + opsErrText(e), 'error', 8000);
  }
  techActionBusy = false;
  if (ok) {
    ownQueueActionAt[id] = Date.now();
    try { await refreshTicketFromCloud(id); } catch (e) {}
  }
  if (editingTicketId !== id) return;    // another ticket (or none) is open now
  renderTicketTechArea(id);
  if (ok) loadTicketQueueHistory(id);
}

function setupTechAreaButtons() {
  Object.keys(TECH_BTN_ACT).forEach(bid => {
    const b = document.getElementById(bid);
    if (!b || b.dataset.bound) return;
    b.dataset.bound = '1';
    b.addEventListener('click', (e) => { e.preventDefault(); onTechButton(TECH_BTN_ACT[bid]); });
  });
  const test = document.getElementById('btn-tech-test');
  if (test && !test.dataset.bound) {
    test.dataset.bound = '1';
    test.addEventListener('click', (e) => { e.preventDefault(); openBuildTestBench(editingTicketId); });
  }
  // 1.23 — "Manage technicians": asks to add or remove (the owner approves in
  // Super admin); the picker is read fresh each time a build opens.
  const roster = document.getElementById('btn-tech-roster');
  if (roster && !roster.dataset.bound) {
    roster.dataset.bound = '1';
    roster.addEventListener('click', (e) => {
      e.preventDefault();
      if (window.NeoTechRoster) window.NeoTechRoster.open();
    });
  }
}

// 1.12.4 — "Test on this PC": from the edit ticket straight to the Bench test
// console for this build (stress test, benchmarks, ports, sign-off). Unsaved
// edits must be saved first, so nothing typed in the ticket is lost.
function openBuildTestBench(id) {
  if (!id) { showToast('Save the build first, then test it.', 'info'); return; }
  if (ticketFormDirty) { showToast('Save your changes to this build first, then test it.', 'warning'); return; }
  // 1.23 — a locked build says what is missing here, with its form still open
  // to tick it. It used to close the form and open an empty console (the
  // console refuses a locked build, without saying why from here).
  const lt = appState.tickets.find(x => x.id === id);
  const lock = benchLockOf(lt);
  if (lock) { explainBenchLock(lt, lock); return; }
  document.getElementById('ticket-modal').classList.remove('active');
  editingTicketId = null;
  ticketFormDirty = false;
  hideConflictBanner();
  const sel = document.getElementById('welcome-ticket-select');
  if (sel) sel.value = id;
  switchScreen('client-console', id);
}

// 1.12.4 — the tests measure THIS PC. Before a run, its processor and graphics
// card are compared with the build's specs (shared/bench-match.js), so a run
// on the wrong PC never lands on a customer's build without a question.
let benchHwCache = null;
async function benchThisPcHardware() {
  // 1.24 — over a probe, "this PC" is the probe's PC (the parts it sent).
  const P = window.NeoProbe;
  if (P && P.active()) { const d = P.info().device; return d && d.cpu ? d : null; }
  if (benchHwCache) return benchHwCache;
  try {
    const hw = await ipcRenderer.invoke('sys:detect-hw');
    if (hw && hw.cpu && !/failed to detect|detection error/i.test(String(hw.cpu))) benchHwCache = hw;
    return hw || null;
  } catch (e) {
    console.warn('hardware check before the test run failed:', e && e.message);
    return null;
  }
}

async function confirmSamePcForBuild(ticketId) {
  const t = (appState.tickets || []).find(x => x && x.id === ticketId);
  const B = window.NeoBenchMatch;
  if (!t || !B || typeof B.compare !== 'function') return true;
  const r = B.compare(await benchThisPcHardware(), t.specs || {});
  if (r.match !== false) return true;
  const code = '#' + String(t.id).slice(-6).toUpperCase();
  const lines = r.mismatches.map(m => `${m.part}: this PC has ${m.here}; the build should have ${m.build}.`).join('\n');
  return showConfirm(
    `This PC doesn't look like build ${code}${t.customerName ? ' (' + t.customerName + ')' : ''}.\n\n${lines}\n\n` +
    'The results would be saved to that build. Run the tests on this PC anyway?',
    { title: 'Is this the right PC?', okText: 'Run anyway', danger: true });
}

// "Queue history" — the build's work_events, newest first. Builds desk+ only
// (the server's rule for work_events_for builds).
async function loadTicketQueueHistory(ticketId) {
  const box = document.getElementById('form-tech-history');
  const list = document.getElementById('form-tech-history-list');
  if (!box || !list) return;
  const seq = ++techHistorySeq;
  const id = ticketId;
  list.textContent = '';
  const D = window.NeoQcData;
  if (!id || !hasQcRole('desk') || !D || typeof D.workEvents !== 'function') { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const line = (text) => { const li = document.createElement('li'); li.textContent = text; list.appendChild(li); };
  line('Loading…');
  let res;
  try {
    res = await D.workEvents('build', id);
  } catch (e) {
    if (seq !== techHistorySeq || editingTicketId !== id) return;
    list.textContent = '';
    line(e && e.message === 'DEMO_READONLY' ? 'Not shown while demo data is on.' : 'Could not load the assignment history: ' + opsErrText(e));
    return;
  }
  if (seq !== techHistorySeq || editingTicketId !== id) return;
  const rows = Array.isArray(res) ? res
    : (res && Array.isArray(res.events)) ? res.events
    : (res && Array.isArray(res.rows)) ? res.rows : [];
  list.textContent = '';
  if (!rows.length) { line('Nothing yet.'); return; }
  const UI = window.NeoQcUI;
  rows.forEach(r => {
    if (!r) return;
    const li = document.createElement('li');
    const tm = document.createElement('time');
    tm.textContent = (UI && typeof UI.fmtDateTime === 'function') ? UI.fmtDateTime(r.at) : String(r.at || '');
    li.appendChild(tm);
    li.appendChild(document.createTextNode(String(r.body || r.kind || '')));
    list.appendChild(li);
  });
}

// The journey rail sits in the modal's non-scrolling header, so it is the one
// thing always in view — and it was five inert divs. The modal is ten panels
// totalling ~3,800px against an ~845px viewport, with no other navigation of any
// kind, so the technician scrolled the whole thing by hand every time.
let _tmjReachedIdx = 0;
function initJourneyNav() {
  const rail = document.getElementById('tmh-journey');
  if (!rail || rail.dataset.navBound) return;
  rail.dataset.navBound = '1';
  rail.addEventListener('click', (e) => {
    const step = e.target.closest('.tmj-step');
    if (!step || !step.dataset.target) return;
    const target = document.querySelector(step.dataset.target);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

// On open, land on the stage the build is ACTUALLY at. The header already
// computes and displays "you are at Assembly" and then dropped the technician at
// Basic Details, ~1,900px away, on every open of every ticket. Skipped for a new
// ticket, where the top of the form is genuinely the right place to start.
function scrollModalToCurrentStage() {
  const modal = document.getElementById('ticket-modal');
  const body = modal && modal.querySelector('.modal-body');
  if (!body || modal.classList.contains('is-new-ticket')) return;
  const steps = document.querySelectorAll('#tmh-journey .tmj-step');
  const step = steps[_tmjReachedIdx];
  if (!step || !step.dataset.target) return;
  const target = document.querySelector(step.dataset.target);
  if (!target || target.offsetParent === null) return;
  // After paint, or the modal has no layout yet and scrollIntoView is a no-op.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => target.scrollIntoView({ behavior: 'auto', block: 'start' }));
  });
}

function updateFormLockStates(buildPct) {
  const badge = document.getElementById('build-status-badge');
  badge.textContent = `${buildPct}% Complete`;

  const qcSect = document.getElementById('qc-testing-section');
  const diagSect = document.getElementById('diagnostics-section');
  const serialsSect = document.getElementById('serials-section');

  const lockStrict = !appState.settings.disableQcLock;
  const isLocked = buildPct < 100 && lockStrict;

  // `pointer-events: none` (the CSS lock) stops the MOUSE and nothing else, so
  // all eleven QC checkboxes stayed in the tab order behind an 85%-opaque
  // overlay. A technician — or a barcode scanner emitting Tab and Enter — could
  // tick "BIOS Updated" before assembly reached 100% and never see what they
  // had ticked, silently defeating the exact gate this product exists to
  // enforce. `inert` removes the subtree from the tab order AND from hit
  // testing in one step, so the gate now holds against the keyboard too.
  [qcSect, diagSect, serialsSect].forEach(sect => {
    if (!sect) return;
    sect.classList.toggle('locked', isLocked);
    sect.toggleAttribute('inert', isLocked);
  });

  refreshQcBadge();
}

function validateDiagnosticsThresholds() {
  const cpuMax = parseInt(appState.settings.cpuMaxTemp) || 85;
  const gpuMax = parseInt(appState.settings.gpuMaxTemp) || 80;
  // 1.23 — the SSD is held to its own speeds (rating or generation).
  const ssdMin = (typeof ssdMinimumsForForm === 'function') ? ssdMinimumsForForm() : null;
  // 1.23.2 — within 3% of the minimum meets it, the same margin as the report.
  const ssdTol = (window.NeoSsdSpec && window.NeoSsdSpec.TOLERANCE) || 0;
  const ssdReadMin = (ssdMin ? ssdMin.read : (parseInt(appState.settings.minSsdSpeed) || 3000)) * (1 - ssdTol);
  const ssdWriteMin = (ssdMin ? ssdMin.write : (parseInt(appState.settings.minSsdWrite) || 2500)) * (1 - ssdTol);
  const cbMin = parseInt(appState.settings.minCinebench) || 10000;
  const fmMin = parseInt(appState.settings.minFurmark) || 5000;

  const validateField = (elementId, isGreaterOrEqual, thresholdVal) => {
    const el = document.getElementById(elementId);
    if (!el) return;
    const val = parseFloat(el.value);
    el.classList.remove('diag-pass', 'diag-fail');
    if (el.value.trim() === '') return;
    if (isNaN(val)) {
      el.classList.add('diag-fail');
      return;
    }
    const passes = isGreaterOrEqual ? (val >= thresholdVal) : (val <= thresholdVal);
    if (passes) {
      el.classList.add('diag-pass');
    } else {
      el.classList.add('diag-fail');
    }
  };

  validateField('form-cpu-temp-max', false, cpuMax);
  validateField('form-gpu-temp-max', false, gpuMax);
  validateField('form-cinebench-score', true, cbMin);
  validateField('form-furmark-score', true, fmMin);
  validateField('form-ssd-read', true, ssdReadMin);
  validateField('form-ssd-write', true, ssdWriteMin);

  validateField('c-cpu-temp-max', false, cpuMax);
  validateField('c-gpu-temp-max', false, gpuMax);
  validateField('c-cinebench-score', true, cbMin);
  validateField('c-furmark-score', true, fmMin);
  validateField('c-ssd-read', true, ssdReadMin);
  validateField('c-ssd-write', true, ssdWriteMin);
}

function updateModalDiagnosticsStatus() {
  const statusBox = document.getElementById('modal-diagnostics-status');
  if (!statusBox) return;

  const hasHw = appState.settings.pathHwInfo || appState.settings.pathHwInfo === 'mock';
  const hasCb = appState.settings.pathCinebench || appState.settings.pathCinebench === 'mock';
  const hasFm = appState.settings.pathFurmark || appState.settings.pathFurmark === 'mock';

  // Check values in modal inputs
  const cpuAvg = document.getElementById('form-cpu-temp-avg').value;
  const cbScore = document.getElementById('form-cinebench-score').value;

  let hwStatus = hasHw ? "Ready" : "Not Configured";
  let cbStatus = hasCb ? "Ready" : "Not Configured";
  let fmStatus = hasFm ? "Ready" : "Not Configured";

  if (cpuAvg) hwStatus = "Calculated";
  if (cbScore) cbStatus = `Completed (${cbScore} pts)`;
  if (cpuAvg) fmStatus = "Completed";

  statusBox.innerHTML = `
    HWiNFO64: <strong style="color: ${hwStatus === 'Calculated' ? 'var(--status-completed)' : 'inherit'}">${hwStatus}</strong> | 
    Cinebench R23: <strong style="color: ${cbStatus.startsWith('Completed') ? 'var(--status-completed)' : 'inherit'}">${cbStatus}</strong> | 
    FurMark: <strong style="color: ${fmStatus === 'Completed' ? 'var(--status-completed)' : 'inherit'}">${fmStatus}</strong>
  `;
}

function setupFormCalculations() {
  // Auto average temps
  const cpuMin = document.getElementById('form-cpu-temp-min');
  const cpuMax = document.getElementById('form-cpu-temp-max');
  const cpuAvg = document.getElementById('form-cpu-temp-avg');

  const calcCpuAvg = () => {
    const minVal = parseFloat(cpuMin.value);
    const maxVal = parseFloat(cpuMax.value);
    if (!isNaN(minVal) && !isNaN(maxVal)) {
      cpuAvg.value = Math.round((minVal + maxVal) / 2);
    } else {
      cpuAvg.value = '';
    }
    updateModalDiagnosticsStatus();
    validateDiagnosticsThresholds();
  };
  cpuMin.addEventListener('input', calcCpuAvg);
  cpuMax.addEventListener('input', calcCpuAvg);

  const gpuMin = document.getElementById('form-gpu-temp-min');
  const gpuMax = document.getElementById('form-gpu-temp-max');
  const gpuAvg = document.getElementById('form-gpu-temp-avg');

  const calcGpuAvg = () => {
    const minVal = parseFloat(gpuMin.value);
    const maxVal = parseFloat(gpuMax.value);
    if (!isNaN(minVal) && !isNaN(maxVal)) {
      gpuAvg.value = Math.round((minVal + maxVal) / 2);
    } else {
      gpuAvg.value = '';
    }
    updateModalDiagnosticsStatus();
    validateDiagnosticsThresholds();
  };
  gpuMin.addEventListener('input', calcGpuAvg);
  gpuMax.addEventListener('input', calcGpuAvg);
  
  // Cinebench input trigger
  document.getElementById('form-cinebench-score').addEventListener('input', () => {
    updateModalDiagnosticsStatus();
    validateDiagnosticsThresholds();
  });

  // Watch other diagnostics fields
  const diagFields = [
    'form-furmark-score',
    'form-ssd-read',
    'form-ssd-write'
  ];
  diagFields.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', validateDiagnosticsThresholds);
    }
  });
}

// 1.16.1 — the automatic hardware read when a build is opened on the bench.
// It presses the bench's own "Detect hardware" (sys:detect-hw + the full
// inventory, then checkSpecsMatch against the invoice specs). Once per build
// per minute, only when the bench console is on screen and idle.
let benchAutoDetect = { id: null, at: 0, pending: false };
function scheduleBenchAutoDetect(ticketId) {
  if (!ticketId) return;
  if (benchAutoDetect.id === ticketId && Date.now() - benchAutoDetect.at < 60000) return;
  benchAutoDetect = { id: ticketId, at: Date.now(), pending: true };
  let tries = 0;
  const attempt = () => {
    const btn = document.getElementById('btn-client-detect-hw');
    const sel = document.getElementById('client-ticket-select');
    const scr = document.getElementById('client-screen');
    if (!btn || !sel || sel.value !== ticketId) return;
    if (!scr || !scr.classList.contains('active') || btn.disabled) {
      if (++tries < 12) setTimeout(attempt, 400);
      return;
    }
    btn.click();
  };
  setTimeout(attempt, 300);
}

function handleClientTicketSelect() {
  const selEl = document.getElementById('client-ticket-select');
  // 1.23 — the last guard: a locked build (typed ID, a jump from another
  // screen, coming back after a crash) is not opened on the bench.
  if (selEl && selEl.value) {
    const lt = appState.tickets.find(x => x.id === selEl.value);
    const lock = benchLockOf(lt);
    if (lock) {
      selEl.value = '';
      const typed = document.getElementById('client-ticket-input');
      if (typed) typed.value = '';
      explainBenchLock(lt, lock);
    }
  }
  const ticketId = selEl ? selEl.value : '';
  // 1.25 — a port test belongs to the build it was started on (before the probe
  // is let go below, so its screen is told too).
  if (portCertRunner && portCertRunner.ticketId !== ticketId) cancelPortTest();
  // 1.24 — a probe I connected to this build is picked up again (after a
  // reload, or coming back to it); another build lets go here only.
  if (window.NeoProbe) { window.NeoProbe.attachFor(ticketId || null).then(renderProbeStrip, renderProbeStrip); }
  renderProbeStrip();
  const submitBtn = document.getElementById('btn-client-submit');
  const detectHwBtn = document.getElementById('btn-client-detect-hw');
  const runDiagBtn = document.getElementById('btn-run-auto-diagnostics');
  const checkWinBtn = document.getElementById('btn-client-check-win');

  if (!ticketId) {
    if (submitBtn) submitBtn.disabled = true;
    if (detectHwBtn) detectHwBtn.disabled = true;
    if (runDiagBtn) runDiagBtn.disabled = true;
    if (checkWinBtn) checkWinBtn.disabled = true;
    
    // Clear UI target spec fields
    document.getElementById('c-target-mobo').textContent = '--';
    document.getElementById('c-target-cpu').textContent = '--';
    document.getElementById('c-target-gpu').textContent = '--';
    document.getElementById('c-target-ram').textContent = '--';
    document.getElementById('c-target-storage').textContent = '--';
    document.getElementById('c-target-cooler').textContent = '--';
    document.getElementById('c-target-psu').textContent = '--';
    document.getElementById('c-target-case').textContent = '--';
    
    // Clear detected fields
    document.getElementById('c-spec-mobo').textContent = 'Not detected';
    document.getElementById('c-spec-cpu').textContent = 'Not detected';
    document.getElementById('c-spec-gpu').textContent = 'Not detected';
    document.getElementById('c-spec-ram').textContent = 'Not detected';
    document.getElementById('c-spec-storage').textContent = 'Not detected';
    
    // Clear physical checklist
    document.getElementById('c-verify-cooler').checked = false;
    document.getElementById('c-verify-psu').checked = false;
    document.getElementById('c-verify-case').checked = false;
    
    detectedSpecs = null;
    const matchStatusEl = document.getElementById('specs-match-status');
    if (matchStatusEl) matchStatusEl.classList.add('hidden');
    // 1.23.2 — Neo Forge stays on the bench with no build picked (Run off).
    if (window.NeoForge) window.NeoForge.render();
    return;
  }

  const ticket = appState.tickets.find(t => t.id === ticketId);
  if (!ticket) return;

  if (submitBtn) submitBtn.disabled = false;
  if (detectHwBtn) detectHwBtn.disabled = false;
  // 1.23 — not while a test is running on this PC: a live update of the open
  // build (another PC saving it, or this PC's own save coming back) ran this
  // again and switched Run back on mid-test; pressing it wiped the running
  // test's console capture. The label follows the mode (Extreme included).
  if (runDiagBtn && !benchRunGoing()) {
    runDiagBtn.disabled = false;
    if (typeof clientStressMode !== 'undefined') runDiagBtn.textContent = stressModeLabel(clientStressMode);
  }
  if (checkWinBtn) checkWinBtn.disabled = false;
  if (typeof renderClientStressProgress === 'function') renderClientStressProgress();

  detectedSpecs = null;
  const matchStatusEl = document.getElementById('specs-match-status');
  if (matchStatusEl) matchStatusEl.classList.add('hidden');

  // Populate target specs (part codes stripped for display)
  const cleanSpec = (s) => (window.NeoQcMatcher && window.NeoQcMatcher.cleanName ? window.NeoQcMatcher.cleanName(s || '') : (s || '')) || '--';
  // Case-port certification list for THIS ticket (defaults on first open).
  if (ticket.diagnostics && Array.isArray(ticket.diagnostics.casePorts) && ticket.diagnostics.casePorts.length) {
    casePorts = ticket.diagnostics.casePorts;
    casePortsNote = 'Saved on this build.';
  } else {
    casePorts = portCertDefaultsFor(ticket);
  }
  renderCasePorts();
  try { renderMoboPorts(ticket.diagnostics && ticket.diagnostics.portScan); } catch (_) {}

  document.getElementById('c-target-mobo').textContent = cleanSpec(ticket.specs && ticket.specs.mobo);
  document.getElementById('c-target-cpu').textContent = cleanSpec(ticket.specs && ticket.specs.cpu);
  document.getElementById('c-target-gpu').textContent = cleanSpec(ticket.specs && ticket.specs.gpu);
  document.getElementById('c-target-ram').textContent = cleanSpec(ticket.specs && ticket.specs.ram) +
    ((ticket.specs && ticket.specs.ramSticks && ticket.specs.ramStickGB && window.NeoRamSpec)
      ? '  ·  ' + window.NeoRamSpec.text(ticket.specs.ramSticks, ticket.specs.ramStickGB) : '');
  document.getElementById('c-target-storage').textContent = cleanSpec(ticket.specs && ticket.specs.storage);
  
  let coolerText = '';
  if (ticket.specs && ticket.specs.coolerType) {
    if (ticket.specs.coolerType === 'stock') {
      coolerText = 'Stock';
    } else {
      coolerText = `${ticket.specs.coolerType.toUpperCase()} (${ticket.specs.coolerModel || ''})`;
    }
  }
  document.getElementById('c-target-cooler').textContent = coolerText || '--';
  document.getElementById('c-target-psu').textContent = (ticket.specs && ticket.specs.psu) || '--';
  document.getElementById('c-target-case').textContent = (ticket.specs && ticket.specs.case) || '--';

  // Load detected specs if they exist on the ticket
  if (ticket.detectedSpecs) {
    detectedSpecs = ticket.detectedSpecs;
    document.getElementById('c-spec-mobo').textContent = detectedSpecs.motherboard || 'Not detected';
    document.getElementById('c-spec-cpu').textContent = detectedSpecs.cpu || 'Not detected';
    document.getElementById('c-spec-gpu').textContent = detectedSpecs.dgpu || detectedSpecs.gpu || 'Not detected';
    document.getElementById('c-spec-ram').textContent = detectedSpecs.ram || 'Not detected';
    document.getElementById('c-spec-storage').textContent = detectedSpecs.storage || 'Not detected';
    
    // Check if specs match and display status
    checkSpecsMatch();
  } else {
    // Clear detected fields
    document.getElementById('c-spec-mobo').textContent = 'Not detected';
    document.getElementById('c-spec-cpu').textContent = 'Not detected';
    document.getElementById('c-spec-gpu').textContent = 'Not detected';
    document.getElementById('c-spec-ram').textContent = 'Not detected';
    document.getElementById('c-spec-storage').textContent = 'Not detected';
  }
  // 1.16.1 (owner): opening a build on the bench reads THIS PC's hardware
  // straight away and checks it against the build's invoice components (the
  // target column) — no need to press "Detect hardware" first.
  scheduleBenchAutoDetect(ticketId);

  // Load physical checklist state
  document.getElementById('c-verify-cooler').checked = !!(ticket.detectedSpecs && ticket.detectedSpecs.coolerVerified);
  document.getElementById('c-verify-psu').checked = !!(ticket.detectedSpecs && ticket.detectedSpecs.psuVerified);
  document.getElementById('c-verify-case').checked = !!(ticket.detectedSpecs && ticket.detectedSpecs.caseVerified);

  // Populate temps
  document.getElementById('c-cpu-temp-min').value = ticket.diagnostics.cpuTempMin || '';
  document.getElementById('c-cpu-temp-max').value = ticket.diagnostics.cpuTempMax || '';
  document.getElementById('c-cpu-temp-avg').value = ticket.diagnostics.cpuTempAvg || '';
  document.getElementById('c-gpu-temp-min').value = ticket.diagnostics.gpuTempMin || '';
  document.getElementById('c-gpu-temp-max').value = ticket.diagnostics.gpuTempMax || '';
  document.getElementById('c-gpu-temp-avg').value = ticket.diagnostics.gpuTempAvg || '';
  // v1.8.2 — restore the client HUD temp cards from saved diagnostics too.
  if (typeof updateTempBar === 'function') {
    updateTempBar('c-hud-cpu-temp-val', 'c-hud-cpu-temp-bar', ticket.diagnostics.cpuTempMax);
    updateTempBar('c-hud-gpu-temp-val', 'c-hud-gpu-temp-bar', ticket.diagnostics.gpuTempMax);
  }
  restoreHudFromDiagnostics('c-', ticket.diagnostics);

  // Populate benchmarks
  document.getElementById('c-cinebench-score').value = ticket.diagnostics.cinebench || '';
  document.getElementById('c-furmark-score').value = ticket.diagnostics.furmark || '';
  document.getElementById('c-ssd-read').value = ticket.diagnostics.ssdRead || '';
  document.getElementById('c-ssd-write').value = ticket.diagnostics.ssdWrite || '';
  
  detectedWinKey = (ticket.specs && ticket.specs.windowsKey) ? ticket.specs.windowsKey : '';
  detectedWinStatus = (ticket.specs && ticket.specs.windowsActivationState) ? ticket.specs.windowsActivationState : '';
  
  const clientWinKeyContainer = document.getElementById('client-win-key-container');
  const clientWinKey = document.getElementById('client-win-key');
  const clientWinStatus = document.getElementById('client-win-status');
  if (clientWinStatus) {
    if (detectedWinStatus === "Activated") {
      clientWinStatus.innerHTML = `Activation Status: <span class="badge green">🛡️ Activated</span>`;
      clientWinStatus.dataset.activated = "true";
    } else if (detectedWinStatus === "Not Activated") {
      clientWinStatus.innerHTML = `Activation Status: <span class="badge red">⚠️ Not Activated</span>`;
      clientWinStatus.dataset.activated = "false";
    } else {
      clientWinStatus.innerHTML = `Activation Status: <span class="badge">Unverified</span>`;
      clientWinStatus.dataset.activated = "false";
    }
  }
  if (clientWinKeyContainer && clientWinKey) {
    if (detectedWinKey) {
      clientWinKey.textContent = detectedWinKey;
      clientWinKeyContainer.classList.remove('hidden');
    } else {
      clientWinKeyContainer.classList.add('hidden');
      clientWinKey.textContent = '--';
    }
  }

  // Load port checking states from ticket's qcChecks
  const portUsb = !!(ticket.qcChecks && ticket.qcChecks.portUsb);
  const portVideo = !!(ticket.qcChecks && ticket.qcChecks.portVideo);
  const portAudio = !!(ticket.qcChecks && ticket.qcChecks.portAudio);

  // Update badges
  const setBadgeState = (badgeId, passed) => {
    const el = document.getElementById(badgeId);
    if (el) {
      el.textContent = passed ? 'Passed' : 'Pending';
      el.className = `badge ${passed ? 'green' : 'red'}`;
    }
  };
  setBadgeState('badge-port-usb', portUsb);
  setBadgeState('badge-port-video', portVideo);
  setBadgeState('badge-port-audio', portAudio);


  // Load status display depending on existing data
  const hasTemps = ticket.diagnostics.cpuTempAvg !== null;
  const hasCb = ticket.diagnostics.cinebench != null;   // undefined too, or it shows "Completed (undefined pts)"
  document.getElementById('c-diagnostics-status').innerHTML = `
    HWiNFO64: <strong style="color: ${hasTemps ? 'var(--status-completed)' : 'inherit'}">${hasTemps ? 'Calculated' : '[Idle]'}</strong> | 
    Cinebench R23: <strong style="color: ${hasCb ? 'var(--status-completed)' : 'inherit'}">${hasCb ? 'Completed (' + escapeHtmlLite(ticket.diagnostics.cinebench) + ' pts)' : '[Idle]'}</strong> | 
    FurMark: <strong style="color: ${hasTemps ? 'var(--status-completed)' : 'inherit'}">${hasTemps ? 'Completed' : '[Idle]'}</strong>
  `;
  validateDiagnosticsThresholds();
  // 1.21 — a test still running for this build (or one that finished while the
  // window was away) shows itself here; Neo Forge lists this build's tests.
  checkActiveBenchRun();
  if (window.NeoForge) window.NeoForge.render();
  if (diagPendingFinish && diagPendingFinish.ticketId === ticketId) takeFinishedRun(diagPendingFinish);
}

function setupClientFormCalculations() {
  const cpuMin = document.getElementById('c-cpu-temp-min');
  const cpuMax = document.getElementById('c-cpu-temp-max');
  const cpuAvg = document.getElementById('c-cpu-temp-avg');

  const calcCpuAvg = () => {
    const minVal = parseFloat(cpuMin.value);
    const maxVal = parseFloat(cpuMax.value);
    if (!isNaN(minVal) && !isNaN(maxVal)) {
      cpuAvg.value = Math.round((minVal + maxVal) / 2);
    } else {
      cpuAvg.value = '';
    }
    validateDiagnosticsThresholds();
  };
  cpuMin.addEventListener('input', calcCpuAvg);
  cpuMax.addEventListener('input', calcCpuAvg);

  const gpuMin = document.getElementById('c-gpu-temp-min');
  const gpuMax = document.getElementById('c-gpu-temp-max');
  const gpuAvg = document.getElementById('c-gpu-temp-avg');

  const calcGpuAvg = () => {
    const minVal = parseFloat(gpuMin.value);
    const maxVal = parseFloat(gpuMax.value);
    if (!isNaN(minVal) && !isNaN(maxVal)) {
      gpuAvg.value = Math.round((minVal + maxVal) / 2);
    } else {
      gpuAvg.value = '';
    }
    validateDiagnosticsThresholds();
  };
  gpuMin.addEventListener('input', calcGpuAvg);
  gpuMax.addEventListener('input', calcGpuAvg);

  // Watch other client diagnostics fields
  const clientDiagFields = [
    'c-cinebench-score',
    'c-furmark-score',
    'c-ssd-read',
    'c-ssd-write'
  ];
  clientDiagFields.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', validateDiagnosticsThresholds);
    }
  });
}

function setPortButtonState(btnId, isPassed) {
  const btn = document.getElementById(btnId);
  if (btn) {
    btn.dataset.checked = isPassed ? "true" : "false";
    if (isPassed) {
      btn.classList.add('passed');
    } else {
      btn.classList.remove('passed');
    }
  }
}

function updateSyncBadge(elementId, passed) {
  const el = document.getElementById(elementId);
  if (el) {
    el.textContent = passed ? 'Passed' : 'Pending';
    el.className = `badge ${passed ? 'green' : 'red'}`;
  }
}

// Replace every <span class="dr-inline-icon" data-icon="name"> placeholder with
// the shared SVG icon set (shared/icons.js) — static HTML can't call JS, so
// icons are injected once at startup.
function injectInlineIcons() {
  if (!window.NeoQcIcons) return;
  document.querySelectorAll('[data-icon]').forEach(el => {
    el.innerHTML = window.NeoQcIcons.iconSvg(el.getAttribute('data-icon'));
  });
}

// Update a port-card status pill (dr-pill classes from shared/diagnostics-tokens.css)
function setPortPill(type, status, label) {
  const badge = document.getElementById(`badge-port-${type}`);
  if (!badge) return;
  badge.className = `dr-pill dr-status-${status}`;
  badge.textContent = label;
}

// Persist the passive port-enumeration result into the selected ticket.
// qcChecks are ticked when Windows recognises at least one device of each type
// (a USB controller, a video output, an audio endpoint) — i.e. the ports the
// board exposes are alive and enumerated.
async function savePortScanResult(data) {
  const ticketId = document.getElementById('client-ticket-select').value;
  if (!ticketId) return;
  const index = appState.tickets.findIndex(t => t.id === ticketId);
  if (index === -1) return;
  const ticket = appState.tickets[index];

  if (!ticket.diagnostics) ticket.diagnostics = {};
  ticket.diagnostics.portScan = { ...data, ranAt: new Date().toISOString() };
  // Rear-I/O reference list sits beside the case-port certification so the two
  // are never mistaken for each other.
  try { renderMoboPorts(data); } catch (_) {}

  // Seeing a USB controller or a sound device proves nothing about the sockets
  // on the case, and ticking them here re-passed a USB port the case-port test
  // had failed (the NDLNZ9 problem again). The checks follow the evidence:
  // applyEvidenceChecks ticks USB/audio from the case-port test and video from
  // the outputs this scan found.
  applyEvidenceChecks(ticket);

  ticket.updatedAt = new Date().toISOString();
  appState.tickets[index] = ticket;
  await saveDatabase();
  await syncTicketToCloud(ticket);
}

// Port Checker v3 — passive enumeration.
// The shop just needs to know what Windows recognises: USB controllers and
// their generations (2.0 / 3.x / USB4 / Type-C), the video outputs actually in
// use (HDMI / DisplayPort / DVI), and the audio controllers + endpoints. One
// scan, no plug-in dance.
function setupPortsChecker() {
  function setBadge(type, status, label) {
    const badge = document.getElementById(`badge-port-${type}`);
    if (badge) { badge.className = `dr-pill dr-status-${status}`; badge.textContent = label; }
  }

  // USB / GPU / audio names come from the hardware and can be set by any USB
  // stick: never insert them unescaped, even if diagnostics-render.js is missing.
  const esc = (s) => (window.NeoQcDiagnosticsRender ? window.NeoQcDiagnosticsRender.esc(s) : escapeHtmlLite(s == null ? '' : s));

  function renderPortEnum(data) {
    const section = (title, rows) =>
      `<div class="dr-muted" style="margin-top:8px;font-weight:600;">${esc(title)}</div>` +
      (rows.length ? `<div class="dr-list">${rows.join('')}</div>`
                   : `<div class="dr-list-item dr-muted">None detected.</div>`);
    const item = (a, b) =>
      `<div class="dr-list-item"><span>${esc(a)}</span>${b != null ? `<span class="dr-muted">${esc(b)}</span>` : ''}</div>`;

    const usb = (data.usbControllers || []).map(c => item(c.name, c.generation));
    const usbDev = (data.usbDevices || []).length
      ? `<div class="dr-list-item dr-muted">${data.usbDeviceCount} connected USB device(s): ${(data.usbDevices || []).slice(0, 6).map(esc).join(', ')}${(data.usbDevices || []).length > 6 ? '…' : ''}</div>`
      : `<div class="dr-list-item dr-muted">No external USB peripherals currently connected.</div>`;
    const gpus = (data.gpus || []).map(g => item(g.name, [g.vramMB ? g.vramMB + ' MB' : null, g.resolution].filter(Boolean).join(' · ')));
    const outs = (data.videoOutputs || []).map(o => item(o.connection, o.monitor || null));
    const aud = (data.audioControllers || []).map(a => item(a.name, a.status));
    const ep = (data.audioEndpoints || []).map(e => item(e, null));

    return section('USB Host Controllers', usb) + usbDev +
           section('Graphics Adapters', gpus) +
           section('Active Video Outputs', outs) +
           section('Audio Controllers', aud) +
           section('Audio Endpoints (jacks / devices)', ep);
  }

  const scanBtn = document.getElementById('btn-scan-ports');
  if (scanBtn) {
    scanBtn.addEventListener('click', async () => {
      const ticketId = document.getElementById('client-ticket-select').value;
      if (!ticketId) { showToast('Please select a ticket first before scanning ports.', 'warning'); return; }
      const resultsEl = document.getElementById('port-enum-results');
      scanBtn.disabled = true;
      setBadge('enum', 'unverified', 'Scanning…');
      if (resultsEl) resultsEl.innerHTML = '<div class="dr-muted" style="padding:6px 0;">Enumerating USB, video and audio…</div>';
      try {
        const res = await benchInvoke('sys:enumerate-ports');   // 1.24 — the probe's ports when one is connected
        if (!res.ok) {
          setBadge('enum', 'unverified', 'Scan failed');
          if (resultsEl) resultsEl.innerHTML = `<div class="dr-list-item" style="color:var(--dr-status-fail);">Could not enumerate ports — ${esc(res.error || 'unknown error')}.</div>`;
          appendConsoleLine('c-console-box', `[PORT] Enumeration failed: ${res.error || 'unknown'}.`);
          return;
        }
        const d = res.data || {};
        if (resultsEl) resultsEl.innerHTML = renderPortEnum(d);
        const usbGens = [...new Set((d.usbControllers || []).map(c => c.generation))];
        setBadge('enum', 'pass', `${(d.usbControllers || []).length} USB · ${(d.videoOutputs || []).length} video · ${(d.audioEndpoints || []).length} audio`);
        appendConsoleLine('c-console-box',
          `[PORT] Recognised: ${(d.usbControllers || []).length} USB controller(s) [${usbGens.join(', ')}], ` +
          `${(d.videoOutputs || []).length} video output(s), ${(d.audioEndpoints || []).length} audio endpoint(s).`);
        await savePortScanResult(d);
      } catch (e) {
        setBadge('enum', 'unverified', 'Scan error');
        if (resultsEl) resultsEl.innerHTML = `<div class="dr-list-item" style="color:var(--dr-status-fail);">Error: ${esc(e.message)}</div>`;
      } finally {
        scanBtn.disabled = false;
      }
    });
  }
}

// Save ticket form data
// 1.23 — one save at a time. A double-click on Save (or a second click while a
// slow upload was still going) ran the whole save twice: on a new ticket the
// form's id is still empty, so the second run made a second build.
let ticketSaveBusy = false;
async function handleTicketFormSubmit(e) {
  e.preventDefault();
  if (ticketSaveBusy) return;
  ticketSaveBusy = true;
  const btn = document.getElementById('btn-save-ticket');
  if (btn) btn.disabled = true;
  try {
    await saveTicketForm(e);
  } finally {
    ticketSaveBusy = false;
    if (btn) btn.disabled = false;
  }
}

async function saveTicketForm(e) {
  e.preventDefault();
  // 1.23 — the save checks too (a form left open across a sign-in change).
  if (!canEditBuildForm()) { showToast('Only the QC team can change a build ticket.', 'warning'); return; }
  // 1.22 — a timer still running when the ticket is saved (and closed).
  if (editingTicketId && !(await buildTimerGuard('save'))) return;
  // 1.23 — the build changed on another PC while this form was open (the
  // banner): saving puts this form over those changes (a bench's results,
  // say), so ask. It used to save over them without a word.
  const conflictBanner = document.getElementById('ticket-conflict-banner');
  if (editingTicketId && conflictBanner && !conflictBanner.classList.contains('hidden')) {
    const go = await showConfirm('This build was changed on another PC while you had it open.\n\nSaving now puts what is in this form over those changes. To keep them, press Cancel, then Reload form on the banner.',
      { title: 'Changed on another PC', okText: 'Save mine anyway', danger: true });
    if (!go) return;
  }

  // The form is `novalidate` (native HTML5 required-field validation silently
  // refuses to submit when a required field isn't focusable — e.g. empty specs
  // you intend to fill when parts arrive — with no message, which read as
  // "new tickets can't be created"). We validate here instead, clearly, and
  // only block on the genuinely-essential customer name. Specs can be added
  // later over the ticket's lifecycle (that's the whole awaiting-parts flow).
  const _custName = (document.getElementById('form-customer-name').value || '').trim();
  if (!_custName) {
    showToast('Please enter a customer name to create the ticket.', 'warning');
    document.getElementById('form-customer-name').focus();
    return;
  }
  // 1.14.1 — the customer's mobile: the customer website opens the build with
  // its last 4 digits. Required for a new build; an older build may stay
  // without one until someone adds it.
  const _phoneCheck = checkCustomerPhoneField(!document.getElementById('form-ticket-id').value);
  if (_phoneCheck.error) {
    showToast(_phoneCheck.error, 'warning');
    document.getElementById('form-customer-phone').focus();
    return;
  }

  try {
  const id = document.getElementById('form-ticket-id').value || 't_' + Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
  const createdAt = document.getElementById('form-created-at').value || new Date().toISOString();
  
  const ticketType = document.getElementById('form-ticket-type').value;
  const customerName = document.getElementById('form-customer-name').value;
  const deadlineVal = document.getElementById('form-deadline').value;
  // The field is this PC's time; it is saved as the moment it means.
  let deadline;
  const rawDeadline = deadlineVal ? new Date(deadlineVal) : null;
  // An existing build's deadline is changed by QC leads only. The field holds
  // minutes, so an untouched one must not cut the seconds off the saved value.
  const beforeEdit = editingTicketId ? appState.tickets.find(t => t.id === editingTicketId) : null;
  if (rawDeadline && !isNaN(rawDeadline.getTime())) deadline = rawDeadline.toISOString();
  else if (beforeEdit && beforeEdit.deadline) deadline = beforeEdit.deadline;   // a cleared field keeps the old one
  else {
    // 1.23 — an empty deadline used to be saved as "now": the build was overdue
    // the moment it was made.
    showToast('Set the deadline before saving.', 'warning');
    const f = document.getElementById('form-deadline');
    if (f && !f.disabled) f.focus();
    return;
  }
  if (beforeEdit && beforeEdit.deadline && (!hasQcRole('lead') || formatDateTimeLocal(beforeEdit.deadline) === deadlineVal)) deadline = beforeEdit.deadline;
  // v1.11 — who builds it is SERVER-OWNED (the work queue). Saving the form
  // never changes it: technician and the queue/offer fields are carried from
  // the ticket as it stands (refreshed from the server), and a new build has
  // none yet — it goes to the build queue right after its first upload.
  const isNewTicket = !editingTicketId;

  const missingComponentsToggle = document.getElementById('form-missing-components-toggle').checked;
  // Serialize the multi-part array. Store as JSON string so the existing
  // TEXT column in Supabase carries it without a migration; loaders handle
  // both new (array/JSON) and legacy (plain string) shapes.
  const missingComponents = (missingComponentsToggle && awaitingComponentsList.length)
    ? JSON.stringify(awaitingComponentsList)
    : '';

  const existingTicket = editingTicketId ? appState.tickets.find(t => t.id === editingTicketId) : null;
  const oldQc = existingTicket ? (existingTicket.qcChecks || {}) : {};
  const oldDiag = existingTicket ? (existingTicket.diagnostics || {}) : {};

  const buildChecks = {
    cpuRamSsd: document.getElementById('check-cpu-ram-ssd').checked,
    moboCase: document.getElementById('check-mobo-case').checked,
    cooler: document.getElementById('check-cooler').checked,
    cables: document.getElementById('check-cables').checked,
    posted: document.getElementById('check-posted').checked
  };

  const qcChecks = {
    ...oldQc,
    physCabinet: document.getElementById('qc-phys-cabinet').checked,
    physMobo: document.getElementById('qc-phys-motherboard').checked,
    physRam: document.getElementById('qc-phys-ram').checked,
    physScrews: document.getElementById('qc-phys-screws').checked,
    softWindows: document.getElementById('qc-soft-windows').checked,
    softDrivers: document.getElementById('qc-soft-drivers').checked,
    softBios: document.getElementById('qc-soft-bios').checked,
    portUsb: document.getElementById('qc-port-usb').checked,
    portVideo: document.getElementById('qc-port-video').checked,
    portAudio: document.getElementById('qc-port-audio').checked,
    portWifi: document.getElementById('qc-port-wifi').checked
  };

  const diagnostics = {
    ...oldDiag,
    cpuTempMin: parseFloat(document.getElementById('form-cpu-temp-min').value) || null,
    cpuTempMax: parseFloat(document.getElementById('form-cpu-temp-max').value) || null,
    cpuTempAvg: parseFloat(document.getElementById('form-cpu-temp-avg').value) || null,
    gpuTempMin: parseFloat(document.getElementById('form-gpu-temp-min').value) || null,
    gpuTempMax: parseFloat(document.getElementById('form-gpu-temp-max').value) || null,
    gpuTempAvg: parseFloat(document.getElementById('form-gpu-temp-avg').value) || null,
    cinebench: parseFloat(document.getElementById('form-cinebench-score').value) || null,
    furmark: parseFloat(document.getElementById('form-furmark-score').value) || null,
    ssdRead: parseFloat(document.getElementById('form-ssd-read').value) || null,
    ssdWrite: parseFloat(document.getElementById('form-ssd-write').value) || null,
    rivalConfigId: ""
  };

  const serials = {
    motherboard: document.getElementById('serial-motherboard').value,
    ram: document.getElementById('serial-ram').value,
    gpu: document.getElementById('serial-gpu').value,
    ssd: document.getElementById('serial-ssd').value,
    cabinet: document.getElementById('serial-cabinet').value
  };
  // 1.12.5 — CPU, PSU and cooler have no hidden legacy input, so their scans
  // never reached this map: ticket search and the duplicate-serial check could
  // not see them. Take them straight from Component Verification.
  CV_COMPONENTS.forEach(c => {
    if (!c.legacy) serials[c.key] = String((cvState[c.key] || {}).scan || '').trim();
  });

  // Determine current status
  let status = 'awaiting';
  const isBuildComplete = buildChecks.cpuRamSsd && buildChecks.moboCase && buildChecks.cooler && buildChecks.cables && buildChecks.posted;
  
  if (isBuildComplete) {
    status = 'waiting_qc';
    const isQcComplete = qcChecks.physCabinet && qcChecks.physMobo && qcChecks.physRam && qcChecks.physScrews &&
                         qcChecks.softWindows && qcChecks.softDrivers && qcChecks.softBios &&
                         qcChecks.portUsb && qcChecks.portVideo && qcChecks.portAudio && qcChecks.portWifi;

    // Completion gate: the tech signing off on every QC checkbox IS the
    // intent-of-user signal. Do not hold completion hostage to diagnostic
    // sampling — iGPU-only builds have no FurMark → gpuTempAvg stays null,
    // and AMD sensor names can defeat the temp regex on some boards. Diag
    // values are still saved when present; they just no longer gate the
    // completion status. Fixed 2026-07-14: field-reported tickets that
    // clearly said 100% + 100% weren't moving to the Completed column.
    // 1.16.1 (owner): QC is complete only when the QC person has finished the
    // stress testing — for as long as she wants — and pressed "I have tortured
    // this PC enough". Ticking every QC box no longer finishes the build; it
    // waits in QC testing until that sign-off (which moves it, once saved and
    // synced: see finishBuildAfterSignOff).
    if (isQcComplete && existingTicket && existingTicket.stressSignedOff) {
      status = 'completed';
    } else if (isQcComplete || qcChecks.physCabinet || diagnostics.cpuTempAvg !== null) {
      status = 'qc_testing';
    }
  } else if (missingComponentsToggle) {
    status = 'awaiting';
  } else {
    status = 'building';
  }

  const updatedTicket = {
    id,
    createdAt,
    type: ticketType,
    customerName,
    // Normalised digits with the country code (shared/service-catalog.js
    // normPhone); kept as it was when the field is left empty.
    customerPhone: _phoneCheck.phone || (existingTicket && existingTicket.customerPhone) || '',
    deadline,
    missingComponentsToggle,
    missingComponents,
    buildChecks,
    qcChecks,
    diagnostics,
    serials,
    status,
    // v1.11 — a re-save of a finished build keeps its completion date (the
    // warranty runs from it); it used to be re-stamped on every save.
    completedAt: status === 'completed'
      ? ((existingTicket && existingTicket.status === 'completed' && existingTicket.completedAt) || new Date().toISOString())
      : null
  };
  // Server-owned (the work queue): carried as they stand, never set here.
  SERVER_OWNED_TICKET_FIELDS.forEach(k => {
    updatedTicket[k] = existingTicket && existingTicket[k] !== undefined ? existingTicket[k] : null;
  });
  if (!updatedTicket.technician) updatedTicket.technician = existingTicket ? (existingTicket.technician || '') : '';
  if (!Array.isArray(updatedTicket.declinedEmails)) updatedTicket.declinedEmails = [];
  if (existingTicket && existingTicket.cloudSynced) updatedTicket.cloudSynced = true;

  const specMobo = document.getElementById('form-spec-mobo').value;
  const specCpu = document.getElementById('form-spec-cpu').value;
  const specGpu = document.getElementById('form-spec-gpu').value;
  const specRam = document.getElementById('form-spec-ram').value;
  const specStorage = document.getElementById('form-spec-storage').value;
  const specPsu = document.getElementById('form-spec-psu').value;
  const specCase = document.getElementById('form-spec-case').value;
  
  const coolerTypeRadio = document.querySelector('input[name="form-spec-cooler-type"]:checked');
  const specCoolerType = coolerTypeRadio ? coolerTypeRadio.value : 'stock';
  const specCoolerModel = specCoolerType !== 'stock' ? document.getElementById('form-spec-cooler-model').value : 'Stock Cooler';

  // Read specs directly from the modal UI fields
  const detectedCpuVal = document.getElementById('modal-spec-cpu').textContent;
  const detectedIgpuVal = document.getElementById('modal-spec-igpu').textContent;
  const detectedGpuVal = document.getElementById('modal-spec-gpu').textContent;
  const detectedRamVal = document.getElementById('modal-spec-ram').textContent;
  const detectedStorageVal = document.getElementById('modal-spec-storage').textContent;

  updatedTicket.specs = {
    mobo: specMobo,
    cpu: specCpu,
    gpu: specGpu,
    ram: specRam,
    // 1.12.5 — how many sticks and the size of each (null when not known).
    ramSticks: readRamSticksField('form-spec-ram-sticks', 8),
    ramStickGB: readRamSticksField('form-spec-ram-gb', 256),
    storage: specStorage,
    coolerType: specCoolerType,
    coolerModel: specCoolerModel,
    psu: specPsu,
    case: specCase,
    os: 'Windows',
    windowsKey: document.getElementById('modal-activation-key').textContent === '--' ? (existingTicket && existingTicket.specs ? (existingTicket.specs.windowsKey || '') : '') : document.getElementById('modal-activation-key').textContent,
    windowsActivationState: document.getElementById('modal-activation-status').textContent === 'Unverified' ? (existingTicket && existingTicket.specs ? (existingTicket.specs.windowsActivationState || 'Unverified') : 'Unverified') : document.getElementById('modal-activation-status').textContent
  };
  // 1.23 — what the shops say about this SSD, kept while it is still the drive.
  {
    const onl = ssdOnlineFor(specStorage) ||
      (existingTicket && existingTicket.specs && existingTicket.specs.__ssdSpec && existingTicket.specs.__ssdSpec.name === String(specStorage || '').trim() ? existingTicket.specs.__ssdSpec : null);
    if (onl) updatedTicket.specs.__ssdSpec = onl;
  }
  // 1.23 — the Bench's spec-check override (Ctrl+Alt+G) is not on this form: keep it.
  if (existingTicket && existingTicket.specs && existingTicket.specs.__specOverride) updatedTicket.specs.__specOverride = existingTicket.specs.__specOverride;

  // Persist per-category prices captured during autocomplete pick, so the
  // internal build value / tier still works when the ticket is reopened.
  // (The printed QC report no longer shows prices.) Structure mirrors the
  // form field IDs → normalised category keys. Preserves existing prices when an old ticket
  // is re-saved without re-picking (edit didn't touch that field).
  var fieldToCat = {
    'form-spec-cpu':'cpu', 'form-spec-gpu':'gpu', 'form-spec-ram':'ram',
    'form-spec-storage':'storage', 'form-spec-psu':'psu',
    'form-spec-mobo':'motherboard', 'form-spec-cooler-model':'cooler',
    'form-spec-case':'case'
  };
  var storedPrices = (existingTicket && existingTicket.specPrices) ? Object.assign({}, existingTicket.specPrices) : {};
  Object.keys(fieldToCat).forEach(function (fid) {
    var m = specFieldMatches[fid];
    if (m && m.priceInr != null) storedPrices[fieldToCat[fid]] = m.priceInr;
  });
  updatedTicket.specPrices = storedPrices;
  // Nested copy inside specs so cross-machine Supabase sync carries it too
  // without needing a new `spec_prices` column on the tickets table.
  updatedTicket.specs.__prices = storedPrices;

  // Component condition / damage report. Stored on the ticket AND mirrored into
  // specs.__damaged so the JSONB specs column carries it cross-machine (no
  // schema change). Empty array when nothing is flagged.
  updatedTicket.damagedComponents = damagedComponentsList.slice();
  updatedTicket.specs.__damaged = damagedComponentsList.slice();

  // v2.0.0 — sales-exec owner + build priority/tier. Nested in specs (JSONB) so
  // cross-machine sync carries it without a schema change. Tier is derived from
  // the priority level and is internal-only (never displayed to staff).
  {
    const seEl = document.getElementById('form-sales-exec');
    const impEl = document.getElementById('form-build-importance');
    const importance = (impEl && impEl.value) || 'light';
    updatedTicket.specs.__build = {
      salesExec: (seEl && seEl.value) || (existingTicket && existingTicket.specs && existingTicket.specs.__build && existingTicket.specs.__build.salesExec) || '',
      importance: importance,
      tier: BUILD_TIER_BY_IMPORTANCE[importance] || 1
    };
  }

  // v2.0.0 Chunk B — component verification (invoice serial vs scan + box
  // condition) and the assembly build timer. Nested in specs (JSONB) so
  // cross-machine sync carries it with no schema change.
  {
    const verify = {
      invoiceSerials: invoiceSerials || {},
      components: cvState || {},
      buildStartedAt: buildTimerState.startedAt,
      buildFinishedAt: buildTimerState.finishedAt,
      buildPausedMs: buildTimerState.pausedMs || 0,
      buildPausedAt: buildTimerState.pausedAt || null,
      buildDurationMs: (buildTimerState.startedAt && buildTimerState.finishedAt)
        ? buildTimerElapsed() : null
    };
    // Derived summary the report/dashboard can read without recomputing.
    let matched = 0, mismatched = 0, scanned = 0;
    Object.keys(verify.components).forEach(k => {
      const scan = normSerial(verify.components[k] && verify.components[k].scan);
      if (!scan) return;
      scanned++;
      const inv = invoiceSerialList(verify.invoiceSerials[k]);
      if (inv.length) { (inv.indexOf(scan) !== -1) ? matched++ : mismatched++; }
    });
    verify.summary = { scanned, matched, mismatched };
    updatedTicket.specs.__verify = verify;
    // v1.9.7 — procurement incoming-check record (part#/serial + checklist).
    updatedTicket.specs.__procurement = {
      components: procState.components || {},
      received: !!procState.received,
      undamaged: !!procState.undamaged,
      matches: !!procState.matches
    };
  }

  // v1.4.9 — detected specs are merged PER FIELD, never gated on CPU alone.
  // The old logic threw away the entire panel when the CPU probe failed
  // ("Failed to detect") even if GPU/RAM/storage detected fine — that's why
  // detected specs vanished after Update Ticket. Placeholder strings are
  // never saved as hardware, a fresh real reading wins, and an old reading
  // is kept when the new probe failed.
  const realDetVal = v => {
    const s = (v == null ? '' : String(v)).trim();
    return (s && s !== '--' && s !== 'Not detected' && s !== 'Failed to detect' && s !== 'None') ? s : '';
  };
  {
    const prev = (existingTicket && existingTicket.detectedSpecs) || {};
    const fresh = adminDetectedSpecs || {};
    const pick = (a, b) => realDetVal(a) || realDetVal(b) || '';
    // v1.9.8 DATA-LOSS FIX — start from the PREVIOUS object so every key this form
    // does NOT own survives an admin "Update Ticket". The old code rebuilt
    // detectedSpecs from a fixed key list, which silently destroyed `inventory`
    // (the full make / model / part-number / serial capture from hw_inventory.ps1)
    // and `capturedAt` on every save — that is why the "Hardware Inventory & Serial
    // Numbers" panel and the report's inventory section kept going empty.
    const merged = Object.assign({}, prev);
    merged.cpu     = pick(fresh.cpu, prev.cpu || detectedCpuVal);
    merged.igpu    = pick(fresh.igpu, prev.igpu || detectedIgpuVal) || 'None';
    merged.gpu     = pick(fresh.dgpu || fresh.gpu, prev.gpu || detectedGpuVal);
    merged.ram     = pick(fresh.ram, prev.ram || detectedRamVal);
    merged.storage = pick(fresh.storage, prev.storage || detectedStorageVal);
    // Keep BOTH spellings: `mobo` is what this form has always written, while the
    // detect probe and the inventory use `motherboard`. Mirroring them stops the
    // board name being lost when a ticket round-trips through either path.
    merged.motherboard = pick(fresh.motherboard, prev.motherboard || prev.mobo);
    merged.mobo    = merged.motherboard;
    merged.coolerVerified = !!prev.coolerVerified;
    merged.psuVerified = !!prev.psuVerified;
    merged.caseVerified = !!prev.caseVerified;
    if (fresh.inventory) merged.inventory = fresh.inventory;   // a fresh capture wins
    const hasAnything = merged.cpu || merged.gpu || merged.ram || merged.storage || merged.motherboard || merged.inventory || (merged.igpu && merged.igpu !== 'None');
    if (hasAnything) {
      updatedTicket.detectedSpecs = merged;
      // Mirror into specs.__detected so the JSONB specs column carries it
      // cross-machine even if this ticket reaches Supabase through a path
      // other than syncTicketToCloud (same pattern as __prices/__damaged).
      updatedTicket.specs.__detected = merged;
    } else if (existingTicket && existingTicket.detectedSpecs) {
      updatedTicket.detectedSpecs = existingTicket.detectedSpecs;
      updatedTicket.specs.__detected = existingTicket.detectedSpecs;
    }
  }

  // v1.8.2 — customer-supplied parts must ALWAYS persist, independent of
  // whether hardware detection ran (the previous code only saved them inside
  // the has-detected-specs branch, so ticking a part on a fresh ticket was
  // silently dropped on save).
  updatedTicket.customerSupplied = readCustomerSuppliedFromForm();
  updatedTicket.specs.__customerSupplied = updatedTicket.customerSupplied;

  // 1.23 — the Windows box and the activation state are separate: the box says
  // a person looked at Windows; the state is what a real check read (Auto-
  // Detect here, or the Bench's activation check, which also tick the box when
  // it reads Activated). Ticking the box used to write "Activated" (and
  // unticking "Not Activated"), so the QC report could print an activation
  // nobody checked: the box is needed before the Bench even opens the build.

  // Preserve existing event log from diagnostics
  if (existingTicket && existingTicket.diagnostics && existingTicket.diagnostics.eventLog) {
    updatedTicket.diagnostics.eventLog = existingTicket.diagnostics.eventLog;
  }

  // === EVENT LOG ENTRIES ===
  // 1.19: the history names the person, not the shop.
  // 1.22 — the person (name, else email) and the PC, never the shop's name.
  const techName = benchActor();
  if (!editingTicketId) {
    // New ticket creation
    addEventLog(updatedTicket, `Ticket created for ${customerName} (${ticketType === 'build' ? 'New PC Build' : 'Service Repair'})`, techName);
  } else {
    // Detect changes vs existing ticket
    if (existingTicket) {
      if (existingTicket.status !== updatedTicket.status) {
        const oldLabel = getStatusLabelText(existingTicket.status);
        const newLabel = getStatusLabelText(updatedTicket.status);
        addEventLog(updatedTicket, `Status changed: "${oldLabel}" → "${newLabel}"`, techName);
      }
      // v1.11 — technician changes are the work queue's (its history is in
      // the ticket's "Queue history"); a save never changes the technician.
      // Compared as instants: the server writes '+00:00' and this PC '.000Z', and
      // the text difference logged a "Deadline changed" on nearly every save.
      if (tsMs(existingTicket.deadline) !== tsMs(updatedTicket.deadline)) {
        const oldDate = formatDateShort(existingTicket.deadline);
        const newDate = formatDateShort(updatedTicket.deadline);
        addEventLog(updatedTicket, `Deadline changed: ${oldDate} → ${newDate}`, techName);
      }
      if (!existingTicket.missingComponentsToggle && updatedTicket.missingComponentsToggle && updatedTicket.missingComponents) {
        addEventLog(updatedTicket, `Awaiting parts: "${formatMissingComponentsHuman(updatedTicket.missingComponents)}"`, techName);
      } else if (existingTicket.missingComponentsToggle && !updatedTicket.missingComponentsToggle) {
        addEventLog(updatedTicket, `Parts constraint resolved — all components received`, techName);
      }
      // Log diagnostic completion if data newly added
      const oldDiagHasCb = existingTicket.diagnostics && existingTicket.diagnostics.cinebench;
      const newDiagHasCb = updatedTicket.diagnostics && updatedTicket.diagnostics.cinebench;
      if (!oldDiagHasCb && newDiagHasCb) {
        addEventLog(updatedTicket, `Benchmark recorded: Cinebench R23 = ${updatedTicket.diagnostics.cinebench} pts`, techName);
      }
    }
  }

  // v1.9.8 DATA-LOSS FIX — carry stress-test state across an admin save. This
  // handler REPLACES the ticket object wholesale (appState.tickets[index] =
  // updatedTicket below) and the form owns none of these fields, so every
  // "Update Ticket" reset stress progress to zero and wiped the technician's
  // sign-off — which is why an opened ticket kept claiming stress testing was
  // still unsigned. existingTicket is the live appState object, so a sign-off or
  // run recorded during this modal session is picked up here.
  if (existingTicket) {
    updatedTicket.stressRuns = existingTicket.stressRuns || 0;
    updatedTicket.stressSignedOff = !!existingTicket.stressSignedOff;
    updatedTicket.stressSignedOffAt = existingTicket.stressSignedOffAt || null;
    // v1.11 — the rest of what the form does not own. Without these, the
    // upload's `else delete diagPayload.__reportOverrides` wiped God-Mode
    // report overrides on every admin save, and the stress time/log were
    // dropped until the next pull.
    updatedTicket.stressTotalSec = existingTicket.stressTotalSec || 0;
    updatedTicket.stressLog = Array.isArray(existingTicket.stressLog) ? existingTicket.stressLog : [];
    updatedTicket.reportOverrides = existingTicket.reportOverrides || null;
  }

  updatedTicket.updatedAt = new Date().toISOString();

  if (editingTicketId) {
    const index = appState.tickets.findIndex(t => t.id === editingTicketId);
    if (index === -1) appState.tickets.push(updatedTicket);
    else appState.tickets[index] = updatedTicket;
  } else {
    appState.tickets.push(updatedTicket);
    // 1.12.3: a new build is not sent to a queue; the Builds desk assigns it.
  }

  // 1.12.5 — the technician picked in the ticket, sent once the build is up.
  const pickEl = document.getElementById('form-tech-pick');
  const curTech = String((existingTicket && existingTicket.technicianEmail) || '').trim().toLowerCase();
  let pickedTech = pickEl && !pickEl.classList.contains('hidden') ? String(pickEl.value || '').trim().toLowerCase() : '';
  if (pickedTech === curTech) pickedTech = '';   // unchanged

  await saveDatabase();
  const uploaded = await syncTicketToCloud(updatedTicket);
  // 1.23 — a save that finishes the build counts only once it has synced.
  let finishHeld = false;
  if (!uploaded && updatedTicket.status === 'completed' && !(existingTicket && existingTicket.status === 'completed')) {
    holdUnsyncedFinish(updatedTicket, null);
    try { await saveDatabase(); } catch (e) { /* the held state shows anyway */ }
    finishHeld = true;
  }
  {
    const bc = updatedTicket.buildChecks || {}, qc = updatedTicket.qcChecks || {};
    activity('ticket-save', `Saved build ${ticketCode(updatedTicket.id)} (${updatedTicket.customerName || 'no name'}) — ${updatedTicket.status}`, {
      status: updatedTicket.status, synced: !!uploaded,
      assembly: Object.keys(bc).filter(k => bc[k]).length + '/' + Object.keys(bc).length,
      qc: Object.keys(qc).filter(k => qc[k]).length + '/' + Object.keys(qc).length,
      timer: (updatedTicket.specs && updatedTicket.specs.__verify && updatedTicket.specs.__verify.buildStartedAt)
        ? (updatedTicket.specs.__verify.buildFinishedAt ? 'stopped' : 'running') : 'not started'
    }, updatedTicket.id);
  }
  document.getElementById('ticket-modal').classList.remove('active');
  editingTicketId = null;
  ticketFormDirty = false;
  hideConflictBanner();
  renderDashboard();
  notifyBuildsChanged();

  if (isNewTicket) {
    showToast(uploaded
      ? (pickedTech ? '✓ Ticket created.' : '✓ Ticket created — the Builds desk assigns a technician.')
      : '✓ Ticket created on this PC. It reaches the cloud once the connection is back.', uploaded ? 'success' : 'warning', uploaded ? 5000 : 9000);
  } else {
    showToast(uploaded ? '✓ Ticket saved.'
      : isPracticeTicket(updatedTicket) ? '✓ Practice build saved on this PC only. Practice builds never go to the cloud.'
      : finishHeld ? 'Saved on this PC, but it could not reach the cloud, so the build stays in active builds. Save it again once the connection is back.'
      : '✓ Saved on this PC, but it could not reach the cloud. Save it again once the connection is back.', uploaded ? 'success' : 'warning', uploaded ? 5000 : 9000);
  }
  if (pickedTech) assignPickedTech(updatedTicket.id, pickedTech, uploaded, curTech);
  } catch (err) {
    // Never fail silently — surface the reason so a save problem is visible.
    console.error('Ticket save failed:', err);
    showToast('Could not save the ticket: ' + (err && err.message ? err.message : err), 'error', 8000);
  }
}

// Duplicate Serial checking
function verifyFieldDuplicate(field) {
  if (!field) return;
  const val = field.value.trim();
  field.classList.remove('duplicate-err');

  if (val.length < 3) return;

  const isDuplicate = appState.tickets.some(t => {
    if (t.id === editingTicketId) return false;
    return t.serials && Object.values(t.serials).some(s => s && s.trim() === val);
  });

  if (isDuplicate) {
    field.classList.add('duplicate-err');
  }
}

function setupSerialVerification() {
  const fields = document.querySelectorAll('.serial-field');
  fields.forEach(field => {
    field.addEventListener('input', (e) => {
      verifyFieldDuplicate(e.target);
    });
  });
}

// ==========================================================================
// TESTING CLIENT PORTAL LOGIC
// ==========================================================================
let detectedSpecs = null;
let detectedWinKey = '';
// Key the technician typed during Windows setup, verified against this PC's
// real activation record. Used when Windows itself no longer holds the key.
let winKeyEnteredByTech = '';

// v1.5.1 — Windows product key panel.
//
// Ground truth: SoftwareLicensingProduct.PartialProductKey (the last 5 chars)
// is ALWAYS this machine's real activating key. The full key is only present
// on disk when a DigitalProductId blob decodes to something whose last-5
// matches that. When a tech installs via "I don't have a product key", Windows
// stores a shared GENERIC key instead — the same on every PC — and typing a
// real key later does not always rewrite it. In that case the full key is
// simply not on the machine, so we ask the technician to record it and verify
// their entry against the last-5. That gives a real, auditable key→customer
// record instead of printing a placeholder.
function renderWinKeyPanel(kd, productKey) {
  const container = document.getElementById('client-win-key-container');
  const valEl = document.getElementById('client-win-key');
  if (!container || !valEl) return;
  container.classList.remove('hidden');

  const partial = kd.partialKey || '';
  let note = document.getElementById('client-win-key-note');
  if (!note && container.parentNode) {
    note = document.createElement('div');
    note.id = 'client-win-key-note';
    container.parentNode.appendChild(note);
  }

  if (kd.keyRecoverable && productKey) {
    valEl.textContent = productKey;
    valEl.style.color = '';
    if (note) {
      note.style.cssText = 'margin-top:6px;padding:8px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.4);border-radius:6px;font-size:0.72rem;color:#10b981;';
      note.textContent = '✓ Verified against this PC\'s activation record (ends ' + partial + '). This is the key that activated this installation.';
    }
    const entry = document.getElementById('winkey-entry-wrap');
    if (entry) entry.remove();
    return;
  }

  // Not recoverable — never present the decoded/generic key as the real one.
  valEl.textContent = partial ? ('•••••-•••••-•••••-•••••-' + partial) : 'Not recoverable';
  valEl.style.color = '#d97706';
  if (note) {
    note.style.cssText = 'margin-top:6px;padding:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);border-radius:6px;font-size:0.72rem;color:#b45309;';
    note.textContent = 'Windows does not store the full key on this PC (installed with "I don\'t have a product key", so the registry holds a shared generic key). Only the last 5 characters are real: ' +
      (partial || 'unknown') + '. Type the key you used below — it will be checked against those last 5 and saved to the ticket.';
  }

  // Technician key entry + live verification against the real last-5.
  let wrap = document.getElementById('winkey-entry-wrap');
  if (!wrap && container.parentNode) {
    wrap = document.createElement('div');
    wrap.id = 'winkey-entry-wrap';
    wrap.style.cssText = 'margin-top:8px;display:flex;flex-direction:column;gap:6px;';
    wrap.innerHTML =
      '<label style="font-size:0.72rem;font-weight:700;color:var(--text-muted);">KEY USED TO ACTIVATE (record for this customer)</label>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
      '<input id="winkey-entry" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" maxlength="29" autocomplete="off" ' +
      'style="flex:1 1 260px;min-width:0;font-family:\'JetBrains Mono\',monospace;text-transform:uppercase;letter-spacing:0.08em;padding:8px 10px;border-radius:6px;border:1px solid var(--glass-border);background:var(--glass-bg);color:var(--text-dark);outline:none;">' +
      '</div><div id="winkey-entry-status" style="font-size:0.72rem;min-height:14px;"></div>';
    container.parentNode.appendChild(wrap);

    const input = wrap.querySelector('#winkey-entry');
    const status = wrap.querySelector('#winkey-entry-status');
    input.value = winKeyEnteredByTech || '';
    input.addEventListener('input', () => {
      let v = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 25);
      input.value = (v.match(/.{1,5}/g) || []).join('-');
      const clean = v;
      const realLast5 = (partial || '').toUpperCase();
      if (clean.length < 25) {
        status.textContent = clean.length ? 'Keep typing… (' + clean.length + '/25)' : '';
        status.style.color = 'var(--text-muted)';
        winKeyEnteredByTech = ''; detectedWinKey = '';
      } else if (!realLast5) {
        status.textContent = 'Saved (no activation record available to verify against).';
        status.style.color = '#d97706';
        winKeyEnteredByTech = input.value; detectedWinKey = input.value;
      } else if (clean.slice(-5) === realLast5) {
        status.textContent = '✓ Verified — matches this PC\'s activation record (' + realLast5 + ').';
        status.style.color = '#10b981';
        winKeyEnteredByTech = input.value; detectedWinKey = input.value;
      } else {
        status.textContent = '✗ Does not match this PC — Windows says the key ends in ' + realLast5 + '. Check you typed the right one.';
        status.style.color = '#ef4444';
        winKeyEnteredByTech = ''; detectedWinKey = '';
      }
      if (typeof checkClientFormReady === 'function') checkClientFormReady();
    });
  }
}
let detectedWinStatus = '';
let parsedTemps = null;
let parsedCinebench = null;
let parsedDiskSpeeds = null;

async function setupClientMode() {
  // Automated Stress Test Execution (Client Portal)
  document.getElementById('btn-run-auto-diagnostics').addEventListener('click', async () => {
    await executeDiagnosticsWorkflow(false);
  });

  // Trigger system specs detection
  // Physical-verification ticks re-evaluate the match rows live (v1.4.9)
  ['c-verify-cooler', 'c-verify-psu', 'c-verify-case'].forEach(id => {
    const box = document.getElementById(id);
    if (box) box.addEventListener('change', () => { checkSpecsMatch(); checkClientFormReady(); });
  });

  document.getElementById('btn-client-detect-hw').addEventListener('click', async () => {
    const btn = document.getElementById('btn-client-detect-hw');
    const oldText = btn.textContent;
    btn.textContent = "🔍 Detecting hardware...";
    btn.disabled = true;

    try {
      detectedSpecs = await benchInvoke('sys:detect-hw');   // 1.24 — over a probe when one is connected
      // 1.16.1 — detection can come back empty (no WMI answer): say so, never throw.
      if (!detectedSpecs || typeof detectedSpecs !== 'object') {
        detectedSpecs = { cpu: 'Failed to detect', gpu: 'None', igpu: 'None', dgpu: 'None', ram: 'Failed to detect', storage: 'Failed to detect', motherboard: 'Failed to detect' };
      }

      // v1.5.1 — full inventory (brand / model / part no. / SERIAL per part).
      // Attached to detectedSpecs so it rides the existing sync path
      // (specs.__detected) straight to the admin ticket and the QC report.
      try {
        btn.textContent = '🔍 Reading full hardware inventory…';
        const inv = await benchInvoke('sys:hw-inventory');
        if (inv && inv.ok && inv.data) {
          detectedSpecs.inventory = inv.data;
        } else if (inv && inv.error) {
          console.warn('hw inventory unavailable:', inv.error);
        }
      } catch (e) { console.warn('hw inventory failed:', e && e.message); }
      
      document.getElementById('c-spec-mobo').textContent = detectedSpecs.motherboard || "Failed to detect";
      document.getElementById('c-spec-cpu').textContent = detectedSpecs.cpu || "Failed to detect";
      const igpuEl = document.getElementById('c-spec-igpu');
      if (igpuEl) igpuEl.textContent = detectedSpecs.igpu || "None";
      document.getElementById('c-spec-gpu').textContent = detectedSpecs.dgpu || "None";
      document.getElementById('c-spec-ram').textContent = detectedSpecs.ram || "Failed to detect";
      document.getElementById('c-spec-storage').textContent = detectedSpecs.storage || "Failed to detect";

      btn.textContent = "🔍 Hardware Specs Detected";
      btn.classList.add('secondary-btn');
      btn.classList.remove('primary-pink-btn');

      checkClientFormReady();
      checkSpecsMatch();
      if (benchAutoDetect.pending) {
        benchAutoDetect.pending = false;
        try {
          const t = (appState.tickets || []).find(x => x && x.id === document.getElementById('client-ticket-select').value);
          const B = window.NeoBenchMatch;
          const r = t && B && typeof B.compare === 'function' ? B.compare(detectedSpecs, t.specs || {}) : null;
          if (r && r.match === false) {
            showToast('This PC does not match the invoice: ' + r.mismatches.map(m => m.part.toUpperCase() + ' here is ' + m.here).join('; ') + '. Check before testing.', 'warning', 9000);
          } else {
            showToast('This PC was read and checked against the build’s invoice components.', 'success', 4000);
          }
        } catch (e) { /* the chips still show the result */ }
      }
    } catch (err) {
      console.error("Client specs detection error:", err);
      showToast("Specs detection failed: " + err.message, 'error', 8000);
    } finally {
      btn.disabled = false;
      if (btn.textContent === "🔍 Detecting hardware..." || /Reading full hardware inventory/.test(btn.textContent)) {
        btn.textContent = oldText;
      }
      if (benchAutoDetect.pending) benchAutoDetect.pending = false;
    }
  });

  // Windows Activation Check
  document.getElementById('btn-client-check-win').addEventListener('click', async () => {
    const winStatusBox = document.getElementById('client-win-status');
    const winKeyContainer = document.getElementById('client-win-key-container');
    const winKeyVal = document.getElementById('client-win-key');
    
    winStatusBox.innerHTML = `Activation Status: <span class="badge">Running check...</span>`;
    if (winKeyContainer) winKeyContainer.classList.add('hidden');

    const result = await benchInvoke('sys:check-win');   // 1.24 — the probe's Windows when one is connected
    if (result.activated) {
      winStatusBox.innerHTML = `Activation Status: <span class="badge green">🛡️ Activated</span>`;
      winStatusBox.dataset.activated = "true";
      detectedWinStatus = "Activated";
    } else {
      winStatusBox.innerHTML = `Activation Status: <span class="badge red">⚠️ Not Activated</span>`;
      winStatusBox.dataset.activated = "false";
      detectedWinStatus = "Not Activated";
    }
    
    // v1.5.1 — a key is only shown AS the customer's key when the probe
    // verified it against Windows' own activation record (last-5 ==
    // SoftwareLicensingProduct.PartialProductKey). Otherwise we say so and let
    // the technician record the key they actually typed, verified against that
    // same last-5. No generic/unverified key is ever presented as real.
    const kd = result.keyDetail || {};
    renderWinKeyPanel(kd, result.productKey);
    if (kd.keyRecoverable && result.productKey) {
      detectedWinKey = result.productKey;
    } else {
      detectedWinKey = winKeyEnteredByTech || '';
    }

    checkClientFormReady();
  });

  // Submit client results
  document.getElementById('btn-client-submit').addEventListener('click', async () => {
    const ticketId = document.getElementById('client-ticket-select').value;
    if (!ticketId) return;

    const index = appState.tickets.findIndex(t => t.id === ticketId);
    if (index === -1) return;

    const t = appState.tickets[index];

    // Ensure specs object exists
    if (!t.specs) {
      t.specs = {
        mobo: '',
        cpu: '',
        gpu: '',
        ram: '',
        storage: '',
        coolerType: 'stock',
        coolerModel: '',
        psu: '',
        case: ''
      };
    }

    // Populate detected specs in t.detectedSpecs (NOT t.specs)
    if (!t.detectedSpecs) {
      t.detectedSpecs = {};
    }
    if (detectedSpecs) {
      t.detectedSpecs.cpu = detectedSpecs.cpu;
      t.detectedSpecs.igpu = detectedSpecs.igpu || 'None';
      t.detectedSpecs.gpu = detectedSpecs.dgpu || 'None';
      t.detectedSpecs.ram = detectedSpecs.ram;
      t.detectedSpecs.storage = detectedSpecs.storage;
      t.detectedSpecs.motherboard = detectedSpecs.motherboard || '';
      // Full per-part inventory (serials / part numbers / brands). Kept on the
      // ticket so the admin panel and QC report can prove exactly which
      // physical hardware shipped.
      if (detectedSpecs.inventory) t.detectedSpecs.inventory = detectedSpecs.inventory;
    }

    // Populate physical checks verified status
    t.detectedSpecs.coolerVerified = document.getElementById('c-verify-cooler').checked;
    t.detectedSpecs.psuVerified = document.getElementById('c-verify-psu').checked;
    t.detectedSpecs.caseVerified = document.getElementById('c-verify-case').checked;

    t.specs.os = 'Windows';
    t.specs.windowsKey = detectedWinKey || t.specs.windowsKey || '';
    t.specs.windowsActivationState = detectedWinStatus || t.specs.windowsActivationState || '';

    // Windows activation update
    const winStatusBox = document.getElementById('client-win-status');
    if (winStatusBox.dataset.activated === "true") {
      t.qcChecks.softWindows = true;
      t.specs.windowsActivationState = "Activated";
    } else {
      t.qcChecks.softWindows = false;
      if (detectedWinStatus === "Not Activated") {
        t.specs.windowsActivationState = "Not Activated";
      }
    }

    // Populate diagnostics from inputs
    t.diagnostics.cpuTempMin = parseFloat(document.getElementById('c-cpu-temp-min').value) || null;
    t.diagnostics.cpuTempMax = parseFloat(document.getElementById('c-cpu-temp-max').value) || null;
    t.diagnostics.cpuTempAvg = parseFloat(document.getElementById('c-cpu-temp-avg').value) || null;
    
    t.diagnostics.gpuTempMin = parseFloat(document.getElementById('c-gpu-temp-min').value) || null;
    t.diagnostics.gpuTempMax = parseFloat(document.getElementById('c-gpu-temp-max').value) || null;
    t.diagnostics.gpuTempAvg = parseFloat(document.getElementById('c-gpu-temp-avg').value) || null;

    t.diagnostics.cinebench = parseFloat(document.getElementById('c-cinebench-score').value) || null;
    t.diagnostics.furmark = parseFloat(document.getElementById('c-furmark-score').value) || null;
    t.diagnostics.ssdRead = parseFloat(document.getElementById('c-ssd-read').value) || null;
    t.diagnostics.ssdWrite = parseFloat(document.getElementById('c-ssd-write').value) || null;
    t.diagnostics.rivalConfigId = "";

    // 1.22 — checks are ticked only on evidence (applyEvidenceChecks). This
    // used to tick seven checklist items whenever a CPU temperature was in,
    // so ticket NDLNZ9's report said 13/13 while its front USB-C port had
    // failed and nobody had looked at the BIOS or the Wi-Fi antenna.
    applyEvidenceChecks(t);

    // Status: the one finish rule (readyToFinish). This used to finish a build
    // on 3 of the 11 QC checks and none of the assembly checks, and stamped a
    // new completedAt each time. A finished build stays finished while every
    // check still holds; a check the new evidence fails puts it back in QC
    // testing, as before. A new finish counts only once it syncs (below).
    const wasDone = t.status === 'completed';
    const prevCompletedAt = t.completedAt || null;
    const finishes = readyToFinish(t);
    t.status = finishes ? 'completed' : 'qc_testing';
    if (finishes) t.completedAt = t.completedAt || new Date().toISOString();
    const newlyFinished = finishes && !wasDone;

    // Add event log entry for client diagnostics submission
    if (t.diagnostics.cinebench) {
      addEventLog(t, `Client diagnostics submitted: Cinebench R23 = ${t.diagnostics.cinebench} pts, CPU Avg = ${t.diagnostics.cpuTempAvg}°C, GPU Avg = ${t.diagnostics.gpuTempAvg}°C`, benchActor());
    }

    t.updatedAt = new Date().toISOString();
    appState.tickets[index] = t;
    await saveDatabase();

    // Show sync-in-progress state — block navigation until confirmed
    const submitBtn = document.getElementById('btn-client-submit');
    const syncStatus = document.getElementById('client-sync-status');
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '⏳ Syncing to cloud...'; }
    if (syncStatus) { syncStatus.textContent = '⏳ Uploading diagnostic data to cloud — please wait...'; syncStatus.className = 'client-sync-status syncing'; syncStatus.classList.remove('hidden'); }

    // 1.12.4 — syncTicketToCloud answers false (it never throws) when the
    // server refuses the write; that used to show "synced successfully".
    let syncOk = false;
    try {
      syncOk = (await syncTicketToCloud(t)) === true;
    } catch(e) {
      syncOk = false;
    }

    if (syncOk && finishes) delete t.finishUnsynced;
    if (!syncOk && newlyFinished) {
      holdUnsyncedFinish(t, prevCompletedAt);
      try { await saveDatabase(); } catch (e) { /* the held state shows anyway */ }
    }

    if (syncOk) {
      if (syncStatus) { syncStatus.textContent = '✓ All data synced to cloud successfully. Safe to close or uninstall.'; syncStatus.className = 'client-sync-status success'; }
      if (submitBtn) { submitBtn.textContent = '✓ Synced'; }
      setTimeout(() => {
        // Back to the bench board (v1.10: there is no mode selector to return to).
        switchScreen('client');
      }, 1800);
    } else {
      if (syncStatus) { syncStatus.textContent = '✕ Cloud sync failed — data saved locally.' + (newlyFinished ? ' The build stays in active builds until it syncs.' : '') + ' Retry or check your network connection.'; syncStatus.className = 'client-sync-status error'; }
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '🔄 Retry Sync'; }
    }
  });

  // Client comparison value sync event listeners removed (Rival comparison omitted)

  // Setup client temperature averaging calculations
  setupClientFormCalculations();
  setupPortsChecker();
}

function getHwInfoStats(content) {
  if (!content) return null;
  const lines = content.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  if (lines.length < 2) return null;

  // Auto-detect delimiter (, or ;)
  let delimiter = ',';
  let testLine = lines[0];
  for (let i = 0; i < Math.min(lines.length, 5); i++) {
    if (lines[i].includes(';') || lines[i].includes(',')) {
      testLine = lines[i];
      break;
    }
  }
  const commas = (testLine.match(/,/g) || []).length;
  const semicolons = (testLine.match(/;/g) || []).length;
  if (semicolons > commas) {
    delimiter = ';';
  }

  // Find the header row dynamically (skipping blank/metadata lines)
  let headerLineIndex = 0;
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const line = lines[i];
    const lower = line.toLowerCase();
    if ((line.includes('Date') || line.includes('Time')) && (lower.includes('cpu') || lower.includes('gpu'))) {
      headerLineIndex = i;
      break;
    }
  }

  const headers = lines[headerLineIndex].split(delimiter).map(h => h.replace(/"/g, '').trim());
  
  // Find indices for CPU and GPU Temperature columns (Case-Insensitive matching)
  let cpuIdx = headers.findIndex(h => {
    const lower = h.toLowerCase();
    return lower.includes('cpu (tctl/tdie)') || 
           lower.includes('cpu package') || 
           lower.includes('cpu [°c]') || 
           lower.includes('cpu die (average)') || 
           lower.includes('core max') || 
           lower.includes('cpu core') ||
           lower.includes('cpu temp') ||
           lower.includes('cpu temperature');
  });

  let gpuIdx = headers.findIndex(h => {
    const lower = h.toLowerCase();
    return lower.includes('gpu temperature') || 
           lower.includes('gpu core') || 
           lower.includes('gpu [°c]') || 
           lower.includes('gpu temp') ||
           lower.includes('gpu thermal diode');
  });

  // Fallbacks
  if (cpuIdx === -1) cpuIdx = headers.findIndex(h => h.toLowerCase().includes('cpu') && (h.includes('°C') || h.toLowerCase().includes('temp') || h.toLowerCase().includes('tctl')));
  if (gpuIdx === -1) gpuIdx = headers.findIndex(h => h.toLowerCase().includes('gpu') && (h.includes('°C') || h.toLowerCase().includes('temp') || h.toLowerCase().includes('core')));

  if (cpuIdx === -1 && gpuIdx === -1) return null;

  let cpuVals = [];
  let gpuVals = [];

  for (let i = headerLineIndex + 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const cols = lines[i].split(delimiter);
    
    if (cpuIdx !== -1 && cols[cpuIdx]) {
      const v = parseFloat(cols[cpuIdx].replace(/"/g, '').trim());
      if (!isNaN(v)) cpuVals.push(v);
    }
    if (gpuIdx !== -1 && cols[gpuIdx]) {
      const v = parseFloat(cols[gpuIdx].replace(/"/g, '').trim());
      if (!isNaN(v)) gpuVals.push(v);
    }
  }

  const getStats = (arr) => {
    if (arr.length === 0) return { min: 0, max: 0, avg: 0 };
    const min = Math.min(...arr);
    const max = Math.max(...arr);
    const sum = arr.reduce((a, b) => a + b, 0);
    const avg = Math.round(sum / arr.length);
    return { min: Math.round(min), max: Math.round(max), avg };
  };

  return {
    cpu: getStats(cpuVals),
    gpu: getStats(gpuVals)
  };
}

function checkClientFormReady() {
  const ticketId = document.getElementById('client-ticket-select').value;
  const submitBtn = document.getElementById('btn-client-submit');
  const syncStatus = document.getElementById('client-sync-status');
  if (ticketId) {
    submitBtn.removeAttribute('disabled');
    submitBtn.textContent = '💾 Sync & Save';
    if (syncStatus) syncStatus.classList.add('hidden');
  } else {
    submitBtn.setAttribute('disabled', 'true');
  }
}

// ==========================================================================
// PRINTING REPORTS MAPPING (A4 Layout Integration)
// ==========================================================================
// The three-page report populate logic lives in print-render.js
// (NeoQcPrintRender) — deliberately Electron-free so the report layout can be
// developed and visually tested in a plain browser harness
// (report-harness.html). This wrapper just injects the app-side state.
// What the last report said at the bottom (QC APPROVED / QC FAILED / …).
function lastReportStamp() { const el = document.getElementById('print-stamp-box'); return el ? el.textContent.trim() : null; }

function populatePrintFields(ticket) {
  // Returns true only when the report was actually populated — callers MUST
  // abort printing otherwise. v1.3.0 silently printed the empty "--" skeleton
  // when NeoQcPrintRender was missing (the Electron UMD gotcha); an unusable
  // report must never reach paper/PDF quietly again.
  if (!window.NeoQcPrintRender) {
    showToast('Report renderer failed to load (print-render.js) — cannot generate the QC report. Please report this to the developer.', 'error', 10000);
    return false;
  }
  try {
    window.NeoQcPrintRender.populate(
      ticket,
      (appState && appState.settings) || {}
    );
    return true;
  } catch (e) {
    console.error('Report populate failed:', e);
    showToast('Report generation failed: ' + e.message, 'error', 8000);
    return false;
  }
}

// v1.8.0 — the ticket as the REPORT sees it: God-Mode overrides (admin,
// Ctrl+Alt+W) merged over diagnostics. Overrides live on the ticket
// (diagnostics.__reportOverrides via sync) for the shop's own audit trail.
function reportEffectiveTicket(ticket) {
  const ov = ticket.reportOverrides;
  if (!ov || !Object.keys(ov).length) return ticket;
  const eff = JSON.parse(JSON.stringify(ticket));
  eff.diagnostics = Object.assign({}, eff.diagnostics || {}, ov);
  // 1.22 — the report trusts an owner's corrected GPU figures as they are.
  eff.__overridden = Object.keys(ov);
  return eff;
}

async function triggerPrintReport(ticketId, shouldPrint = true) {
  const ticket = appState.tickets.find(t => t.id === ticketId);
  if (!ticket) return;

  if (!populatePrintFields(reportEffectiveTicket(ticket))) return; // never print an unpopulated skeleton

  // Execute print in main Electron window
  if (shouldPrint) {
    activity('report', `Printed the QC report of ${ticketCode(ticket.id)} (${ticket.customerName || ''}): ${lastReportStamp() || '—'}`, null, ticket.id);
    ipcRenderer.invoke('sys:print');
  }
}

async function triggerSavePdf(ticketId) {
  const ticket = appState.tickets.find(t => t.id === ticketId);
  if (!ticket) return;

  if (!populatePrintFields(reportEffectiveTicket(ticket))) return; // never save an unpopulated skeleton

  // Save PDF filename
  const cleanName = ticket.customerName.replace(/[^a-z0-9]/gi, '_').toLowerCase();
  const defaultFilename = `QC_Report_${cleanName}_${ticket.id.slice(-6)}.pdf`;

  const result = await ipcRenderer.invoke('sys:print-pdf', defaultFilename);
  if (result.success) {
    activity('report', `Saved the QC report of ${ticketCode(ticket.id)} (${ticket.customerName || ''}) as a PDF: ${lastReportStamp() || '—'}`, { file: String(result.filePath || '').split(/[\\/]/).pop() }, ticket.id);
    window.neoPdfSaved(result.filePath, `PDF report saved to:\n${result.filePath}`);
  } else if (result.error !== 'Cancelled') {
    showToast(`Failed to save PDF: ${result.error}`, 'error', 8000);
  }
}

// ==========================================================================
// SETTINGS SCREEN ACTIONS
// ==========================================================================
// The cloud database address and key (Settings → Advanced). 1.19.1: only the
// owner (tier 5) unlocks them, with their own PIN, checked by the server and
// never stored. The old box asked for a password written in this file, in
// window.prompt(), which Electron does not have, so it never opened.
let isAdminUnlocked = false;
const ADMIN_FIELDS = ['settings-supabase-url', 'settings-supabase-key', 'btn-toggle-key-visibility', 'btn-test-db-connection'];
function isOwnerSignedIn() { return !!(currentProfile && Number(currentProfile.tier) >= 5); }

function paintAdminLock() {
  const lockBadge = document.getElementById('admin-lock-badge');
  const unlockPrompt = document.getElementById('admin-unlock-prompt');
  const sensitiveFields = document.getElementById('admin-sensitive-fields');
  const unlockBtn = document.getElementById('btn-unlock-admin');
  const note = document.getElementById('admin-unlock-note');
  if (lockBadge) {
    lockBadge.textContent = isAdminUnlocked ? 'Unlocked' : 'Locked';
    lockBadge.className = isAdminUnlocked ? 'badge green' : 'badge red';
  }
  if (unlockPrompt) unlockPrompt.classList.toggle('hidden', isAdminUnlocked);
  if (sensitiveFields) sensitiveFields.classList.toggle('hidden', !isAdminUnlocked);
  if (unlockBtn) unlockBtn.classList.toggle('hidden', !isOwnerSignedIn());
  if (note) note.classList.toggle('hidden', isOwnerSignedIn());
  ADMIN_FIELDS.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (isAdminUnlocked) el.removeAttribute('disabled'); else el.setAttribute('disabled', 'true');
  });
}

function resetAdminLockState() {
  isAdminUnlocked = false;
  paintAdminLock();
  setDbStatus('', '');
  const keyInput = document.getElementById('settings-supabase-key');
  if (keyInput) keyInput.type = 'password';
  const toggleBtn = document.getElementById('btn-toggle-key-visibility');
  if (toggleBtn) toggleBtn.textContent = '👁️';
}

async function unlockAdminSettings() {
  const u = window.NeoQcUI;
  const me = currentProfile;
  if (!isOwnerSignedIn() || !u || !u.dialog) { showToast('Only the owner can unlock this.', 'warning'); return; }
  const ok = await u.dialog({
    title: 'Unlock the database settings',
    sub: me.email,
    okText: 'Unlock',
    body: '<label class="ops-field"><span>Your PIN</span><input type="password" id="admin-unlock-pin" autocomplete="current-password" maxlength="72"></label>' +
      '<p class="cd-muted" style="margin-top: 12px;">It is checked with the server and not kept. The settings lock again when you close Settings.</p>',
    onOk: async (root) => {
      const pin = root.querySelector('#admin-unlock-pin');
      const v = pin.value;
      if (!v) return 'Type your PIN.';
      if (!supabaseClient || !supabaseClient.auth) return 'Not connected. Try again when you are online.';
      let r;
      try { r = await supabaseClient.auth.signInWithPassword({ email: me.email, password: v }); } catch (e) { r = { error: e }; }
      pin.value = '';
      if (!r || r.error || !r.data || !r.data.user) {
        pin.focus();
        return /invalid|credentials/i.test(String(r && r.error && r.error.message)) ? 'That PIN is not right.' : 'Could not check the PIN. Try again.';
      }
      // Signed out, or someone else signed in, while the box was open.
      if (!isOwnerSignedIn() || currentProfile.id !== me.id || r.data.user.id !== me.id) return 'Sign in again, then unlock.';
    }
  });
  if (!ok || !isOwnerSignedIn()) return;
  isAdminUnlocked = true;
  paintAdminLock();
  const f = document.getElementById('settings-supabase-url');
  if (f) f.focus();
}

// ── checking a database address and key before it is kept ─────────────────
function setDbStatus(text, tone) {
  const el = document.getElementById('db-connection-status');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = tone === 'ok' ? 'var(--nt-success-text)' : tone === 'bad' ? 'var(--nt-danger-text)' : 'var(--text-muted)';
}
// '' when the address and key reach Neo Service's database, else why not.
async function checkDatabase(url, key) {
  if (!url || !key) return 'Fill in both the address and the key.';
  let u;
  try { u = new URL(url); } catch (e) { return 'That address is not a valid link.'; }
  if (u.protocol !== 'https:') return 'The address must start with https://';
  if (u.pathname !== '/' || u.search || u.hash) return 'Use only the address, with nothing after it: ' + u.origin;
  const ask = async (path) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 10000);
    try { return await fetch(u.origin + path, { headers: { apikey: key }, signal: c.signal, cache: 'no-store' }); }
    finally { clearTimeout(t); }
  };
  try {
    const auth = await ask('/auth/v1/settings');
    if (auth.status === 401 || auth.status === 403) return 'The address answers, but the key is not right.';
    if (!auth.ok) return 'That address is not a Supabase project (it answered ' + auth.status + ').';
    const table = await ask('/rest/v1/component_prices?select=sku&limit=1');
    if (table.status === 404) return 'It is a Supabase project, but not the Neo OS database.';
    if (!table.ok && table.status !== 401 && table.status !== 403) return 'The database answered ' + table.status + '. Try again.';
  } catch (e) { return 'Could not reach that address. Check it and the connection.'; }
  return '';
}
async function testDbConnection() {
  const btn = document.getElementById('btn-test-db-connection');
  const url = document.getElementById('settings-supabase-url').value.trim();
  const key = document.getElementById('settings-supabase-key').value.trim();
  if (btn) btn.disabled = true;
  setDbStatus('Checking…', '');
  const why = await checkDatabase(url, key);
  if (btn) btn.disabled = !isAdminUnlocked;
  setDbStatus(why || 'Connected.', why ? 'bad' : 'ok');
}

function openSettingsModal() {
  const modal = document.getElementById('settings-modal');
  resetAdminLockState();
  // v1.11 — the per-PC "Technicians" list is gone: technicians claim builds
  // from the Queue, and people are managed in Settings → General → People.

  document.getElementById('settings-supabase-url').value = currentServer().url;
  document.getElementById('settings-supabase-key').value = currentServer().anonKey;
  document.getElementById('settings-db-source').textContent = hasOwnServer()
    ? 'Set by hand on this PC, so it will not follow a move. To use the shared address again, clear both boxes and save.'
    : 'This PC uses the shared address, the same as every other PC.';
  document.getElementById('settings-path-hwinfo').value = appState.settings.pathHwInfo || '';
  document.getElementById('settings-path-cinebench').value = appState.settings.pathCinebench || '';
  document.getElementById('settings-path-furmark').value = appState.settings.pathFurmark || '';
  document.getElementById('settings-path-prime95').value = appState.settings.pathPrime95 || '';
  document.getElementById('settings-path-ssd-utility').value = appState.settings.pathSsdUtility || '';
  document.getElementById('settings-auto-detect-hw').checked = !!appState.settings.autoDetectHw;

  // Populate new general settings
  document.getElementById('settings-shop-name').value = appState.settings.shopName || '';
  document.getElementById('settings-contact-info').value = appState.settings.contactInfo || '';
  renderAppearanceSettings();
  document.getElementById('settings-sound-enabled').checked = !!appState.settings.soundEnabled;
  document.getElementById('settings-disable-qc-lock').checked = !!appState.settings.disableQcLock;

  document.getElementById('settings-sort-by').value = appState.settings.sortBy || 'deadline';

  // Populate thresholds
  document.getElementById('settings-cpu-max-temp').value = appState.settings.cpuMaxTemp || 85;
  document.getElementById('settings-cpu-max-temp-val').textContent = (appState.settings.cpuMaxTemp || 85) + '°C';
  document.getElementById('settings-gpu-max-temp').value = appState.settings.gpuMaxTemp || 80;
  document.getElementById('settings-gpu-max-temp-val').textContent = (appState.settings.gpuMaxTemp || 80) + '°C';
  document.getElementById('settings-min-ssd-speed').value = appState.settings.minSsdSpeed || 3000;
  document.getElementById('settings-min-ssd-write').value = appState.settings.minSsdWrite || 2500;
  document.getElementById('settings-min-cinebench').value = appState.settings.minCinebench || 10000;
  document.getElementById('settings-min-furmark').value = appState.settings.minFurmark || 5000;
  document.getElementById('settings-default-test-duration').value = appState.settings.defaultTestDuration || '60';
  document.getElementById('settings-auto-pdf').checked = !!appState.settings.autoPdf;

  // Dashboard portal tab (9 Dec 2026: the shared "Dashboard Staff PIN" is gone;
  // the website has used personal sign-ins since v2.0).
  const urgentEl = document.getElementById('settings-urgent-hours');
  if (urgentEl) urgentEl.value = appState.settings.urgentHours || 48;

  // App version — header badge + sidebar label. The old code used
  // `require('electron').remote.app.getVersion()`, but `electron.remote` was
  // removed in Electron 14+ (this app is on Electron 42), so the expression
  // returned undefined and the badge showed "vundefined". Ask the main
  // process via IPC instead. Falls back to '—' if the call fails.
  const verEl = document.getElementById('settings-app-version');
  const sideVerEl = document.getElementById('settings-sidebar-ver');
  (async () => {
    try {
      const v = await ipcRenderer.invoke('app:get-version');
      const label = v ? 'v' + v : 'v—';
      if (verEl) verEl.textContent = label;
      if (sideVerEl) sideVerEl.textContent = label;
    } catch (_) {
      if (verEl) verEl.textContent = 'v—';
      if (sideVerEl) sideVerEl.textContent = 'v—';
    }
  })();

  // Reset active tab in settings modal
  document.querySelectorAll('.settings-tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector('.settings-tab-btn[data-tab="tab-appearance"]').classList.add('active');
  document.querySelectorAll('.settings-tab-content').forEach(c => c.classList.add('hidden'));
  document.getElementById('tab-appearance').classList.remove('hidden');

  // v1.10 — Operations (demo data + module access). Its own function so a
  // failure there can never stop the rest of Settings from opening.
  try { renderOpsSettings(); } catch (e) { console.error('Operations settings failed to render:', e); }
  // 1.16.1 — the new options (settings-plus.js): mark the saved choices, fill About.
  try { if (window.NeoPrefs) window.NeoPrefs.onOpen(); } catch (e) { console.warn('settings options failed:', e && e.message); }

  modal.classList.add('active');
}

// ── Settings → Operations (v1.10, People in v1.11) ────────────────────────────
// Three things live here, and all act straight away (not on Save):
//   (a) "Show demo service and RMA data" — a training aid for anyone who can
//       open Service or RMA. Demo data is read-only and never written to
//       Supabase (NeoQcData enforces that); this only flips the switch.
//   (b) "People" — tier 4+ only: everyone with a login, their designation,
//       tier, Active/Staff state, module roles (Service / RMA / Builds, and
//       NeoHR — set by hand only, presets never touch it), work
//       pools, build level and capacity. Writes go through NeoQcData → RPC
//       staff_update / staff_apply_preset, which check the same rules on the
//       server (tier 4 changes tier ≤ 3 accounts only; only tier 5 sets tiers;
//       nobody changes their own tier, Active, Staff or roles). A change
//       reaches that person at their next sign-in or app restart, because
//       roles are read once, at sign-in.
//   (c) "Designation presets" — tier 4+: what each designation gets.
// Every name below is staff-typed text, so the lists are built with
// textContent — never innerHTML with a value in it.
let opsSettingsSeq = 0;
const OPS_ROLE_OPTIONS = [['', '—'], ['desk', 'Desk'], ['tech', 'Tech'], ['lead', 'Lead']];
const OPS_MODULE_LABELS = { service: 'Service', rma: 'RMA', qc: 'QC', neohr: 'NeoHR' };   // 1.16: Builds became QC
// A person's roles, in the People list and its Edit dialog. NeoHR is set here
// by hand only: designation presets never touch it (sql/work-queue.sql).
const OPS_PERSON_MODULES = ['service', 'rma', 'qc', 'neohr'];
const OPS_MODAL_IDS = ['sv-job-modal', 'sv-intake-modal', 'rma-unit-modal', 'rma-intake-modal', 'ops-dialog-modal'];
const OPS_OWNER_ONLY = 'Only the owner can change a tier 4 or 5 account.';
const OPS_PEOPLE_HELP = "Create their login in Supabase → Authentication → Add user (auto-confirm; the PIN is the password). They then appear here as 'New — not staff yet'. Open them, set the designation and turn on Staff.";
let opsPeople = { rows: [], presets: [] };

function opsErrText(e) {
  if (e && e.message === 'DEMO_READONLY') return 'Demo data is on. Turn it off above to change this.';
  if (window.NeoQcUI && typeof window.NeoQcUI.errText === 'function') {
    try { return window.NeoQcUI.errText(e); } catch (x) {}
  }
  return (e && e.message) ? e.message : String(e);
}

function opsCanOpen(mode) {
  return canOpenOfficeMode(mode);
}

function renderOpsSettings() {
  const host = document.getElementById('settings-ops');
  if (!host) return;
  const seq = ++opsSettingsSeq;
  const D = window.NeoQcData;
  const tier = currentProfile ? Number(currentProfile.tier) || 0 : 0;
  const canDemo = !!(currentProfile && D && typeof D.setDemo === 'function' && typeof D.isDemo === 'function' &&
    (opsCanOpen('service') || opsCanOpen('rma')));
  const canAdmin = !!(currentProfile && D && tier >= 4 &&
    typeof D.staffList === 'function' && typeof D.staffUpdate === 'function');
  const canPresets = !!(canAdmin && typeof D.presetList === 'function');

  host.textContent = '';
  if (!canDemo && !canAdmin) { host.classList.add('hidden'); return; }
  host.classList.remove('hidden');

  // Static markup only; every person and preset is added with DOM calls below.
  host.innerHTML =
    '<div class="settings-section-title">Operations</div>' +
    '<p class="settings-section-desc">Service, RMA and builds. These take effect straight away — no need to press Save.</p>' +
    (canDemo
      ? '<label class="settings-toggle-row">' +
          '<div class="settings-toggle-info">' +
            '<span class="settings-toggle-label">Show demo service and RMA data</span>' +
            '<span class="settings-toggle-desc">Fills the Service and RMA screens with practice tickets for training. Demo data is read-only, and your real tickets come back when you turn this off.</span>' +
          '</div>' +
          '<div class="toggle-switch">' +
            '<input type="checkbox" id="settings-ops-demo">' +
            '<span class="toggle-track"><span class="toggle-thumb"></span></span>' +
          '</div>' +
        '</label>'
      : '') +
    (canAdmin
      ? '<div class="settings-field" id="settings-ops-people" style="margin-top:14px;">' +
          '<div class="settings-label">People</div>' +
          '<p class="q-people-help">Who works here and what they can do. A person’s <strong>designation</strong> picks a preset of roles and pools; anything you set by hand for them wins. <strong>Desk</strong> takes work in, moves it on and assigns it; <strong>Tech</strong> works on it and can assign it too; <strong>Lead</strong> can also set priority and waive fees. A <strong>NeoHR</strong> lead (for HR) sees everyone’s work logs and field activity. Tier 3 and above are leads everywhere automatically. The <strong>pools</strong> mark who usually takes builds and service jobs. A change takes effect for that person at their next sign-in or app restart.</p>' +
          '<p class="q-people-help" id="settings-ops-people-add"><strong>Adding someone:</strong> </p>' +
          '<div class="q-people-bar">' +
            '<input type="text" id="settings-ops-people-search" class="settings-input" placeholder="Search people by name, email or designation…" autocomplete="off" spellcheck="false">' +
            '<button type="button" id="settings-ops-people-reload" class="secondary-btn">↻ Reload</button>' +
          '</div>' +
          '<div id="settings-ops-people-list" class="q-people-list"></div>' +
          '<div id="settings-ops-people-status" class="settings-field-note" role="status" aria-live="polite"></div>' +
        '</div>' +
        (canPresets
          ? '<div class="settings-field" id="settings-ops-presets" style="margin-top:14px;">' +
              '<div class="settings-label">Designation presets</div>' +
              '<p class="q-people-help">What each designation gets: its Service, RMA and Builds roles, the work pools, the build level and capacity. A preset is applied when you set or change someone’s designation, or press <strong>Apply preset</strong>; anything set by hand for a person wins. Removing a role in a preset removes it from people when the preset is applied. Presets never change anyone’s NeoHR role.</p>' +
              '<div class="q-people-bar"><button type="button" id="settings-ops-preset-add" class="secondary-btn">+ Add preset</button></div>' +
              '<div id="settings-ops-presets-list" class="q-people-list"></div>' +
            '</div>'
          : '')
      : '');

  const addHelp = document.getElementById('settings-ops-people-add');
  if (addHelp) addHelp.appendChild(document.createTextNode(OPS_PEOPLE_HELP));

  // Scanner rule: Enter in an input here must never do anything. The host
  // outlives each render, so the guard is bound once.
  if (!host.dataset.enterGuard) {
    host.dataset.enterGuard = '1';
    host.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
      if (tag === 'TEXTAREA' || tag === 'BUTTON') return;
      e.preventDefault();
    });
  }

  if (canDemo) bindOpsDemoToggle(D);
  if (canAdmin) {
    const reload = document.getElementById('settings-ops-people-reload');
    if (reload) reload.addEventListener('click', () => loadOpsPeople(opsSettingsSeq, D));
    const search = document.getElementById('settings-ops-people-search');
    if (search) search.addEventListener('input', () => filterOpsPeople());
    const addPreset = document.getElementById('settings-ops-preset-add');
    if (addPreset) addPreset.addEventListener('click', () => editOpsPreset(null, D));
    loadOpsPeople(seq, D);
  }
}

function bindOpsDemoToggle(D) {
  const demoEl = document.getElementById('settings-ops-demo');
  if (!demoEl) return;
  try { demoEl.checked = !!D.isDemo(); } catch (e) { demoEl.checked = false; }
  demoEl.addEventListener('change', async () => {
    const on = demoEl.checked;
    // Swapping every cache under an open ticket would leave that panel
    // editing a row that no longer exists in what it is showing.
    const openModal = OPS_MODAL_IDS.some(id => {
      const m = document.getElementById(id);
      return !!(m && m.classList.contains('active'));
    });
    if (openModal) {
      demoEl.checked = !on;
      showToast('Close the open ticket or form first, then switch demo data.', 'warning');
      return;
    }
    demoEl.disabled = true;
    try {
      await Promise.resolve(D.setDemo(on));
      rerenderOpsScreen();
      if (window.NeoQcShell && typeof window.NeoQcShell.refreshRail === 'function') window.NeoQcShell.refreshRail();
      showToast(on
        ? 'Showing demo service and RMA data. It is read-only.'
        : 'Demo data is off. You are working on real tickets.', on ? 'warning' : 'success');
    } catch (e) {
      try { demoEl.checked = !!D.isDemo(); } catch (x) { demoEl.checked = !on; }
      showToast('Could not switch demo data: ' + opsErrText(e), 'error');
    } finally {
      demoEl.disabled = false;
    }
  });
}

// Repaint whichever ops screen is behind the Settings modal, from the caches
// the demo switch just replaced.
function rerenderOpsScreen() {
  const warn = (what) => (e) => {
    console.warn(what + ' reload failed:', e && e.message);
    showToast('Could not refresh the ' + what + ' screen: ' + opsErrText(e), 'error');
  };
  if (currentMode === 'service' && window.NeoQcServiceUI && window.NeoQcServiceUI.ensureServiceLoaded) {
    Promise.resolve().then(() => window.NeoQcServiceUI.ensureServiceLoaded()).catch(warn('Service'));
  } else if (currentMode === 'rma' && window.NeoQcRmaUI && window.NeoQcRmaUI.ensureLoaded) {
    Promise.resolve().then(() => window.NeoQcRmaUI.ensureLoaded()).catch(warn('RMA'));
  } else if (currentMode === 'overview' && window.NeoQcShell && window.NeoQcShell.ensureOverviewLoaded) {
    Promise.resolve().then(() => window.NeoQcShell.ensureOverviewLoaded()).catch(warn('Overview'));
  } else if (currentMode === 'neohr' && window.NeoQcHr && window.NeoQcHr.refresh) {
    // Its team cards leave out service jobs while demo data is on.
    Promise.resolve().then(() => window.NeoQcHr.refresh()).catch(warn('NeoHR'));
  }
}

// ── People (tier 4+) ──────────────────────────────────────────────────────────
function opsNorm(res, key) {
  if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { res = null; } }
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res[key])) return res[key];
  if (res && Array.isArray(res.data)) return res.data;
  return [];
}

function opsSay(text, isError) {
  const status = document.getElementById('settings-ops-people-status');
  if (!status) return;
  status.textContent = text || '';
  status.style.color = isError ? 'var(--status-urgent)' : '';
}

function opsListMessage(listEl, text) {
  if (!listEl) return;
  listEl.textContent = '';
  const d = document.createElement('div');
  d.className = 'q-empty';
  d.textContent = text;
  listEl.appendChild(d);
}

function opsNode(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function opsTag(text, cls) { return opsNode('span', 'q-role' + (cls ? ' ' + cls : ''), text); }

function opsField(label, control, opts) {
  opts = opts || {};
  const lab = opsNode('label', 'ops-field' + (opts.wide ? ' ops-span2' : ''));
  lab.appendChild(opsNode('span', null, label));
  lab.appendChild(control);
  if (opts.hint) lab.appendChild(opsNode('p', 'ops-hint', opts.hint));
  return lab;
}

function opsInput(type, value, max) {
  const i = document.createElement('input');
  i.type = type;
  if (value != null) i.value = String(value);
  if (max && type === 'text') i.maxLength = max;
  i.autocomplete = 'off';
  i.spellcheck = false;
  return i;
}

function opsCheck(label, checked, disabled, title) {
  const lab = opsNode('label', 'ops-check');
  const c = document.createElement('input');
  c.type = 'checkbox';
  c.checked = !!checked;
  c.disabled = !!disabled;
  if (title) lab.title = title;
  lab.appendChild(c);
  lab.appendChild(opsNode('span', null, label));
  return { label: lab, input: c };
}

function opsSelect(options, value, disabled) {
  const s = document.createElement('select');
  options.forEach(([v, l]) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = l;
    s.appendChild(o);
  });
  s.value = value == null ? '' : String(value);
  s.disabled = !!disabled;
  return s;
}

function opsViewerTier() { return currentProfile ? Number(currentProfile.tier) || 0 : 0; }
function opsIsSelf(r) {
  return !!currentProfile && String(r.email || '').trim().toLowerCase() === String(currentProfile.email || '').trim().toLowerCase();
}
// '' when this viewer may change this person; otherwise the reason (the
// server's own rule: a tier-4 caller changes tier ≤ 3 accounts only — new
// sign-ups included — and anyone may change their own few fields).
function opsChangeBlock(r) {
  const vt = opsViewerTier();
  if (vt < 4) return 'Only tier 4 and above can manage people.';
  if (opsIsSelf(r) || vt >= 5) return '';
  return Number(r.tier) >= 4 ? OPS_OWNER_ONLY : '';
}

function opsRoleLabel(role) {
  const o = OPS_ROLE_OPTIONS.find(x => x[0] === role);
  return o && role ? o[1] : '—';
}
function opsLevelLabel(l) { return l === 'senior' ? 'Senior' : l === 'junior' ? 'Junior' : ''; }

async function loadOpsPeople(seq, D) {
  const list = document.getElementById('settings-ops-people-list');
  if (!list) return;
  const presetsList = document.getElementById('settings-ops-presets-list');
  opsListMessage(list, 'Loading people…');
  if (presetsList) opsListMessage(presetsList, 'Loading presets…');
  let rows;
  try {
    rows = opsNorm(await D.staffList(), 'people');
  } catch (e) {
    if (seq !== opsSettingsSeq) return;   // Settings was reopened meanwhile
    opsListMessage(list, 'Could not load people: ' + opsErrText(e));
    if (presetsList) opsListMessage(presetsList, 'Could not load the presets either.');
    return;
  }
  if (seq !== opsSettingsSeq) return;
  let presets = null;
  if (typeof D.presetList === 'function') {
    try { presets = opsNorm(await D.presetList(), 'presets'); }
    catch (e) {
      if (seq !== opsSettingsSeq) return;
      if (presetsList) opsListMessage(presetsList, 'Could not load the presets: ' + opsErrText(e));
    }
  }
  if (seq !== opsSettingsSeq) return;
  opsPeople.rows = rows.filter(r => r && r.email).map(r => Object.assign({}, r));
  if (presets) opsPeople.presets = presets.filter(p => p && p.designation).map(p => Object.assign({}, p));
  renderOpsPeople(D);
  if (presets) renderOpsPresets(D);
}

function opsPeopleSorted() {
  // "New — not staff yet" first (they are waiting for someone to set them
  // up), then active people by name, then the ones who have left.
  const rank = r => (r.is_staff === false ? 0 : r.active === false ? 2 : 1);
  return opsPeople.rows.slice().sort((a, b) =>
    rank(a) - rank(b) || String(a.full_name || a.email).localeCompare(String(b.full_name || b.email)));
}

function renderOpsPeople(D) {
  const list = document.getElementById('settings-ops-people-list');
  if (!list) return;
  list.textContent = '';
  const rows = opsPeopleSorted();
  if (!rows.length) { opsListMessage(list, 'Nobody has a login yet.'); return; }
  rows.forEach(r => list.appendChild(buildOpsPersonRow(r, D)));
  filterOpsPeople();
}

function filterOpsPeople() {
  const list = document.getElementById('settings-ops-people-list');
  const search = document.getElementById('settings-ops-people-search');
  if (!list) return;
  const q = search ? search.value.trim().toLowerCase() : '';
  list.querySelectorAll('[data-hay]').forEach(row => {
    row.classList.toggle('hidden', !!q && row.dataset.hay.indexOf(q) === -1);
  });
}

function buildOpsPersonRow(r, D) {
  const row = opsNode('div', 'q-prow' + (r.is_staff === false ? ' is-new' : '') + (r.active === false ? ' is-inactive' : ''));
  row.dataset.hay = [r.full_name, r.email, r.designation, r.department].filter(Boolean).join(' ').toLowerCase();
  const tier = Number(r.tier) || 1;
  const auto = tier >= 3 || !!r.auto_lead;

  const who = opsNode('div');
  who.appendChild(opsNode('div', 'q-prow-name', r.full_name || r.email));
  who.appendChild(opsNode('div', 'q-prow-sub', [r.email, r.designation, 'Tier ' + tier, r.department].filter(Boolean).join(' · ')));
  row.appendChild(who);

  const tags = opsNode('div', 'q-prow-tags');
  if (r.is_staff === false) tags.appendChild(opsTag('New — not staff yet', 'is-new'));
  else if (r.active === false) tags.appendChild(opsTag('Inactive', 'is-off'));
  OPS_PERSON_MODULES.forEach(m => {
    const role = auto ? 'Lead (auto)' : opsRoleLabel(r.roles && r.roles[m]);
    tags.appendChild(opsTag(OPS_MODULE_LABELS[m] + ': ' + role, auto ? 'is-auto' : ''));
  });
  if (r.build_pool) tags.appendChild(opsTag('Builds pool' + (opsLevelLabel(r.build_level) ? ' · ' + opsLevelLabel(r.build_level) : ''), 'is-pool'));
  if (r.service_pool) tags.appendChild(opsTag('Service pool', 'is-pool'));
  if (r.build_pool || r.service_pool) {
    tags.appendChild(opsTag((Number(r.capacity_points) || 0) + ' pts · ' + (Number(r.max_jobs) || 0) + ' jobs'));
  }
  if (Number(r.open_items) > 0) tags.appendChild(opsTag(Number(r.open_items) + ' open'));
  row.appendChild(tags);

  const acts = opsNode('div', 'q-prow-acts');
  const block = opsChangeBlock(r);
  const edit = opsNode('button', 'secondary-btn', 'Edit…');
  edit.type = 'button';
  edit.disabled = !!block;
  edit.title = block || ('Edit ' + (r.full_name || r.email));
  edit.addEventListener('click', () => editOpsPerson(r, D));
  acts.appendChild(edit);
  if (typeof D.staffApplyPreset === 'function') {
    const ap = opsNode('button', 'secondary-btn', 'Apply preset');
    ap.type = 'button';
    ap.disabled = !!block || !r.designation;
    ap.title = block || (r.designation ? 'Set roles and pools from the “' + r.designation + '” preset' : 'Set a designation first');
    ap.addEventListener('click', () => applyOpsPreset(r, D));
    acts.appendChild(ap);
  }
  row.appendChild(acts);
  return row;
}

async function editOpsPerson(r, D) {
  const email = r.email;                     // bound before any await
  const who = r.full_name || r.email;
  const seq = opsSettingsSeq;
  const UI = window.NeoQcUI;
  if (!UI || typeof UI.dialog !== 'function') { showToast('Dialogs are not available — restart Neo OS.', 'error'); return; }
  const block = opsChangeBlock(r);
  if (block) { showToast(block, 'warning'); return; }
  const self = opsIsSelf(r);
  const vt = opsViewerTier();
  const tier = Number(r.tier) || 1;
  const auto = tier >= 3 || !!r.auto_lead;
  const selfNote = 'You can’t change this on your own account.';

  const body = opsNode('div', 'q-dlg');
  const grid = opsNode('div', 'ops-grid');
  const inName = opsInput('text', r.full_name || '', 120);
  const inDesig = opsInput('text', r.designation || '', 120);
  const listId = 'q-desig-list-' + Date.now().toString(36);
  inDesig.setAttribute('list', listId);
  const dl = document.createElement('datalist');
  dl.id = listId;
  (opsPeople.presets || []).forEach(p => { const o = document.createElement('option'); o.value = p.designation; dl.appendChild(o); });
  const inDept = opsInput('text', r.department || '', 60);
  grid.appendChild(opsField('Full name', inName, { wide: true }));
  grid.appendChild(opsField('Designation', inDesig, { hint: 'Pick a preset’s designation to give them its roles and pools.' }));
  grid.appendChild(opsField('Department', inDept));
  let tierSel = null;
  if (vt >= 5) {
    const opts = [1, 2, 3, 4, 5].filter(n => n <= vt).map(n => [String(n), 'Tier ' + n + (n >= 3 ? ' — lead everywhere' : '')]);
    tierSel = opsSelect(opts, String(tier), self);
    if (self) tierSel.title = selfNote;
    grid.appendChild(opsField('Tier', tierSel, { hint: self ? selfNote : 'Tier 3 and above are leads in every module; tier 4 and above manage people.' }));
  } else {
    const ro = opsInput('text', 'Tier ' + tier);
    ro.readOnly = true;
    grid.appendChild(opsField('Tier', ro, { hint: 'Only the owner (tier 5) changes tiers.' }));
  }
  body.appendChild(grid);
  body.appendChild(dl);

  const chkActive = opsCheck('Active — can sign in', r.active !== false, self, self ? selfNote : '');
  const chkStaff = opsCheck('Staff — works in Neo OS (off for a new sign-up until set up)', !!r.is_staff, self, self ? selfNote : '');
  body.appendChild(chkActive.label);
  body.appendChild(chkStaff.label);

  body.appendChild(opsNode('div', 'ops-section-title', 'Roles'));
  const roleSel = {};
  const roles = opsNode('div', 'hr-roles-grid');
  OPS_PERSON_MODULES.forEach(m => {
    if (auto) {
      const ro = opsInput('text', 'Lead (automatic)');
      ro.readOnly = true;
      roles.appendChild(opsField(OPS_MODULE_LABELS[m], ro));
    } else {
      roleSel[m] = opsSelect(OPS_ROLE_OPTIONS, (r.roles && r.roles[m]) || '', self);
      if (self) roleSel[m].title = selfNote;
      roles.appendChild(opsField(OPS_MODULE_LABELS[m], roleSel[m]));
    }
  });
  body.appendChild(roles);
  if (auto) body.appendChild(opsNode('p', 'ops-hint', 'Tier 3 and above are leads in every module automatically.'));
  else if (self) body.appendChild(opsNode('p', 'ops-hint', 'Your own roles are changed by someone senior to you.'));
  body.appendChild(opsNode('p', 'ops-hint', 'NeoHR: Lead sees everyone’s work logs and field activity (the NeoHR screen here, and the Team view on the phone). Presets never change it.'));

  body.appendChild(opsNode('div', 'ops-section-title', 'Work'));
  const chkBP = opsCheck('Build pool — usually takes builds', !!r.build_pool);
  const chkSP = opsCheck('Service pool — usually takes service jobs', !!r.service_pool);
  body.appendChild(chkBP.label);
  body.appendChild(chkSP.label);
  const wq = opsNode('div', 'q-dlg-grid3');
  const selLevel = opsSelect([['', '—'], ['junior', 'Junior'], ['senior', 'Senior']], r.build_level || '');
  const inCap = opsInput('number', r.capacity_points != null ? r.capacity_points : '');
  inCap.min = '1'; inCap.max = '50'; inCap.step = '1';
  const inMax = opsInput('number', r.max_jobs != null ? r.max_jobs : '');
  inMax.min = '1'; inMax.max = '20'; inMax.step = '1';
  wq.appendChild(opsField('Build level', selLevel, { hint: 'High-value builds (tier 4–5) go to seniors only.' }));
  wq.appendChild(opsField('Capacity (points)', inCap, { hint: '1–50. A build costs its tier; a service job 1, on-site 2.' }));
  wq.appendChild(opsField('Most jobs at once', inMax, { hint: '1–20.' }));
  body.appendChild(wq);

  const chkPreset = opsCheck('Apply the designation preset (its roles, pools, level and capacity; anything you changed above wins)', true);
  chkPreset.label.classList.add('hidden');
  body.appendChild(chkPreset.label);
  const origDesig = String(r.designation || '').trim();
  inDesig.addEventListener('input', () => {
    const changed = inDesig.value.trim() !== origDesig;
    if (changed && chkPreset.label.classList.contains('hidden')) chkPreset.input.checked = true;
    chkPreset.label.classList.toggle('hidden', !changed);
  });
  body.appendChild(opsNode('p', 'ops-hint', 'Changes reach ' + who + ' at their next sign-in or app restart.'));

  await UI.dialog({
    title: 'Edit ' + who,
    sub: email,
    body,
    wide: true,
    okText: 'Save',
    busyText: 'Saving…',
    onOk: async () => {
      if (seq !== opsSettingsSeq) return false;
      const patch = {};
      const nm = inName.value.trim();
      if (!nm || nm.length > 120) return 'The name must be 1 to 120 characters.';
      if (nm !== String(r.full_name || '')) patch.full_name = nm;
      const dg = inDesig.value.trim();
      if (dg.length > 120) return 'Keep the designation under 120 characters.';
      if (dg !== origDesig) patch.designation = dg;
      const dp = inDept.value.trim();
      if (dp.length > 60) return 'Keep the department under 60 characters.';
      if (dp !== String(r.department || '')) patch.department = dp;
      if (tierSel && !self) {
        const tv = Number(tierSel.value);
        if (tv !== tier) patch.tier = tv;
      }
      if (!self) {
        if (chkActive.input.checked !== (r.active !== false)) patch.active = chkActive.input.checked;
        if (chkStaff.input.checked !== !!r.is_staff) patch.is_staff = chkStaff.input.checked;
        if (!auto) {
          const changedRoles = {};
          OPS_PERSON_MODULES.forEach(m => {
            const v = roleSel[m] ? (roleSel[m].value || null) : null;
            const was = (r.roles && r.roles[m]) || null;
            if (roleSel[m] && v !== was) changedRoles[m] = v;
          });
          if (Object.keys(changedRoles).length) patch.roles = changedRoles;
        }
      }
      if (chkBP.input.checked !== !!r.build_pool) patch.build_pool = chkBP.input.checked;
      if (chkSP.input.checked !== !!r.service_pool) patch.service_pool = chkSP.input.checked;
      const lv = selLevel.value || null;
      if (lv !== (r.build_level || null)) patch.build_level = lv;
      if (inCap.value !== '' || r.capacity_points != null) {
        const cp = parseInt(inCap.value, 10);
        if (!(cp >= 1 && cp <= 50)) return 'Capacity must be 1 to 50 points.';
        if (cp !== Number(r.capacity_points)) patch.capacity_points = cp;
      }
      if (inMax.value !== '' || r.max_jobs != null) {
        const mj = parseInt(inMax.value, 10);
        if (!(mj >= 1 && mj <= 20)) return 'Most jobs at once must be 1 to 20.';
        if (mj !== Number(r.max_jobs)) patch.max_jobs = mj;
      }
      if (patch.designation !== undefined && chkPreset.input.checked) patch.apply_preset = true;
      if (!Object.keys(patch).length) { opsSay('Nothing changed.'); return true; }
      if (patch.active === false || patch.is_staff === false) {
        const ok = await showConfirm('Turn off ' + who + '? Everything they hold goes back to be assigned again.',
          { title: 'Turn off ' + who, okText: 'Turn off', danger: true });
        if (!ok) return false;
      }
      const res = await D.staffUpdate(email, patch);
      if (seq !== opsSettingsSeq) return true;
      const entry = (res && res.email) ? res : (res && res.person && res.person.email ? res.person : null);
      if (entry) {
        const i = opsPeople.rows.findIndex(x => String(x.email).toLowerCase() === String(email).toLowerCase());
        if (i !== -1) opsPeople.rows[i] = Object.assign({}, entry);
        renderOpsPeople(D);
      } else {
        loadOpsPeople(opsSettingsSeq, D);
      }
      opsSay('Saved. ' + (entry && entry.full_name || who) + ' gets the change at their next sign-in or app restart.');
      return true;
    }
  });
}

async function applyOpsPreset(r, D) {
  const email = r.email;                     // bound before any await
  const who = r.full_name || r.email;
  const seq = opsSettingsSeq;
  const block = opsChangeBlock(r);
  if (block) { showToast(block, 'warning'); return; }
  const ok = await showConfirm('Apply the “' + (r.designation || '') + '” preset to ' + who + '? Their Service, RMA and Builds roles, pools, build level and capacity are set from it. Their NeoHR role stays as it is.',
    { title: 'Apply preset', okText: 'Apply' });
  if (!ok || seq !== opsSettingsSeq) return;
  opsSay('Applying the preset…');
  try {
    const res = await D.staffApplyPreset(email);
    if (seq !== opsSettingsSeq) return;
    if (res && res.applied) opsSay('Applied. ' + who + ' gets it at their next sign-in or app restart.');
    else opsSay('No preset matches ' + who + '’s designation, so nothing changed.', true);
    loadOpsPeople(opsSettingsSeq, D);
  } catch (e) {
    if (seq !== opsSettingsSeq) return;
    opsSay('Not applied: ' + opsErrText(e), true);
  }
}

// ── Designation presets (tier 4+) ─────────────────────────────────────────────
function renderOpsPresets(D) {
  const list = document.getElementById('settings-ops-presets-list');
  if (!list) return;
  list.textContent = '';
  const rows = (opsPeople.presets || []).slice().sort((a, b) => String(a.designation).localeCompare(String(b.designation)));
  if (!rows.length) { opsListMessage(list, 'No presets yet. Add one for each designation.'); return; }
  rows.forEach(p => list.appendChild(buildOpsPresetRow(p, D)));
}

function buildOpsPresetRow(p, D) {
  const row = opsNode('div', 'q-prow');
  const who = opsNode('div');
  who.appendChild(opsNode('div', 'q-prow-name', p.designation));
  const n = (opsPeople.rows || []).filter(r => r.preset_key && r.preset_key === p.key).length;
  who.appendChild(opsNode('div', 'q-prow-sub', [n + (n === 1 ? ' person' : ' people'), p.note].filter(Boolean).join(' · ')));
  row.appendChild(who);
  const tags = opsNode('div', 'q-prow-tags');
  [['service', 'service_role'], ['rma', 'rma_role'], ['qc', 'qc_role']].forEach(([m, k]) => {
    tags.appendChild(opsTag(OPS_MODULE_LABELS[m] + ': ' + opsRoleLabel(p[k])));
  });
  if (p.build_pool) tags.appendChild(opsTag('Builds pool' + (opsLevelLabel(p.build_level) ? ' · ' + opsLevelLabel(p.build_level) : ''), 'is-pool'));
  if (p.service_pool) tags.appendChild(opsTag('Service pool', 'is-pool'));
  if (p.build_pool || p.service_pool) {
    tags.appendChild(opsTag((p.capacity_points != null ? p.capacity_points + ' pts' : 'level default pts') + ' · ' +
      (p.max_jobs != null ? p.max_jobs + ' jobs' : 'level default jobs')));
  }
  row.appendChild(tags);
  const acts = opsNode('div', 'q-prow-acts');
  const edit = opsNode('button', 'secondary-btn', 'Edit…');
  edit.type = 'button';
  edit.disabled = typeof D.presetUpsert !== 'function';
  edit.addEventListener('click', () => editOpsPreset(p, D));
  const del = opsNode('button', 'secondary-btn text-crimson', 'Delete');
  del.type = 'button';
  del.disabled = typeof D.presetDelete !== 'function';
  del.addEventListener('click', () => deleteOpsPreset(p, D));
  acts.append(edit, del);
  row.appendChild(acts);
  return row;
}

async function editOpsPreset(p, D) {
  const key = p ? p.key : null;              // bound before any await
  const seq = opsSettingsSeq;
  const UI = window.NeoQcUI;
  if (!UI || typeof UI.dialog !== 'function') { showToast('Dialogs are not available — restart Neo OS.', 'error'); return; }
  if (typeof D.presetUpsert !== 'function') { showToast('This needs a newer part of Neo OS.', 'error'); return; }
  const cur = p || {};
  const body = opsNode('div', 'q-dlg');
  const grid = opsNode('div', 'ops-grid');
  const inDesig = opsInput('text', cur.designation || '', 120);
  if (p) inDesig.readOnly = true;
  grid.appendChild(opsField('Designation', inDesig, {
    wide: true,
    hint: p ? 'To rename a designation, add a new preset and delete this one.' : 'Exactly as it is written on people’s profiles.'
  }));
  body.appendChild(grid);
  body.appendChild(opsNode('div', 'ops-section-title', 'Roles'));
  const roles = opsNode('div', 'q-dlg-grid3');
  const sel = {};
  [['service', 'service_role'], ['rma', 'rma_role'], ['qc', 'qc_role']].forEach(([m, k]) => {
    sel[k] = opsSelect(OPS_ROLE_OPTIONS, cur[k] || '');
    roles.appendChild(opsField(OPS_MODULE_LABELS[m], sel[k]));
  });
  body.appendChild(roles);
  body.appendChild(opsNode('p', 'ops-hint', '— means no role: applying the preset removes that module from the person. Tier 3 and above stay leads everywhere.'));
  body.appendChild(opsNode('div', 'ops-section-title', 'Work'));
  const chkBP = opsCheck('Build pool', !!cur.build_pool);
  const chkSP = opsCheck('Service pool', !!cur.service_pool);
  body.appendChild(chkBP.label);
  body.appendChild(chkSP.label);
  const wq = opsNode('div', 'q-dlg-grid3');
  const selLevel = opsSelect([['', '—'], ['junior', 'Junior'], ['senior', 'Senior']], cur.build_level || '');
  const inCap = opsInput('number', cur.capacity_points != null ? cur.capacity_points : '');
  inCap.min = '1'; inCap.max = '50'; inCap.placeholder = 'level default';
  const inMax = opsInput('number', cur.max_jobs != null ? cur.max_jobs : '');
  inMax.min = '1'; inMax.max = '20'; inMax.placeholder = 'level default';
  wq.appendChild(opsField('Build level', selLevel));
  wq.appendChild(opsField('Capacity (points)', inCap, { hint: 'Blank: senior 8, junior 5, otherwise 6.' }));
  wq.appendChild(opsField('Most jobs at once', inMax, { hint: 'Blank: senior 5, junior 3, otherwise 4.' }));
  body.appendChild(wq);
  const inNote = opsInput('text', cur.note || '', 300);
  body.appendChild(opsField('Note', inNote, { hint: 'Optional — for whoever edits presets next.' }));

  await UI.dialog({
    title: p ? 'Edit preset' : 'Add a designation preset',
    sub: p ? p.designation : '',
    body,
    wide: true,
    okText: 'Save preset',
    busyText: 'Saving…',
    onOk: async () => {
      if (seq !== opsSettingsSeq) return false;
      const designation = inDesig.value.trim();
      if (!designation) return 'Type the designation.';
      if (designation.length > 120) return 'Keep the designation under 120 characters.';
      const num = (el, lo, hi, what) => {
        if (el.value === '') return { v: null };
        const n = parseInt(el.value, 10);
        if (!(n >= lo && n <= hi)) return { err: what + ' must be ' + lo + ' to ' + hi + ', or blank.' };
        return { v: n };
      };
      const cap = num(inCap, 1, 50, 'Capacity');
      if (cap.err) return cap.err;
      const mx = num(inMax, 1, 20, 'Most jobs at once');
      if (mx.err) return mx.err;
      const payload = {
        designation,
        service_role: sel.service_role.value || null,
        rma_role: sel.rma_role.value || null,
        qc_role: sel.qc_role.value || null,
        build_pool: chkBP.input.checked,
        service_pool: chkSP.input.checked,
        build_level: selLevel.value || null,
        capacity_points: cap.v,
        max_jobs: mx.v,
        note: inNote.value.trim() || null
      };
      if (key) payload.key = key;
      await D.presetUpsert(payload);
      if (seq !== opsSettingsSeq) return true;
      opsSay('Preset saved. It is used the next time someone is given “' + designation + '”, or when you press Apply preset.');
      loadOpsPeople(opsSettingsSeq, D);
      return true;
    }
  });
}

async function deleteOpsPreset(p, D) {
  const key = p.key;                         // bound before any await
  const seq = opsSettingsSeq;
  if (typeof D.presetDelete !== 'function') return;
  const ok = await showConfirm('Delete the “' + p.designation + '” preset? People who have it keep their roles and pools; it just stops being applied.',
    { title: 'Delete preset', okText: 'Delete', danger: true });
  if (!ok || seq !== opsSettingsSeq) return;
  try {
    await D.presetDelete(key);
    if (seq !== opsSettingsSeq) return;
    opsSay('Preset deleted.');
    loadOpsPeople(opsSettingsSeq, D);
  } catch (e) {
    if (seq !== opsSettingsSeq) return;
    opsSay('Not deleted: ' + opsErrText(e), true);
    showToast('Could not delete the preset: ' + opsErrText(e), 'error');
  }
}

let savingSettings = false;
async function handleSaveSettings() {
  if (savingSettings) return;
  savingSettings = true;
  try { await saveSettingsNow(); } finally { savingSettings = false; }
}
async function saveSettingsNow() {
  // 1.19.1: the database is changed only by the owner after unlocking, and only
  // to one that answers. A wrong address would stop anyone signing in here.
  let newUrl = document.getElementById('settings-supabase-url').value.trim().replace(/\/+$/, '');
  let newKey = document.getElementById('settings-supabase-key').value.trim();
  if (!newUrl && !newKey) { newUrl = dbServer.url; newKey = dbServer.anonKey; }   // both cleared = the shared one
  const dbChanged = isAdminUnlocked && isOwnerSignedIn() &&
    (newUrl !== currentServer().url || newKey !== currentServer().anonKey);
  if (dbChanged) {
    setDbStatus('Checking…', '');
    const why = await checkDatabase(newUrl, newKey);
    setDbStatus(why || 'Connected.', why ? 'bad' : 'ok');
    if (why) { showToast('Settings were not saved. ' + why, 'error', 8000); return; }
    const yes = await showConfirm('Connect this PC to ' + newUrl + '? It is used the next time Neo OS starts.', { title: 'Change the database', okText: 'Change it', danger: true });
    if (!yes || !isAdminUnlocked || !isOwnerSignedIn()) return;
    // The shared address is not kept here, so this PC keeps following it.
    const shared = newUrl === dbServer.url && newKey === dbServer.anonKey;
    appState.settings.supabaseUrl = shared ? '' : newUrl;
    appState.settings.supabaseAnonKey = shared ? '' : newKey;
  }
  appState.settings.pathHwInfo = document.getElementById('settings-path-hwinfo').value.trim();
  appState.settings.pathCinebench = document.getElementById('settings-path-cinebench').value.trim();
  appState.settings.pathFurmark = document.getElementById('settings-path-furmark').value.trim();
  appState.settings.pathPrime95 = document.getElementById('settings-path-prime95').value.trim();
  appState.settings.pathSsdUtility = document.getElementById('settings-path-ssd-utility').value.trim();
  appState.settings.autoDetectHw = document.getElementById('settings-auto-detect-hw').checked;

  // Save new settings
  appState.settings.shopName = document.getElementById('settings-shop-name').value.trim();
  appState.settings.contactInfo = document.getElementById('settings-contact-info').value.trim();
  appState.settings.soundEnabled = document.getElementById('settings-sound-enabled').checked;
  appState.settings.disableQcLock = document.getElementById('settings-disable-qc-lock').checked;
  appState.settings.sortBy = document.getElementById('settings-sort-by').value;

  appState.settings.cpuMaxTemp = parseInt(document.getElementById('settings-cpu-max-temp').value) || 85;
  appState.settings.gpuMaxTemp = parseInt(document.getElementById('settings-gpu-max-temp').value) || 80;
  appState.settings.minSsdSpeed = parseInt(document.getElementById('settings-min-ssd-speed').value) || 3000;
  appState.settings.minSsdWrite = parseInt(document.getElementById('settings-min-ssd-write').value) || 2500;
  appState.settings.minCinebench = parseInt(document.getElementById('settings-min-cinebench').value) || 10000;
  appState.settings.minFurmark = parseInt(document.getElementById('settings-min-furmark').value) || 5000;
  appState.settings.defaultTestDuration = document.getElementById('settings-default-test-duration').value;
  appState.settings.autoPdf = document.getElementById('settings-auto-pdf').checked;
  appState.settings.urgentHours  = parseInt(document.getElementById('settings-urgent-hours')?.value) || 48;

  await saveDatabase();
  document.getElementById('settings-modal').classList.remove('active');
  resetAdminLockState();
  if (dbChanged) showToast('Saved. Restart Neo OS to use the new database.', 'info', 8000);

  if (currentMode === 'staff') {
    renderDashboard();
  } else if (currentMode === 'client' || currentMode === 'client-console') {
    handleClientTicketSelect();
  }

  // v1.10 — saving Settings keeps you on the screen you opened it from (it is
  // on the rail and on the bench). It used to route through the mode selector
  // or the per-PC "Master mode" switch; both are gone.
}

// ==========================================================================
// EVENT LISTENERS REGISTER
// ==========================================================================
function setupEventListeners() {
  // Collapsible event log toggle
  const eventLogHeader = document.getElementById('event-log-header');
  const eventLogSection = document.querySelector('.event-log-section');
  if (eventLogHeader && eventLogSection) {
    eventLogHeader.addEventListener('click', () => {
      eventLogSection.classList.toggle('collapsed');
    });
  }

  // Frameless custom window control button IPC signals
  document.getElementById('win-btn-minimize').addEventListener('click', () => ipcRenderer.send('win:minimize'));
  document.getElementById('win-btn-maximize').addEventListener('click', () => ipcRenderer.send('win:maximize'));
  document.getElementById('win-btn-close').addEventListener('click', () => ipcRenderer.send('win:close'));

  // Welcome Screen Listeners
  const welcomeSelect = document.getElementById('welcome-ticket-select');
  const welcomePreview = document.getElementById('welcome-spec-preview');
  const welcomeLaunch = document.getElementById('btn-welcome-launch');

  if (welcomeSelect) {
    welcomeSelect.addEventListener('change', () => {
      const ticketId = welcomeSelect.value;
      if (!ticketId) {
        welcomePreview.classList.add('hidden');
        welcomeLaunch.disabled = true;
        return;
      }
      const ticket = appState.tickets.find(t => t.id === ticketId);
      if (ticket) {
        document.getElementById('w-spec-cpu').textContent = ticket.specs ? (ticket.specs.cpu || 'Not detected') : 'Not detected';
        document.getElementById('w-spec-igpu').textContent = ticket.specs ? (ticket.specs.igpu || 'None') : 'None';
        document.getElementById('w-spec-gpu').textContent = ticket.specs ? (ticket.specs.gpu || 'Not detected') : 'Not detected';
        document.getElementById('w-spec-ram').textContent = ticket.specs ? (ticket.specs.ram || 'Not detected') : 'Not detected';
        document.getElementById('w-spec-storage').textContent = ticket.specs ? (ticket.specs.storage || 'Not detected') : 'Not detected';
        
        welcomePreview.classList.remove('hidden');
        welcomeLaunch.disabled = false;
      }
    });
  }

  if (welcomeLaunch) {
    welcomeLaunch.addEventListener('click', () => {
      const ticketId = welcomeSelect.value;
      if (ticketId) {
        switchScreen('client-console', ticketId);
      }
    });
  }

  const welcomeExit = document.getElementById('btn-welcome-exit');
  if (welcomeExit) {
    // "← <home>" — back to the screen sign-in sends this person to.
    welcomeExit.addEventListener('click', () => {
      goHome();
    });
  }

  // v1.10 — bench → service queue. switchScreen's registry gate decides; the
  // button is only shown to service techs and leads (see the 'client' branch).
  const welcomeService = document.getElementById('btn-welcome-service');
  if (welcomeService) {
    welcomeService.addEventListener('click', () => {
      switchScreen('service');
    });
  }

  // Client input connection ID matching
  const clientTicketInput = document.getElementById('client-ticket-input');
  const clientTicketSelect = document.getElementById('client-ticket-select');
  if (clientTicketInput && clientTicketSelect) {
    clientTicketInput.addEventListener('input', () => {
      let rawVal = clientTicketInput.value.trim().toLowerCase();
      if (rawVal.startsWith('#')) rawVal = rawVal.substring(1);
      if (rawVal === '') {
        clientTicketSelect.value = '';
        handleClientTicketSelect();
        return;
      }
      const matched = appState.tickets.find(t => 
        t.id.toLowerCase() === rawVal || 
        t.id.toLowerCase().endsWith(rawVal)
      );
      if (matched) {
        clientTicketSelect.value = matched.id;
        handleClientTicketSelect();
      }
    });

    clientTicketSelect.addEventListener('change', () => {
      if (clientTicketSelect.value) {
        clientTicketInput.value = '#' + clientTicketSelect.value.slice(-6).toUpperCase();
      } else {
        clientTicketInput.value = '';
      }
    });
  }

  // Theme toggle on the Builds header: a quick light/dark flip. The full choice
  // (incl. "Match Windows") is Settings → Appearance; both write the same setting.
  document.getElementById('btn-toggle-theme').addEventListener('click', () => {
    setThemeChoice(document.body.classList.contains('dark-mode') ? 'light' : 'dark');
  });
  setupAppearanceSettings();

  // Settings modals
  document.getElementById('btn-show-settings').addEventListener('click', openSettingsModal);
  document.getElementById('btn-close-settings').addEventListener('click', () => {
    document.getElementById('settings-modal').classList.remove('active');
    resetAdminLockState();
  });
  document.getElementById('btn-save-settings').addEventListener('click', handleSaveSettings);

  // Admin password unlock listener
  const btnUnlockAdmin = document.getElementById('btn-unlock-admin');
  if (btnUnlockAdmin) {
    btnUnlockAdmin.addEventListener('click', unlockAdminSettings);
  }
  const btnTestDb = document.getElementById('btn-test-db-connection');
  if (btnTestDb) btnTestDb.addEventListener('click', testDbConnection);
  ['settings-supabase-url', 'settings-supabase-key'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => setDbStatus('', ''));   // the old answer was for the old text
  });

  // Admin database key visibility toggle
  const btnToggleVisibility = document.getElementById('btn-toggle-key-visibility');
  if (btnToggleVisibility) {
    btnToggleVisibility.addEventListener('click', () => {
      const keyInput = document.getElementById('settings-supabase-key');
      if (keyInput) {
        if (keyInput.type === 'password') {
          keyInput.type = 'text';
          btnToggleVisibility.textContent = '🙈';
        } else {
          keyInput.type = 'password';
          btnToggleVisibility.textContent = '👁️';
        }
      }
    });
  }
  document.getElementById('btn-reseed-data').addEventListener('click', async () => {
    if (await showConfirm("This will overwrite your current tickets with mock demo data. Proceed?", { title: 'Reseed demo data', okText: 'Overwrite', danger: true })) {
      seedMockTickets();
      await saveDatabase();
      document.getElementById('settings-modal').classList.remove('active');
      renderDashboard();
      showToast("Mock database reseeded successfully.", 'success');
    }
  });

  // Settings Tab switching
  document.querySelectorAll('.settings-tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const tabId = btn.getAttribute('data-tab');
      document.querySelectorAll('.settings-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.settings-tab-content').forEach(c => c.classList.add('hidden'));
      document.getElementById(tabId).classList.remove('hidden');
    });
  });

  // Settings Max Temp Sliders value updates
  const cpuSlider = document.getElementById('settings-cpu-max-temp');
  if (cpuSlider) {
    cpuSlider.addEventListener('input', () => {
      document.getElementById('settings-cpu-max-temp-val').textContent = cpuSlider.value + '°C';
    });
  }
  const gpuSlider = document.getElementById('settings-gpu-max-temp');
  if (gpuSlider) {
    gpuSlider.addEventListener('input', () => {
      document.getElementById('settings-gpu-max-temp-val').textContent = gpuSlider.value + '°C';
    });
  }

  // 1.19: QC leads change a deadline (owner, 30 Nov 2026). It used to ask for
  // a password in window.prompt(), which Electron does not have, so it never
  // worked. The change is written in the build's history with who made it.
  const btnChangeDeadline = document.getElementById('btn-change-deadline');
  if (btnChangeDeadline) {
    btnChangeDeadline.addEventListener('click', () => {
      if (!hasQcRole('lead')) { showToast('Only a QC lead can change a deadline.', 'warning'); return; }
      const f = document.getElementById('form-deadline');
      f.disabled = false;
      f.focus();
      try { f.showPicker(); } catch (e) { /* typing works too */ }
    });
  }

  // Changelog close button
  const btnCloseChangelog = document.getElementById('btn-close-changelog');
  if (btnCloseChangelog) {
    btnCloseChangelog.addEventListener('click', async () => {
      document.getElementById('changelog-modal').classList.remove('active');
      const currentVer = require('./package.json').version;
      appState.lastRunVersion = currentVer;
      await saveDatabase();
    });
  }

  // v1.11 — the ticket's technician box (Claim / Offer / Withdraw / Hand back /
  // Send to build queue); the per-PC "Add technician" control is gone.
  setupTechAreaButtons();

  // Ticket create/edit actions
  document.getElementById('btn-new-ticket').addEventListener('click', () => openTicketModal());
  document.getElementById('btn-close-ticket-modal').addEventListener('click', requestCloseTicketModal);
  document.getElementById('btn-cancel-ticket').addEventListener('click', requestCloseTicketModal);
  // QoL (v1.9.5) — any edit inside the ticket modal marks it dirty so the
  // close/cancel guard can warn before discarding unsaved work.
  const tModal = document.getElementById('ticket-modal');
  tModal.addEventListener('input', () => { ticketFormDirty = true; });
  tModal.addEventListener('change', () => { ticketFormDirty = true; });
  document.getElementById('btn-reload-conflict-form').addEventListener('click', () => {
    if (editingTicketId) openTicketModal(editingTicketId);
  });
  document.getElementById('btn-dismiss-conflict-banner').addEventListener('click', hideConflictBanner);
  document.getElementById('btn-delete-ticket').addEventListener('click', async () => {
    // v1.11 — Builds leads only (the button is hidden for everyone else).
    if (!hasQcRole('lead')) { showToast('Only a Builds lead can delete a build.', 'warning'); return; }
    if (editingTicketId && await showConfirm("Are you sure you want to delete this ticket?", { title: 'Delete ticket', okText: 'Delete', danger: true })) {
      const idToDelete = editingTicketId;
      appState.tickets = appState.tickets.filter(t => t.id !== idToDelete);
      removePendingQueueSend(idToDelete, true);   // a deleted build is never sent to the floor
      await saveDatabase();
      await deleteTicketFromCloud(idToDelete);
      document.getElementById('ticket-modal').classList.remove('active');
      renderDashboard();
    }
  });

  var _svcBtn = document.getElementById("btn-open-service");
  if (_svcBtn) _svcBtn.addEventListener("click", function () { switchScreen("service"); });

  const _ticketForm = document.getElementById('ticket-form');

  // ── The ticket saves ONLY when someone activates Save ────────────────────
  // v1.9.9 guarded Enter inside the scan fields, and it was still possible to
  // save by scanning: a USB scanner's terminator is configurable, and a Tab
  // suffix walks focus forward until it lands on #btn-save-ticket, where the
  // scanner's own Enter (or the next scan's terminator) activates it — a real
  // click, which no key handler can distinguish from a deliberate one.
  //
  // So the key handling below is now only about WHERE FOCUS GOES. Whether the
  // ticket is allowed to save is decided here, structurally: implicit
  // submission is refused outright, and only a genuine activation of the Save
  // button sets the intent flag. This holds for every scanner configuration,
  // every key, and every field — present and future.
  let _saveIntent = false;
  const _saveBtn = document.getElementById('btn-save-ticket');
  if (_saveBtn) {
    // 'click' covers mouse, touch, and keyboard activation of the button, and
    // always fires before 'submit'.
    _saveBtn.addEventListener('click', () => { _saveIntent = true; });
  }
  _ticketForm.addEventListener('submit', (e) => {
    if (!_saveIntent) {
      // Implicit submission — a stray Enter somewhere in the form. Never save.
      e.preventDefault();
      return;
    }
    _saveIntent = false;
    return handleTicketFormSubmit(e);
  });

  // ── Barcode scanners must not save the ticket ────────────────────────────
  // A scanner is a keyboard: it types the serial, then sends Enter. Enter inside
  // a field of a form that HAS a submit button (#btn-save-ticket, index.html:1478)
  // fires the browser's implicit submission — so every single scan was running
  // handleTicketFormSubmit, saving the ticket and closing the modal, throwing the
  // technician back to the dashboard mid-scan.
  //
  // Nothing in this form needs Enter: every field commits on 'input' (see the
  // .cv-scan handler and setupProcurement), and the two fields that DO use Enter
  // — the awaiting-parts note and the damage note — handle it on the element
  // itself, which runs before this delegated listener and already calls
  // preventDefault. Saving is the Save Ticket button, and only the Save Ticket
  // button. <button> and <textarea> are untouched, so the button still submits
  // when clicked or activated by keyboard.
  _ticketForm.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // IME confirming a candidate
    const el = e.target;
    if (!el || !el.tagName) return;
    const tag = el.tagName.toUpperCase();
    if (tag !== 'INPUT' && tag !== 'SELECT') return;

    const inScanField = el.matches && el.matches(SCAN_FIELD_SEL);

    // A scanner's terminator is configurable and the shop's units are not all
    // set the same way. Enter and Tab are the two in use, so BOTH mean "that
    // one's done" inside a scan box. Shift+Tab is left alone — a technician
    // stepping back through the form by hand must still be able to.
    const isEnter = e.key === 'Enter';
    const isScanTab = e.key === 'Tab' && !e.shiftKey && inScanField;

    if (isEnter) {
      // Enter never submits, from any field in this form.
      e.preventDefault();
      if (!inScanField) return;
    } else if (!isScanTab) {
      return;
    }

    // Many wedge scanners terminate with CR+LF, i.e. TWO Enter keydowns a few ms
    // apart. Without this, the second one advances again and every remaining scan
    // lands in the wrong component — silently, and one part out of step.
    // Many wedge scanners terminate with CR+LF — TWO keydowns a few ms apart.
    // Unguarded, the second advances again and every remaining scan lands in the
    // wrong component: silently, and one part out of step.
    //
    // Neither a clock nor the element identity can tell the two apart. Focus
    // moves synchronously inside the first keydown, so the second is delivered
    // to the NEW box, which defeats element-keying; and a fast operator's real
    // second scan can fall inside any time window generous enough to catch a
    // CR+LF pair, which defeats a pure debounce.
    //
    // What does separate them is content. A real scan always types characters
    // before its terminator, so the box it fires from is non-empty. The second
    // half of a CR+LF pair fires from the box we just moved to, which is empty
    // by construction — the advance below only ever lands on an empty box.
    // Pressing Enter on an empty scan box therefore does nothing, which is also
    // the right behaviour for a technician tabbing through by hand.
    if (!String(el.value || '').trim()) {
      if (isScanTab) e.preventDefault();
      return;
    }
    // Belt and braces for a scanner that double-fires on the SAME box.
    const now = Date.now();
    if (el === _lastScanEl && now - _lastScanAdvance < 400) {
      if (isScanTab) e.preventDefault();
      return;
    }
    _lastScanAdvance = now;
    _lastScanEl = el;

    // Advance ONLY within the section being worked. Procurement (goods-in) and
    // component verification (build time) are deliberately independent captures —
    // "kept SEPARATE from the technician's cvState scan so that later scan is a
    // second verification" (see setupProcurement). Letting focus cross that
    // boundary would put a goods-in operator's scan into the technician's
    // verification field, forge a "matches invoice" tick, and collapse a
    // two-person double-check into one person scanning twice.
    const section = el.closest('#procurement-rows, #cv-rows') || _ticketForm;
    const fields = Array.from(section.querySelectorAll(SCAN_FIELD_SEL))
      // getClientRects() rather than offsetParent: the modal is positioned, which
      // makes offsetParent null for visible children and would filter out everything.
      .filter(f => !f.disabled && f.getClientRects().length > 0);

    // Skip boxes that already hold a serial. Focusing a filled box would either
    // overwrite a good value on the next scan or append to it; neither is what
    // anyone wants, and a re-scan is still one click away.
    const i = fields.indexOf(el);
    const next = i === -1 ? null : fields.slice(i + 1).find(f => !f.value.trim());
    if (next) {
      if (isScanTab) e.preventDefault();   // we are taking over the move
      next.focus();
      next.select();
    } else if (isEnter) {
      el.blur();   // nothing left to scan here — stop, don't wrap round
    }
    // Tab with nothing left to scan falls through to native behaviour, so the
    // next control in the row (the box-condition select) is still reachable by
    // keyboard. It cannot reach Save from here in one press, and even if it did,
    // the submit gate above refuses anything that is not a real Save activation.
  });

  // Staff Modal System Auto-Detect Local Specs click handler.
  // v1.9.7 — the button was removed from the admin ticket view (detection belongs to
  // the Testing Client). Guarded so the missing button never throws at setup; the
  // handler stays for any legacy build that still renders the button.
  const _modalDetectBtn = document.getElementById('btn-modal-detect-hw');
  if (_modalDetectBtn) _modalDetectBtn.addEventListener('click', async () => {
    const btn = document.getElementById('btn-modal-detect-hw');
    const oldText = btn.textContent;
    btn.textContent = "🔍 Detecting hardware...";
    btn.disabled = true;

    try {
      const detected = await ipcRenderer.invoke('sys:detect-hw');
      adminDetectedSpecs = detected;   // v1.4.9 — source of truth for the save path

      // Update modal spec elements (display only)
      document.getElementById('modal-spec-cpu').textContent = detected.cpu || "Failed to detect";
      document.getElementById('modal-spec-igpu').textContent = detected.igpu || "None";
      document.getElementById('modal-spec-gpu').textContent = detected.dgpu || "None";
      document.getElementById('modal-spec-ram').textContent = detected.ram || "Failed to detect";
      document.getElementById('modal-spec-storage').textContent = detected.storage || "Failed to detect";

      // Competitor auto-detect comparison and banner updates omitted
    } catch (err) {
      console.error("Hardware spec detection failed in modal:", err);
      showToast("Hardware specs detection failed: " + err.message, 'error', 8000);
    } finally {
      btn.textContent = oldText;
      btn.disabled = false;
    }
  });

  // Invoice PDF → auto-fill Target Build Specs.
  const importInvoiceBtn = document.getElementById('btn-import-invoice');
  if (importInvoiceBtn) {
    const statusEl = document.getElementById('invoice-import-status');
    // 1.21 — a card styled by spec-form.css (it was inline colours).
    const setInvoiceStatus = (html, kind) => {
      if (!statusEl) return;
      statusEl.classList.remove('hidden');
      statusEl.className = 'invoice-import-status iv-card is-' + (kind || 'info');
      statusEl.removeAttribute('style');
      statusEl.innerHTML = html;
    };
    let ivFileName = '';
    const ivProgress = (step, text) => {
      const steps = ['Read the invoice', 'Match each part', 'Fill the fields'];
      return `<div class="iv-steps">${steps.map((n, i) => `<span class="iv-step${i + 1 < step ? ' is-done' : i + 1 === step ? ' is-now' : ''}">${i + 1 < step ? '✓' : i + 1}<em>${n}</em></span>`).join('')}</div>` +
        `<div class="iv-wait"><span class="ac-spin" aria-hidden="true"></span>${escapeHtmlLite(text)}</div>`;
    };
    const catLabel = { cpu: 'CPU', gpu: 'GPU', ram: 'RAM', storage: 'Storage', psu: 'PSU', motherboard: 'Motherboard', case: 'Case', cooler: 'Cooler' };

    // Security #3: an invoice arrives as { name, bytes }, never as a path. The
    // button asks the main process to pick and read it (invoice:pick); a dropped
    // file is read here in the page.
    const runInvoiceImport = async (pdf) => {
      const oldText = importInvoiceBtn.textContent;
      if (!pdf || !pdf.bytes || importInvoiceBtn.disabled) return;
      try {
        ivFileName = String(pdf.name || 'invoice.pdf').split(/[\\/]/).pop();
        importInvoiceBtn.disabled = true;
        importInvoiceBtn.textContent = '⏳ Reading invoice…';
        setInvoiceStatus(ivProgress(1, 'Reading ' + ivFileName + '…'), 'info');

        if (!window.NeoQcInvoiceImport) {
          setInvoiceStatus('❌ Invoice import module not loaded.', 'error');
          return;
        }

        // Text-first: fast path for normal (text-based) PDFs. Many invoice
        // generators (including the NeoTokyo template) embed text as glyph-only
        // subset fonts with no Unicode mapping, so extraction yields nothing
        // usable — fall back to OCR, which reads the rendered page visually.
        let invoiceText = '';
        const parsed = await ipcRenderer.invoke('invoice:parse-pdf', pdf.bytes);
        if (parsed && parsed.ok) invoiceText = parsed.text || '';

        const usable = window.NeoQcInvoiceOcr
          ? window.NeoQcInvoiceOcr.textIsUsable(invoiceText)
          : (invoiceText.replace(/[^A-Za-z0-9]/g, '').length >= 40);

        if (!usable) {
          if (!window.NeoQcInvoiceOcr) {
            setInvoiceStatus('❌ This PDF has no readable text and the OCR module is not loaded.', 'error');
            return;
          }
          importInvoiceBtn.textContent = '⏳ Reading invoice (OCR)…';
          setInvoiceStatus(ivProgress(1, 'This invoice has no text inside, so it is being read from the page image (10–30 seconds)…'), 'info');
          try {
            invoiceText = await window.NeoQcInvoiceOcr.extractTextByOcr(pdf.bytes, (status, progress) => {
              const pct = progress != null ? ` ${Math.round(progress * 100)}%` : '';
              setInvoiceStatus(ivProgress(1, `Reading the page image: ${status}${pct}…`), 'info');
            });
          } catch (ocrErr) {
            console.error('OCR failed:', ocrErr);
            setInvoiceStatus('❌ OCR failed: ' + escapeHtmlLite(ocrErr.message), 'error');
            return;
          }
        }

        if (!invoiceText || !invoiceText.trim()) {
          setInvoiceStatus('⚠️ Could not read any text from this invoice, even with OCR. If it is a scanned photo, try a clearer scan.', 'warn');
          return;
        }

        setInvoiceStatus(ivProgress(2, 'Matching each line to the parts list…'), 'info');
        const build = window.NeoQcInvoiceImport.buildFromInvoice(invoiceText, catalogMatcher, {});
        if (!Object.keys(build.results).length) {
          setInvoiceStatus('⚠️ No recognizable PC components were found in this invoice. You can still type them in manually. (Scanned/image-only PDFs have no extractable text.)', 'warn');
          return;
        }

        const summary = applyInvoiceBuild(build);
        renderConfigSynergy(); // surface any socket/RAM mismatch from the imported build
        updateBuildPriorityAuto(); // re-suggest build priority from the imported total
        // Chunk B — capture each line's printed serial so the technician's scan
        // can be matched against the invoice in Component Verification.
        Object.keys(build.results).forEach(cat => {
          const r = build.results[cat];
          // 1.23 — every serial of the part (RAM: each stick's line).
          const s = r && Array.isArray(r.serials) && r.serials.length > 1 ? r.serials.join(' / ') : (r && r.serial);
          if (s) invoiceSerials[cat] = s;
        });
        renderComponentVerify();
        renderProcurement();
        // Grow the catalog from this invoice (background — invoice price wins,
        // dedupes against existing rows). Resolves each field's SKU too.
        upsertInvoiceComponentsToCatalog(build).catch(err => console.warn('invoice catalog sync failed:', err && err.message));

        // 1.21 — the summary as a card: each part one row that opens its field.
        const rupee = (n) => (n != null ? '₹' + Math.round(n).toLocaleString('en-IN') : '—');
        let priceTotal = 0;
        const partRow = (item, check) => {
          const e = item.entry;
          const qty = Math.max(1, parseInt(e.quantity, 10) || 1);
          if (e.priceInr != null) priceTotal += e.priceInr * qty;
          const fid = CATEGORY_TO_SPEC_FIELD[item.category] || '';
          return `<button type="button" class="iv-row${check ? ' is-check' : ''}" data-iv-field="${escapeHtmlLite(fid)}" title="Go to the ${escapeHtmlLite(catLabel[item.category] || item.category)} field">` +
            `<span class="iv-cat">${escapeHtmlLite(catLabel[item.category] || item.category)}</span>` +
            `<span class="iv-name">${escapeHtmlLite(e.displayName || e.matchedName)}</span>` +
            `<span class="iv-price">${qty > 1 ? qty + ' × ' : ''}${rupee(e.priceInr)}</span>` +
            `<span class="iv-flag">${check ? 'Check' : '✓'}</span></button>`;
        };
        const needsLook = summary.review.concat(summary.manual);
        const nFilled = summary.filled.length + needsLook.length;
        const ORDER = ['cpu', 'motherboard', 'ram', 'gpu', 'storage', 'psu', 'cooler', 'case'];
        const byOrder = (a, b) => (ORDER.indexOf(a.item.category) + 1 || 99) - (ORDER.indexOf(b.item.category) + 1 || 99);
        const rowsHtml = summary.filled.map(it => ({ item: it, check: false })).concat(needsLook.map(it => ({ item: it, check: true })))
          .sort(byOrder).map(x => partRow(x.item, x.check)).join('');
        let html = `<div class="iv-res-head"><div class="iv-res-title"><b>Filled ${nFilled} part${nFilled === 1 ? '' : 's'} from ${escapeHtmlLite(ivFileName || 'the invoice')}</b>` +
          `<span>Names and prices come straight from the invoice and are added to the parts list. Check each one before saving.</span></div>` +
          `<div class="iv-total"><small>Parts subtotal</small><b>${rupee(priceTotal)}</b></div></div>` +
          `<div class="iv-rows">${rowsHtml}</div>`;
        if (needsLook.length) html += `<p class="iv-note is-warn">“Check”: the invoice words these unusually — make sure each landed in the right field.</p>`;
        if (summary.skipped.length) html += `<p class="iv-note">Marked as waiting for parts: ${summary.skipped.map(c => escapeHtmlLite(catLabel[c] || c)).join(', ')}.</p>`;
        // 1.23 — say which of the eight parts the invoice did not fill, so an
        // empty box (a missed SSD) is noticed before saving, not after.
        const notFilled = ORDER.filter(c => !build.results[c] && summary.skipped.indexOf(c) === -1);
        if (notFilled.length && notFilled.length < ORDER.length) {
          html += `<p class="iv-note is-warn">Not found on the invoice: ${notFilled.map(c => escapeHtmlLite(catLabel[c] || c)).join(', ')}. Type ${notFilled.length === 1 ? 'it' : 'them'} in, or check the list of lines below.</p>`;
        }
        // v1.9.7 SAFETY NET — invoice lines that were NOT matched to a build
        // part, so a genuinely-missed part can never be silently dropped.
        try {
          const mappedTexts = new Set(Object.values(build.results).map(r => r && r.rawLine).filter(Boolean));
          const noiseRe = /(sub\s*total|grand\s*total|\btotal\b|\bgst\b|\bcgst\b|\bsgst\b|\btax\b|bill\s*to|ship\s*to|\bbank\b|transfer|\bmobile\b|place\s*of\s*supply|proforma|\binvoice\b)/i;
          const unmatched = (build.candidateLines || []).filter(row => {
            if (!row || !row.text) return false;
            if (row.rate == null && row.total == null) return false;   // priced lines only
            if (mappedTexts.has(row.text)) return false;               // already used
            if (noiseRe.test(row.text)) return false;                  // header/tax/bank noise
            return /[a-z]{3,}/i.test(row.text);
          });
          if (unmatched.length) {
            html += `<details class="iv-unmatched"${unmatched.length <= 3 ? ' open' : ''}><summary>${unmatched.length} invoice line${unmatched.length === 1 ? '' : 's'} not added as a build part</summary><ul>` +
              unmatched.map(row => `<li><span>${escapeHtmlLite(row.text.slice(0, 80))}</span>${row.rate != null ? `<b>₹${Math.round(row.rate).toLocaleString('en-IN')}</b>` : ''}</li>`).join('') +
              `</ul><p>Monitors, keyboards, labour and the like belong here. If a CPU, GPU, RAM, board, PSU, SSD, cooler or case is listed, type it into its field.</p></details>`;
          }
        } catch (e) { /* safety net must never break the import */ }
        html += `<div class="iv-actions"><button type="button" class="secondary-btn" data-iv-again>Choose another invoice</button><button type="button" class="iv-link" data-iv-hide>Hide this summary</button></div>`;
        try { refreshAllSpecInfo(); } catch (e) { /* the details line is optional */ }
        const kind = needsLook.length ? 'warn' : 'ok';
        setInvoiceStatus(html, kind);
      } catch (err) {
        console.error('Invoice import failed:', err);
        setInvoiceStatus('❌ Invoice import failed: ' + escapeHtmlLite(err.message), 'error');
      } finally {
        importInvoiceBtn.disabled = false;
        importInvoiceBtn.textContent = oldText;
      }
    };
    importInvoiceBtn.addEventListener('click', async () => {
      const pdf = await ipcRenderer.invoke('invoice:pick');
      if (pdf && pdf.error) { showToast(pdf.error, 'warning'); return; }
      if (pdf) runInvoiceImport(pdf);
    });
    // 1.21 — drop the PDF on the area.
    const drop = document.getElementById('invoice-drop');
    if (drop) {
      const off = () => drop.classList.remove('is-over');
      ['dragenter', 'dragover'].forEach(n => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
      drop.addEventListener('dragleave', (e) => { if (!drop.contains(e.relatedTarget)) off(); });
      drop.addEventListener('drop', (e) => {
        e.preventDefault(); off();
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!f) return;
        if (!/\.pdf$/i.test(f.name)) { showToast('Drop the invoice as a PDF file.', 'warning'); return; }
        if (f.size > 30 * 1024 * 1024) { showToast('That PDF is over 30 MB. Use the invoice PDF itself.', 'warning'); return; }
        f.arrayBuffer().then(
          (ab) => runInvoiceImport({ name: f.name, bytes: new Uint8Array(ab) }),
          () => showToast('That file could not be read.', 'warning'));
      });
    }
    // The summary's rows open their field; its buttons.
    if (statusEl) statusEl.addEventListener('click', (e) => {
      const r = e.target.closest('[data-iv-field]');
      if (r) {
        e.preventDefault();
        const f = document.getElementById(r.getAttribute('data-iv-field'));
        if (f) {
          f.scrollIntoView({ block: 'center', behavior: 'smooth' });
          f.focus({ preventScroll: true });
          f.classList.add('flash-success');
          setTimeout(() => f.classList.remove('flash-success'), 1500);
        }
        return;
      }
      if (e.target.closest('[data-iv-again]')) { e.preventDefault(); importInvoiceBtn.click(); return; }
      if (e.target.closest('[data-iv-hide]')) { e.preventDefault(); statusEl.classList.add('hidden'); }
    });
  }

  // Awaiting Components v2 — multi-part chip UI linked to target spec fields.
  // Toggle: show/hide the editor. When unchecked all chips are dropped and
  // any target spec fields we had disabled are re-enabled.
  const componentsToggle = document.getElementById('form-missing-components-toggle');
  const awaitingEditor = document.getElementById('awaiting-components-editor');
  componentsToggle.addEventListener('change', () => {
    if (componentsToggle.checked) {
      awaitingEditor.classList.remove('hidden');
    } else {
      awaitingEditor.classList.add('hidden');
      awaitingComponentsList.length = 0;
      renderAwaitingChips();
    }
  });

  const addAwaitingBtn = document.getElementById('btn-add-awaiting');
  const awaitingCatSelect = document.getElementById('awaiting-category-select');
  const awaitingNoteInput = document.getElementById('awaiting-note-input');
  if (addAwaitingBtn) {
    addAwaitingBtn.addEventListener('click', () => {
      const category = awaitingCatSelect.value;
      const note = awaitingNoteInput.value.trim();
      // Prevent duplicate category chips — one awaiting entry per category.
      if (category !== 'other' && awaitingComponentsList.some(a => a.category === category)) {
        showToast(`${category.toUpperCase()} is already listed as awaiting. Remove the existing entry first if you want to change it.`, 'warning');
        return;
      }
      awaitingComponentsList.push({ category, note: note || null });
      awaitingNoteInput.value = '';
      renderAwaitingChips();
    });
  }
  // Enter in the note field triggers Add
  if (awaitingNoteInput) {
    awaitingNoteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addAwaitingBtn.click(); }
    });
  }

  // Component condition / damage report — add DOA/damaged part.
  const addDamageBtn = document.getElementById('btn-add-damage');
  const damageCatSelect = document.getElementById('damage-category-select');
  const damageCondSelect = document.getElementById('damage-condition-select');
  const damageNoteInput = document.getElementById('damage-note-input');
  if (addDamageBtn) {
    addDamageBtn.addEventListener('click', () => {
      const category = damageCatSelect.value;
      const condition = damageCondSelect.value;
      const note = damageNoteInput.value.trim();
      damagedComponentsList.push({ category, condition, note: note || null });
      damageNoteInput.value = '';
      renderDamagedComponents();
    });
  }
  if (damageNoteInput) {
    damageNoteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addDamageBtn.click(); }
    });
  }

  // Background compatibility check — re-run (debounced) whenever the CPU,
  // motherboard, or RAM field changes.
  let _synergyTimer = null;
  const _synergyDebounced = () => {
    if (_synergyTimer) clearTimeout(_synergyTimer);
    _synergyTimer = setTimeout(renderConfigSynergy, 250);
  };
  ['form-spec-cpu', 'form-spec-mobo', 'form-spec-ram'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', _synergyDebounced);
  });

  // Lock transitions checker on physical build checkbox clicks
  const buildCheckboxes = ['check-cpu-ram-ssd', 'check-mobo-case', 'check-cooler', 'check-cables', 'check-posted'];
  buildCheckboxes.forEach(id => {
    document.getElementById(id).addEventListener('change', () => {
      let count = 0;
      buildCheckboxes.forEach(cid => {
        if (document.getElementById(cid).checked) count++;
      });
      const pct = Math.round((count / 5) * 100);
      updateFormLockStates(pct);
    });
  });

  // Autocomplete standard checks button
  document.getElementById('btn-qc-check-all').addEventListener('click', () => {
    QC_CHECK_IDS.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.checked = true;
    });
    refreshQcBadge();
  });

  // Keep the counter honest when boxes are ticked one at a time.
  QC_CHECK_IDS.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', refreshQcBadge);
  });

  // Testing console → back to the bench board (v1.10; was "Switch Mode").
  document.getElementById('btn-client-exit').addEventListener('click', () => {
    switchScreen('client');
  });

  document.getElementById('btn-client-refresh').addEventListener('click', () => {
    const currentId = document.getElementById('client-ticket-select').value;
    populateClientTicketSelect(currentId);
    handleClientTicketSelect();
  });
  document.getElementById('client-ticket-select').addEventListener('change', handleClientTicketSelect);

  // Print button directly in the modal footer
  document.getElementById('btn-print-report').addEventListener('click', () => {
    if (editingTicketId) {
      triggerPrintReport(editingTicketId);
    }
  });

  // Save as PDF button directly in the modal footer
  document.getElementById('btn-save-pdf').addEventListener('click', () => {
    if (editingTicketId) {
      triggerSavePdf(editingTicketId);
    }
  });

  // 1.14.1 — the customer's side of the build (service.neotokyo.in)
  document.getElementById('btn-track-copy').addEventListener('click', copyBuildTrackLink);
  document.getElementById('btn-track-wa').addEventListener('click', sendBuildWhatsApp);
  document.getElementById('btn-customer-view').addEventListener('click', () => {
    const t = currentModalTicket();
    if (t) openCustomerView(buildTrackCode(t), t.customerPhone);
  });

  // Admin Quality Control Checklist - Windows Activation License Auto-Detect
  const btnAdminDetect = document.getElementById('btn-admin-detect-license');
  if (btnAdminDetect) {
    btnAdminDetect.addEventListener('click', async () => {
      btnAdminDetect.textContent = 'Scanning...';
      btnAdminDetect.disabled = true;
      try {
        const result = await ipcRenderer.invoke('sys:check-win');
        const winState = result.activated ? 'Activated' : 'Not Activated';
        const winKey = result.productKey || '--';
        
        const statusBadge = document.getElementById('modal-activation-status');
        if (statusBadge) {
          statusBadge.textContent = winState;
          statusBadge.className = `badge ${result.activated ? 'green' : 'red'}`;
        }
        
        const keyBadge = document.getElementById('modal-activation-key');
        if (keyBadge) {
          keyBadge.textContent = winKey;
          // v1.4.5 — Digital License placeholder warning (see the
          // client-side handler for the same annotation). Prevents the
          // shared Microsoft placeholder key from being saved as if it
          // were the tech's real retail key.
          if (result.keyDetail && result.keyDetail.isDigitalLicensePlaceholder) {
            keyBadge.style.color = '#b8860b';
            keyBadge.title = 'Digital License placeholder — this is a shared Microsoft key, not your real retail key. Get the real one from account.microsoft.com › Devices or your install notes.';
            var container = keyBadge.parentElement;
            if (container && !container.querySelector('.win-key-placeholder-note')) {
              var note = document.createElement('div');
              note.className = 'win-key-placeholder-note';
              note.style.cssText = 'margin-top:4px;font-size:0.7rem;color:#b8860b;font-family:inherit;';
              note.textContent = '⚠ Placeholder key — real retail key on account.microsoft.com';
              container.appendChild(note);
            }
          } else {
            keyBadge.style.color = '';
            keyBadge.title = '';
            var existingNote = keyBadge.parentElement && keyBadge.parentElement.querySelector('.win-key-placeholder-note');
            if (existingNote) existingNote.remove();
          }
        }

        if (result.activated) {
          document.getElementById('qc-soft-windows').checked = true;
        }
      } catch (e) {
        console.error('Error auto-detecting Windows license:', e);
      } finally {
        btnAdminDetect.textContent = 'Auto-Detect';
        btnAdminDetect.disabled = false;
      }
    });
  }

  // Modal automated diagnostics run button
  document.getElementById('btn-modal-run-diagnostics').addEventListener('click', async () => {
    await executeDiagnosticsWorkflow(true);
  });

  // Settings executable path browsers
  const setupPathBrowser = (btnId, inputId) => {
    document.getElementById(btnId).addEventListener('click', async () => {
      // Security #3: the main process shows the dialog and remembers the picked
      // .exe; a diagnostics run uses a custom tool only if it was picked here.
      const pathVal = await ipcRenderer.invoke('tools:pick-exe');
      if (pathVal) {
        document.getElementById(inputId).value = pathVal;
      }
    });
  };
  setupPathBrowser('btn-select-path-hwinfo', 'settings-path-hwinfo');
  setupPathBrowser('btn-select-path-cinebench', 'settings-path-cinebench');
  setupPathBrowser('btn-select-path-furmark', 'settings-path-furmark');
  setupPathBrowser('btn-select-path-prime95', 'settings-path-prime95');
  setupPathBrowser('btn-select-path-ssd-utility', 'settings-path-ssd-utility');

  // Welcome, Client settings triggers
  document.getElementById('btn-client-show-settings').addEventListener('click', openSettingsModal);
  const welcomeShowSettings = document.getElementById('btn-welcome-show-settings');
  if (welcomeShowSettings) {
    welcomeShowSettings.addEventListener('click', openSettingsModal);
  }

  // Backup Database (JSON) export
  document.getElementById('btn-settings-backup').addEventListener('click', () => {
    try {
      const blob = new Blob([JSON.stringify(appState, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `neoqc_backup_${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast("Failed to export backup: " + err.message, 'error', 8000);
    }
  });

  // Restore Database (JSON) upload reader
  const btnRestore = document.getElementById('btn-settings-restore');
  const restoreFileInput = document.getElementById('input-settings-restore-file');
  if (btnRestore && restoreFileInput) {
    btnRestore.addEventListener('click', () => {
      restoreFileInput.click();
    });
    restoreFileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      
      const reader = new FileReader();
      reader.onload = async (event) => {
        try {
          const parsed = JSON.parse(event.target.result);
          if (parsed && typeof parsed === 'object') {
            if (await showConfirm("Are you sure you want to restore this backup? This will overwrite your current local database data.", { title: 'Restore backup', okText: 'Restore', danger: true })) {
              // Ensure critical fields exist
              if (!parsed.tickets) parsed.tickets = [];
              if (!Array.isArray(parsed.pendingQueueSends)) parsed.pendingQueueSends = [];
              if (!parsed.settings) parsed.settings = appState.settings;

              appState = parsed;
              await saveDatabase();
              renderDashboard();
              showToast("Database restored successfully.", 'success');
              openSettingsModal(); // Refresh modal
            }
          } else {
            showToast("Invalid backup file structure.", 'error');
          }
        } catch (err) {
          showToast("Error parsing backup JSON: " + err.message, 'error', 8000);
        }
      };
      reader.readAsText(file);
      restoreFileInput.value = '';
    });
  }

  // Wipe Database reset
  const btnWipe = document.getElementById('btn-settings-wipe');
  if (btnWipe) {
    btnWipe.addEventListener('click', async () => {
      if (await showConfirm("This will delete ALL tickets and settings on this PC. This cannot be undone. Are you absolutely sure?", { title: '🚨 Factory reset', okText: 'Delete everything', danger: true })) {
        appState = {
          tickets: [],
          pendingQueueSends: [],
          settings: {
            supabaseUrl: "",   // blank = the shared address (currentServer)
            supabaseAnonKey: "",
            pathHwInfo: "", 
            pathCinebench: "",
            pathFurmark: "",
            pathPrime95: "",
            pathSsdUtility: "",
            isMaster: false,
            autoDetectHw: false,
            accentColor: "pink",
            cpuMaxTemp: 85,
            gpuMaxTemp: 80,
            minSsdSpeed: 3000,
            minSsdWrite: 2500,
            minCinebench: 10000,
            minFurmark: 5000,
            defaultTestDuration: "60",
            autoPdf: false,
            soundEnabled: true,
            disableQcLock: false,
            sortBy: "deadline",
            shopName: "Neo Tokyo Kochi",
            contactInfo: "kochi@neotokyo.in"
          }
        };
        await saveDatabase();
        renderDashboard();
        showToast("Database has been factory reset.", 'success');
        openSettingsModal();
      }
    });
  }

  // Filters and search fields triggers. Search is debounced (150 ms) — it used
  // to re-render every card on every keystroke, which got sluggish with a full
  // dashboard (the catalogue editor was already debounced; this matches it).
  let dashSearchTimer = null;
  document.getElementById('search-input').addEventListener('input', () => {
    clearTimeout(dashSearchTimer);
    dashSearchTimer = setTimeout(renderDashboard, 150);
  });
  document.getElementById('filter-status').addEventListener('change', renderDashboard);
  document.getElementById('filter-tech').addEventListener('change', renderDashboard);

  // Collapsible Completed / Passed Systems — gives active tickets more room when
  // there are many. Remembers the collapsed state in settings.
  const archiveToggle = document.getElementById('archive-toggle');
  if (archiveToggle) {
    const slab = archiveToggle.closest('.archive-slab');
    if (slab && appState.settings && appState.settings.archiveCollapsed) {
      slab.classList.add('collapsed');
      archiveToggle.setAttribute('aria-expanded', 'false');
    }
    archiveToggle.addEventListener('click', async () => {
      if (!slab) return;
      const collapsed = slab.classList.toggle('collapsed');
      archiveToggle.setAttribute('aria-expanded', String(!collapsed));
      if (!appState.settings) appState.settings = {};
      appState.settings.archiveCollapsed = collapsed;
      try { await saveDatabase(); } catch (e) {}
    });
  }

  setupFormCalculations();
  setupSerialVerification();
  setupComponentVerify();   // v2.0.0 Chunk B — serial scan + box condition rows
  setupProcurement();       // v1.9.7 — procurement incoming parts check
  setupBuildTimer();        // v2.0.0 Chunk B — assembly start/finish timer
  setupClientMode();

  // Secret technician shortcut to open settings (Ctrl + Alt + S)
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 's') {
      openSettingsModal();
    }
    // Secret technician shortcut to jump to the staff portal (Ctrl + Alt + P).
    // v2.0.0: must be signed in as T3+ — it can no longer bypass the login gate.
    if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'p') {
      // v1.11 — the same gate as the rail: whoever may open Builds.
      if (currentProfile && canOpenOfficeMode('staff')) switchScreen('staff');
      else showToast('Sign in with Builds access to open the staff portal.', 'warning');
    }
  });
}

// ==========================================================================
// SUPABASE SYNC SERVICE
// ==========================================================================
let supabaseClient = null;

// Which database this PC uses. Normally the shared address, which main.js reads
// from one file on our site (server-address.js), so all PCs move together. Only
// an address the owner typed in Settings → Cloud Database wins over it. Every PC
// set up before this saved the built-in address by itself; that is not a choice,
// so it follows the shared one too.
let dbServer = { url: '', anonKey: '', builtinUrl: '' };
async function loadDbServer() {
  try { dbServer = await ipcRenderer.invoke('server:address'); }
  catch (e) { console.error('Could not read the database address:', e && e.message); }
}
function hasOwnServer() {
  const url = String(appState.settings.supabaseUrl || '').replace(/\/+$/, '');
  if (!url || !appState.settings.supabaseAnonKey) return false;
  return url !== dbServer.builtinUrl && url !== dbServer.url;
}
function currentServer() {
  return hasOwnServer()
    ? { url: String(appState.settings.supabaseUrl).replace(/\/+$/, ''), anonKey: appState.settings.supabaseAnonKey }
    : { url: dbServer.url, anonKey: dbServer.anonKey };
}
// The address older versions saved by themselves is forgotten, and so is one
// typed by hand once it is the shared one. Kept, it would count as "set by hand"
// after the next move (or the way back), and this PC alone would stay behind,
// saving to the wrong database.
function forgetSharedServer() {
  if (!dbServer.url || !appState.settings.supabaseUrl || hasOwnServer()) return false;
  appState.settings.supabaseUrl = '';
  appState.settings.supabaseAnonKey = '';
  return true;
}
// Never switched under someone's hands: a bench test or a half-typed ticket
// finishes first, and the restart moves this PC.
const SERVER_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><ellipse cx="12" cy="5.5" rx="7" ry="2.8"/><path d="M5 5.5v13c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-13"/><path d="M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/></svg>';
let closeServerMoved = null;
function sayServerMoved() {
  if (closeServerMoved || hasOwnServer()) return;
  closeServerMoved = showToast('The Neo OS database has moved. Finish what you are doing, then close and open Neo OS.', 'warning', 0, { iconSvg: SERVER_ICON });
}
ipcRenderer.on('server:moved', (e, moved) => {
  if (moved) { sayServerMoved(); return; }
  if (closeServerMoved) { closeServerMoved(); closeServerMoved = null; }   // it went back
});

function showConflictBanner() {
  const banner = document.getElementById('ticket-conflict-banner');
  if (banner) banner.classList.remove('hidden');
}

function hideConflictBanner() {
  const banner = document.getElementById('ticket-conflict-banner');
  if (banner) banner.classList.add('hidden');
}

function initSupabase() {
  const server = currentServer();
  if (window.supabase && server.url && server.anonKey) {
    try {
      supabaseClient = window.supabase.createClient(server.url, server.anonKey);
      console.log("Supabase Client initialized successfully.");
      setupRealtimeListener();
      startCloudPolling();
      loadTicketQueryCounts();
    } catch (err) {
      console.error("Failed to initialize Supabase Client:", err);
      supabaseClient = null;
    }
  } else {
    console.log("Supabase cloud sync not active (no keys configured). Using local storage.");
    supabaseClient = null;
  }
}

// Polling fallback for cross-machine sync. The realtime listener above only
// fires if the Supabase `tickets` table is added to the `supabase_realtime`
// publication — which is OFF by default on many projects, so a test completed
// on the client PC would never reach the admin PC until an app restart. This
// timer re-pulls the cloud every 15s and refreshes whatever view is open, so
// completed diagnostics show up on the admin side within seconds regardless of
// the realtime replication setting. Cheap since 1.26.1: one short line per
// build, and only the changed ones in full (see readCloudTickets).
let cloudPollTimer = null;
function startCloudPolling() {
  if (cloudPollTimer) clearInterval(cloudPollTimer);
  cloudPollTimer = setInterval(async () => {
    if (!supabaseClient) return;
    // WQ-C1 — builds waiting for build_queue_send are retried on every tick,
    // including while the ticket modal is open (it touches no form state).
    drainPendingQueueSends().catch(e => console.warn('build queue send retry failed:', e && e.message));
    // Don't clobber a technician mid-edit: skip the pull while the ticket
    // modal is open (the realtime path shows a conflict banner for that case).
    const modal = document.getElementById('ticket-modal');
    if (modal && modal.classList.contains('active')) return;
    // A slow line: let the pull that is still running finish (a stuck one is
    // given up after a minute).
    if (ticketPull.busySince && Date.now() - ticketPull.busySince < 60000) return;
    try {
      await syncFromCloud();
      if (currentMode === 'staff') {
        renderDashboard();
      } else if (currentMode === 'client-console') {
        const sel = document.getElementById('client-ticket-select');
        const keep = sel ? sel.value : '';
        populateClientTicketSelect(keep);
      } else if (currentMode === 'client') {
        populateWelcomeTicketSelect();
        renderBenchBoard();
      }
    } catch (e) {
      console.error('Cloud poll failed:', e);
    }
  }, 15000);
}

// Upload a single ticket to Supabase. Resolves true when the row reached the
// cloud, false otherwise (no client, an error, an exception) — never throws.
// 1.23 — the practice builds (seedMockTickets: a fresh install, or Settings →
// Reseed Demo Data) stay on this PC. Saving one used to upload it to the live
// database, which the seed's own comment says must never happen.
function isPracticeTicket(t) { return /^t_mock/.test(String((t && t.id) || '')); }

async function syncTicketToCloud(ticket) {
  if (!supabaseClient || !ticket) return false;
  if (isPracticeTicket(ticket)) { console.info(`Practice build ${ticket.id} stays on this PC.`); return false; }
  // 1.23 — this PC's own upload comes back over realtime with the same time:
  // mark it ours, or an open form shows "updated by another device" for it.
  ownQueueActionAt[ticket.id] = Date.now();
  // 1.23 — uploadPending (this PC only; the upsert below names its columns, so
  // it is never uploaded) marks a build whose last upload failed. The poll
  // (syncFromCloud → retryPendingUploads) tries it again; it used to wait for
  // someone to edit that build again, and a newer copy from another PC could
  // replace it meanwhile, losing a stress run or a sign-off.
  const failed = () => { ticket.uploadPending = true; return false; };
  try {
    // The tickets table has no detected_specs column, but specs is JSONB and
    // already syncs — so nest the client-detected hardware inside specs.__detected
    // (mirrors the specs.__prices pattern). This is what makes the admin's
    // "System Hardware Specs (Verification)" panel receive what the testing
    // client auto-detected. Without this, detectedSpecs never left the client.
    const specsPayload = Object.assign({}, ticket.specs || {});
    if (ticket.detectedSpecs) specsPayload.__detected = ticket.detectedSpecs;
    if (ticket.customerSupplied) specsPayload.__customerSupplied = ticket.customerSupplied;
    // v1.11 — the old client-side "waiting queue" flag is retired: the build
    // queue is server-side (tickets.queued_at, set by build_queue_send). Always
    // false, so the server's insert guard never reads a stale flag as a send.
    specsPayload.__queued = false;

    // Stress-test progress has no dedicated columns; diagnostics is JSONB and
    // already syncs, so carry it there (same pattern as specs.__detected).
    const diagPayload = Object.assign({}, ticket.diagnostics || {});
    if (ticket.stressRuns != null) diagPayload.__stressRuns = ticket.stressRuns;
    if (ticket.stressSignedOff != null) diagPayload.__stressSignedOff = ticket.stressSignedOff;
    if (ticket.stressSignedOffAt) diagPayload.__stressSignedOffAt = ticket.stressSignedOffAt;
    // v1.9.8 — carry the real time-under-load + per-run log cross-machine so the
    // progress bar and the report's "time under stress" survive a cloud round-trip.
    if (ticket.stressTotalSec != null) diagPayload.__stressTotalSec = ticket.stressTotalSec;
    if (Array.isArray(ticket.stressLog)) diagPayload.__stressLog = ticket.stressLog;
    if (ticket.reportOverrides) diagPayload.__reportOverrides = ticket.reportOverrides;
    else delete diagPayload.__reportOverrides;

    // v1.11 — `technician` is NOT sent (nor any queue/offer column): who builds
    // it is server-owned, written only by the work_* RPCs. Leaving it out of
    // the upsert means a stale copy on this PC can never undo a claim.
    const { error } = await supabaseClient
      .from('tickets')
      .upsert({
        id: ticket.id,
        created_at: ticket.createdAt,
        updated_at: ticket.updatedAt || new Date().toISOString(),
        type: ticket.type,
        customer_name: ticket.customerName,
        // 1.14.1 — sent only when known, so an empty value never wipes a number
        // the website's New Build form saved (older Neo Service leaves it out).
        ...(ticket.customerPhone ? { customer_phone: ticket.customerPhone } : {}),
        deadline: ticket.deadline,
        missing_components_toggle: ticket.missingComponentsToggle,
        missing_components: ticket.missingComponents,
        build_checks: ticket.buildChecks,
        qc_checks: ticket.qcChecks,
        diagnostics: diagPayload,
        serials: ticket.serials,
        specs: specsPayload,
        status: ticket.status,
        completed_at: ticket.completedAt
      });
    if (error) {
      console.error("Supabase upsert failed:", error.message);
      return failed();
    }
    delete ticket.uploadPending;
    forgetPulledTicket(ticket.id);
    // Mark that this ticket has reached the cloud at least once. syncFromCloud()
    // uses this to tell "deleted remotely" (cloudSynced && absent from cloud →
    // prune) apart from "created locally, not yet uploaded" (never synced → keep),
    // so an offline-created ticket is never destroyed before it uploads.
    ticket.cloudSynced = true;
    console.log(`Synced ticket ${ticket.id} to cloud.`);
    return true;
  } catch (err) {
    console.error("Exception during ticket sync:", err);
    return failed();
  }
}

// 1.23 — builds whose upload failed, sent again (one at a time) on each poll.
// One that still fails keeps its mark for the next poll.
let pendingUploadRun = null;
function retryPendingUploads() {
  if (pendingUploadRun || !supabaseClient || !currentProfile) return pendingUploadRun;
  const list = (appState.tickets || []).filter(t => t && t.uploadPending && !isPracticeTicket(t));
  if (!list.length) return null;
  pendingUploadRun = (async () => {
    let sent = 0;
    for (const t of list) {
      // Deleted, or replaced by a newer copy from the server, since the list was made.
      if (!appState.tickets.includes(t) || !t.uploadPending) continue;
      if (await syncTicketToCloud(t)) sent++;
    }
    if (sent) {
      console.log(`Re-sent ${sent} build(s) whose earlier upload had failed.`);
      try { await saveDatabase(); } catch (e) { /* the marks are cleared in memory */ }
    }
  })().finally(() => { pendingUploadRun = null; });
  return pendingUploadRun;
}

// ── Builds waiting for build_queue_send (WQ-C1) ─────────────────────────────
// appState.pendingQueueSends holds ticket ids, outside the ticket objects
// (persisted with the local db; no mapper or merge touches it). Drained right
// after a new build's first upload and on every 15 s poll tick. Never toasts:
// it is a background retry. Drop on ok / already / assigned / closed; keep on
// not_found, NEO_DENIED or any error (the next tick tries again).
// A build MISSING from this PC is not proof that it was deleted (a signed-out
// poll, or one tick's drain running before its own sync, can leave it out for
// a while), so it is still sent; only the server's not_found for a build this
// PC no longer has drops it (gone on both sides). Deleting a build here drops
// its id at once.
let pendingQueueDrain = null;
function drainPendingQueueSends() {
  if (pendingQueueDrain) return pendingQueueDrain;   // one drain at a time
  const run = runPendingQueueDrain();
  pendingQueueDrain = run;
  // Cleared when THIS run settles — never from inside it: a run with nothing
  // to do finishes synchronously, before the assignment above.
  const done = () => { if (pendingQueueDrain === run) pendingQueueDrain = null; };
  run.then(done, done);
  return run;
}

async function runPendingQueueDrain() {
  const list = Array.isArray(appState.pendingQueueSends) ? appState.pendingQueueSends.slice() : [];
  if (!list.length || !supabaseClient || !currentProfile) return;
  const D = window.NeoQcData;
  let changed = false;
  const localTicket = (id) => (appState.tickets || []).find(x => x && x.id === id) || null;
  for (const id of list) {
    const t = localTicket(id);
    if (t && !t.cloudSynced) {
      const up = await syncTicketToCloud(t);
      if (!up) continue;
      changed = true;
    }
    if (!D || typeof D.buildQueueSend !== 'function') continue;
    let res = null;
    try { res = await D.buildQueueSend(id); }
    catch (e) { console.warn('build_queue_send for ' + id + ' will be retried:', e && e.message); continue; }
    const settled = !!res && (res.ok === true || (res.ok === false && (
      res.reason === 'assigned' || res.reason === 'closed' ||
      // not on the server and not on this PC → it was deleted
      (res.reason === 'not_found' && !localTicket(id)))));
    if (settled) changed = removePendingQueueSend(id, true) || changed;
  }
  if (changed) {
    await saveDatabase();
    notifyBuildsChanged();
  }
}

// Returns true when the id was in the list. `quiet` = the caller saves.
function removePendingQueueSend(id, quiet) {
  const list = appState.pendingQueueSends;
  if (!Array.isArray(list)) return false;
  const i = list.indexOf(id);
  if (i === -1) return false;
  list.splice(i, 1);
  if (!quiet) saveDatabase().catch(() => {});
  return true;
}

function notifyBuildsChanged() {
  try { window.dispatchEvent(new CustomEvent('neo-builds-changed')); } catch (e) {}
}

// ── One merge rule for a server row (WQ-C2 / §9.1) ──────────────────────────
// Used by realtime and syncFromCloud. When the server copy is newer or equal
// (Date.parse, never string compare: the server writes '+00:00', this PC 'Z')
// it replaces the local one. Otherwise local unsynced edits win — but the
// SERVER-OWNED fields (who builds it, the queue, the offer) always come from
// the server, because nothing on this PC may set them.
function tsMs(v) {
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : 0;
}

function mergeServerTicket(local, row) {
  const server = mapDbRowToTicket(row);
  if (!local) return server;
  if (tsMs(server.updatedAt) >= tsMs(local.updatedAt)) return server;
  SERVER_OWNED_TICKET_FIELDS.forEach(k => { local[k] = server[k]; });
  local.cloudSynced = true;
  return local;
}

// What a merge is judged by: did anything a screen shows change?
function ticketSyncSig(t) {
  if (!t) return '';
  const owned = {};
  SERVER_OWNED_TICKET_FIELDS.forEach(k => { owned[k] = t[k] === undefined ? null : t[k]; });
  return [t.updatedAt || '', t.status || '', JSON.stringify(owned)].join('|');
}

// Pull ONE build from the server and merge it (after a queue action, so the
// modal, the bench and the Builds card show the claim at once).
async function refreshTicketFromCloud(id) {
  if (!supabaseClient || !id) return false;
  try {
    const { data, error } = await supabaseClient.from('tickets').select('*').eq('id', id).maybeSingle();
    if (error || !data) return false;
    const index = appState.tickets.findIndex(t => t.id === id);
    const before = index === -1 ? null : ticketSyncSig(appState.tickets[index]);
    const merged = mergeServerTicket(index === -1 ? null : appState.tickets[index], data);
    if (index === -1) appState.tickets.push(merged);
    else appState.tickets[index] = merged;
    forgetPulledTicket(id);
    if (before !== ticketSyncSig(merged)) {
      await saveDatabase();
      notifyBuildsChanged();
      rerenderBuildViews(id);
    }
    return true;
  } catch (e) {
    console.warn('ticket refresh failed:', e && e.message);
    return false;
  }
}

function rerenderBuildViews(ticketId) {
  try {
    if (currentMode === 'staff') renderDashboard();
    else if (currentMode === 'client') { populateWelcomeTicketSelect(); renderBenchBoard(); }
  } catch (e) { console.warn('build views refresh failed:', e && e.message); }
  const modal = document.getElementById('ticket-modal');
  if (ticketId && editingTicketId === ticketId && modal && modal.classList.contains('active')) {
    renderTicketTechArea(ticketId);
  }
}

// Delete a single ticket from Supabase
async function deleteTicketFromCloud(ticketId) {
  if (!supabaseClient) return;
  // The build is already gone from this PC. If the cloud keeps it, the next
  // sync brings it back, so say so instead of only logging it. A delete the
  // server's row rules refuse comes back as "no error, 0 rows", hence count.
  const failed = (why) => showToast('Deleted on this PC, but not in the cloud (' + why + '). It will come back at the next sync.', 'error', 10000);
  try {
    const { error, count } = await supabaseClient
      .from('tickets')
      .delete({ count: 'exact' })
      .eq('id', ticketId);
    if (error) {
      console.error("Supabase delete failed:", error.message);
      failed(opsErrText(error));
    } else if (count === 0) {
      console.warn(`Cloud delete of ${ticketId} removed nothing.`);
      failed('the server did not allow it, or it was already gone');
    } else {
      console.log(`Deleted ticket ${ticketId} from cloud.`);
    }
  } catch (err) {
    console.error("Exception during ticket deletion from cloud:", err);
    failed(opsErrText(err));
  }
}

// Fetch all tickets from Supabase to sync local store
// SINGLE source of truth for Supabase row → ticket mapping.
//
// v1.5.1 — this exists because syncFromCloud() and the realtime listener each
// had their OWN copy of this mapping, and they drifted: the realtime copy was
// missing detectedSpecs / specPrices / damagedComponents. Since the realtime
// handler does `appState.tickets[index] = ticket`, every realtime update
// WIPED the client's auto-detected hardware off the ticket — which is why the
// admin's "System Hardware Specs (Verification)" panel kept showing "--" no
// matter what the testing client detected. Never inline this mapping again.
function mapDbRowToTicket(dbRow) {
  const specs = dbRow.specs || {};
  const diag = dbRow.diagnostics || {};
  return {
    stressRuns: diag.__stressRuns || 0,
    stressSignedOff: !!diag.__stressSignedOff,
    stressSignedOffAt: diag.__stressSignedOffAt || null,
    stressTotalSec: diag.__stressTotalSec || 0,
    stressLog: Array.isArray(diag.__stressLog) ? diag.__stressLog : [],
    reportOverrides: diag.__reportOverrides || null,
    id: dbRow.id,
    createdAt: dbRow.created_at,
    updatedAt: dbRow.updated_at || dbRow.created_at,
    type: dbRow.type,
    customerName: dbRow.customer_name,
    customerPhone: dbRow.customer_phone || '',
    deadline: dbRow.deadline,
    technician: dbRow.technician,
    missingComponentsToggle: dbRow.missing_components_toggle,
    missingComponents: dbRow.missing_components,
    buildChecks: dbRow.build_checks,
    qcChecks: dbRow.qc_checks,
    diagnostics: dbRow.diagnostics,
    serials: dbRow.serials,
    specs: dbRow.specs,
    specPrices: specs.__prices || null,
    // 1.19: when the customer collected it (server columns; the upsert never sends them).
    handedOverAt: dbRow.handed_over_at || null,
    handedOverBy: dbRow.handed_over_by || null,
    detectedSpecs: dbRow.detectedSpecs || specs.__detected || null,
    customerSupplied: specs.__customerSupplied || [],
    damagedComponents: dbRow.damagedComponents || specs.__damaged || null,
    // v1.11 — the work queue (server-owned; null on a server without v2.2).
    technicianEmail: dbRow.technician_email || null,
    assignedVia: dbRow.assigned_via || null,
    assignedAt: dbRow.assigned_at || null,
    queuedAt: dbRow.queued_at || null,
    offer: (dbRow.offered_to_email || dbRow.offer_expires_at) ? {
      toEmail: dbRow.offered_to_email || null,
      toName: dbRow.offered_to_name || null,
      kind: dbRow.offer_kind || null,
      byName: dbRow.offer_by_name || null,
      reason: dbRow.offer_reason || null,
      offeredAt: dbRow.offered_at || null,
      expiresAt: dbRow.offer_expires_at || null
    } : null,
    declinedEmails: Array.isArray(dbRow.declined_emails) ? dbRow.declined_emails : [],
    status: dbRow.status,
    completedAt: dbRow.completed_at,
    cloudSynced: true // came from the cloud, so it is known-synced (see prune in syncFromCloud)
  };
}

// Who a tickets SELECT runs as: the signed-in user's id, or null when nobody
// is signed in on this PC (no profile, or no Supabase session).
async function ticketReaderId() {
  if (!currentProfile || !supabaseClient || !supabaseClient.auth || typeof supabaseClient.auth.getSession !== 'function') return null;
  try {
    const { data } = await supabaseClient.auth.getSession();
    const u = data && data.session && data.session.user;
    return (u && u.id) || null;
  } catch (e) {
    return null;
  }
}

// ── What a pull downloads (1.26.1) ──────────────────────────────────────────
// The 15 s poll used to download every build in full, changed or not. The
// stress-test logs make a build about 50 KB, so a PC left open pulled hundreds
// of MB a day and used up the server's monthly data limit. Now it asks for one
// short line per build and downloads in full only the builds that need it.
//
// Every server function and every edit moves updated_at. The few changes that
// do not (a flag's history line) arrive over realtime, and one full pull at
// start, at sign-in and once an hour catches anything else.
const TICKET_BRIEF_COLUMNS = 'id,created_at,updated_at,status,technician,technician_email,assigned_via,assigned_at,' +
  'queued_at,offered_to_email,offered_to_name,offer_kind,offer_by_name,offer_reason,offered_at,offer_expires_at,' +
  'declined_emails,handed_over_at,handed_over_by';   // = what SERVER_OWNED_TICKET_FIELDS and ticketSyncSig read
const TICKET_FULL_EVERY_MS = 60 * 60 * 1000;
const TICKET_DRIFT_WAIT_MS = 2 * 60 * 1000;
const TICKET_CHUNK = 40;          // builds per request by id (keeps the address short)
const TICKET_MAX_PICKED = 80;     // more than this: one full pull is simpler
// seen: build id → { print, time, at, wait } of the copy the last pull left on
// this PC (time = the server's updated_at then).
// touched: build id → the pull that was running when the build was uploaded
// from here, or changed over realtime, so an older answer is not trusted.
const ticketPull = { seen: new Map(), touched: new Map(), turn: 0, reader: null, fullAt: 0, noBrief: false, busySince: 0 };

function ticketPrint(t) {
  const s = JSON.stringify(t) || '';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return s.length + ':' + h;
}

// This build changed outside a pull: the next poll downloads it again.
function forgetPulledTicket(id) {
  ticketPull.seen.delete(id);
  ticketPull.touched.set(id, ticketPull.turn);
}

function needsFullTicket(row, local) {
  if (!local) return true;
  const server = mapDbRowToTicket(row);
  // Newer here (an edit still waiting to upload): the local copy wins, and the
  // short line already carries the fields the server owns.
  if (tsMs(server.updatedAt) < tsMs(local.updatedAt)) return false;
  const seen = ticketPull.seen.get(row.id);
  if (!seen || ticketSyncSig(server) !== ticketSyncSig(local)) return true;
  // Changed on this PC without a new time (a form left without saving): the
  // server's copy comes back on the next tick. If a screen keeps doing it, the
  // next waits are 2, 4, 8 … minutes, so it cannot bring the big downloads back.
  return Date.now() - seen.at >= seen.wait && ticketPrint(local) !== seen.print;
}

async function readTicketPages(columns) {
  // 1.23 — read in pages: a reply stops at 1,000 rows, and every build past
  // the first 1,000 would have been dropped from this PC as "deleted".
  let rows = [];
  for (let from = 0; ; from += 1000) {
    const page = await supabaseClient.from('tickets').select(columns).order('id', { ascending: true }).range(from, from + 999);
    if (page.error) return { error: page.error };
    const got = page.data || [];
    rows = rows.concat(got);
    if (got.length < 1000) return { rows };
  }
}

// → { error } or { ids, rows, brief, full }: ids = every build on the server,
// rows = the ones downloaded in full, brief = the short lines of the others.
async function readCloudTickets(full) {
  const whole = async () => {
    const all = await readTicketPages('*');
    if (all.error) return all;
    return { ids: new Set(all.rows.map(r => r.id)), rows: all.rows, brief: [], full: true };
  };
  if (full || ticketPull.noBrief) return whole();
  const list = await readTicketPages(TICKET_BRIEF_COLUMNS);
  if (list.error) {
    if (list.error.code !== '42703') return list;
    ticketPull.noBrief = true;    // a server without one of these columns
    return whole();
  }
  const here = new Map(appState.tickets.map(t => [t.id, t]));
  const want = list.rows.filter(r => r && r.id && needsFullTicket(r, here.get(r.id))).map(r => r.id);
  if (want.length > TICKET_MAX_PICKED) return whole();
  let rows = [];
  for (let i = 0; i < want.length; i += TICKET_CHUNK) {
    const part = await supabaseClient.from('tickets').select('*').in('id', want.slice(i, i + TICKET_CHUNK));
    if (part.error) return { error: part.error };
    rows = rows.concat(part.data || []);
  }
  const picked = new Set(want);
  return { ids: new Set(list.rows.map(r => r.id)), rows, brief: list.rows.filter(r => !picked.has(r.id)), full: false };
}

// opts.full = download every build (the bench's Refresh button).
async function syncFromCloud(opts) {
  if (!supabaseClient) return;
  const turn = ++ticketPull.turn;
  ticketPull.busySince = Date.now();
  try {
    // v1.11 — the 15 s poll also runs while nobody is signed in, and tickets
    // RLS answers an anon SELECT with [] (not an error). A build missing from
    // the answer is proof of a remote delete only when the SAME person was
    // signed in for the whole request; otherwise this pull merges but never
    // prunes (a signed-out PC used to wipe its whole local cache here).
    const profileAtStart = currentProfile;
    const readerAtStart = await ticketReaderId();
    const pull = await readCloudTickets(!!(opts && opts.full) || !ticketPull.seen.size ||
      readerAtStart !== ticketPull.reader || Date.now() - ticketPull.fullAt > TICKET_FULL_EVERY_MS);

    if (pull.error) {
      console.error("Failed to fetch cloud tickets:", pull.error.message);
      return;
    }

    if (pull.ids) {
      const cloudIds = pull.ids;
      let changed = false;
      if (pull.full && cloudIds.size) { ticketPull.reader = readerAtStart; ticketPull.fullAt = Date.now(); }

      pull.rows.forEach(dbRow => {
        if (!dbRow || !dbRow.id) return;
        const index = appState.tickets.findIndex(t => t.id === dbRow.id);
        const last = ticketPull.seen.get(dbRow.id);
        const drifted = !!last && last.time === dbRow.updated_at && index !== -1 && ticketPrint(appState.tickets[index]) !== last.print;
        if (index === -1) {
          appState.tickets.push(mapDbRowToTicket(dbRow));
          changed = true;
        } else {
          // v1.11 — one merge rule (mergeServerTicket): the server copy wins
          // when newer or equal by Date.parse; otherwise local edits stay but
          // the server-owned queue fields are always taken.
          const before = ticketSyncSig(appState.tickets[index]);
          appState.tickets[index] = mergeServerTicket(appState.tickets[index], dbRow);
          if (before !== ticketSyncSig(appState.tickets[index])) changed = true;
        }
        // Remember this copy, unless a newer pull has started or the build
        // changed while this answer was on its way: then the next poll asks again.
        const now = appState.tickets[index === -1 ? appState.tickets.length - 1 : index];
        const touched = ticketPull.touched.get(dbRow.id);
        if (turn === ticketPull.turn && !(touched >= turn) && tsMs(now.updatedAt) === tsMs(dbRow.updated_at || dbRow.created_at)) {
          ticketPull.seen.set(dbRow.id, { print: ticketPrint(now), time: dbRow.updated_at, at: Date.now(),
            wait: drifted ? Math.min(last.wait * 2 || TICKET_DRIFT_WAIT_MS, TICKET_FULL_EVERY_MS) : 0 });
        } else {
          ticketPull.seen.delete(dbRow.id);
        }
      });

      // The others: nothing new to download. An edit still waiting here keeps
      // its own content and takes only the fields the server owns.
      pull.brief.forEach(row => {
        const local = appState.tickets.find(t => t.id === row.id);
        if (!local || tsMs(row.updated_at || row.created_at) >= tsMs(local.updatedAt)) return;
        const before = ticketSyncSig(local);
        mergeServerTicket(local, row);
        if (before !== ticketSyncSig(local)) changed = true;
      });

      const oldLength = appState.tickets.length;
      // Remove tickets that were DELETED remotely — but ONLY ones we know reached the
      // cloud before (cloudSynced). A ticket created locally while offline has no
      // cloudSynced flag and must be KEPT, or we would permanently destroy it before
      // it ever uploaded. (Previously this pruned every local-only ticket.)
      // And only when signed in throughout (see above).
      const readerAtEnd = await ticketReaderId();
      const mayPrune = !!readerAtStart && readerAtEnd === readerAtStart &&
        !!currentProfile && currentProfile === profileAtStart;
      // 1.23 — two more guards. An empty answer while this PC holds builds that
      // reached the cloud is read as "not allowed to read them" (a sign-in
      // without staff rights gets [] since v2.22), never as "all deleted"; and
      // a build whose last upload failed (uploadPending) is never dropped.
      const emptyButHeld = cloudIds.size === 0 && appState.tickets.some(t => t && t.cloudSynced && !isPracticeTicket(t));
      if (mayPrune && !emptyButHeld) appState.tickets = appState.tickets.filter(t => cloudIds.has(t.id) || !t.cloudSynced || t.uploadPending);
      if (appState.tickets.length !== oldLength) changed = true;

      await saveDatabase(); // Persist merged dataset locally
      console.log(`Checked ${cloudIds.size} tickets, downloaded ${pull.rows.length}, removed ${oldLength - appState.tickets.length} remotely-deleted tickets from Supabase cloud.`);
      if (changed) notifyBuildsChanged();
      // Only once the server has answered, and only for the person who was
      // signed in for the whole pull (a sign-out mid-pull sends nothing).
      if (mayPrune) retryPendingUploads();
    }
  } catch (err) {
    console.error("Exception during database sync:", err);
  } finally {
    if (turn === ticketPull.turn) ticketPull.busySince = 0;
  }
}

// Subscribe to Postgres changes on tickets table
function setupRealtimeListener() {
  if (!supabaseClient) return;
  try {
    supabaseClient
      .channel('public:tickets')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, async payload => {
        // Log the event type + id only — the full payload carries customer data.
        console.log(`Realtime event: ${payload.eventType} ${(payload.new && payload.new.id) || (payload.old && payload.old.id) || ''}`);

        if (payload.eventType === 'DELETE') {
          const deletedId = payload.old && payload.old.id;
          if (deletedId) {
            forgetPulledTicket(deletedId);
            appState.tickets = appState.tickets.filter(t => t.id !== deletedId);
            removePendingQueueSend(deletedId, true);   // deleted on the server: nothing to send
            await saveDatabase();
            // The open ticket is gone, whichever screen it was opened from.
            if (editingTicketId === deletedId) {
              document.getElementById('ticket-modal').classList.remove('active');
              editingTicketId = null;
            }
            if (currentMode === 'staff') {
              renderDashboard();
            } else if (currentMode === 'client') {
              populateWelcomeTicketSelect();
              renderBenchBoard();
            } else if (currentMode === 'client-console') {
              populateClientTicketSelect(document.getElementById('client-ticket-select').value);
            }
            notifyBuildsChanged();
          }
          return;
        }

        const dbRow = payload.new;
        if (dbRow && dbRow.id) {
          // Use the SHARED mapper (inside mergeServerTicket) — an inline copy
          // here is what silently dropped detectedSpecs/specPrices/
          // damagedComponents on every realtime update (see mapDbRowToTicket).
          // v1.11 — and the one merge rule: the server row replaces the local
          // ticket only when newer or equal (local unsynced edits win
          // otherwise), but the server-owned queue fields are always taken.
          const index = appState.tickets.findIndex(t => t.id === dbRow.id);
          const before = index === -1 ? null : ticketSyncSig(appState.tickets[index]);
          const replaced = index !== -1 && tsMs(dbRow.updated_at || dbRow.created_at) >= tsMs(appState.tickets[index].updatedAt);
          const ticket = mergeServerTicket(index === -1 ? null : appState.tickets[index], dbRow);
          if (index === -1) appState.tickets.push(ticket);
          else appState.tickets[index] = ticket;
          forgetPulledTicket(ticket.id);
          await saveDatabase();
          if (before !== ticketSyncSig(ticket)) notifyBuildsChanged();

          const modalOpen = editingTicketId === ticket.id && document.getElementById('ticket-modal').classList.contains('active');
          if (modalOpen) renderTicketTechArea(ticket.id);
          if (currentMode === 'staff') {
            renderDashboard();
            // If this ticket is currently open in the modal, show a banner instead of
            // clobbering whatever the technician is typing right now — unless
            // this PC itself just changed it through the queue (its own echo).
            const own = ownQueueActionAt[ticket.id] && (Date.now() - ownQueueActionAt[ticket.id] < 15000);
            if (modalOpen && replaced && !own) {
              showConflictBanner();
            }
          } else if (currentMode === 'client') {
            populateWelcomeTicketSelect();
            renderBenchBoard();
          } else if (currentMode === 'client-console') {
            populateClientTicketSelect(document.getElementById('client-ticket-select').value);
            const clientSelect = document.getElementById('client-ticket-select');
            if (clientSelect && clientSelect.value === ticket.id) {
              handleClientTicketSelect();
            }
          }
        }
      })
      .subscribe();
  } catch (err) {
    console.error("Failed to setup realtime listener:", err);
  }
}

// ==========================================================================
// ONLINE COMPETITOR & PRICE AUTO-PULL (PRICE-TO-PERFORMANCE ratio)
// ==========================================================================
function getCompetitorModel(detectedCpu) {
  const cpu = (detectedCpu || '').toLowerCase();
  if (cpu.includes('i9') || cpu.includes('14900') || cpu.includes('13900') || cpu.includes('7950') || cpu.includes('7900')) {
    if (cpu.includes('ryzen')) {
      return { name: "Intel Core i9-14900K", desc: "Flagship Intel 24-Core CPU", cinebench: 39500 };
    } else {
      return { name: "AMD Ryzen 9 7950X", desc: "Flagship AMD 16-Core Processor", cinebench: 38000 };
    }
  }
  if (cpu.includes('i7') || cpu.includes('14700') || cpu.includes('13700') || cpu.includes('7800') || cpu.includes('7700') || cpu.includes('5800')) {
    if (cpu.includes('ryzen')) {
      return { name: "Intel Core i7-14700K", desc: "Premium Intel 20-Core CPU", cinebench: 35000 };
    } else {
      return { name: "AMD Ryzen 7 7800X3D", desc: "Premium AMD 8-Core Gaming CPU", cinebench: 18500 };
    }
  }
  if (cpu.includes('i5') || cpu.includes('14400') || cpu.includes('14500') || cpu.includes('14600') || cpu.includes('13400') || cpu.includes('13500') || cpu.includes('13600') || cpu.includes('7600') || cpu.includes('7500') || cpu.includes('5600')) {
    if (cpu.includes('ryzen')) {
      return { name: "Intel Core i5-14400", desc: "Mainstream Intel 10-Core CPU", cinebench: 14500 };
    } else {
      return { name: "AMD Ryzen 5 7600", desc: "Mainstream AMD 6-Core CPU", cinebench: 13800 };
    }
  }
  return { name: "AMD Ryzen 5 7600", desc: "Mainstream AMD 6-Core CPU", cinebench: 13800 };
}

async function getLiveCompetitorPrice(competitorName) {
  try {
    const query = `${competitorName} price in India INR`;
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error("Fetch failed");
    const html = await res.text();

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const snippets = Array.from(doc.querySelectorAll('.result__snippet')).map(el => el.textContent);

    // Look for price patterns like ₹XX,XXX or Rs. XX,XXX or XX,XXX INR
    const priceRegex = /(?:₹|Rs\.?)\s?([0-9]{1,2},[0-9]{3})/i;
    for (const snippet of snippets) {
      const match = snippet.match(priceRegex);
      if (match) {
        return match[0].trim();
      }
    }

    // Fallback regex for USD if INR is not found
    const usdRegex = /\$\s?([0-9]{2,3})/i;
    for (const snippet of snippets) {
      const match = snippet.match(usdRegex);
      if (match) {
        const usdVal = parseInt(match[1].replace(/,/g, ''));
        const inrVal = Math.round(usdVal * 83);
        return `₹${inrVal.toLocaleString('en-IN')} (~$${usdVal})`;
      }
    }
  } catch (err) {
    console.error("Live competitor price search failed:", err);
  }
  return null;
}

function parsePriceNumeric(priceStr) {
  if (!priceStr) return 0;
  let clean = priceStr.split('(')[0];
  clean = clean.replace(/[^0-9]/g, '');
  return parseInt(clean) || 0;
}

// ==========================================================================
// SEED MOCK BUILD TICKETS
// ==========================================================================
function seedMockTickets() {
  const now = new Date();
  const getDeadline = (daysOffset) => {
    const d = new Date(now);
    d.setTime(d.getTime() + daysOffset * 24 * 60 * 60 * 1000);
    return d.toISOString();
  };

  appState.tickets = [
    {
      id: "t_mock1",
      createdAt: now.toISOString(),
      type: "build",
      customerName: "Demo customer (Test Build)",
      deadline: getDeadline(0.4), // Urgent (within 24 hrs!)
      technician: "",
      missingComponentsToggle: false,
      missingComponents: "",
      buildChecks: {
        cpuRamSsd: true,
        moboCase: true,
        cooler: false,
        cables: false,
        posted: false
      },
      qcChecks: {
        physCabinet: false, physMobo: false, physRam: false, physScrews: false,
        softWindows: false, softDrivers: false, softBios: false,
        portUsb: false, portVideo: false, portAudio: false, portWifi: false,
        wifiSpeed: null, wifiRange: null
      },
      diagnostics: {
        cpuTempMin: null, cpuTempMax: null, cpuTempAvg: null,
        gpuTempMin: null, gpuTempMax: null, gpuTempAvg: null,
        cinebench: null, furmark: null, ssdRead: null, ssdWrite: null, rivalConfigId: ""
      },
      serials: { motherboard: "", ram: "", gpu: "", ssd: "", cabinet: "" },
      specs: { cpu: "Ryzen 7 7800X3D", gpu: "RTX 4070 Ti Super", ram: "32 GB DDR5", storage: "2TB NVMe SSD" },
      status: "building",
      completedAt: null
    },
    {
      id: "t_mock2",
      createdAt: now.toISOString(),
      type: "build",
      customerName: "Adithya Nair",
      deadline: getDeadline(1.8),
      technician: "",
      missingComponentsToggle: false,
      missingComponents: "",
      buildChecks: {
        cpuRamSsd: true,
        moboCase: true,
        cooler: true,
        cables: true,
        posted: true
      },
      qcChecks: {
        physCabinet: false, physMobo: false, physRam: false, physScrews: false,
        softWindows: false, softDrivers: false, softBios: false,
        portUsb: false, portVideo: false, portAudio: false, portWifi: false,
        wifiSpeed: null, wifiRange: null
      },
      diagnostics: {
        cpuTempMin: null, cpuTempMax: null, cpuTempAvg: null,
        gpuTempMin: null, gpuTempMax: null, gpuTempAvg: null,
        cinebench: null, furmark: null, ssdRead: null, ssdWrite: null, rivalConfigId: ""
      },
      serials: { motherboard: "", ram: "", gpu: "", ssd: "", cabinet: "" },
      specs: { cpu: "Core i9-14900K", gpu: "RTX 4090", ram: "64 GB DDR5", storage: "4TB Gen4 SSD" },
      status: "waiting_qc",
      completedAt: null
    },
    {
      id: "t_mock3",
      createdAt: now.toISOString(),
      type: "build",
      customerName: "Kochi VR Studio",
      deadline: getDeadline(3),
      technician: "",
      missingComponentsToggle: true,
      missingComponents: "Gigabyte RTX 4080 Super",
      buildChecks: {
        cpuRamSsd: true,
        moboCase: false,
        cooler: false,
        cables: false,
        posted: false
      },
      qcChecks: {
        physCabinet: false, physMobo: false, physRam: false, physScrews: false,
        softWindows: false, softDrivers: false, softBios: false,
        portUsb: false, portVideo: false, portAudio: false, portWifi: false,
        wifiSpeed: null, wifiRange: null
      },
      diagnostics: {
        cpuTempMin: null, cpuTempMax: null, cpuTempAvg: null,
        gpuTempMin: null, gpuTempMax: null, gpuTempAvg: null,
        cinebench: null, furmark: null, ssdRead: null, ssdWrite: null, rivalConfigId: ""
      },
      serials: { motherboard: "", ram: "", gpu: "", ssd: "", cabinet: "" },
      specs: { cpu: "Ryzen 9 7950X", gpu: "", ram: "64 GB DDR5", storage: "2TB Gen4 SSD" },
      status: "awaiting",
      completedAt: null
    },
    {
      id: "t_mock4",
      createdAt: now.toISOString(),
      type: "build",
      customerName: "Rahul Krishna",
      deadline: getDeadline(0.9),
      technician: "",
      missingComponentsToggle: false,
      missingComponents: "",
      buildChecks: {
        cpuRamSsd: true,
        moboCase: true,
        cooler: true,
        cables: true,
        posted: true
      },
      qcChecks: {
        physCabinet: true,
        physMobo: true,
        physRam: true,
        physScrews: true,
        softWindows: true,
        softDrivers: false,
        softBios: true,
        portUsb: true,
        portVideo: true,
        portAudio: false,
        portWifi: true,
        wifiSpeed: 240,
        wifiRange: 90
      },
      diagnostics: {
        cpuTempMin: 35, cpuTempMax: 82, cpuTempAvg: 68,
        gpuTempMin: 40, gpuTempMax: 78, gpuTempAvg: 70,
        cinebench: 14200, furmark: 9400, ssdRead: 4900, ssdWrite: 3950, rivalConfigId: "1"
      },
      serials: { motherboard: "MB-84729104", ram: "RAM-984719", gpu: "GPU-7739102", ssd: "SSD-391023", cabinet: "CAB-99238" },
      specs: { cpu: "Ryzen 5 7600", gpu: "RTX 4060", ram: "16 GB DDR5", storage: "1TB SSD" },
      status: "qc_testing",
      completedAt: null
    },
    {
      id: "t_mock5",
      createdAt: now.toISOString(),
      type: "build",
      customerName: "Aswin Jose",
      deadline: getDeadline(-2), // Completed in the past
      technician: "",
      missingComponentsToggle: false,
      missingComponents: "",
      buildChecks: {
        cpuRamSsd: true,
        moboCase: true,
        cooler: true,
        cables: true,
        posted: true
      },
      qcChecks: {
        physCabinet: true, physMobo: true, physRam: true, physScrews: true,
        softWindows: true, softDrivers: true, softBios: true,
        portUsb: true, portVideo: true, portAudio: true, portWifi: true,
        wifiSpeed: 450, wifiRange: 98
      },
      diagnostics: {
        cpuTempMin: 32, cpuTempMax: 70, cpuTempAvg: 55,
        gpuTempMin: 35, gpuTempMax: 68, gpuTempAvg: 60,
        cinebench: 12500, furmark: 8200, ssdRead: 3500, ssdWrite: 3000, rivalConfigId: "1"
      },
      serials: { motherboard: "MB-11239023", ram: "RAM-449231", gpu: "GPU-2239102", ssd: "SSD-449102", cabinet: "CAB-55102" },
      specs: { cpu: "Core i5-13400", gpu: "RTX 3060", ram: "16 GB DDR4", storage: "1TB SSD" },
      status: "completed",
      completedAt: new Date(Date.now() - 48*60*60*1000).toISOString()
    }
  ];
}

// ==========================================================================
// REAL-TIME DIAGNOSTICS LOGGING & TELEMETRY
// ==========================================================================

// v1.9.8 — the diagnostics console used to be a pure DOM sink: lines were appended
// to a div and never stored anywhere, so the whole run log died when the modal
// closed and an admin on another PC only ever saw the "[SYS] idle" placeholder.
// Every line now also lands in this buffer, which is saved onto the ticket as
// diagnostics.consoleLog[] (the same pattern as diagnostics.eventLog, so it syncs
// inside the diagnostics JSONB with no schema change) and replayed into the modal.
let diagConsoleBuffer = [];
// 1.21 — true while THIS page waits for a run it started (bench-journal.js).
let diagRunStartedHere = false;
// 1.23 — a test is running on this PC: started from this page, or one this
// page reconnected to after a reload (diagReattachedRunId).
function benchRunGoing() { return !!diagRunStartedHere || !!diagReattachedRunId; }
const DIAG_CONSOLE_MAX = 2000;   // keep the synced JSONB payload bounded

function logDiagLine(text) {
  const t = String(text == null ? '' : text);
  diagConsoleBuffer.push({ t: new Date().toISOString(), line: t });
  if (diagConsoleBuffer.length > DIAG_CONSOLE_MAX) {
    diagConsoleBuffer.splice(0, diagConsoleBuffer.length - DIAG_CONSOLE_MAX);
  }
  appendConsoleLine('c-console-box', t);
  appendConsoleLine('modal-console-box', t);
}

// Replay a stored console log into a box (used when an admin opens a ticket).
function renderStoredConsole(boxId, entries) {
  const box = document.getElementById(boxId);
  if (!box) return;
  if (!Array.isArray(entries) || !entries.length) return;
  box.innerHTML = '';
  entries.forEach(e => appendConsoleLine(boxId, (e && e.line != null) ? e.line : String(e)));
}

function appendConsoleLine(boxId, text) {
  const box = document.getElementById(boxId);
  if (!box) return;
  const line = document.createElement('div');
  line.className = 'console-line';
  
  // Format line style based on contents
  if (text.includes('[RAM Error]') || text.includes('[Error]')) {
    line.style.color = 'var(--status-urgent)';
    line.style.fontWeight = 'bold';
  } else if (text.includes('[RAM]')) {
    line.style.color = 'var(--status-testing)';
  } else if (text.includes('completed') || text.includes('success') || text.includes('Passed') || text.includes('completed.')) {
    line.style.color = 'var(--status-completed)';
  } else if (text.includes('Launching') || text.includes('Spawning') || text.includes('Starting') || text.includes('Initiating')) {
    line.style.color = '#38bdf8'; // light blue
  }
  
  line.textContent = text;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
}

function updateTempBar(valId, barId, tempVal) {
  const valEl = document.getElementById(valId);
  const barEl = document.getElementById(barId);
  if (tempVal === undefined || tempVal === null) return;
  
  if (valEl) valEl.textContent = `${tempVal}°C`;
  if (barEl) {
    // Scale temp from 30 to 100
    const pct = Math.min(100, Math.max(0, ((tempVal - 30) / (100 - 30)) * 100));
    barEl.style.width = `${pct}%`;
    
    // Color thresholds
    barEl.style.background = 'var(--status-completed)'; // Cool (under 60)
    if (tempVal >= 80) {
      barEl.style.background = 'var(--status-urgent)'; // Hot
    } else if (tempVal >= 60) {
      barEl.style.background = 'var(--status-awaiting)'; // Warm
    }
  }
}

// OTA update status pill (driven by autoUpdater events forwarded from main.js)
// The website's modules open with this same sign-in (web-main.js).
async function webToken() {
  try { const { data } = await supabaseClient.auth.getSession(); return (data && data.session && data.session.access_token) || ''; } catch (e) { return ''; }
}
// A few seconds after signing in, the website sign-in gets ready in the background, so opening a module is quick.
setInterval(async () => {
  if (!currentProfile) { webToken.warmed = null; return; }
  if (webToken.warmed === currentProfile.id) return;
  webToken.warmed = currentProfile.id;
  const token = await webToken(); if (token) { ipcRenderer.send('web:hello', { token }); }
}, 2500);
// The first of this app's own screens the person may open, for leaving the ERP.
function firstOwnScreen() {
  try {
    const M = window.NeoQcModules;
    const e = (M && typeof M.list === 'function' ? M.list() : [])
      .find((x) => x && x.mode && x.mode !== 'erp' && !x.hidden && !x.spacer && canOpenOfficeMode(x.mode));
    return e ? e.mode : '';
  } catch (e) { return ''; }
}

// Neo OS: back and forward between the screens visited (office screens only; skips any no longer open).
function screenNavState() { return window.__neoScreenNav || (window.__neoScreenNav = { back: [], fwd: [], moving: false }); }
function updateScreenNav() {
  const nav = screenNavState();
  const b = document.getElementById('tb-nav-back'), f = document.getElementById('tb-nav-fwd');
  if (b) b.disabled = !nav.back.length;
  if (f) f.disabled = !nav.fwd.length;
}
function screenNavGo(dir) {
  const nav = screenNavState();
  const from = dir < 0 ? nav.back : nav.fwd, to = dir < 0 ? nav.fwd : nav.back;
  while (from.length) {
    const m = from.pop();
    if (m === currentMode) continue;
    if (NON_OFFICE_MODES.indexOf(m) === -1 && !canOpenOfficeMode(m)) continue;
    if (currentMode) to.push(currentMode);
    nav.moving = true;
    switchScreen(m);
    return;
  }
  updateScreenNav();
}
(function wireScreenNav() {
  const b = document.getElementById('tb-nav-back'), f = document.getElementById('tb-nav-fwd');
  if (b) b.addEventListener('click', () => screenNavGo(-1));
  if (f) f.addEventListener('click', () => screenNavGo(1));
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault(); screenNavGo(e.key === 'ArrowLeft' ? -1 : 1);
  });
  document.addEventListener('mouseup', (e) => { if (e.button === 3 || e.button === 4) { e.preventDefault(); screenNavGo(e.button === 3 ? -1 : 1); } });
  updateScreenNav();
})();

window.NeoBridgeSend = (channel, data) => ipcRenderer.send(channel, data); // shell.js has no bridge of its own
// The person's own theme and colour, saved on the server: the same on the website and on every PC they sign in to.
// Applied without sending it back.
ipcRenderer.on('web:look', async (event, l) => {
  if (l && l.loading && window.NeoSplash) window.NeoSplash.save(l.loading); // the loading screen for the next start
  if (!l || !currentProfile || !appState.settings) return;
  window.__neoLookFromServer = true;
  try { if (l.theme && l.theme !== themeChoiceFromSettings(appState.settings)) await setThemeChoice(l.theme); if (l.accent && l.accent !== appState.settings.accentColor) await setAccentChoice(l.accent); }
  finally { window.__neoLookFromServer = false; }
});
ipcRenderer.on('web:opened', () => { if (window.NeoSplash) window.NeoSplash.done(); if (window.NeoNav) window.NeoNav.clear(); });
// The ERP modules this person has, for the module switcher (shell.js).
ipcRenderer.on('web:modules', (event, list) => { if (window.NeoQcShell) window.NeoQcShell.setErpModules(list); });
// Leaving the ERP shows one of this app's own screens. Never routeByTier first: it may lead back to the ERP.
function leaveErp() { const first = firstOwnScreen(); if (first) switchScreen(first); else routeByTier(); }
ipcRenderer.on('web:problem', (event, why) => {
  if (window.NeoSplash) window.NeoSplash.done();
  if (window.NeoNav) window.NeoNav.clear();
  showToast(String(why || 'That module did not open. Try again.'), 'error');
  if (currentMode === 'erp') leaveErp();
});
// A website module was left: go where the person picked, or back to the screen underneath.
ipcRenderer.on('web:closed', (event, data) => {
  if (window.NeoSplash) window.NeoSplash.done();
  const t = data && data.target;
  if (t && t !== 'home' && window.NeoNav && window.NeoQcShell) window.NeoNav.land(t === 'staff' ? 'qc' : t); // it was left under the module's colour
  if (t === 'bench') { const b = document.querySelector('[data-section="bench"]'); if (b) b.click(); return; }
  if (t && t !== 'home' && canOpenOfficeMode(t)) { switchScreen(t); return; }
  if (currentMode === 'erp') leaveErp();
});

ipcRenderer.on('update:status', (event, data) => {
  const pill = document.getElementById('update-status-pill');
  if (!pill) return;

  pill.classList.remove('is-available', 'is-downloading', 'is-ready', 'is-error');
  switch (data.status) {
    case 'checking':
      pill.style.display = 'inline-block';
      pill.textContent = 'Checking for updates…';
      break;
    case 'available':
      pill.style.display = 'inline-block';
      pill.classList.add('is-available');
      pill.textContent = `Update v${data.version} found`;
      break;
    case 'downloading':
      pill.style.display = 'inline-block';
      pill.classList.add('is-downloading');
      pill.textContent = `Downloading update… ${data.percent || 0}%`;
      break;
    case 'downloaded':
      pill.style.display = 'inline-block';
      pill.classList.add('is-ready');
      pill.textContent = `Update v${data.version} ready — restart to install`;
      break;
    case 'error':
      pill.style.display = 'inline-block';
      pill.classList.add('is-error');
      pill.textContent = 'Update check failed';
      break;
    case 'not-available':
    default:
      pill.style.display = 'none';
      break;
  }
});

// Pill click: download when update found, install when downloaded
document.addEventListener('click', (e) => {
  const pill = e.target.closest('#update-status-pill');
  if (!pill) return;
  if (pill.classList.contains('is-available')) {
    pill.textContent = 'Starting download…';
    ipcRenderer.send('update:download');
  } else if (pill.classList.contains('is-ready')) {
    ipcRenderer.send('update:install');
  }
});

// IPC Receivers for Real-time metrics
ipcRenderer.on('sys:diag-log', (event, text) => {
  let modifiedText = text;
  if (text.includes("SSD")) {
    modifiedText = `[PHASE: SSD SPEEDTEST] ` + text;
  } else if (text.includes("RAM")) {
    modifiedText = `[PHASE: RAM STRESSING] ` + text;
  } else if (text.includes("FurMark") || text.includes("GPU")) {
    modifiedText = `[PHASE: GPU STRESS] ` + text;
  } else if (text.includes("Cinebench") || text.includes("CPU")) {
    modifiedText = `[PHASE: CPU BENCHMARK] ` + text;
  } else if (text.includes("LibreHardwareMonitor")) {
    modifiedText = `[PHASE: SENSOR POLLING] ` + text;
  }
  logDiagLine(modifiedText);
});

ipcRenderer.on('sys:sensor-update', (event, data) => {
  if (data.cpuTemp) {
    updateTempBar('c-hud-cpu-temp-val', 'c-hud-cpu-temp-bar', data.cpuTemp);
    updateTempBar('modal-hud-cpu-temp-val', 'modal-hud-cpu-temp-bar', data.cpuTemp);
  }
  if (data.gpuTemp) {
    updateTempBar('c-hud-gpu-temp-val', 'c-hud-gpu-temp-bar', data.gpuTemp);
    updateTempBar('modal-hud-gpu-temp-val', 'modal-hud-gpu-temp-bar', data.gpuTemp);
  }
});

// v1.8.3 — the RAM and SSD HUD cards only ever showed LIVE progress, so after a
// run finished (or the ticket was reopened) they fell back to "0% / Idle" even
// though the test had passed and the result was saved. Rebuild them from the
// stored diagnostics, the same way the temperature cards are restored.
function restoreHudFromDiagnostics(prefix, diag) {
  if (!diag) return;
  const ramVal  = document.getElementById(prefix + 'hud-ram-val');
  const ramBar  = document.getElementById(prefix + 'hud-ram-bar');
  const ramDesc = document.getElementById(prefix + 'hud-ram-desc');
  if (ramVal && diag.ramStress) {
    const passed = String(diag.ramStress).toLowerCase() === 'passed';
    ramVal.textContent = passed ? '100%' : 'FAIL';
    if (ramBar) ramBar.style.width = '100%';
    if (ramDesc) ramDesc.textContent = diag.ramDetail || (passed ? 'Completed — no errors.' : 'Errors detected.');
  }
  const ssdVal = document.getElementById(prefix + 'hud-ssd-val');
  const ssdBar = document.getElementById(prefix + 'hud-ssd-bar');
  if (ssdVal && (diag.ssdRead || diag.ssdWrite)) {
    ssdVal.textContent = `${diag.ssdRead || '--'} / ${diag.ssdWrite || '--'} MB/s`;
    if (ssdBar) ssdBar.style.width = '100%';
  }
}

ipcRenderer.on('sys:ram-update', (event, data) => {
  // v1.8.4 — a worker that failed to start/run now says so on the card instead
  // of sitting silently at "Idle / 0%".
  if (data && data.failed) {
    ['c-', 'modal-'].forEach(pfx => {
      const v = document.getElementById(pfx + 'hud-ram-val');
      const d = document.getElementById(pfx + 'hud-ram-desc');
      if (v) v.textContent = 'ERROR';
      if (d) d.textContent = data.message || 'RAM test failed to run.';
    });
    return;
  }
  const pct = data.percentDone || 0;
  const mb = data.allocatedMB || 0;
  const faults = data.faults || 0;
  const desc = `RAM: ${mb} MB under load${faults ? ` — ${faults} FAULT(S)` : ''}`;

  const cVal = document.getElementById('c-hud-ram-val');
  const cBar = document.getElementById('c-hud-ram-bar');
  const cDesc = document.getElementById('c-hud-ram-desc');
  if (cVal) cVal.textContent = `${pct}%`;
  if (cBar) cBar.style.width = `${pct}%`;
  if (cDesc) cDesc.textContent = desc;

  const mVal = document.getElementById('modal-hud-ram-val');
  const mBar = document.getElementById('modal-hud-ram-bar');
  const mDesc = document.getElementById('modal-hud-ram-desc');
  if (mVal) mVal.textContent = `${pct}%`;
  if (mBar) mBar.style.width = `${pct}%`;
  if (mDesc) mDesc.textContent = desc;
});

ipcRenderer.on('sys:prime95-update', (event, data) => {
  const elapsedMin = Math.floor((data.elapsedSec || 0) / 60);
  const totalMin = Math.round((data.durationSec || 0) / 60);
  const line = `[Prime95] Blend torture test running — ${elapsedMin}/${totalMin} min, ${data.workerCount || '?'} workers...`;
  ['c-prime95-panel', 'modal-prime95-panel'].forEach(id => {
    const panel = document.getElementById(id);
    if (panel && window.NeoQcDiagnosticsRender) {
      panel.innerHTML = window.NeoQcDiagnosticsRender.emptyState(line);
    }
  });
});

async function executeDiagnosticsWorkflow(isModal) {
  const prefix = isModal ? 'form-' : 'c-';
  const hudPrefix = isModal ? 'modal-' : 'c-';
  const btnId = isModal ? 'btn-modal-run-diagnostics' : 'btn-run-auto-diagnostics';
  const statusId = isModal ? 'modal-diagnostics-status' : 'c-diagnostics-status';
  const pulseId = isModal ? 'modal-console-pulse' : 'c-console-pulse';
  const boxId = isModal ? 'modal-console-box' : 'c-console-box';

  const btn = document.getElementById(btnId);
  const statusBox = document.getElementById(statusId);
  const pulseDot = document.getElementById(pulseId);
  const box = document.getElementById(boxId);

  if (!btn) return;

  // 1.12.4 — make sure this is the build's own PC before measuring it.
  if (!isModal) {
    const sel = document.getElementById('client-ticket-select');
    const tid = sel ? sel.value : '';
    if (tid) {
      const before = btn.textContent;
      btn.disabled = true;
      btn.textContent = '🔍 Checking this PC…';
      const go = await confirmSamePcForBuild(tid);
      btn.disabled = false;
      btn.textContent = before;
      if (!go) return;
    }
  }

  // v1.9.8 — start a fresh console capture for this run. The buffer is written
  // onto the ticket when the run finishes, so the admin can replay exactly what
  // the technician's machine printed.
  diagConsoleBuffer = [];

  btn.disabled = true;
  btn.textContent = "⚡ Stress Testing...";

  if (pulseDot) {
    pulseDot.classList.remove('idle');
    pulseDot.classList.add('testing');
  }

  // Clear previous console outputs and set default starting log
  if (box) {
    box.innerHTML = '';
    appendConsoleLine(boxId, "[SYS] Initializing embedded diagnostics engine...");
    appendConsoleLine(boxId, "[SYS] Checking Administrator permissions... OK");
  }

  // Reset progress indicators. 1.23.1 — "--" until a real reading arrives
  // (it showed a made-up 35 °C / 38 °C, which stayed if a sensor never read).
  [['hud-cpu-temp-val', 'hud-cpu-temp-bar'], ['hud-gpu-temp-val', 'hud-gpu-temp-bar']].forEach(([v, b]) => {
    const ve = document.getElementById(hudPrefix + v), be = document.getElementById(hudPrefix + b);
    if (ve) ve.textContent = '--°C';
    if (be) be.style.width = '0%';
  });
  
  const ramVal = document.getElementById(hudPrefix + 'hud-ram-val');
  const ramBar = document.getElementById(hudPrefix + 'hud-ram-bar');
  const ramDesc = document.getElementById(hudPrefix + 'hud-ram-desc');
  if (ramVal) ramVal.textContent = '0%';
  if (ramBar) ramBar.style.width = '0%';
  if (ramDesc) ramDesc.textContent = 'Initializing RAM worker...';

  const ssdVal = document.getElementById(hudPrefix + 'hud-ssd-val');
  const ssdBar = document.getElementById(hudPrefix + 'hud-ssd-bar');
  if (ssdVal) ssdVal.textContent = 'Testing...';
  if (ssdBar) ssdBar.style.width = '20%';

  // Hide SSD health card from any previous run
  const healthCardId = isModal ? 'modal-ssd-health-card' : 'c-ssd-health-card';
  const prevHealthCard = document.getElementById(healthCardId);
  if (prevHealthCard) prevHealthCard.classList.add('hidden');

  // v1.8.1 — the Testing Client uses Throttle/Stability modes; the admin modal
  // keeps its legacy dropdowns. Derive the run parameters accordingly.
  let duration, useCase, runPrime95, prime95Duration;
  if (!isModal) {
    const cfg = getClientStressConfig();
    duration = cfg.duration;
    useCase = cfg.useCase;
    runPrime95 = cfg.runPrime95;
    prime95Duration = cfg.prime95Duration;
  } else {
    const durationSelectEl = document.getElementById('modal-duration-select');
    duration = durationSelectEl ? parseInt(durationSelectEl.value) : 60;
    const ucEl = document.getElementById('modal-usecase-select');
    useCase = ucEl ? ucEl.value : 'studio';
    runPrime95 = !!document.getElementById('modal-prime95-enable')?.checked;
    const p95El = document.getElementById('modal-prime95-duration-select');
    prime95Duration = p95El ? parseInt(p95El.value) : 1200;
  }

  // Cinebench and the SSD test run alone first (their length depends on the
  // PC), then the torture part: the RAM/FurMark slice (`duration`, capped at
  // 10 min for Stability and Extreme) with Prime95 alongside for its full
  // length. So the countdown starts when main.js says the 'stress' phase has
  // begun, from the longer of the two, and the run ends when that part does.
  let timeRemaining = Math.max(duration || 0, runPrime95 ? (prime95Duration || 0) : 0);
  let tortureStarted = false;
  const showTimeLeft = () => {
    if (!statusBox) return;
    const left = !tortureStarted
      ? `Cinebench and SSD first, then ~${fmtDuration(timeRemaining * 1000)}`
      : '~' + (timeRemaining > 0 ? fmtDuration(timeRemaining * 1000) : '0s');
    statusBox.innerHTML = `Cinebench R23: <strong style="color: var(--status-testing)">Testing...</strong> | FurMark: <strong style="color: var(--status-testing)">Testing...</strong> | RAM: <strong style="color: var(--status-testing)">Testing...</strong> | ⏳ Time Remaining: <strong style="color: var(--primary-pink)">${left}</strong>`;
  };
  const onDiagPhase = (e, name) => { if (name === 'stress') { tortureStarted = true; showTimeLeft(); } };
  ipcRenderer.on('sys:diag-phase', onDiagPhase);
  showTimeLeft();

  const timerInterval = setInterval(() => {
    if (!tortureStarted) return;
    timeRemaining--;
    if (timeRemaining < 0) timeRemaining = 0;
    showTimeLeft();
  }, 1000);

  const prime95PanelId = (isModal ? 'modal-' : 'c-') + 'prime95-panel';
  const prime95Panel = document.getElementById(prime95PanelId);
  if (runPrime95 && prime95Panel && window.NeoQcDiagnosticsRender) {
    prime95Panel.innerHTML = window.NeoQcDiagnosticsRender.emptyState(
      `Prime95 running (Blend, CPU + RAM) — target ${Math.round(prime95Duration / 60)} min...`);
  }

  // 1.21 — the ticket rides with the run, so the main process can keep the
  // result for it if this window reloads before the run ends (bench-journal.js).
  const runTicketId = isModal
    ? (document.getElementById('form-ticket-id').value || editingTicketId || null)
    : ((document.getElementById('client-ticket-select') || {}).value || null);
  diagRunStartedHere = true;
  activity('bench', `Stress test started (${isModal ? 'admin' : clientStressMode}, ${Math.round(duration / 60)} min${runPrime95 ? ', Prime95 ' + Math.round(prime95Duration / 60) + ' min' : ''})`,
    { mode: isModal ? 'admin' : clientStressMode, duration, runPrime95 }, runTicketId);
  // Run diagnostics!
  // 1.24 — on the console a connected probe runs it (probe-link.js sends only
  // the run's own settings, never these Settings); the admin modal stays local.
  const res = await (isModal ? ipcRenderer.invoke.bind(ipcRenderer) : benchInvoke)('sys:run-diagnostics', {
    ...appState.settings,
    ticketId: runTicketId,
    // v1.9.8 — tell main.js WHICH mode is running so it can echo it back on the
    // result; the ticket then records what kind of run each entry was.
    mode: isModal ? 'admin' : clientStressMode,
    useCase: useCase,
    duration: duration,
    runPrime95: runPrime95,
    prime95Duration: prime95Duration
  });

  diagRunStartedHere = false;
  clearInterval(timerInterval);
  ipcRenderer.removeListener('sys:diag-phase', onDiagPhase);
  if (res && res.pendingSave) {
    // 1.23 — a finished test (it ended while the window was reloading) is still
    // to be saved on its build; starting another would have written over it.
    btn.disabled = false;
    btn.textContent = isModal ? "Run Stress Test & Auto-Fill" : stressModeLabel(clientStressMode);
    if (pulseDot) { pulseDot.classList.remove('testing'); pulseDot.classList.add('idle'); }
    const pt = res.pending && appState.tickets.find(x => x.id === res.pending.ticketId);
    showToast(`A finished stress test${pt ? ' for ' + pt.customerName : ''} is not saved on its build yet. Open that build on the bench to save it, then start this one.`, 'warning', 10000);
    checkActiveBenchRun();
    return;
  }
  if (res && res.busy) {
    // Another run is still going on this PC (started before a reload): show it.
    btn.disabled = false;
    btn.textContent = isModal ? "Run Stress Test & Auto-Fill" : stressModeLabel(clientStressMode);
    if (pulseDot) { pulseDot.classList.remove('testing'); pulseDot.classList.add('idle'); }
    showToast('A test is already running on this PC. Neo OS reconnected to it.', 'warning', 8000);
    checkActiveBenchRun();
    return;
  }
  if (res && res.runId) { try { ipcRenderer.send('diag:ack-run', res.runId); } catch (e) {} }
  await finishDiagnosticsRun(res, isModal, runTicketId);
}

// 1.21 — what happens when a stress run ends: fill the fields, record the run on
// its ticket and save. Split from executeDiagnosticsWorkflow so a run that ends
// after this window reloaded (or that finished while it was gone) is applied the
// same way — the owner lost a finished run on 4 Dec 2026 when the app reloaded.
async function finishDiagnosticsRun(res, isModal, ticketIdOverride, consoleLines) {
  const prefix = isModal ? 'form-' : 'c-';
  const hudPrefix = isModal ? 'modal-' : 'c-';
  const btn = document.getElementById(isModal ? 'btn-modal-run-diagnostics' : 'btn-run-auto-diagnostics');
  const statusBox = document.getElementById(isModal ? 'modal-diagnostics-status' : 'c-diagnostics-status');
  const pulseDot = document.getElementById(isModal ? 'modal-console-pulse' : 'c-console-pulse');
  const boxId = isModal ? 'modal-console-box' : 'c-console-box';
  const ramVal = document.getElementById(hudPrefix + 'hud-ram-val');
  const ramBar = document.getElementById(hudPrefix + 'hud-ram-bar');
  const ramDesc = document.getElementById(hudPrefix + 'hud-ram-desc');
  const ssdVal = document.getElementById(hudPrefix + 'hud-ssd-val');
  const ssdBar = document.getElementById(hudPrefix + 'hud-ssd-bar');
  const prime95Panel = document.getElementById(hudPrefix + 'prime95-panel');
  if (Array.isArray(consoleLines) && consoleLines.length) diagConsoleBuffer = consoleLines.slice();
  if (!btn) return;

  btn.disabled = false;
  btn.textContent = isModal ? "Run Stress Test & Auto-Fill"
    : stressModeLabel(clientStressMode);

  if (pulseDot) {
    pulseDot.classList.remove('testing');
    pulseDot.classList.add('idle');
  }

  if (!res.success) {
    if (statusBox) statusBox.innerHTML = `<span style="color: var(--status-urgent)">Error: ${escapeHtmlLite(res.error)}</span>`;
    appendConsoleLine(boxId, `[SYS ERROR] Diagnostics failed: ${res.error}`);
    return;
  }

  // A completed run counts toward stress-test progress (never to 100% —
  // only the technician's sign-off does that). Admin modal → the open ticket;
  // Testing Client → the selected build.
  const stressTicketId = ticketIdOverride || (isModal ? editingTicketId : (typeof clientActiveTicketId === 'function' ? clientActiveTicketId() : null));
  // v1.9.8 — pass the full result so the run's real duration + mode are recorded.
  if (stressTicketId) recordStressRun(stressTicketId, res);

  // Populate actual inputs
  document.getElementById(prefix + 'cpu-temp-min').value = res.cpuTempMin || '';
  document.getElementById(prefix + 'cpu-temp-max').value = res.cpuTempMax || '';
  document.getElementById(prefix + 'cpu-temp-avg').value = res.cpuTempAvg || '';

  document.getElementById(prefix + 'gpu-temp-min').value = res.gpuTempMin || '';
  document.getElementById(prefix + 'gpu-temp-max').value = res.gpuTempMax || '';
  document.getElementById(prefix + 'gpu-temp-avg').value = res.gpuTempAvg || '';

  // 1.12.5 — a run that measured no Cinebench score leaves the field alone, so an
  // earlier real score on this build stays visible (and is not saved over).
  const hasCbScore = res.cinebenchScore != null && res.cinebenchScore > 0;
  if (hasCbScore) document.getElementById(prefix + 'cinebench-score').value = res.cinebenchScore;
  document.getElementById(prefix + 'furmark-score').value = res.furmarkScore || '';
  document.getElementById(prefix + 'ssd-read').value = res.ssdRead || '';
  document.getElementById(prefix + 'ssd-write').value = res.ssdWrite || '';

  // Apply visual flash success highlight on the updated inputs
  const inputsToFlash = ['cpu-temp-min', 'cpu-temp-max', 'cpu-temp-avg', 'gpu-temp-min', 'gpu-temp-max', 'gpu-temp-avg', 'cinebench-score', 'furmark-score', 'ssd-read', 'ssd-write'];
  inputsToFlash.forEach(suffix => {
    const el = document.getElementById(prefix + suffix);
    if (el) {
      el.classList.add('flash-success');
      setTimeout(() => el.classList.remove('flash-success'), 1500);
    }
  });

  // Update HUD
  updateTempBar(hudPrefix + 'hud-cpu-temp-val', hudPrefix + 'hud-cpu-temp-bar', res.cpuTempAvg);
  updateTempBar(hudPrefix + 'hud-gpu-temp-val', hudPrefix + 'hud-gpu-temp-bar', res.gpuTempAvg);

  const ramSummary = res.ramError
    ? `RAM test could not run: ${res.ramError}`
    : (res.ramAllocatedMB != null
        ? `${res.ramAllocatedMB} MB stressed, ${res.ramFaults || 0} fault(s) — ${res.ramPassed ? 'passed' : 'FAILED'}`
        : (res.ramPassed ? 'RAM test passed successfully.' : 'RAM test failed!'));
  if (ramVal) ramVal.textContent = '100%';
  if (ramBar) ramBar.style.width = '100%';
  if (ramDesc) ramDesc.textContent = ramSummary;

  if (ssdVal) ssdVal.textContent = `${res.ssdRead} R / ${res.ssdWrite} W MB/s`;
  if (ssdBar) ssdBar.style.width = '100%';

  if (statusBox) {
    statusBox.innerHTML = `
      Cinebench R23: ${hasCbScore
        ? `<strong style="color: var(--status-completed)">Completed (${res.cinebenchScore} pts)</strong>`
        : `<strong style="color: var(--status-urgent)">Not measured (see console)</strong>`} |
      FurMark: <strong style="color: var(--status-completed)">Completed</strong> | 
      RAM: <strong style="color: ${res.ramPassed ? 'var(--status-completed)' : 'var(--status-urgent)'}">${res.ramPassed ? 'Passed' : 'Failed'}</strong>
    `;
  }

  appendConsoleLine(boxId, `[SYS] All stress tests completed successfully.`);
  appendConsoleLine(boxId, res.cpuTempAvg != null
    ? `[SYS] CPU avg ${res.cpuTempAvg}°C (min ${res.cpuTempMin}°C / max ${res.cpuTempMax}°C) over ${(res.cpuTempLog || []).length} samples — full run, start to finish.`
    : `[SYS] CPU temperature: no sensor samples captured (check [SENSORS] inventory above).`);
  appendConsoleLine(boxId, res.gpuTempAvg != null
    ? `[SYS] GPU avg ${res.gpuTempAvg}°C (min ${res.gpuTempMin}°C / max ${res.gpuTempMax}°C) over ${(res.gpuTempLog || []).length} samples.`
    : `[SYS] GPU temperature: no sensor samples captured (iGPU-only build or sensor not exposed).`);
  appendConsoleLine(boxId, `[SYS] Cinebench R23: ${hasCbScore ? res.cinebenchScore + ' pts' : 'not measured'} | FurMark: ${res.furmarkScore != null ? res.furmarkScore + ' pts' : 'not measured'}.`);
  appendConsoleLine(boxId, `[SYS] SSD — Read: ${res.ssdRead} MB/s, Write: ${res.ssdWrite} MB/s.`);
  appendConsoleLine(boxId, `[SYS] RAM stress test: ${res.ramPassed ? "PASSED ✓" : "FAILED ✗"}${res.ramAllocatedMB != null ? ` (${res.ramAllocatedMB} MB, ${res.ramFaults || 0} faults)` : ''}.`);

  // Query SSD health
  appendConsoleLine(boxId, `[SYS] Querying SSD health via SMART data...`);
  let ssdHealth = null;
  try {
    ssdHealth = await (isModal ? ipcRenderer.invoke.bind(ipcRenderer) : benchInvoke)('sys:check-ssd-health');
    if (ssdHealth && !ssdHealth.error) {
      renderSsdHealthCard(isModal ? 'modal' : 'c', ssdHealth);
      const lifeStr = ssdHealth.lifeRemaining != null ? `${ssdHealth.lifeRemaining}% life remaining` : 'life data N/A';
      appendConsoleLine(boxId, `[SYS] SSD: ${ssdHealth.model || 'Unknown'} — ${ssdHealth.healthStatus || 'Unknown'} — ${lifeStr}.`);
    } else {
      appendConsoleLine(boxId, `[SYS] SSD health query returned no SMART data (drive may not support it).`);
    }
  } catch(e) {
    appendConsoleLine(boxId, `[SYS] SSD health query failed: ${e.message}`);
  }

  // Build the component passport (identity + health per component)
  appendConsoleLine(boxId, `[SYS] Building component passport (CPU / GPU / RAM / storage identity)...`);
  let componentPassport = null;
  try {
    const hwId = await (isModal ? ipcRenderer.invoke.bind(ipcRenderer) : benchInvoke)('sys:component-passport');
    if (hwId && !hwId.error) {
      componentPassport = buildComponentPassport(hwId, res, ssdHealth);
      const gridId = (isModal ? 'modal' : 'c') + '-passport-grid';
      const gridEl = document.getElementById(gridId);
      if (gridEl && window.NeoQcDiagnosticsRender) {
        gridEl.innerHTML = window.NeoQcDiagnosticsRender.renderPassportGrid(componentPassport);
      }
      appendConsoleLine(boxId, `[SYS] Passport: ${componentPassport.cpu.model} | ${componentPassport.ram.totalGB}GB ${componentPassport.ram.ddrGen || 'RAM'} | ${componentPassport.storage.model || 'storage'}.`);
    } else {
      appendConsoleLine(boxId, `[SYS] Component passport query failed (${(hwId && hwId.error) || 'unknown'}).`);
    }
  } catch(e) {
    appendConsoleLine(boxId, `[SYS] Component passport failed: ${e.message}`);
  }

  // Auto-Save Diagnostics back into the loaded ticket
  const ticketId = ticketIdOverride || (isModal
    ? (document.getElementById('form-ticket-id').value || editingTicketId)
    : document.getElementById('client-ticket-select').value);

  if (ticketId) {
    const ticketIndex = appState.tickets.findIndex(t => t.id === ticketId);
    if (ticketIndex !== -1) {
      const ticket = appState.tickets[ticketIndex];
      ticket.diagnostics.cpuTempMin = res.cpuTempMin || null;
      ticket.diagnostics.cpuTempMax = res.cpuTempMax || null;
      ticket.diagnostics.cpuTempAvg = res.cpuTempAvg || null;
      ticket.diagnostics.cpuTempLog = res.cpuTempLog || null;
      // v1.9.8 — persist the run's console so it survives the modal closing and is
      // visible to the admin on another machine (rides in the diagnostics JSONB).
      ticket.diagnostics.consoleLog = diagConsoleBuffer.slice();
      ticket.diagnostics.gpuTempMin = res.gpuTempMin || null;
      ticket.diagnostics.gpuTempMax = res.gpuTempMax || null;
      ticket.diagnostics.gpuTempAvg = res.gpuTempAvg || null;
      ticket.diagnostics.gpuTempLog = res.gpuTempLog || null;
      // 1.12.5 — only a run that measured a score replaces the saved one (and its
      // mode). A run whose Cinebench failed used to wipe an earlier real score.
      if (hasCbScore) {
        ticket.diagnostics.cinebench = res.cinebenchScore;
        ticket.diagnostics.cinebenchMode = res.cinebenchMode || 'multi';
      }
      ticket.diagnostics.furmark = res.furmarkScore || null;
      ticket.diagnostics.ssdRead = res.ssdRead || null;
      ticket.diagnostics.ssdWrite = res.ssdWrite || null;
      // 1.12.4 — the per-drive table on the printed report (it was never saved).
      ticket.diagnostics.driveBenchmarks = Array.isArray(res.driveBenchmarks) && res.driveBenchmarks.length ? res.driveBenchmarks : null;
      // v1.8.0 — clock telemetry + temp source
      ticket.diagnostics.cpuClockMin = res.cpuClockMin || null;
      ticket.diagnostics.cpuClockAvg = res.cpuClockAvg || null;
      ticket.diagnostics.cpuClockMax = res.cpuClockMax || null;
      ticket.diagnostics.cpuClockLog = res.cpuClockLog || null;
      ticket.diagnostics.gpuClockMin = res.gpuClockMin || null;
      ticket.diagnostics.gpuClockAvg = res.gpuClockAvg || null;
      ticket.diagnostics.gpuClockMax = res.gpuClockMax || null;
      ticket.diagnostics.gpuClockLog = res.gpuClockLog || null;
      ticket.diagnostics.cpuTempSource = res.cpuTempSource || null;
      // 1.22 — which graphics chip the GPU numbers came from (a report whose
      // readings came from the CPU's built-in graphics says so instead of
      // passing), how hard FurMark drove the card, power, the run's phases for
      // the report's chart, the load logs, and who ran it on which PC.
      ticket.diagnostics.gpuSensor = res.gpuSensor || null;
      ticket.diagnostics.gpusSeen = res.gpusSeen || null;
      ticket.diagnostics.gpuUnderLoad = res.gpuUnderLoad || null;
      ticket.diagnostics.cpuPower = res.cpuPower || null;
      ticket.diagnostics.gpuPower = res.gpuPower || null;
      ticket.diagnostics.runPhases = Array.isArray(res.phases) && res.phases.length ? { samples: res.samples || null, list: res.phases } : null;
      ticket.diagnostics.cpuLoadLog = Array.isArray(res.cpuLoadLog) && res.cpuLoadLog.length ? res.cpuLoadLog : null;
      ticket.diagnostics.gpuLoadLog = Array.isArray(res.gpuLoadLog) && res.gpuLoadLog.length ? res.gpuLoadLog : null;
      if (res.furmarkScore) ticket.diagnostics.furmarkSettings = res.furmarkSettings || null;
      activity('bench', `Stress test finished: CPU max ${res.cpuTempMax != null ? res.cpuTempMax + '°C' : 'not measured'}, GPU max ${res.gpuTempMax != null ? res.gpuTempMax + '°C' : 'not measured'}` +
        `${res.gpuSensor ? ' (' + res.gpuSensor.name + ')' : ''}, Cinebench ${res.cinebenchScore || '—'}, RAM ${res.ramPassed ? 'passed' : 'failed'}` +
        `${res.prime95 && res.prime95.overallResult && res.prime95.overallResult !== 'not-run' ? ', Prime95 ' + res.prime95.overallResult : ''}`,
        { minutes: Math.round((res.runDurationSec || 0) / 60), cpuMax: res.cpuTempMax, gpuMax: res.gpuTempMax, gpu: res.gpuSensor ? res.gpuSensor.name : null,
          cinebench: res.cinebenchScore || null, furmark: res.furmarkScore || null, ssdRead: res.ssdRead || null, ramPassed: !!res.ramPassed }, ticket.id);
      ticket.diagnostics.benchRun = {
        by: (currentProfile && (currentProfile.full_name || currentProfile.email)) || null,
        email: (currentProfile && currentProfile.email) || null,
        pc: thisPcName(),
        via: (!isModal && window.NeoProbe && window.NeoProbe.active()) ? 'probe' : null,   // 1.24
        app: appVersionCached || null,
        startedAt: res.runStartedAt || null,
        finishedAt: res.runFinishedAt || new Date().toISOString()
      };
      if (ssdHealth && !ssdHealth.error) ticket.diagnostics.ssdHealth = ssdHealth;

      // RAM verdict + detail come from the quick sustained stress test that
      // ALWAYS runs. Previously these were only written when the opt-in Prime95
      // torture test ran, so a normal diagnostics pass left the report's RAM
      // row blank even though the RAM test had executed.
      if (res.ramError) {
        ticket.diagnostics.ramStress = 'failed';
        ticket.diagnostics.ramDetail = `RAM stress could not run: ${res.ramError}`;
      } else if (res.ramAllocatedMB != null) {
        ticket.diagnostics.ramStress = res.ramPassed ? 'passed' : 'failed';
        ticket.diagnostics.ramDetail =
          `${res.ramAllocatedMB} MB stressed for ${res.ramSeconds || 0}s — ${res.ramFaults || 0} fault(s)`;
      }
      // 1.22 — the RAM test's own numbers, kept apart: Prime95 below used to
      // overwrite ramDetail, so the report's RAM row showed Prime95's figures.
      ticket.diagnostics.ramTest = res.ramError
        ? { error: String(res.ramError) }
        : (res.ramAllocatedMB != null ? {
            passed: !!res.ramPassed, allocatedMB: res.ramAllocatedMB, targetMB: res.ramTargetMB || null,
            passes: res.ramIterations != null ? res.ramIterations : null, faults: res.ramFaults || 0, seconds: res.ramSeconds || 0
          } : (ticket.diagnostics.ramTest || null));

      // Prime95 (opt-in) is the deeper CPU+RAM torture test. When it runs it
      // OVERRIDES the quick RAM verdict with its longer, stronger result.
      if (res.prime95) {
        ticket.diagnostics.prime95 = res.prime95;
        if (res.prime95.overallResult && res.prime95.overallResult !== 'not-run') {
          ticket.diagnostics.ramStress = res.prime95.overallResult === 'pass' ? 'passed' : 'failed';
          const errorCount = (res.prime95.workers || []).reduce((sum, w) => sum + (w.errors || 0), 0);
          ticket.diagnostics.ramDetail = `Prime95 Blend, ${res.prime95.durationActualSec || 0}s, ${errorCount} error(s) across ${res.prime95.workerCount || 0} workers`;
        }
      }
      if (prime95Panel && window.NeoQcDiagnosticsRender) {
        prime95Panel.innerHTML = window.NeoQcDiagnosticsRender.renderPrime95Panel(res.prime95);
      }
      if (componentPassport) {
        ticket.diagnostics.componentPassport = componentPassport;
      }

      // 1.22 — only what the PC proved (applyEvidenceChecks); a RAM pass used
      // to tick seven checklist items, ports and BIOS included.
      if (!isModal) applyEvidenceChecks(ticket);

      ticket.updatedAt = new Date().toISOString();
      appState.tickets[ticketIndex] = ticket;
      await saveDatabase();
      await syncTicketToCloud(ticket);
    }
  }

  // 1.23 — the run is saved on ITS build (above). If someone opened another
  // build on the bench while it ran, the result boxes on screen now hold this
  // run's numbers, and Sync & Save would write them into that other build:
  // show that build's own values again.
  if (!isModal && ticketIdOverride && typeof clientActiveTicketId === 'function') {
    const shown = clientActiveTicketId();
    if (shown && shown !== ticketIdOverride) {
      try { handleClientTicketSelect(); } catch (e) { console.warn('refreshing the open build failed:', e && e.message); }
      const done = appState.tickets.find(x => x.id === ticketIdOverride);
      showToast(`The stress test for ${(done && done.customerName) || 'the other build'} finished and is saved on that build.`, 'info', 8000);
    }
  }

  if (isModal) {
    updateModalDiagnosticsStatus();
  } else {
    checkClientFormReady();
  }
}

// ══ 1.21 — a bench run that outlived its page (bench-journal.js) ═══════════
// The main process writes each run down as it goes. A page that loads asks for
// it: a run still going is shown as running (reconnected), a run that finished
// while the page was away is applied to its build as if it had just ended, and
// a run the app did not live to finish keeps the parts that had finished.
let diagReattachedRunId = null;
let diagPendingFinish = null;     // a finished run waiting for its build's bench page
let diagTaking = null;            // the run being applied now (never twice)

function benchRunClock(iso) {
  try { return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; }
}
function onClientBenchFor(tid) {
  return !!tid && currentMode === 'client-console' && typeof clientActiveTicketId === 'function' && clientActiveTicketId() === tid;
}

async function checkActiveBenchRun() {
  if (diagRunStartedHere) return;
  if (window.NeoProbe && window.NeoProbe.active()) return;   // 1.24 — probe-link.js follows the probe's run
  let run = null;
  try { run = await ipcRenderer.invoke('diag:active-run'); } catch (e) { return; }
  if (!run || !run.id || run.acked) return;
  if (run.kind === 'forge') {
    if (window.NeoForge && typeof window.NeoForge.reattach === 'function') window.NeoForge.reattach(run);
    return;
  }
  if (run.mode === 'service-qc') return;            // the service QC bench keeps its own steps
  if (run.running) { showReattachedRun(run); return; }
  takeFinishedRun(run);
}

function showReattachedRun(run) {
  const t = run.ticketId ? appState.tickets.find(x => x.id === run.ticketId) : null;
  const who = t ? t.customerName : 'a build';
  if (!onClientBenchFor(run.ticketId)) {
    if (diagReattachedRunId !== run.id) {
      showToast(`A stress test for ${who} is still running on this PC (${run.phase || 'starting'}). Open that build on the bench to watch it.`, 'warning', 10000);
    }
    diagReattachedRunId = run.id;
    return;
  }
  const first = diagReattachedRunId !== run.id || !document.querySelector('#c-console-box .console-line');
  diagReattachedRunId = run.id;
  const btn = document.getElementById('btn-run-auto-diagnostics');
  if (btn) { btn.disabled = true; btn.textContent = '⚡ Stress Testing… (reconnected)'; }
  const pulse = document.getElementById('c-console-pulse');
  if (pulse) { pulse.classList.remove('idle'); pulse.classList.add('testing'); }
  if (first) {
    const box = document.getElementById('c-console-box');
    if (box) box.innerHTML = '';
    (run.log || []).forEach(l => appendConsoleLine('c-console-box', l.line));
    diagConsoleBuffer = (run.log || []).map(l => ({ t: l.t, line: l.line }));
    appendConsoleLine('c-console-box', `[SYS] Reconnected to the test that started at ${benchRunClock(run.startedAt)}. It kept running while the window reloaded.`);
  }
  const st = document.getElementById('c-diagnostics-status');
  if (st) st.innerHTML = `Reconnected · running since ${escapeHtmlLite(benchRunClock(run.startedAt))} · now: <strong style="color: var(--status-testing)">${escapeHtmlLite(run.phase || 'starting')}</strong>`;
}

async function takeFinishedRun(run) {
  if (!run || !run.id || diagTaking === run.id) return;
  const tid = run.ticketId;
  const t = tid ? appState.tickets.find(x => x.id === tid) : null;
  if (!t) {                                         // not a build this PC knows (any more)
    try { ipcRenderer.send('diag:ack-run', run.id); } catch (e) {}
    return;
  }
  // On the bench for ANOTHER build: its fields are on screen, so wait.
  if (currentMode === 'client-console' && !onClientBenchFor(tid)) {
    if (!diagPendingFinish || diagPendingFinish.id !== run.id) {
      showToast(`A stress test for ${t.customerName} finished while the window was reloading. Open that build on the bench to save it.`, 'warning', 10000);
    }
    diagPendingFinish = run;
    return;
  }
  diagTaking = run.id;
  diagPendingFinish = null;
  diagReattachedRunId = null;
  try {
    if (run.interrupted) {
      await keepInterruptedRun(run, t);
    } else if (run.result && run.result.success) {
      await finishDiagnosticsRun(run.result, false, tid, run.log);
      showToast(`✓ The stress test for ${t.customerName} finished while the window was reloading. Its results are saved.`, 'success', 9000);
    } else if (run.result) {
      const btn = document.getElementById('btn-run-auto-diagnostics');
      if (btn && onClientBenchFor(tid)) { btn.disabled = false; btn.textContent = stressModeLabel(clientStressMode); }
      showToast('The stress test that was running did not finish: ' + (run.result.error || 'unknown error'), 'error', 9000);
    }
  } finally {
    try { ipcRenderer.send('diag:ack-run', run.id); } catch (e) {}
    diagTaking = null;
  }
}

// The app stopped during a run: keep what had finished, count the time the
// PC really spent under load, and say so on the build's event log.
async function keepInterruptedRun(run, t) {
  const p = run.partial || {};
  if (!t.diagnostics) t.diagnostics = {};
  const d = t.diagnostics;
  const kept = [];
  if (p.cinebench && p.cinebench.score) { d.cinebench = p.cinebench.score; d.cinebenchMode = p.cinebench.mode || 'multi'; kept.push(`Cinebench ${p.cinebench.score} pts`); }
  if (p.furmark && p.furmark.score) { d.furmark = p.furmark.score; kept.push(`FurMark ${p.furmark.score} pts`); }
  if (Array.isArray(p.driveBenchmarks) && p.driveBenchmarks.length) {
    d.driveBenchmarks = p.driveBenchmarks;
    const first = p.driveBenchmarks.find(r => r && r.verdict !== 'RUN FAILED');
    if (first) { d.ssdRead = first.seqRead; d.ssdWrite = first.seqWrite; }
    kept.push(`${p.driveBenchmarks.length} drive speed test${p.driveBenchmarks.length === 1 ? '' : 's'}`);
  }
  if (p.ram && p.ram.allocatedMB != null) {
    d.ramStress = p.ram.passed ? 'passed' : 'failed';
    d.ramDetail = `${p.ram.allocatedMB} MB stressed for ${p.ram.seconds || 0}s — ${p.ram.faults || 0} fault(s)`;
    // 1.23 — the report reads ramTest first: an older run's must not stand.
    d.ramTest = { passed: !!p.ram.passed, allocatedMB: p.ram.allocatedMB, targetMB: p.ram.targetMB || null,
      passes: p.ram.iterations != null ? p.ram.iterations : (p.ram.passes != null ? p.ram.passes : null), faults: p.ram.faults || 0, seconds: p.ram.seconds || 0 };
    kept.push('RAM ' + d.ramStress);
  }
  if (p.prime95 && p.prime95.overallResult && p.prime95.overallResult !== 'not-run') { d.prime95 = p.prime95; kept.push('Prime95 ' + p.prime95.overallResult); }
  if (p.temps && p.temps.cpu && d.cpuTempAvg == null) { d.cpuTempMin = p.temps.cpu.min; d.cpuTempMax = p.temps.cpu.max; d.cpuTempAvg = p.temps.cpu.avg; }
  if (p.temps && p.temps.gpu && d.gpuTempAvg == null) { d.gpuTempMin = p.temps.gpu.min; d.gpuTempMax = p.temps.gpu.max; d.gpuTempAvg = p.temps.gpu.avg; }
  if (Array.isArray(run.log) && run.log.length) d.consoleLog = run.log.slice(-400);
  addEventLog(t, `Stress run cut off during ${run.phase || 'the first step'} when Neo OS stopped — kept: ${kept.join(', ') || 'nothing had finished yet'}`, benchActor());
  const secs = Math.max(0, Math.round((Date.parse(run.finishedAt || run.startedAt) - Date.parse(run.startedAt)) / 1000));
  t.updatedAt = new Date().toISOString();
  // recordStressRun saves and syncs the build.
  recordStressRun(t.id, { stressMode: run.mode, runStartedAt: run.startedAt, runFinishedAt: run.finishedAt, runDurationSec: secs, interrupted: true, keptNothing: !kept.length });
  if (onClientBenchFor(t.id)) {
    try { handleClientTicketSelect(); } catch (e) {}
  }
  showToast(kept.length
    ? `Neo OS stopped during a stress test for ${t.customerName}. Kept what had finished: ${kept.join(', ')}.`
    : `Neo OS stopped during a stress test for ${t.customerName}, before any part had finished.`, 'warning', 12000);
}

ipcRenderer.on('sys:diag-finished', (e, run) => {
  if (!run || diagRunStartedHere) return;            // this page's own run: the invoke reply applies it
  if (run.kind === 'forge') {
    if (window.NeoForge && typeof window.NeoForge.onFinished === 'function') window.NeoForge.onFinished(run);
    return;
  }
  if (run.mode === 'service-qc') return;
  takeFinishedRun(run);
});

// ══ 1.21 — after a crash: come back where we were, and report it ═══════════
let startRecoveryDone = false;
function afterStartRecovery() {
  if (startRecoveryDone) return;
  startRecoveryDone = true;
  let recovered = null;
  try { recovered = new URLSearchParams(location.search).get('recovered'); } catch (e) { recovered = null; }
  if (recovered) {
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
    let last = null;
    try { last = JSON.parse(sessionStorage.getItem('neo.lastScreen') || 'null'); } catch (e) { last = null; }
    if (last && last.mode && last.mode !== currentMode) {
      const ok = last.mode === 'client-console' ? !!(last.id && appState.tickets.some(x => x.id === last.id))
        : (NON_OFFICE_MODES.indexOf(last.mode) !== -1 || canOpenOfficeMode(last.mode));
      if (ok) switchScreen(last.mode, last.id || undefined);
    }
    showToast(`The Neo OS window stopped (${recovered}) and was reloaded. Anything finished was kept; the details are in the log for the developer.`, 'warning', 12000);
  }
  setTimeout(checkActiveBenchRun, 1200);
  setTimeout(sendCrashReports, 4000);
}

// 1.21 — what Neo Forge (neo-forge.js) and the build's timeline and notes
// (build-journal.js) may use from the app: the builds on this PC and saving one.
// 1.24 — Neo Probe (probe-link.js, server v2.28). The console's hardware calls
// go to a connected probe on the customer's PC, otherwise to this PC as before.
function benchInvoke(channel, ...args) {
  const P = window.NeoProbe;
  if (P && P.active() && P.handles(channel)) return P.invoke(channel, args[0]);
  return ipcRenderer.invoke(channel, ...args);
}
window.NeoProbeHost = {
  ticket: (id) => appState.tickets.find(x => x.id === id) || null,
  activeTicketId: () => (typeof clientActiveTicketId === 'function' ? clientActiveTicketId() : null) || null,
  toast: (m, t) => showToast(m, t),
  confirm: (text, opts) => showConfirm(text, opts || {}),
  compare: (hw, specs) => (window.NeoBenchMatch ? window.NeoBenchMatch.compare(hw, specs) : { match: null, mismatches: [] }),
  // 1.24.1 — a Neo Forge test that ended on the probe while this window was away
  onForgeResult: (res) => { if (window.NeoForge && window.NeoForge.applyRemote) window.NeoForge.applyRemote(res); },
  // a stress run that ended on the probe while this window was reloading
  onRunResult: (res, ticketId) => {
    Promise.resolve(finishDiagnosticsRun(res || { success: false, error: 'The probe sent no result.' }, false, ticketId))
      .catch(e => console.warn('applying the probe run failed:', e && e.message));
  },
  // 1.25 — the step a case-port test is at, on the probe's screen
  onPortStep: (step) => onProbePortStep(step),
  onChange: () => renderProbeStrip()
};
// The "Testing on" strips (the console's, and My Bench's for a probe with no
// build, 1.24.1), and the parts that cannot go over a probe yet.
let probeShownKey = 'none';
function renderProbeStrip() {
  const P = window.NeoProbe;
  const on = !!(P && P.active());
  const scr = document.getElementById('client-screen');
  if (scr) scr.classList.toggle('probe-on', on && !!P.info().ticketId);
  const portPc = document.getElementById('portcert-probe-pc');
  if (portPc) portPc.textContent = (on && P.pcName()) || 'the probe’s PC';
  const host = document.getElementById('probe-strip');
  if (P && host) P.renderStrip(host);
  const benchHost = document.getElementById('bench-probe-strip');
  if (P && benchHost) P.renderStrip(benchHost, { free: true });
  // Neo Forge redraws when the PC it tests changes (not on every feed tick:
  // that would reset its menus while someone picks an option)
  const key = on ? String(P.info().sessionId) : 'none';
  if (key !== probeShownKey) {
    probeShownKey = key;
    // a port test on this PC does not carry on as the probe's
    if (portCertRunner && !portCertRunner.done && !portCertRunner.remote && portProbe()) cancelPortTest();
    if (window.NeoForge) window.NeoForge.render();
  }
}
// keeps "Online · 2 s ago" (or "No contact") current while the console shows
setInterval(() => {
  const scr = document.getElementById('client-screen');
  const bench = document.getElementById('client-welcome-screen');
  if (window.NeoProbe && window.NeoProbe.active() && ((scr && scr.classList.contains('active')) || (bench && bench.classList.contains('active')))) renderProbeStrip();
}, 5000);

window.NeoBenchHost = {
  ticket: (id) => appState.tickets.find(x => x.id === id) || null,
  activeTicketId: () => (typeof clientActiveTicketId === 'function' ? clientActiveTicketId() : null),
  samePc: (id) => confirmSamePcForBuild(id),
  who: () => (currentProfile && (currentProfile.full_name || currentProfile.email)) || null,
  pc: () => thisPcName(),
  toast: (m, t) => showToast(m, t),
  async save(t, line) {
    if (!t) return;
    if (line) addEventLog(t, line, benchActor());
    t.updatedAt = new Date().toISOString();
    await saveDatabase();
    await syncTicketToCloud(t);
    if (editingTicketId === t.id && window.NeoBuildJournal) window.NeoBuildJournal.refresh();
  }
};

async function sendCrashReports() {
  const D = window.NeoQcData;
  if (!D || typeof D.reportCrash !== 'function' || !currentProfile) return;
  let list = [];
  try { list = await ipcRenderer.invoke('crash:pending'); } catch (e) { return; }
  if (!Array.isArray(list) || !list.length) return;
  const sent = [];
  let waiting = 0;
  for (const r of list.slice(-10)) {
    // A record still waiting for Windows' events goes a minute later.
    // 1.23 — counted from when the record was written, not r.at (for a crash
    // found at the next start that is the old run's last heartbeat).
    if (!r.windowsEvents && Date.now() - Date.parse(r.recordedAt || r.at) < 120000) { waiting++; continue; }
    try { await D.reportCrash(r); sent.push(r.id); } catch (e) {
      if (/PGRST202|does not exist|NEO_DENIED/.test(String(e && e.message))) break;   // server without v2.20, or signed out
    }
  }
  if (sent.length) { try { ipcRenderer.send('crash:sent', sent); } catch (e) {} }
  if (waiting && crashSendTries < 4) { crashSendTries++; setTimeout(sendCrashReports, 60000); }
}
let crashSendTries = 0;

// Render a ticket's SAVED diagnostics (passport / Prime95) into the modal
// panels when the ticket is opened — same shared renderers used everywhere.
function renderSavedDiagnosticsPanels(ticket) {
  const R = window.NeoQcDiagnosticsRender;
  if (!R) return;
  const d = (ticket && ticket.diagnostics) || {};
  const pp = document.getElementById('modal-passport-grid');
  if (pp) pp.innerHTML = d.componentPassport ? R.renderPassportGrid(d.componentPassport) : '';
  const p95 = document.getElementById('modal-prime95-panel');
  if (p95) p95.innerHTML = (d.prime95 && d.prime95.overallResult) ? R.renderPrime95Panel(d.prime95) : '';
}

// SMBIOSMemoryType -> DDR generation (DMTF SMBIOS Memory Device type codes)
const SMBIOS_DDR_GEN = { 20: 'DDR', 21: 'DDR2', 24: 'DDR3', 26: 'DDR4', 34: 'DDR5' };

// Combine raw hardware identity (sys:component-passport) with this run's
// thermal/Prime95/SSD-health results into the diagnostics.componentPassport shape.
function buildComponentPassport(hwId, res, ssdHealth) {
  const settings = appState.settings || {};
  const cpuThrottleTemp = 95; // conservative thermal-throttle proxy, °C
  const gpuThrottleTemp = 90;

  const p95 = res && res.prime95 && res.prime95.overallResult !== 'not-run' ? res.prime95 : null;
  const p95Errors = p95 ? (p95.workers || []).reduce((s, w) => s + (w.errors || 0), 0) : null;

  const modules = ((hwId.ram && hwId.ram.modules) || []).map(m => ({
    manufacturer: m.manufacturer, partNumber: m.partNumber,
    capacityGB: m.capacityGB, speedMHz: m.speedMHz, slot: m.slot
  }));
  const smbiosTypes = ((hwId.ram && hwId.ram.modules) || []).map(m => m.smbiosType).filter(Boolean);
  const ddrGen = smbiosTypes.length ? (SMBIOS_DDR_GEN[smbiosTypes[0]] || `SMBIOS type ${smbiosTypes[0]}`) : null;

  const vramMB = hwId.gpu && hwId.gpu.vramMB;
  // A figure that still came from Win32_VideoController.AdapterRAM is clamped to a
  // UInt32, so anything landing at ~4 GB from that source is very likely a larger
  // card being under-reported. Say so on the report rather than printing a number
  // we don't trust — an 8 GB card was signed off as 4 GB this way.
  const vramCapped = (hwId.gpu && hwId.gpu.vramSource === 'wmi-adapterram') && vramMB != null && vramMB >= 4000 && vramMB <= 4096;
  const vram = vramMB != null
    ? (vramMB >= 1024 ? `${Math.round(vramMB / 1024)} GB` : `${vramMB} MB`) + (vramCapped ? ' (driver did not report — verify)' : '')
    : null;

  return {
    cpu: {
      model: hwId.cpu && hwId.cpu.model,
      cores: hwId.cpu && hwId.cpu.cores,
      threads: hwId.cpu && hwId.cpu.threads,
      baseClockMHz: hwId.cpu && hwId.cpu.baseClockMHz,
      boostClockMHz: null, // WMI MaxClockSpeed is base; boost is not reliably exposed
      tempMaxDuringTest: res ? res.cpuTempMax : null,
      throttled: res && res.cpuTempMax != null ? res.cpuTempMax >= cpuThrottleTemp : false,
      healthNote: p95 ? `Prime95 ${p95.overallResult.toUpperCase()} (${Math.round((p95.durationActualSec || 0) / 60)} min Blend)` : null
    },
    gpu: {
      model: hwId.gpu && hwId.gpu.model,
      vram: vram,
      driverVersion: hwId.gpu && hwId.gpu.driverVersion,
      tempMaxDuringTest: res ? res.gpuTempMax : null,
      throttled: res && res.gpuTempMax != null ? res.gpuTempMax >= gpuThrottleTemp : false,
      healthNote: null
    },
    ram: {
      modules: modules,
      totalGB: hwId.ram && hwId.ram.totalGB,
      ddrGen: ddrGen,
      errorsDuringPrime95: p95Errors,
      healthNote: p95
        ? (p95Errors > 0 ? `${p95Errors} error(s) during Prime95 Blend — investigate before handoff` : 'No errors during Prime95 Blend torture test')
        : 'Prime95 torture test not run'
    },
    storage: {
      model: (ssdHealth && ssdHealth.model) || (hwId.storage && hwId.storage.model),
      mediaType: (ssdHealth && ssdHealth.mediaType) || (hwId.storage && hwId.storage.mediaType),
      interface: hwId.storage && hwId.storage.busType,
      sizeGB: (ssdHealth && ssdHealth.sizeGB) || (hwId.storage && hwId.storage.sizeGB),
      wear: ssdHealth ? ssdHealth.wear : null,
      lifeRemaining: ssdHealth ? ssdHealth.lifeRemaining : null,
      powerOnHours: ssdHealth ? ssdHealth.powerOnHours : null,
      healthStatus: ssdHealth ? ssdHealth.healthStatus : null,
      readErrors: ssdHealth ? ssdHealth.readErrors : null,
      writeErrors: ssdHealth ? ssdHealth.writeErrors : null
    }
  };
}

function renderSsdHealthCard(prefix, h) {
  const card  = document.getElementById(prefix + '-ssd-health-card');
  const badge = document.getElementById(prefix + '-ssd-health-badge');
  const model = document.getElementById(prefix + '-ssd-health-model');
  const type  = document.getElementById(prefix + '-ssd-health-type');
  const life  = document.getElementById(prefix + '-ssd-health-life');
  const hours = document.getElementById(prefix + '-ssd-health-hours');
  const bar   = document.getElementById(prefix + '-ssd-health-bar');
  if (!card) return;

  card.classList.remove('hidden');

  const healthStatus = (h.healthStatus || 'Unknown').toLowerCase();
  const lifeRemaining = h.lifeRemaining;

  let tier = 'healthy';
  if (healthStatus.includes('warning') || (lifeRemaining != null && lifeRemaining < 30)) tier = 'warning';
  if (healthStatus.includes('unhealthy') || healthStatus.includes('failed') || (lifeRemaining != null && lifeRemaining < 10)) tier = 'critical';

  const badgeLabels = { healthy: '✓ Healthy', warning: '⚠ Warning', critical: '✕ Critical' };
  if (badge) { badge.textContent = badgeLabels[tier]; badge.className = `ssd-health-badge ${tier}`; }
  if (model) model.textContent = h.model || 'Unknown Drive';
  if (type)  type.textContent  = h.mediaType || 'SSD';
  if (life)  life.textContent  = lifeRemaining != null ? `${lifeRemaining}%` : 'N/A (no SMART)';
  // Distinguish "0 hours" (drive says so) from "not exposed by this controller"
  // — the v1.4.3 SSD probe labels the source so we can tell the difference.
  if (hours) {
    if (h.powerOnHours != null && h.powerOnHours > 0) {
      hours.textContent = `${h.powerOnHours.toLocaleString()} hrs`;
    } else if (h.powerOnHoursSource === 'not-exposed') {
      hours.textContent = 'Not reported by drive';
    } else {
      hours.textContent = 'N/A';
    }
  }

  const barPct = lifeRemaining != null ? Math.max(0, Math.min(100, lifeRemaining)) : 0;
  if (bar) {
    bar.style.width = `${barPct}%`;
    bar.className = `ssd-health-bar-fill${tier !== 'healthy' ? ' ' + tier : ''}`;
  }
}

// Accent Color Theme Applier
// ==========================================================================
// APPEARANCE (v1.10) — theme (light / dark / match Windows) + accent colour.
// Settings → Appearance applies a choice the moment it is clicked and keeps
// it in this PC's local database (appState.settings). darkMode is still
// written alongside, so a PC rolled back to 1.9.x keeps the same look.
// ==========================================================================
// 1.16.1 — Sand (warm light) and Midnight (deep dark) join Light and Dark;
// all four are Neo Glass (neo-theme.css body.theme-sand / body.theme-midnight).
const THEME_CHOICES = ['light', 'dark', 'sand', 'midnight', 'system'];

// main colour, its rgb channels (for rgba(var(--primary-pink-rgb), a)), the
// hover shade, and the light/dark ends of the logo gradient.
const ACCENTS = {
  // 1.16: Neo pink = Rubylicious, the brand pink (Neo Glass theme, neo-theme.css).
  pink:   { primary: '#DA1A5D', rgb: '218, 26, 93',  hover: '#BC1F59', light: '#E83C7E', dark: '#BC1F59' },
  red:    { primary: '#ef4444', rgb: '239, 68, 68',  hover: '#dc2626', light: '#f87171', dark: '#b91c1c' },
  purple: { primary: '#8b5cf6', rgb: '139, 92, 246', hover: '#7c3aed', light: '#a78bfa', dark: '#6d28d9' },
  blue:   { primary: '#3b82f6', rgb: '59, 130, 246', hover: '#2563eb', light: '#60a5fa', dark: '#1d4ed8' },
  cyan:   { primary: '#06b6d4', rgb: '6, 182, 212',  hover: '#0891b2', light: '#22d3ee', dark: '#0e7490' },
  green:  { primary: '#10b981', rgb: '16, 185, 129', hover: '#059669', light: '#34d399', dark: '#047857' },
  gold:   { primary: '#f59e0b', rgb: '245, 158, 11', hover: '#d97706', light: '#fbbf24', dark: '#b45309' }
};

let systemThemeQuery = null;

// The saved choice. PCs from before v1.10 only have darkMode (true / false /
// never set — the light look).
function themeChoiceFromSettings(s) {
  if (s && THEME_CHOICES.indexOf(s.theme) !== -1) return s.theme;
  if (s && s.darkMode === true) return 'dark';
  return 'light';
}

function resolvedTheme(choice) {
  if (choice === 'system') {
    try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
    catch (e) { return 'light'; }
  }
  return (choice === 'dark' || choice === 'midnight') ? 'dark' : 'light';
}

function applyThemeChoice(choice) {
  const dark = resolvedTheme(choice) === 'dark';
  document.body.classList.toggle('dark-mode', dark);
  document.body.classList.toggle('light-mode', !dark);
  document.body.classList.toggle('theme-sand', choice === 'sand');
  document.body.classList.toggle('theme-midnight', choice === 'midnight');
  // "Match Windows" follows a Windows theme change live, without a restart.
  if (!systemThemeQuery) {
    try {
      systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const follow = () => {
        if (themeChoiceFromSettings(appState.settings) === 'system') applyThemeChoice('system');
      };
      if (systemThemeQuery.addEventListener) systemThemeQuery.addEventListener('change', follow);
      else if (systemThemeQuery.addListener) systemThemeQuery.addListener(follow);
    } catch (e) { /* no matchMedia: light / dark still work */ }
  }
}

async function setThemeChoice(choice) {
  if (THEME_CHOICES.indexOf(choice) === -1) return;
  if (!appState.settings) appState.settings = {};
  appState.settings.theme = choice;
  appState.settings.darkMode = resolvedTheme(choice) === 'dark';
  applyThemeChoice(choice);
  renderAppearanceSettings();
  if (!window.__neoLookFromServer) ipcRenderer.send('web:save-look', { theme: choice });
  try { await saveDatabase(); } catch (e) { console.warn('saving the theme failed:', e && e.message); }
}

async function setAccentChoice(color) {
  if (!Object.prototype.hasOwnProperty.call(ACCENTS, color)) return;
  if (!appState.settings) appState.settings = {};
  appState.settings.accentColor = color;
  applyAccentColor(color);
  renderAppearanceSettings();
  if (!window.__neoLookFromServer) ipcRenderer.send('web:save-look', { accent: color });
  try { await saveDatabase(); } catch (e) { console.warn('saving the accent colour failed:', e && e.message); }
}

// Mark the current theme and accent in Settings → Appearance.
function renderAppearanceSettings() {
  const choice = themeChoiceFromSettings(appState.settings);
  document.querySelectorAll('[data-theme-choice]').forEach(b => {
    const on = b.getAttribute('data-theme-choice') === choice;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const saved = appState.settings && appState.settings.accentColor;
  const accent = Object.prototype.hasOwnProperty.call(ACCENTS, saved) ? saved : 'pink';
  document.querySelectorAll('[data-accent]').forEach(b => {
    const on = b.getAttribute('data-accent') === accent;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
}

function setupAppearanceSettings() {
  document.querySelectorAll('[data-theme-choice]').forEach(b => {
    b.addEventListener('click', () => setThemeChoice(b.getAttribute('data-theme-choice')));
  });
  document.querySelectorAll('[data-accent]').forEach(b => {
    b.addEventListener('click', () => setAccentChoice(b.getAttribute('data-accent')));
  });
  renderAppearanceSettings();
}

function applyAccentColor(color) {
  const a = Object.prototype.hasOwnProperty.call(ACCENTS, color) ? ACCENTS[color] : ACCENTS.pink;
  const root = document.documentElement;
  root.style.setProperty('--primary-pink', a.primary);
  root.style.setProperty('--primary-pink-rgb', a.rgb);
  root.style.setProperty('--primary-pink-hover', a.hover);
  // 1.23 — readable with ANY accent (neo-theme.css uses these). Cyan, green
  // and gold are light colours: as text on a light theme they read about
  // 2:1, and white text on them 2.4:1. Each accent is deepened (towards
  // black, same hue) only as far as it needs: --nt-brand-l is the accent as
  // TEXT on the light themes (4.5:1 even on a tinted, selected row);
  // --accent-fill is the accent BEHIND white text (buttons, avatars).
  // Neo pink already passes as a fill, so its buttons do not change.
  const accentRgb = (h) => { const n = parseInt(String(h).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const accentLum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const deepenAccent = (h, need) => {
    let c = accentRgb(h);
    for (let i = 0; i < 80 && 1.05 / (accentLum(c) + 0.05) < need; i++) c = c.map(v => v * 0.97);
    return 'rgb(' + c.map(Math.round).join(', ') + ')';
  };
  root.style.setProperty('--nt-brand-l', deepenAccent(a.primary, 7.5));
  root.style.setProperty('--accent-fill', deepenAccent(a.primary, 4.6));
  root.style.setProperty('--accent-fill-hover', deepenAccent(a.hover, 5.4));
  // Round avatars draw a gradient that starts lighter than the fill, so an
  // accent that had to be deepened is deepened a little more for them.
  const passesAsFill = 1.05 / (accentLum(accentRgb(a.primary)) + 0.05) >= 4.6;
  root.style.setProperty('--accent-fill-deep', passesAsFill ? a.primary : deepenAccent(a.primary, 7));
  // The Neo Tokyo mark on the splash and sign-in screens follows the accent.
  ['splash-logo-grad', 'login-logo-grad'].forEach(id => {
    const grad = document.getElementById(id);
    if (!grad) return;
    const stops = grad.querySelectorAll('stop');
    if (stops.length < 3) return;
    stops[0].setAttribute('stop-color', a.light);
    stops[1].setAttribute('stop-color', a.primary);
    stops[2].setAttribute('stop-color', a.dark);
  });
}

// Format Date to YYYY-MM-DDTHH:MM (UTC-based to prevent timezone shifting)
function formatDateTimeLocal(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    // The field shows and takes this PC's time (see formatDateShort).
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch (e) {
    return '';
  }
}

// ==========================================================================
// EVENT LOG SYSTEM
// ==========================================================================
// Creates a log entry object for the ticket event history
// 1.22 — who did it, and on which PC: "Priya on QC-BENCH-2". Bench events
// used to be signed "Testing Client", so a report could not say who ran it.
let appVersionCached = null;
try { ipcRenderer.invoke('app:get-version').then(v => { appVersionCached = v || null; }).catch(() => {}); } catch (e) { /* tests */ }
function thisPcName() {
  // 1.24 — a run over a probe happened on the probe's PC.
  const P = window.NeoProbe;
  if (P && P.active && P.active()) { const n = P.pcName(); if (n) return n; }
  try { return require('os').hostname() || null; } catch (e) { return null; }
}
// 1.22 — one line in the activity log (activity-log.js); never throws.
function activity(kind, summary, detail, ticketId) {
  try { if (window.NeoActivity) window.NeoActivity.log(kind, summary, detail || null, ticketId || null); } catch (e) { /* the log never stops the app */ }
}
function ticketCode(id) { return '#' + String(id || '').slice(-6).toUpperCase(); }

function benchActor() {
  const who = (currentProfile && (currentProfile.full_name || currentProfile.email)) || 'Not signed in';
  const pc = thisPcName();
  return pc ? `${who} on ${pc}` : who;
}

// 1.22 — the checklist items a test can PROVE, ticked (or unticked) from the
// evidence on the ticket; everything else is for the technician to tick.
//   portUsb   — every USB socket tested on the case passed (one failed → not ticked)
//   portAudio — the front headphone jack test passed
//   portVideo — Windows saw a display on the graphics outputs
// The case, BIOS, drivers and Wi-Fi antenna need a person to look.
function applyEvidenceChecks(t) {
  if (!t) return;
  if (!t.qcChecks) t.qcChecks = {};
  const d = t.diagnostics || {};
  const ports = Array.isArray(d.casePorts) ? d.casePorts.filter(p => p && (p.status === 'pass' || p.status === 'fail')) : [];
  const isAudio = (p) => /head|audio|jack|mic/i.test(String(p.label || ''));
  const usb = ports.filter(p => !isAudio(p));
  const audio = ports.filter(isAudio);
  if (usb.length) t.qcChecks.portUsb = usb.every(p => p.status === 'pass');
  if (audio.length) t.qcChecks.portAudio = audio.every(p => p.status === 'pass');
  const outs = d.portScan && Array.isArray(d.portScan.videoOutputs) ? d.portScan.videoOutputs : [];
  if (outs.length) t.qcChecks.portVideo = true;
}

function createEventLogEntry(event, user) {
  return {
    timestamp: new Date().toISOString(),
    event,
    user: user || 'System'
  };
}

// Safely appends an event to a ticket's diagnostics.eventLog array
function addEventLog(ticket, event, user) {
  if (!ticket) return;
  if (!ticket.diagnostics) ticket.diagnostics = {};
  if (!ticket.diagnostics.eventLog || !Array.isArray(ticket.diagnostics.eventLog)) {
    ticket.diagnostics.eventLog = [];
  }
  ticket.diagnostics.eventLog.push(createEventLogEntry(event, user));
  activity('ticket', `${ticketCode(ticket.id)}${ticket.customerName ? ' (' + ticket.customerName + ')' : ''}: ${event}`, user ? { by: user } : null, ticket.id);
}

// Renders the event log timeline in the admin modal
function renderEventLog(ticket) {
  const container = document.getElementById('modal-event-log-timeline');
  if (!container) return;

  const events = (ticket && ticket.diagnostics && Array.isArray(ticket.diagnostics.eventLog))
    ? ticket.diagnostics.eventLog
    : [];

  if (events.length === 0) {
    container.innerHTML = `<div class="event-log-empty">No events recorded yet. Activity will appear here when the ticket is updated.</div>`;
    return;
  }

  // Render in reverse chronological order (newest first)
  const sorted = [...events].reverse();
  container.innerHTML = sorted.map((entry, i) => {
    const timeStr = formatDateShort(entry.timestamp);
    const isRecent = i === 0;
    return `
      <div class="event-log-item${isRecent ? ' event-log-recent' : ''}">
        <div class="event-log-dot"></div>
        <div class="event-log-content">
          <div class="event-log-event">${escapeHtmlLite(entry.event)}</div>
          <div class="event-log-meta">
            <span class="event-log-user">${escapeHtmlLite(entry.user || 'System')}</span>
            <span class="event-log-time">${timeStr}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function checkSpecsMatch() {
  const ticketId = document.getElementById('client-ticket-select').value;
  if (!ticketId) return;
  const ticket = appState.tickets.find(t => t.id === ticketId);
  if (!ticket) return;
  // NOTE: no early return on !detectedSpecs — the per-row chips render
  // meaningful pre-detection states ("awaiting detect", physical ticks).

  // v1.4.4 fix — cross-check via token-set scoring instead of naive substring.
  // Retail names ("ASUS PRIME B650M-A WIFI DDR5 mATX Motherboard") and WMIC
  // detections ("PRIME B650M-A WIFI") share the model tokens but neither is a
  // strict substring of the other, so `.includes()` reported MISMATCH on
  // genuinely-matching builds. NeoQcMatcher.score() ignores vendor / noise
  // words, weights model numbers, and returns a 0–1 similarity we can gate on.
  var scoreFn = (window.NeoQcMatcher && window.NeoQcMatcher.score) || null;
  var tokenize = (window.NeoQcMatcher && window.NeoQcMatcher.tokenize) || null;

  function tokenMatch(target, detected) {
    if (!target) return true; // no target set → nothing to mismatch
    if (!detected) return false;
    // Canonicalise brand synonyms first (Micro-Star International → msi) so the
    // trade name on the target matches the legal name WMI reports.
    var a = brandNorm(String(target).toLowerCase()).trim();
    var b = brandNorm(String(detected).toLowerCase()).trim();
    if (!a || !b) return !a;
    // Fast path: exact / substring hit (handles perfectly-typed specs).
    if (a === b || a.indexOf(b) !== -1 || b.indexOf(a) !== -1) return true;
    if (!scoreFn || !tokenize) {
      // Fallback: any shared 4+ char word wins (still better than the old logic).
      var aw = a.split(/\W+/).filter(function (w) { return w.length >= 4; });
      for (var i = 0; i < aw.length; i++) if (b.indexOf(aw[i]) !== -1) return true;
      return false;
    }
    // Symmetric coverage: score how much of the SHORTER side is covered by
    // the LONGER side. Retail names are long and WMIC names are short, so
    // matching in one direction alone is unreliable (see v1.4.1 note about
    // matcher direction). 0.55 mirrors the catalog-match SUGGEST threshold.
    var at = tokenize(a), bt = tokenize(b);
    if (!at.length || !bt.length) return false;
    var sAB = scoreFn(at, new Set(bt));
    var sBA = scoreFn(bt, new Set(at));
    return Math.max(sAB, sBA) >= 0.55;
  }

  // ── v1.4.9 category-aware fallbacks ────────────────────────────────
  // Detection tools often can't see brand/model (RAM SPD hidden, generic
  // NVMe strings, …). When the NAME doesn't match, fall back to what the
  // hardware can honestly tell us: capacity for RAM/SSD (+ DDR-gen guard),
  // shared model numbers for GPU/mobo. CPU strings are always complete →
  // CPU stays name-match only.

  function capacityGB(s) {
    if (!s) return null;
    var str = String(s).toLowerCase();
    // Kit notation → total capacity. "2 x 16GB", "16GB x 2", or a bare "16x2"
    // (module count is the small side). This makes a 2x16 = 32 GB kit compare
    // correctly against a detected ~31.8 GB.
    var m = str.match(/(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*gb/) || str.match(/(\d+(?:\.\d+)?)\s*gb\s*x\s*(\d+)/);
    if (m) return parseFloat(m[1]) * parseFloat(m[2]);
    var k = str.match(/(\d+)\s*x\s*(\d+)/);
    if (k) {
      var a = parseInt(k[1], 10), b = parseInt(k[2], 10);
      var lo = Math.min(a, b), hi = Math.max(a, b);
      if (lo >= 1 && lo <= 8 && hi >= 4) return lo * hi;           // plausible RAM kit
    }
    var best = null, re = /(\d+(?:\.\d+)?)\s*(tb|gb)/g, mm;
    while ((mm = re.exec(str))) {
      var v = parseFloat(mm[1]) * (mm[2] === 'tb' ? 1000 : 1);
      if (best === null || v > best) best = v;                     // biggest figure = the capacity
    }
    return best;
  }
  function capacityMatches(target, detected) {
    var t = capacityGB(target), d = capacityGB(detected);
    if (t == null || d == null) return false;
    // Real drives/RAM report short of the label (GiB vs GB, reserved space):
    // 2TB → 1863 GB, 32GB → 31.8 GB. Accept detected in [0.82, 1.15] × target.
    var r = d / t;
    return r >= 0.82 && r <= 1.15;
  }
  function ddrGenConflict(target, detected) {
    var t = /ddr\s*(\d)/i.exec(target || ''), d = /ddr\s*(\d)/i.exec(detected || '');
    return !!(t && d && t[1] !== d[1]);
  }
  function modelNumsMatch(target, detected) {
    if (!target || !detected) return false;
    // Digit-led (4070, 7800x3d) AND letter-led (b650m, x870e, z790) model
    // tokens. Also match a shorter chipset token inside a longer board model:
    // target "b850m" ⊇ detected "b850" (WMI drops the form-factor suffix).
    var re = /\b[a-z]?\d{3,5}[a-z0-9]*\b/g;
    var t = String(target).toLowerCase().match(re) || [];
    var d = String(detected).toLowerCase().match(re) || [];
    var dSet = new Set(d);
    for (var i = 0; i < t.length; i++) {
      if (dSet.has(t[i])) return true;
      // prefix/suffix containment for chipset-vs-board (len ≥ 4 to stay strict)
      if (t[i].length >= 4) {
        for (var j = 0; j < d.length; j++) {
          if (d[j].length >= 4 && (t[i].indexOf(d[j]) === 0 || d[j].indexOf(t[i]) === 0)) return true;
        }
      }
    }
    return false;
  }

  // v1.8.1 — brand-alias canonicaliser. WMI reports full legal names
  // ("Micro-Star International Co., Ltd.") while the invoice/target uses the
  // trade name ("MSI"). Without this, a correct board reads as a mismatch.
  var BRAND_ALIASES_MATCH = [
    [/micro[-\s]?star(\s+international)?(\s+co\.?,?\s*ltd\.?)?/gi, 'msi'],
    [/asustek(\s+computer(\s+inc\.?)?)?/gi, 'asus'],
    [/giga[-\s]?byte(\s+technology(\s+co\.?,?\s*ltd\.?)?)?/gi, 'gigabyte'],
    [/advanced\s+micro\s+devices(,?\s*inc\.?)?/gi, 'amd'],
    [/nvidia\s+corporation/gi, 'nvidia'],
    [/intel\s+corporation/gi, 'intel'],
    [/asrock(\s+incorporation)?/gi, 'asrock'],
    [/sapphire\s+technology/gi, 'sapphire'],
    [/zotac(\s+international)?/gi, 'zotac'],
    [/palit\s+microsystems/gi, 'palit'],
    [/power\s?color|tul\s+corporation/gi, 'powercolor'],
    [/kingston\s+technology/gi, 'kingston'],
    [/team\s?group/gi, 'teamgroup'],
    [/g\.?\s?skill(\s+international)?/gi, 'gskill'],
    [/corsair(\s+memory)?/gi, 'corsair'],
    [/samsung\s+electronics/gi, 'samsung'],
    [/western\s+digital/gi, 'wd'],
    [/seagate(\s+technology)?/gi, 'seagate'],
    [/micron\s+technology/gi, 'micron'],
    [/(cooler\s?master|coolermaster)/gi, 'coolermaster'],
    [/deep\s?cool/gi, 'deepcool']
  ];
  function brandNorm(s) {
    if (!s) return s;
    var out = String(s);
    for (var i = 0; i < BRAND_ALIASES_MATCH.length; i++) {
      out = out.replace(BRAND_ALIASES_MATCH[i][0], BRAND_ALIASES_MATCH[i][1]);
    }
    return out.replace(/\bco\.?,?\s*ltd\.?\b/gi, ' ').replace(/\binc\.?\b/gi, ' ').replace(/\s+/g, ' ').trim();
  }

  var specs = ticket.specs || {};
  // Merge the full inventory (v1.6.0) into the detected values so the checker
  // uses the richest string available — the older sys:detect-hw field could be
  // blank while the inventory has the real board name.
  var inv = (detectedSpecs && detectedSpecs.inventory) || null;
  var det = detectedSpecs || {};
  if (inv) {
    var imb = inv.motherboard || {};
    if (!det.motherboard && (imb.manufacturer || imb.model)) det = Object.assign({}, det, { motherboard: [imb.manufacturer, imb.model].filter(Boolean).join(' ') });
    if (inv.cpus && inv.cpus[0] && !det.cpu) det = Object.assign({}, det, { cpu: inv.cpus[0].name });
    if (inv.gpus && inv.gpus[0] && !det.gpu && !det.dgpu) det = Object.assign({}, det, { gpu: inv.gpus[0].name });
    if (inv.disks && inv.disks[0] && !det.storage) det = Object.assign({}, det, { storage: [inv.disks[0].model, inv.disks[0].sizeGB ? inv.disks[0].sizeGB + ' GB' : ''].filter(Boolean).join(' ') });
  }
  var detectionRan = !!detectedSpecs;

  var autoCats = [
    { cat: 'mobo',    label: 'motherboard', target: specs.mobo,    detected: det.motherboard,          fallback: 'model' },
    { cat: 'cpu',     label: 'CPU',         target: specs.cpu,     detected: det.cpu,                  fallback: null },
    { cat: 'gpu',     label: 'GPU',         target: specs.gpu,     detected: det.dgpu || det.gpu,      fallback: 'model' },
    { cat: 'ram',     label: 'RAM',         target: specs.ram,     detected: det.ram,                  fallback: 'capacity', genGuard: true },
    { cat: 'storage', label: 'storage',     target: specs.storage, detected: det.storage,              fallback: 'capacity' }
  ];

  function setChip(cat, cls, text) {
    var el = document.getElementById('sv-status-' + cat);
    if (el) { el.className = 'sv-chip ' + cls; el.textContent = text; }
  }

  var mismatches = [], awaiting = [], notDetected = [];

  autoCats.forEach(function (c) {
    var target = (c.target || '').trim();
    var detected = (c.detected || '').trim();
    // Manual technician override (Ctrl+Alt+G) — force-passes this component.
    if (specOverrideActive()) { setChip(c.cat, 'physical', '✓ overridden'); return; }
    // Customer-supplied / transferred part: not bought on this invoice, so a
    // difference from the target spec is expected, not a fault.
    if (isCustomerSupplied(c.cat)) { setChip(c.cat, 'size', '♻ customer part'); return; }
    if (!target)            { setChip(c.cat, '', '—'); return; }                        // nothing to verify
    if (!detectionRan)      { setChip(c.cat, 'pending', 'awaiting detect'); awaiting.push(c.label); return; }
    if (!detected)          { setChip(c.cat, 'unknown', 'not detected');  notDetected.push(c.label); return; }
    // 1.12.5 — RAM: the stick count and size per stick decide, when both the
    // build (specs.ramSticks / ramStickGB) and Windows (each module) say.
    if (c.cat === 'ram' && window.NeoRamSpec && specs.ramSticks && specs.ramStickGB && inv && Array.isArray(inv.ramModules) && inv.ramModules.length) {
      var rc = window.NeoRamSpec.compare({ sticks: specs.ramSticks, perStickGB: specs.ramStickGB }, inv.ramModules);
      if (rc.state === 'match') { setChip('ram', 'match', '✓ ' + rc.foundText); return; }
      if (rc.state === 'mismatch') {
        setChip('ram', 'mismatch', '✗ ' + rc.foundText + ' found');
        mismatches.push('RAM (expected ' + rc.expectedText + ', found ' + rc.foundText + ')');
        return;
      }
    }
    if (tokenMatch(target, detected)) { setChip(c.cat, 'match', '✓ match'); return; }
    if (c.genGuard && ddrGenConflict(target, detected)) { setChip(c.cat, 'mismatch', '✗ DDR gen'); mismatches.push(c.label + ' (DDR generation)'); return; }
    if (c.fallback === 'capacity' && capacityMatches(target, detected)) { setChip(c.cat, 'size', '✓ size ' + Math.round(capacityGB(target)) + ' GB'); return; }
    if (c.fallback === 'model' && modelNumsMatch(target, detected))     { setChip(c.cat, 'size', '✓ model'); return; }
    setChip(c.cat, 'mismatch', '✗ mismatch');
    mismatches.push(c.label);
  });

  // Physical components — the technician eyeballs these; a ticked box IS the
  // verification and counts as a pass.
  var physicalPending = [];
  [['cooler', 'c-verify-cooler'], ['psu', 'c-verify-psu'], ['case', 'c-verify-case']].forEach(function (p) {
    var box = document.getElementById(p[1]);
    if (box && box.checked) setChip(p[0], 'physical', '✓ verified');
    else { setChip(p[0], 'pending', 'tick when checked'); physicalPending.push(p[0]); }
  });

  const matchStatusEl = document.getElementById('specs-match-status');
  if (matchStatusEl) {
    matchStatusEl.classList.remove('hidden');
    if (mismatches.length) {
      matchStatusEl.textContent = '⚠️ Specs Verification: MISMATCH — ' + mismatches.join(', ');
      matchStatusEl.style.background = 'rgba(239, 68, 68, 0.15)';
      matchStatusEl.style.color = '#ef4444';
      matchStatusEl.style.borderColor = 'rgba(239, 68, 68, 0.3)';
    } else if (!detectionRan || physicalPending.length) {
      var todo = [];
      if (!detectionRan) todo.push('run Auto-Detect');
      if (physicalPending.length) todo.push('tick ' + physicalPending.join('/'));
      matchStatusEl.textContent = '⏳ Verification in progress — ' + todo.join(' · ');
      matchStatusEl.style.background = 'rgba(245, 158, 11, 0.12)';
      matchStatusEl.style.color = '#d97706';
      matchStatusEl.style.borderColor = 'rgba(245, 158, 11, 0.3)';
    } else {
      var note = notDetected.length ? ' (' + notDetected.join(', ') + ' not exposed by hardware — verified by size/technician)' : '';
      matchStatusEl.textContent = '✅ Specs Verification: MATCH SUCCESS' + note;
      matchStatusEl.style.background = 'rgba(16, 185, 129, 0.15)';
      matchStatusEl.style.color = '#10b981';
      matchStatusEl.style.borderColor = 'rgba(16, 185, 129, 0.3)';
    }
  }
  if (specOverrideActive()) showSpecOverrideBanner();
}

// ═══════════════════════════════════════════════════════════
//  SALES QUERIES (v1.4.8) — technician side
//  Sales raise questions from the dashboard Staff View (writes to the
//  ticket_queries table: { id, ticket_id, question, answer, status }).
//  The concerning technician answers them here, inside the ticket.
// ═══════════════════════════════════════════════════════════

let ticketQueryCounts = {};   // { ticket_id: awaitingCount } — for card badges

function hideTicketQueriesSection() {
  const sec = document.getElementById('modal-queries-section');
  if (sec) sec.style.display = 'none';
}

async function loadTicketQueries(ticketId) {
  const sec  = document.getElementById('modal-queries-section');
  const list = document.getElementById('modal-queries-list');
  if (!sec || !list) return;
  if (!supabaseClient) { hideTicketQueriesSection(); return; }
  try {
    const { data, error } = await supabaseClient
      .from('ticket_queries')
      .select('*')
      .eq('ticket_id', ticketId)
      .order('created_at', { ascending: true });
    if (error) throw error;
    if (!data || data.length === 0) { hideTicketQueriesSection(); return; }
    sec.style.display = '';
    renderTicketQueries(data);
  } catch (err) {
    // Table missing or unreachable — stay quiet, just hide the section.
    console.warn('Ticket queries unavailable:', err.message);
    hideTicketQueriesSection();
  }
}

function renderTicketQueries(rows) {
  const list = document.getElementById('modal-queries-list');
  const countEl = document.getElementById('modal-queries-count');
  const awaiting = rows.filter(q => q.status !== 'resolved' && !q.answer).length;
  if (countEl) {
    countEl.textContent = awaiting > 0 ? `${awaiting} awaiting reply` : 'all answered';
    countEl.className = 'tq-count ' + (awaiting > 0 ? 'awaiting' : 'done');
  }
  list.innerHTML = rows.map(q => {
    const resolved = q.status === 'resolved';
    const when = fmtQueryTime(q.created_at);
    const answerArea = q.answer
      ? `<div class="tq-answer"><span class="tq-ans-label">🔧 Your reply</span><div class="tq-ans-text">${escapeHtmlLite(q.answer)}</div>
           <button type="button" class="tq-link" data-edit="${q.id}">Edit reply</button></div>`
      : `<div class="tq-reply-box" data-box="${q.id}">
           <textarea class="tq-reply-input" data-input="${q.id}" rows="2" placeholder="Type your reply to sales…"></textarea>
           <button type="button" class="tq-send-btn" data-send="${q.id}">Send reply →</button>
         </div>`;
    return `<div class="tq-item ${resolved ? 'resolved' : ''} ${!q.answer && !resolved ? 'open' : ''}">
      <div class="tq-q">
        <span class="tq-q-label">🛍️ ${q.raised_by ? escapeHtmlLite(q.raised_by) + ' asked for the customer' : q.asked_by ? escapeHtmlLite(q.asked_by) + ' (sales) asked' : 'Sales asked'}</span>
        <span class="tq-time">${when}</span>
        <div class="tq-q-text">${escapeHtmlLite(q.question)}</div>
      </div>
      ${answerArea}
      <div class="tq-foot">
        ${resolved ? '<span class="tq-resolved">✓ Resolved</span>'
                   : `<button type="button" class="tq-link tq-resolve" data-resolve="${q.id}">Mark resolved</button>`}
        ${resolved ? `<button type="button" class="tq-link" data-reopen="${q.id}">Reopen</button>` : ''}
      </div>
    </div>`;
  }).join('');

  // Wire controls
  list.querySelectorAll('[data-send]').forEach(b =>
    b.addEventListener('click', () => submitTechAnswer(b.dataset.send)));
  list.querySelectorAll('[data-resolve]').forEach(b =>
    b.addEventListener('click', () => setQueryStatus(b.dataset.resolve, 'resolved')));
  list.querySelectorAll('[data-reopen]').forEach(b =>
    b.addEventListener('click', () => setQueryStatus(b.dataset.reopen, 'open')));
  list.querySelectorAll('[data-edit]').forEach(b =>
    b.addEventListener('click', () => beginEditReply(b.dataset.edit)));
}

async function submitTechAnswer(id) {
  const input = document.querySelector(`[data-input="${id}"]`);
  if (!input) return;
  const answer = input.value.trim();
  if (!answer) { input.focus(); return; }
  if (!supabaseClient) return;
  const btn = document.querySelector(`[data-send="${id}"]`);
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    const { error } = await supabaseClient
      .from('ticket_queries')
      .update({ answer, status: 'answered', answered_by: (currentProfile && currentProfile.full_name) || null, answered_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;
    if (editingTicketId) loadTicketQueries(editingTicketId);
    loadTicketQueryCounts();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = 'Send reply →'; }
    showToast('Could not send reply: ' + err.message, 'error', 8000);
  }
}

async function setQueryStatus(id, status) {
  if (!supabaseClient) return;
  try {
    const { error } = await supabaseClient.from('ticket_queries').update({ status }).eq('id', id);
    if (error) throw error;
    if (editingTicketId) loadTicketQueries(editingTicketId);
    loadTicketQueryCounts();
  } catch (err) {
    showToast('Could not update query: ' + err.message, 'error', 8000);
  }
}

// Turn an answered query back into an editable reply box.
function beginEditReply(id) {
  const item = document.querySelector(`[data-edit="${id}"]`);
  if (!item) return;
  const wrap = item.closest('.tq-item');
  const answerDiv = wrap.querySelector('.tq-answer');
  const current = wrap.querySelector('.tq-ans-text')?.textContent || '';
  answerDiv.outerHTML = `<div class="tq-reply-box" data-box="${id}">
      <textarea class="tq-reply-input" data-input="${id}" rows="2">${escapeHtmlLite(current)}</textarea>
      <button type="button" class="tq-send-btn" data-send="${id}">Update reply →</button>
    </div>`;
  const box = wrap.querySelector(`[data-send="${id}"]`);
  if (box) box.addEventListener('click', () => submitTechAnswer(id));
  wrap.querySelector(`[data-input="${id}"]`)?.focus();
}

function fmtQueryTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

// Fetch open-query counts for all tickets → drives the card badges.
async function loadTicketQueryCounts() {
  if (!supabaseClient) return;
  try {
    const { data, error } = await supabaseClient
      .from('ticket_queries').select('ticket_id, status, answer');
    if (error) throw error;
    const map = {};
    (data || []).forEach(q => {
      if (q.status !== 'resolved' && !q.answer) map[q.ticket_id] = (map[q.ticket_id] || 0) + 1;
    });
    ticketQueryCounts = map;
    if (typeof renderDashboard === 'function') renderDashboard();
  } catch (err) {
    // table missing / offline — leave badges off
  }
}

// ═══════════════════════════════════════════════════════════
//  HARDWARE INVENTORY (v1.5.1) — admin ticket panel
//  Renders the full per-part inventory captured by hw_inventory.ps1:
//  brand, model, part number and SERIAL for every component, so a ticket
//  proves exactly which physical hardware left the shop.
// ═══════════════════════════════════════════════════════════
function renderInventoryPanel(ticket) {
  const sec = document.getElementById('modal-inventory-section');
  const body = document.getElementById('modal-inventory-body');
  if (!sec || !body) return;
  const inv = ticket && ticket.detectedSpecs && ticket.detectedSpecs.inventory;
  if (!inv) { sec.style.display = 'none'; body.innerHTML = ''; return; }
  sec.style.display = '';

  const esc = (s) => escapeHtmlLite(s == null || s === '' ? '—' : String(s));
  const row = (label, value, serial) =>
    `<tr><td class="inv-lbl">${esc(label)}</td><td class="inv-val">${esc(value)}</td><td class="inv-ser">${esc(serial)}</td></tr>`;

  let rows = '';
  const mb = inv.motherboard || {};
  if (mb.model || mb.manufacturer) {
    rows += row('Motherboard', [mb.manufacturer, mb.model, mb.version].filter(Boolean).join(' '), mb.serial);
  }
  (inv.cpus || []).forEach(c => {
    rows += row('CPU', [c.name, c.socket ? '(' + c.socket + ')' : '', c.cores ? c.cores + 'C/' + c.threads + 'T' : ''].filter(Boolean).join(' '), c.processorId);
  });
  (inv.gpus || []).forEach(g => {
    rows += row('GPU', [g.name, g.vramGB ? g.vramGB + ' GB' : '', g.driverVersion ? 'drv ' + g.driverVersion : ''].filter(Boolean).join(' · '), g.pnpDeviceId ? String(g.pnpDeviceId).split(String.fromCharCode(92)).pop() : null);
  });
  (inv.ramModules || []).forEach(m => {
    let spd = '';
    if (m.configuredMHz && m.speedMHz && m.speedMHz !== m.configuredMHz) spd = m.configuredMHz + ' MHz (rated ' + m.speedMHz + ')';
    else if (m.configuredMHz || m.speedMHz) spd = (m.configuredMHz || m.speedMHz) + ' MHz';
    rows += row('RAM · ' + (m.slot || 'DIMM'),
      [m.manufacturer, m.partNumber, m.capacityGB ? m.capacityGB + ' GB' : '', m.ddrGen, spd].filter(Boolean).join(' · '),
      m.serial);
  });
  (inv.disks || []).forEach(d => {
    rows += row('Storage', [d.model, d.sizeGB ? d.sizeGB + ' GB' : '', d.busType || d.interfaceType, d.mediaType, d.healthStatus, d.firmware ? 'fw ' + d.firmware : ''].filter(Boolean).join(' · '), d.serial);
  });
  const sys = inv.system || {};
  if (sys.serial) rows += row('System / chassis', [sys.manufacturer, sys.model].filter(Boolean).join(' '), sys.serial);
  const bios = inv.bios || {};
  if (bios.version) rows += row('BIOS', [bios.vendor, bios.version, bios.releaseDate].filter(Boolean).join(' · '), null);
  (inv.nics || []).forEach(n => { rows += row('Network', n.name, n.macAddress); });

  const when = inv.capturedAt ? new Date(inv.capturedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  body.innerHTML =
    `<table class="inv-table"><thead><tr><th>Component</th><th>Brand / model / part</th><th>Serial</th></tr></thead><tbody>${rows}</tbody></table>` +
    `<div class="inv-foot">Captured ${escapeHtmlLite(when)} · source: ${escapeHtmlLite(inv.source || 'wmi-cim')}` +
    (inv.hwinfo && inv.hwinfo.available ? ' · enriched by locally-installed HWiNFO' : '') + '</div>';
}

// ═══════════════════════════════════════════════════════════
//  STRESS-TEST PROGRESS (v1.5.1)
//  The bar reflects how much torture the machine has taken, but it can NEVER
//  reach 100% from run count alone — a rig is only "done" when the technician
//  says so. Each completed diagnostics run adds progress with diminishing
//  returns and hard-caps at 90%; the sign-off button is the only path to 100%.
// ═══════════════════════════════════════════════════════════
const STRESS_CAP_BEFORE_SIGNOFF = 90;

// v1.9.8 — the bar now measures REAL WORK, not button presses. Progress is the
// total time the machine actually spent under load, against a target of
// STRESS_TARGET_SEC. So a 15-min Throttle fills half the bar and a second one
// completes it, while a 30-min Stability fills it in a single run — and a 24-hour
// Extreme soak can never count the same as a 15-minute Throttle, which is exactly
// what the old count-based curve got wrong. Sign-off remains the ONLY way to reach
// 100%. Tickets created before this change recorded no duration, so they fall back
// to the historical run-count curve rather than suddenly reading 0%.
const STRESS_TARGET_SEC = 1800;   // 30 minutes of real load = a full bar

function stressProgressPercent(ticket) {
  if (!ticket) return 0;
  if (ticket.stressSignedOff) return 100;
  const secs = ticket.stressTotalSec || 0;
  if (secs > 0) {
    const pct = STRESS_CAP_BEFORE_SIGNOFF * (secs / STRESS_TARGET_SEC);
    return Math.min(STRESS_CAP_BEFORE_SIGNOFF, Math.round(pct));
  }
  const runs = ticket.stressRuns || 0;
  if (runs <= 0) return 0;
  // Legacy ticket (no recorded duration): old asymptotic run-count curve.
  const pct = STRESS_CAP_BEFORE_SIGNOFF * (1 - Math.pow(0.5, runs));
  return Math.min(STRESS_CAP_BEFORE_SIGNOFF, Math.round(pct));
}

function renderStressProgress(ticket) {
  const wrap = document.getElementById('modal-stress-progress-wrap');
  const bar = document.getElementById('modal-stress-bar');
  const pctEl = document.getElementById('modal-stress-pct');
  const meta = document.getElementById('modal-stress-meta');
  // v1.8.1 — the admin bar is READ-ONLY now (button moved to the client), so
  // it no longer requires the button to render.
  const btn = document.getElementById('btn-tortured-enough');
  if (!wrap || !bar || !pctEl || !meta) return;

  const pct = stressProgressPercent(ticket);
  const runs = (ticket && ticket.stressRuns) || 0;
  const done = !!(ticket && ticket.stressSignedOff);

  bar.style.width = pct + '%';
  bar.classList.toggle('complete', done);
  pctEl.textContent = pct + '%';
  pctEl.classList.toggle('complete', done);

  if (done) {
    meta.textContent = `Signed off by the technician after ${runs} stress run${runs === 1 ? '' : 's'}` +
      (ticket.stressSignedOffAt ? ' · ' + new Date(ticket.stressSignedOffAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  } else {
    // v1.9.8 — the zero-run case used to read "Signed off in the Testing Client.",
    // which made an untouched ticket look already signed off. State the truth, and
    // show the real time under load once runs exist.
    const totalSec0 = (ticket && ticket.stressTotalSec) || 0;
    const totalTxt0 = totalSec0 ? ` · ${fmtDuration(totalSec0 * 1000)} under load` : '';
    meta.textContent = runs === 0
      ? 'No stress runs recorded yet — the technician signs off in the Testing Client.'
      : `${runs} stress run${runs === 1 ? '' : 's'} completed${totalTxt0} — awaiting sign-off in the Testing Client.`;
  }
  renderRetestArea('m-retest', meta, ticket);   // 1.23.1 — "Test again…" (owner's approval)
}

// Called whenever a diagnostics/stress run finishes for a ticket (admin OR client).
function recordStressRun(ticketId, runInfo) {
  const t = appState.tickets.find(x => x.id === ticketId);
  if (!t) return;
  // 1.23 — a run cut off before any part finished is kept in the log, but it
  // does not count as a stress run (it would allow the sign-off with no data).
  if (!(runInfo && runInfo.keptNothing)) t.stressRuns = (t.stressRuns || 0) + 1;
  // v1.9.8 — accumulate the ACTUAL time under load and keep a per-run log, so the
  // progress bar reflects real work and the report can state how long the machine
  // was tortured. runInfo is the diagnostics result straight from main.js.
  const secs = (runInfo && runInfo.runDurationSec) ? Math.max(0, Math.round(runInfo.runDurationSec)) : 0;
  if (secs > 0) t.stressTotalSec = (t.stressTotalSec || 0) + secs;
  if (!Array.isArray(t.stressLog)) t.stressLog = [];
  t.stressLog.push({
    mode: (runInfo && runInfo.stressMode) || null,
    startedAt: (runInfo && runInfo.runStartedAt) || null,
    finishedAt: (runInfo && runInfo.runFinishedAt) || new Date().toISOString(),
    durationSec: secs,
    prime95Sec: (runInfo && runInfo.prime95RequestedSec) || 0,
    ...(runInfo && runInfo.interrupted ? { interrupted: true } : {}),
    ...(runInfo && runInfo.keptNothing ? { keptNothing: true } : {})
  });
  if (t.stressLog.length > 50) t.stressLog.splice(0, t.stressLog.length - 50);
  t.updatedAt = new Date().toISOString();
  saveDatabase();
  syncTicketToCloud(t);
  if (editingTicketId === ticketId) renderStressProgress(t);
  if (typeof renderClientStressProgress === 'function' && clientActiveTicketId() === ticketId) renderClientStressProgress();
  if (currentMode === 'staff') renderDashboard();
}

// 1.16.1 (owner): "only mark the QC complete after the QC person has finished
// the stress testing as long as she wants" — the "I have tortured this PC
// enough" sign-off is what finishes a build. It moves to Finished builds only
// when every assembly and QC check is ticked AND the sign-off has been saved on
// this PC and synced to the cloud. If the sync fails it stays in the active
// builds (signed off) and the next sign-off finishes it.
const BUILD_CHECK_KEYS = ['cpuRamSsd', 'moboCase', 'cooler', 'cables', 'posted'];
const QC_CHECK_KEYS = ['physCabinet', 'physMobo', 'physRam', 'physScrews', 'softWindows', 'softDrivers', 'softBios',
  'portUsb', 'portVideo', 'portAudio', 'portWifi'];
const QC_CHECK_NAMES = { physCabinet: 'Cabinet scratch-free', physMobo: 'Socket and pins', physRam: 'RAM checked', physScrews: 'Screws secured',
  softWindows: 'Windows', softDrivers: 'Drivers', softBios: 'BIOS', portUsb: 'USB ports', portVideo: 'Video ports', portAudio: 'Audio', portWifi: 'Wi-Fi' };
function openChecksOf(t) {
  const b = t.buildChecks || {}, q = t.qcChecks || {};
  return { build: BUILD_CHECK_KEYS.filter(k => !b[k]), qc: QC_CHECK_KEYS.filter(k => !q[k]) };
}
// 1.23 — the ONE finish rule, used by every path that finishes a build (the
// sign-off, the ticket form, the bench's Sync & Save, the dashboard): stress
// signed off and every assembly and QC check ticked. And a build is finished
// only once that is saved AND synced; see holdUnsyncedFinish.
function readyToFinish(t) {
  if (!t || !t.stressSignedOff) return false;
  const open = openChecksOf(t);
  return !open.build.length && !open.qc.length;
}
// A finish that could not reach the cloud goes back to active builds, marked
// finishUnsynced on this PC (never uploaded: syncTicketToCloud sends named
// fields only) so the dashboard does not finish it again on its own, and the
// sign-off button can be pressed again.
function holdUnsyncedFinish(t, prevCompletedAt) {
  t.status = 'qc_testing';
  t.completedAt = prevCompletedAt || null;
  t.finishUnsynced = true;
}
function signOffQuestion(t) {
  const open = openChecksOf(t);
  const runs = t.stressRuns || 0;
  let msg = `Is the stress testing of ${t.customerName}'s PC finished?\n\n${runs} stress run${runs === 1 ? '' : 's'} done` +
    (t.stressTotalSec ? `, ${fmtDuration(t.stressTotalSec * 1000)} under load` : '') + '.';
  if (!open.build.length && !open.qc.length) {
    msg += '\n\nEvery check is ticked, so the build moves to Finished builds as soon as this sign-off is saved and synced.';
  } else {
    const names = open.qc.map(k => QC_CHECK_NAMES[k] || k);
    const parts = [];
    if (open.build.length) parts.push(open.build.length + ' assembly check' + (open.build.length === 1 ? '' : 's'));
    if (names.length) parts.push(names.join(', '));
    msg += `\n\nStill open: ${parts.join('; ')}. The build stays in QC until they are ticked, then it moves to Finished builds.`;
  }
  return msg;
}
async function finishBuildAfterSignOff(t) {
  const now = new Date().toISOString();
  const prev = { status: t.status, completedAt: t.completedAt || null };
  t.stressSignedOff = true;
  t.stressSignedOffAt = now;
  t.updatedAt = now;
  const open = openChecksOf(t);
  const finish = !open.build.length && !open.qc.length;
  if (finish) { t.status = 'completed'; t.completedAt = t.completedAt || now; }
  try { addEventLog(t, 'Stress testing signed off' + (finish ? ' — QC complete' : ''), benchActor()); } catch (e) { /* the log is a nicety */ }
  try { await saveDatabase(); } catch (e) { console.warn('saving the sign-off failed:', e && e.message); }
  let synced = false;
  try { synced = await syncTicketToCloud(t); } catch (e) { synced = false; }
  if (finish && synced) delete t.finishUnsynced;
  if (finish && !synced) {
    // Not in the cloud yet: keep it in the active builds until it is.
    holdUnsyncedFinish(t, prev.completedAt);
    if (prev.status !== 'completed') t.status = prev.status;
    try { await saveDatabase(); } catch (e) { /* stays signed off locally */ }
    showToast('Signed off, but it could not sync yet, so the build stays in active builds. Check the connection and press the sign-off again.', 'warning', 10000);
  } else if (finish) {
    showToast(`QC complete for ${t.customerName}: saved, synced and moved to Finished builds.`, 'success', 6000);
  } else {
    showToast(`Stress testing signed off${synced ? ' and synced' : ''}. The build moves to Finished builds once its open checks are ticked.`, 'info', 8000);
  }
  if (currentMode === 'staff') renderDashboard();
  return synced;
}

// Sign-off button — the ONLY way stress testing reaches 100%.
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btn-tortured-enough');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (!editingTicketId) return;
    const t = appState.tickets.find(x => x.id === editingTicketId);
    if (!t) return;
    if (!(t.stressRuns > 0)) { showToast('Run the stress test at least once before signing off.', 'warning'); return; }
    if (!(await buildTimerGuard('signoff'))) return;
    if (!(await showConfirm(signOffQuestion(t), { title: 'Stress testing done?', okText: 'Yes, sign off' }))) return;
    await finishBuildAfterSignOff(t);
    renderStressProgress(t);
  });
});

// ═══════════════════════════════════════════════════════════
//  CUSTOMER-SUPPLIED PARTS (v1.5.1)
//  Components the customer brought / transferred from an old PC. They are not
//  on the invoice, so they must not be priced into the build and must never be
//  reported as a spec "mismatch" during verification.
// ═══════════════════════════════════════════════════════════
const customerSuppliedSet = new Set();

function readCustomerSuppliedFromForm() {
  customerSuppliedSet.clear();
  document.querySelectorAll('#cust-supplied-grid input[data-cs]').forEach(cb => {
    if (cb.checked) customerSuppliedSet.add(cb.dataset.cs);
  });
  const badge = document.getElementById('cust-supplied-badge');
  if (badge) badge.classList.toggle('hidden', customerSuppliedSet.size === 0);
  return Array.from(customerSuppliedSet);
}

function renderCustomerSupplied(list) {
  customerSuppliedSet.clear();
  (Array.isArray(list) ? list : []).forEach(c => customerSuppliedSet.add(c));
  document.querySelectorAll('#cust-supplied-grid input[data-cs]').forEach(cb => {
    cb.checked = customerSuppliedSet.has(cb.dataset.cs);
  });
  const badge = document.getElementById('cust-supplied-badge');
  if (badge) badge.classList.toggle('hidden', customerSuppliedSet.size === 0);
}

function isCustomerSupplied(category) {
  // 'mobo' is the spec-field name; 'motherboard' is the canonical category.
  if (category === 'mobo') category = 'motherboard';
  return customerSuppliedSet.has(category);
}

document.addEventListener('DOMContentLoaded', () => {
  const grid = document.getElementById('cust-supplied-grid');
  if (!grid) return;
  grid.addEventListener('change', () => {
    readCustomerSuppliedFromForm();
    if (typeof checkSpecsMatch === 'function') { try { checkSpecsMatch(); } catch (_) {} }
  });
});

// ═══════════════════════════════════════════════════════════
//  SPEC VERIFICATION OVERRIDE — secret keybind Ctrl+Alt+G (v1.5.1)
//  Now that the full HWiNFO-grade inventory gives real brand/model/serial
//  data, verification is strict. When the technician KNOWS a flagged part is
//  correct (odd vendor string, OEM rebadge, etc.) this force-passes it.
//  Every override is recorded on the ticket and printed on the QC report —
//  it is an audited manual sign-off, not a silent bypass.
// ═══════════════════════════════════════════════════════════
// 1.23 — it is now really recorded, and on ONE build: specs.__specOverride
// ({ at, by }, synced with specs and kept by the form save), a line in the
// build's history, and a row in the QC report's test record. It used to live
// in a page-wide Set: nothing was recorded anywhere, and the next build (or the
// next person after a sign-out) showed "✓ overridden" too.
function specOverrideTicket() {
  const id = clientActiveTicketId();
  return id ? (appState.tickets || []).find(x => x && x.id === id) || null : null;
}
function specOverrideActive() {
  const t = specOverrideTicket();
  return !!(t && t.specs && t.specs.__specOverride);
}
function showSpecOverrideBanner() {
  const el = document.getElementById('specs-match-status');
  if (!el) return;
  el.classList.remove('hidden');
  el.textContent = '🔓 Verification manually overridden by technician (Ctrl+Alt+G) — recorded in this build\'s history and on its QC report.';
  el.style.background = 'rgba(124,92,255,0.15)';
  el.style.color = '#7c5cff';
  el.style.borderColor = 'rgba(124,92,255,0.4)';
}

document.addEventListener('keydown', async (e) => {
  if (!(e.ctrlKey && e.altKey && (e.code === 'KeyG' || e.key === 'g' || e.key === 'G'))) return;
  e.preventDefault();
  const t = specOverrideTicket();
  if (!t) { showToast('Choose the build on the Bench first: the override is recorded on that build.', 'info'); return; }
  if (!t.specs) t.specs = {};
  if (t.specs.__specOverride) {
    delete t.specs.__specOverride;
    addEventLog(t, 'Spec verification override removed', benchActor());
  } else {
    if (!(await showConfirm('Override spec verification for this build?\n\nAll component checks will be force-passed. The override is recorded in this build\'s history and on its QC report.', { title: 'Override spec verification', okText: 'Override', danger: true }))) return;
    t.specs.__specOverride = { at: new Date().toISOString(), by: benchActor() };
    addEventLog(t, 'Spec verification overridden by hand (Ctrl+Alt+G): every part passed on the technician\'s word', benchActor());
  }
  t.updatedAt = new Date().toISOString();
  try { await saveDatabase(); } catch (err) { console.warn('saving the override failed:', err && err.message); }
  if (!(await syncTicketToCloud(t)) && !isPracticeTicket(t)) showToast('Saved on this PC. It reaches the cloud by itself once the connection is back.', 'warning');
  if (typeof checkSpecsMatch === 'function') { try { checkSpecsMatch(); } catch (_) {} }
});

// ═══════════════════════════════════════════════════════════
//  CASE PORT CERTIFICATION (v1.7.0)
//
//  The question this answers: "does the USB port on the front of the case
//  actually work?" Windows cannot answer it — nothing in WMI/PnP records
//  whether a socket is on the case or the rear I/O panel. What Windows DOES
//  expose is a socket fingerprint (parent hub + Port_#/Hub_#).
//
//  So the flow is physical and honest:
//    1. baseline snapshot of everything currently connected
//    2. technician plugs the drive into ONE named port
//    3. poll until a NEW device appears — that device's socket fingerprint IS
//       the port being tested, which also proves the socket is live
//    4. write + read back real data through it (unbuffered, so no cache lies)
//
//  No new device => the port is dead. Data corruption => the port is faulty.
//  Nothing is ever assumed to pass.
// ═══════════════════════════════════════════════════════════
// Names and kinds: shared/port-cert.js (Neo Probe runs the same test). Icons:
// line icons, as everywhere (1.25: no emojis on this card).
const PORTCERT_TYPES = window.NeoPortCert.TYPES;
const PORTCERT_ICONS = {
  'usb-a': '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  'usb-c': '<rect width="16" height="8" x="4" y="8" rx="4"/><path d="M8 12h8"/>',
  'headphone': '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  'mic': '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
  'cardreader': '<path d="M6 22h12a2 2 0 0 0 2-2V8l-6-6H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2Z"/><path d="M8 8v3"/><path d="M12 6v5"/><path d="M16 9v2"/>',
  'board': '<rect width="18" height="18" x="3" y="3" rx="2"/><rect width="6" height="6" x="7" y="7" rx="1"/><path d="M17 7v6"/><path d="M7 17h10"/>',
  'remove': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'works': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  'failed': '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  'note': '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
};
function portIcon(name) {
  return `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${PORTCERT_ICONS[name] || PORTCERT_ICONS['usb-a']}</svg>`;
}

let casePorts = [];        // [{ id, type, label, status, detail, socketKey, speed... }]
let portCertRunner = null; // active guided test state

function portCertSave() {
  if (!editingClientTicketId()) return;
  const t = appState.tickets.find(x => x.id === editingClientTicketId());
  if (!t) return;
  t.diagnostics = t.diagnostics || {};
  t.diagnostics.casePorts = casePorts;
  // 1.22 — a port result ticks (or unticks) the USB / audio checks.
  applyEvidenceChecks(t);
  t.updatedAt = new Date().toISOString();
  saveDatabase();
  syncTicketToCloud(t);
}

function editingClientTicketId() {
  const sel = document.getElementById('client-ticket-select');
  return sel ? sel.value : null;
}

// 1.12.5 — the expected front ports come from the build's cabinet
// (shared/case-ports.js): the last build with the same cabinet, a known
// cabinet, the cabinet name, else 2× USB-A + 1× USB-C.
let casePortsNote = '';
function portsFromTemplate(list) {
  const base = Date.now().toString(36);
  return (list || []).map((p, i) => ({ id: 'p' + base + i, type: p.type, label: p.label, status: 'untested' }));
}
function portCertDefaultsFor(ticket) {
  const P = window.NeoCasePorts;
  if (!P) { casePortsNote = ''; return portCertDefaults(); }
  const r = P.pick(ticket && ticket.specs && ticket.specs.case, appState.tickets || [], ticket && ticket.id);
  casePortsNote = r.note || '';
  return portsFromTemplate(r.ports);
}

function portCertDefaults() {
  return [
    { id: 'p1', type: 'usb-a', label: 'Front USB-A #1', status: 'untested' },
    { id: 'p2', type: 'usb-a', label: 'Front USB-A #2', status: 'untested' },
    { id: 'p3', type: 'usb-c', label: 'Front USB-C',    status: 'untested' },
    { id: 'p4', type: 'headphone', label: 'Front headphone jack', status: 'untested' }
  ];
}

function renderCasePorts() {
  const list = document.getElementById('portcert-case-list');
  const summary = document.getElementById('portcert-summary');
  if (!list) return;
  if (!casePorts.length) {
    list.innerHTML = '<div class="portcert-empty">No case ports added yet. Add each port on the case you want certified.</div>';
  } else {
    list.innerHTML = casePorts.map(p => {
      const meta = PORTCERT_TYPES[p.type] || { name: p.type };
      const testing = portUnderTest() === p;
      const cls = testing ? 'untested' : p.status === 'pass' ? 'pass' : p.status === 'fail' ? 'fail' : 'untested';
      const chip = testing ? 'Testing' : p.status === 'pass' ? 'Working' : p.status === 'fail' ? 'Failed' : 'Not tested';
      const detail = testing ? 'Testing now' + (portCertRunner.remote ? ', on the probe' : '') : (p.detail || meta.name + ' — awaiting physical test');
      return `<div class="portcert-row ${cls}">
        <span class="portcert-icon">${portIcon(p.type)}</span>
        <div class="portcert-info">
          <div class="portcert-label">${escapeHtmlLite(p.label)}</div>
          <div class="portcert-detail">${escapeHtmlLite(detail)}</div>
        </div>
        <span class="portcert-chip ${cls}">${chip}</span>
        <button type="button" class="portcert-test-btn" data-test-port="${escapeHtmlLite(p.id)}"${testing ? ' disabled' : ''}>Test</button>
        <button type="button" class="portcert-del" data-del-port="${escapeHtmlLite(p.id)}" title="Remove" aria-label="Remove ${escapeHtmlLite(p.label)}">${portIcon('remove')}</button>
      </div>`;
    }).join('');
  }
  const P = window.NeoCasePorts;
  const layoutSel = document.getElementById('portcert-layout-select');
  if (layoutSel && P) layoutSel.value = P.layoutOf(casePorts);
  const layoutNote = document.getElementById('portcert-layout-note');
  if (layoutNote) layoutNote.textContent = casePortsNote || '';
  const passed = casePorts.filter(p => p.status === 'pass').length;
  if (summary) {
    summary.textContent = `${passed} / ${casePorts.length} certified`;
    summary.className = 'portcert-summary' + (casePorts.length && passed === casePorts.length ? ' all-good' : '');
  }
}

// Rear I/O, listed purely as context so the two are never confused.
function renderMoboPorts(portScan) {
  const el = document.getElementById('portcert-mobo-list');
  if (!el) return;
  const ctrls = (portScan && portScan.usbControllers) || [];
  if (!ctrls.length) { el.innerHTML = '<div class="portcert-empty">Run “Scan Ports” above to list motherboard controllers.</div>'; return; }
  el.innerHTML = ctrls.map(c =>
    `<div class="portcert-mobo-row"><span class="portcert-icon">${portIcon('board')}</span><div class="portcert-info">
      <div class="portcert-label">${escapeHtmlLite(c.name || 'USB controller')}</div>
      <div class="portcert-detail">${escapeHtmlLite(c.generation || 'USB')} · ${escapeHtmlLite(c.status || 'OK')}</div>
    </div></div>`).join('');
}

// ── Guided test ────────────────────────────────────────────
// 1.25 — the test itself (what counts as a pass, the waits, the words) is
// shared/port-cert.js. It runs on this PC, or, with a probe connected to this
// build, on the probe's PC: the person there follows the steps on its screen,
// they show here too, and the lead can press Continue for them.
function portStep(html, pct) {
  const s = document.getElementById('portcert-step');
  const f = document.getElementById('portcert-runner-fill');
  if (s) s.innerHTML = html;
  if (f) f.style.width = (pct || 0) + '%';
}
function portRunnerShow(on) {
  const r = document.getElementById('portcert-runner');
  if (r) r.classList.toggle('hidden', !on);
}
function portNextButton(label, enabled) {
  const b = document.getElementById('btn-portcert-next');
  if (b) { b.textContent = label; b.disabled = !enabled; }
}

// The probe that tests this build's ports, if one is connected to it.
function portProbe() {
  const P = window.NeoProbe;
  if (!P || !P.active()) return null;
  const i = P.info();
  return i.ticketId && i.ticketId === editingClientTicketId() ? i : null;
}
function portProbePc() { return (window.NeoProbe && window.NeoProbe.pcName()) || 'the probe’s PC'; }

// The port a run is about, in the list as it is NOW: a live update of the open
// build swaps the list mid-test, and a result written to the old copy was lost.
// (A build that never saved its ports gets new ids each time it is opened.)
function portOfRun(run) {
  if (!run || run.ticketId !== editingClientTicketId()) return null;
  return casePorts.find(p => p.id === run.portId) || casePorts.find(p => p.label === run.label && p.type === run.type) || null;
}
function portUnderTest() { return portCertRunner && !portCertRunner.done ? portOfRun(portCertRunner) : null; }
function portRunLive(run) { return !!run && portCertRunner === run && !run.cancelled; }

// Lets go of the running test, with no verdict. tellProbe: false when the
// probe drops it by itself (a new test there replaces the old one).
function portRunEnd(tellProbe) {
  const run = portCertRunner;
  portCertRunner = null;
  if (!run || run.done) return;
  run.cancelled = true;
  clearInterval(run.tick);
  if (run.go) run.go(false);
  if (run.remote && tellProbe !== false && window.NeoProbe) window.NeoProbe.cancelPort();
}
function cancelPortTest() {
  portRunEnd();
  portRunnerShow(false);
  portNextButton('Continue', true);
  renderCasePorts();
}

function portShowStep(run, step) {
  const d = window.NeoPortCert.describe(step);
  const pc = run.remote ? ' on ' + portProbePc() : '';
  const until = step.leftMs ? Date.now() + Number(step.leftMs) : null;
  clearInterval(run.tick);
  const draw = () => {
    const left = until ? Math.max(0, Math.round((until - Date.now()) / 1000)) : 0;
    portStep((run.remote ? '<span class="pt-on-probe">On Neo Probe’s screen now</span>' : '') +
      `<strong>Step ${Number(d.n) || 1} of ${Number(d.of) || 3}: ${escapeHtmlLite(d.title)}.</strong><br>${escapeHtmlLite(d.text)}` +
      (until ? ` Looking for it${escapeHtmlLite(pc)}…${left ? ' ' + left + ' s left.' : ''}` : ''), d.pct);
  };
  draw();
  if (until) run.tick = setInterval(() => { if (portRunLive(run)) draw(); else clearInterval(run.tick); }, 1000);
  portNextButton(run.remote ? 'Continue for them' : 'Continue', d.needsContinue);
}

// 1.12.5 — a cancelled or replaced test stops quietly instead of reading the
// next test's state.
async function startPortTest(portId) {
  const port = casePorts.find(p => p.id === portId);
  if (!port) return;
  const probe = portProbe();
  const old = portCertRunner;
  portRunEnd(!(probe && old && old.remote && old.sessionId === probe.sessionId));
  const run = { key: 'r' + Date.now().toString(36), portId, label: port.label, type: port.type, ticketId: editingClientTicketId(),
    remote: !!probe, sessionId: probe ? probe.sessionId : null, pc: probe ? portProbePc() : null, cancelled: false, done: false, go: null, tick: null };
  portCertRunner = run;
  portRunnerShow(true);
  renderCasePorts();
  const passed = casePorts.filter(p => p !== port && p.status === 'pass' && p.socketKey).map(p => ({ label: p.label, socketKey: p.socketKey }));
  let res;
  try {
    if (run.remote) {
      portStep(`Sending the test of <strong>${escapeHtmlLite(port.label)}</strong> to ${escapeHtmlLite(run.pc)}…`, 4);
      portNextButton('Continue for them', false);
      run.onNext = () => {
        portNextButton('Continue for them', false);
        window.NeoProbe.invoke('probe:port-continue').catch(e => {
          if (!portRunLive(run)) return;
          showToast('Continue did not reach the probe: ' + portErrorText(e), 'error');
          portNextButton('Continue for them', true);
        });
      };
      res = await window.NeoProbe.invoke('probe:port-test', { portId: run.key, label: port.label, type: port.type, passed });
    } else {
      run.onNext = () => { if (run.go) run.go(true); };
      res = await window.NeoPortCert.run({
        port: { label: port.label, type: port.type }, passed,
        // the poll asks for 'devices' only: seconds, not tens of seconds (1.12.5)
        snapshot: async (parts) => { const r = await ipcRenderer.invoke('sys:port-snapshot2', parts); return (r && r.ok) ? r.data : null; },
        iotest: (letter, mb) => ipcRenderer.invoke('sys:port-iotest', letter, mb),
        waitContinue: () => new Promise(resolve => { run.go = (ok) => { run.go = null; resolve(ok); }; }),
        step: (st) => portShowStep(run, st),
        live: () => portRunLive(run)
      });
    }
  } catch (e) {
    res = { cancelled: true, error: portErrorText(e) };
  }
  if (!portRunLive(run)) return;
  clearInterval(run.tick);
  if (!res || res.cancelled) { portNoVerdict(run, (res && res.error) || 'The test was cancelled.'); return; }
  finishPortTest(run, res);
}

// A probe or server from before case ports (1.25 / v2.30) says so in its own words.
function portErrorText(e) {
  const m = String((e && e.message) || e || '').replace(/^NEO_[A-Z]+:\s*/, '');
  if (/not something a probe runs/i.test(m)) return 'Neo Probe on that PC is an older version. Update the stick in Settings, Updates & about, then open it there and connect again.';
  if (/A probe does not run that/i.test(m)) return 'The server does not take port tests over a probe yet.';
  return m || 'The test could not run.';
}

// The step the probe is showing (probe-link.js → NeoProbeHost.onPortStep).
function onProbePortStep(step) {
  const run = portCertRunner;
  if (!run || run.done || !run.remote || !step || step.portId !== run.key) return;
  portShowStep(run, step);
}

function portRunDone(run) {
  portCertRunner = { done: true, ticketId: run.ticketId, onNext: () => { portRunnerShow(false); portCertRunner = null; } };
  portNextButton('Done', true);
}
// Not a pass and not a fail: the port keeps the result it had.
function portNoVerdict(run, why) {
  portRunDone(run);
  renderCasePorts();
  portStep(`<span class="pt-end">${portIcon('note')}<span><strong>${escapeHtmlLite(run.label)} was not tested.</strong> ${escapeHtmlLite(why)}</span></span>`, 0);
}

function finishPortTest(run, res) {
  const passed = res.passed === true;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
  const text = (v, n) => (v == null ? null : String(v).slice(0, n));
  let detail = text(res.detail, 600) || (passed ? 'The port works.' : 'The port test failed.');
  if (run.remote) detail += ` On ${run.pc}, over the probe.`;
  activity('port', `${run.label || 'Port'}: ${passed ? 'PASS' : 'FAIL'} — ${detail.slice(0, 200)}`, null, run.ticketId);
  const port = portOfRun(run);
  portRunDone(run);
  if (port) {
    port.status = passed ? 'pass' : 'fail';
    port.detail = detail;
    port.socketKey = text(res.socketKey, 200) || undefined;
    port.deviceName = text(res.deviceName, 120) || undefined;
    port.panel = text(res.panel, 20);
    port.writeMBps = num(res.writeMBps);
    port.readMBps = num(res.readMBps);
    port.testedAt = new Date().toISOString();
    port.testedOn = run.remote ? run.pc : undefined;
    portCertSave();
  }
  renderCasePorts();
  portStep(`<span class="pt-end ${passed ? 'ok' : 'bad'}">${portIcon(passed ? 'works' : 'failed')}<span><strong>${escapeHtmlLite(run.label)} ${passed ? 'works' : 'failed'}.</strong> ${escapeHtmlLite(detail)}` +
    (port ? '' : ' This port is no longer in the list, so nothing was saved.') + '</span></span>', 100);
}

document.addEventListener('DOMContentLoaded', () => {
  const caseList = document.getElementById('portcert-case-list');
  if (caseList) {
    caseList.addEventListener('click', (e) => {
      const t = e.target.closest('[data-test-port]');
      if (t) { startPortTest(t.dataset.testPort); return; }
      const d = e.target.closest('[data-del-port]');
      if (d) {
        const under = portUnderTest();
        if (under && under.id === d.dataset.delPort) cancelPortTest();
        casePorts = casePorts.filter(p => p.id !== d.dataset.delPort);
        renderCasePorts(); portCertSave();
      }
    });
  }
  const addBtn = document.getElementById('btn-portcert-add');
  if (addBtn) addBtn.addEventListener('click', () => {
    const type = document.getElementById('portcert-add-type').value;
    const labelEl = document.getElementById('portcert-add-label');
    const meta = PORTCERT_TYPES[type] || {};
    const label = (labelEl.value || '').trim() || (meta.name + ' #' + (casePorts.length + 1));
    casePorts.push({ id: 'p' + Date.now().toString(36), type, label, status: 'untested' });
    labelEl.value = '';
    renderCasePorts(); portCertSave();
  });
  const nextBtn = document.getElementById('btn-portcert-next');
  if (nextBtn) nextBtn.addEventListener('click', () => {
    if (portCertRunner && typeof portCertRunner.onNext === 'function') portCertRunner.onNext();
  });
  const cancelBtn = document.getElementById('btn-portcert-cancel');
  if (cancelBtn) cancelBtn.addEventListener('click', cancelPortTest);
  // 1.12.5 — switch the cabinet's front panel in one click.
  const layoutSel = document.getElementById('portcert-layout-select');
  if (layoutSel) layoutSel.addEventListener('change', async () => {
    const P = window.NeoCasePorts;
    const v = layoutSel.value;
    if (!P || !P.LAYOUTS[v]) return;
    const tested = casePorts.some(p => p.status && p.status !== 'untested');
    if (tested && !(await showConfirm(`Switch the front panel to “${P.LAYOUTS[v].label}”? The port results on this build so far are cleared.`,
        { title: 'Change front panel', okText: 'Switch', danger: true }))) { renderCasePorts(); return; }
    if (portCertRunner) cancelPortTest();
    casePorts = portsFromTemplate(P.presetPorts(v));
    casePortsNote = 'Picked by hand: ' + P.LAYOUTS[v].label + '.';
    renderCasePorts(); portCertSave();
  });
  // 1.12.5 — RAM sticks: fill from the RAM name while the technician hasn't
  // typed them; a typed value is never overwritten.
  const ramName = document.getElementById('form-spec-ram');
  if (ramName) ramName.addEventListener('change', () => {
    if (!window.NeoRamSpec) return;
    const exp = window.NeoRamSpec.expected(ramName.value, null);
    if (exp.sticks || exp.perStickGB) setRamSticksFields(exp.sticks, exp.perStickGB, 'auto');
  });
  ['form-spec-ram-sticks', 'form-spec-ram-gb'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => {
      el.dataset.auto = '';
      const s = document.getElementById('form-spec-ram-sticks');
      if (s) s.dataset.src = 'hand';
      renderRamPick();
    });
  });
  // 1.23 — a tap on 1–4 sticks or a size fills its box, as typing would.
  const ramPick = document.getElementById('ram-pick');
  if (ramPick) ramPick.addEventListener('click', (e) => {
    const b = e.target.closest('.rp-opts button');
    if (!b) return;
    const which = b.closest('.rp-opts').getAttribute('data-rp');
    const el = document.getElementById(which === 'sticks' ? 'form-spec-ram-sticks' : 'form-spec-ram-gb');
    if (!el || el.disabled) return;
    el.value = b.dataset.v;
    el.dispatchEvent(new Event('input', { bubbles: true }));   // marks the form changed, like typing
  });
  if (ramName) ramName.addEventListener('input', () => renderRamPick());
  // 1.23 — the SSD line under Storage, and the online lookup when typed.
  const ssdName = document.getElementById('form-spec-storage');
  if (ssdName) {
    ssdName.addEventListener('change', () => lookupSsdOnline(false));
    ssdName.addEventListener('input', () => renderSsdLine());
  }
});

// ═══════════════════════════════════════════════════════════
//  GOD MODE (v1.8.0) — admin-only report override, Ctrl+Alt+W
//  Staff app only, with a ticket open. Fields left blank keep the measured
//  value; filled fields replace it ON THE PRINTED REPORT for this ticket.
//  Overrides persist on the ticket (diagnostics.__reportOverrides in cloud
//  sync) so the shop retains an internal record of every change.
// ═══════════════════════════════════════════════════════════
const GODMODE_FIELDS = [
  ['cinebench',    'Cinebench score (pts)',        'number'],
  ['cinebenchMode','Cinebench mode',               'select', ['', 'multi', 'single']],
  ['furmark',      'FurMark score (pts)',          'number'],
  ['ssdRead',      'SSD seq. read (MB/s)',         'number'],
  ['ssdWrite',     'SSD seq. write (MB/s)',        'number'],
  ['cpuTempMin',   'CPU temp min (°C)',            'number'],
  ['cpuTempAvg',   'CPU temp avg (°C)',            'number'],
  ['cpuTempMax',   'CPU temp max (°C)',            'number'],
  ['gpuTempMin',   'GPU temp min (°C)',            'number'],
  ['gpuTempAvg',   'GPU temp avg (°C)',            'number'],
  ['gpuTempMax',   'GPU temp max (°C)',            'number'],
  ['cpuClockMax',  'CPU max clock (MHz)',          'number'],
  ['gpuClockMax',  'GPU max clock (MHz)',          'number'],
  ['ramStress',    'RAM stress result',            'select', ['', 'passed', 'failed']],
  ['ramDetail',    'RAM detail line',              'text']
];

function openGodMode() {
  // 1.16.1 — the old God Mode had no gate. It is now Owner tools
  // (owner-tools.js): tier 5 only, the owner's own password every 15 minutes.
  if (window.NeoOwnerTools) { window.NeoOwnerTools.open(editingTicketId || null); return; }
  return;
  // eslint-disable-next-line no-unreachable
  if (currentMode !== 'staff') return;
  if (!editingTicketId) {
    showToast('God Mode edits a specific report.\n\nOpen the ticket you want to edit, then press Ctrl+Alt+W.', 'info', 7000);
    return;
  }
  const ticket = appState.tickets.find(t => t.id === editingTicketId);
  if (!ticket) return;
  const grid = document.getElementById('godmode-grid');
  const d = ticket.diagnostics || {};
  const ov = ticket.reportOverrides || {};
  grid.innerHTML = GODMODE_FIELDS.map(function (f) {
    const key = f[0], label = f[1], kind = f[2];
    const current = d[key] != null ? d[key] : '';
    const overridden = ov[key] != null ? ov[key] : '';
    let input;
    if (kind === 'select') {
      input = '<select id="gm-' + key + '" class="settings-select" style="width:100%;">' +
        f[3].map(function (o) {
          const sel = String(overridden) === o ? ' selected' : '';
          return '<option value="' + escapeHtmlLite(o) + '"' + sel + '>' + (o === '' ? '(measured: ' + escapeHtmlLite(current === '' ? '—' : current) + ')' : escapeHtmlLite(o)) + '</option>';
        }).join('') + '</select>';
    } else {
      input = '<input id="gm-' + key + '" type="' + (kind === 'number' ? 'number' : 'text') + '" value="' + escapeHtmlLite(overridden) + '"' +
        ' placeholder="measured: ' + escapeHtmlLite(current === '' ? '—' : current) + '"' +
        ' style="width:100%; padding:7px 10px; border-radius:7px; border:1px solid var(--glass-border); background:var(--glass-bg); color:var(--text-dark); outline:none;">';
    }
    return '<label style="display:flex; flex-direction:column; gap:4px; font-size:0.7rem; font-weight:700; color:var(--text-muted); margin:0;">' + label + input + '</label>';
  }).join('');
  document.getElementById('godmode-modal').classList.add('active');
}

function saveGodMode(clearAll) {
  const ticket = appState.tickets.find(t => t.id === editingTicketId);
  if (!ticket) return;
  if (clearAll) {
    delete ticket.reportOverrides;
  } else {
    const ov = {};
    GODMODE_FIELDS.forEach(function (f) {
      const el = document.getElementById('gm-' + f[0]);
      if (!el) return;
      const v = (el.value || '').trim();
      if (v === '') return;
      ov[f[0]] = f[2] === 'number' ? parseFloat(v) : v;
    });
    if (Object.keys(ov).length) { ov.__editedAt = new Date().toISOString(); ticket.reportOverrides = ov; }
    else delete ticket.reportOverrides;
  }
  ticket.updatedAt = new Date().toISOString();
  saveDatabase();
  syncTicketToCloud(ticket);
  document.getElementById('godmode-modal').classList.remove('active');
}

document.addEventListener('keydown', (e) => {
  // e.code is layout-independent — with Alt held, e.key can mutate on some
  // keyboard layouts, which is why the keybind seemed dead. KeyW always works.
  if (e.ctrlKey && e.altKey && (e.code === 'KeyW' || e.key === 'w' || e.key === 'W')) {
    e.preventDefault();
    e.stopPropagation();
    openGodMode();
  }
});

document.addEventListener('DOMContentLoaded', () => {
  const close = document.getElementById('btn-godmode-close');
  const save = document.getElementById('btn-godmode-save');
  const clear = document.getElementById('btn-godmode-clear');
  if (close) close.addEventListener('click', () => document.getElementById('godmode-modal').classList.remove('active'));
  if (save) save.addEventListener('click', () => saveGodMode(false));
  if (clear) clear.addEventListener('click', () => saveGodMode(true));
});

// ═══════════════════════════════════════════════════════════
//  TESTING CLIENT STRESS MODES (v1.8.1) — Throttle vs Stability
//  Replaces the old gaming/studio use-case dropdown. Both modes run
//  MULTI-CORE Cinebench (real performance). Stability always bundles Prime95
//  and is the default; Throttle is a shorter thermal check with no Prime95.
//  Ctrl+Alt+T unlocks a 15-minute quick-Stability option.
// ═══════════════════════════════════════════════════════════
let clientStressMode = 'stability';
let stabilityQuickUnlocked = false;

function stressModeLabel(mode) {
  return mode === 'throttle' ? '▶ Run Throttle Test'
    : mode === 'extreme' ? '▶ Run Extreme Test (1–2 days)'
    : '▶ Run Stability Test';
}

function getClientStressConfig() {
  if (clientStressMode === 'throttle') {
    const d = document.getElementById('c-throttle-duration');
    return { mode: 'throttle', useCase: 'studio', duration: d ? parseInt(d.value) : 900, runPrime95: false, prime95Duration: 0 };
  }
  if (clientStressMode === 'extreme') {
    // Extreme = a 1–2 day Prime95 torture soak (default 24h). Cinebench/FurMark/RAM
    // still run a capped slice up front; Prime95 then runs for the full soak.
    const d = document.getElementById('c-extreme-duration');
    const secs = d ? parseInt(d.value) : 86400;
    return { mode: 'extreme', useCase: 'studio', duration: Math.min(600, secs), runPrime95: true, prime95Duration: secs, extreme: true };
  }
  // stability
  const d = document.getElementById('c-stability-duration');
  const secs = d ? parseInt(d.value) : 1800;
  // The chosen duration IS the Prime95 torture length; Cinebench/FurMark/RAM
  // run for a capped slice so the whole pass isn't gated on them.
  return { mode: 'stability', useCase: 'studio', duration: Math.min(600, secs), runPrime95: true, prime95Duration: secs };
}

function setClientStressMode(mode) {
  clientStressMode = mode;
  document.querySelectorAll('#c-stress-mode-tabs .stress-mode-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.mode === mode);
  });
  const tCfg = document.getElementById('c-throttle-config');
  const sCfg = document.getElementById('c-stability-config');
  const eCfg = document.getElementById('c-extreme-config');
  if (tCfg) tCfg.style.display = mode === 'throttle' ? '' : 'none';
  if (sCfg) sCfg.style.display = mode === 'stability' ? '' : 'none';
  if (eCfg) eCfg.style.display = mode === 'extreme' ? '' : 'none';
  const btn = document.getElementById('btn-run-auto-diagnostics');
  const label = stressModeLabel(mode);
  if (btn && !btn.disabled) btn.textContent = label;
  else if (btn) btn.dataset.label = label;
}

// ── Client-side stress progress + torture sign-off (moved from admin) ──
function clientActiveTicketId() {
  const sel = document.getElementById('client-ticket-select');
  return sel ? sel.value : null;
}
function renderClientStressProgress() {
  const id = clientActiveTicketId();
  const t = id ? appState.tickets.find(x => x.id === id) : null;
  const bar = document.getElementById('c-stress-bar');
  const pctEl = document.getElementById('c-stress-pct');
  const meta = document.getElementById('c-stress-meta');
  const btn = document.getElementById('c-btn-tortured-enough');
  const badge = document.getElementById('c-stress-run-badge');
  if (!bar || !pctEl || !meta || !btn) return;
  const runs = (t && t.stressRuns) || 0;
  const done = !!(t && t.stressSignedOff);
  const pct = stressProgressPercent(t);   // the same number as the build form's bar
  bar.style.width = pct + '%';
  bar.classList.toggle('complete', done);
  pctEl.textContent = pct + '%';
  pctEl.classList.toggle('complete', done);
  if (badge) badge.textContent = runs + (runs === 1 ? ' run' : ' runs');
  if (done && t.finishUnsynced && t.status !== 'completed') {
    // 1.23 — the sign-off finished the build but could not sync: the toast
    // says to press it again, so it must be pressable.
    meta.textContent = `Signed off after ${runs} run${runs === 1 ? '' : 's'}, but it has not reached the cloud yet, so the build is still active.`;
    btn.textContent = '↻ Sign off again';
    btn.disabled = false;
  } else if (done) {
    meta.textContent = `Signed off after ${runs} run${runs === 1 ? '' : 's'}.`;
    btn.textContent = '✓ Signed off';
    btn.disabled = true;
  } else {
    meta.textContent = runs === 0 ? 'No stress runs recorded yet.' : `${runs} run${runs === 1 ? '' : 's'} completed. Keep going or sign off.`;
    btn.textContent = '😈 I have tortured this PC enough';
    btn.disabled = !t || runs === 0;
  }
  renderRetestArea('c-retest', meta, t);
}

// ==========================================================================
// 1.23.1 — TESTING A BUILD AGAIN, with the owner's approval (server v2.27)
// Owner, 11 Dec 2026: "there is not an option to do the stress and
// benchmarking once the stress test is done and if the qc failed … give an
// option for this with approval of the super admin … with a text field for
// the reason". Under both stress panels (build form and Testing console) a
// signed-off build shows "Test again…": the Builds team asks with a reason,
// the owner approves it in Super admin, and the server clears the sign-off
// and puts a Finished build back into QC testing, so it is on the bench
// again. Earlier runs stay in its stress log.
// ==========================================================================
const retestCache = new Map();   // ticket id → { at, data }
function qcVerdictOf(t) {
  try {
    const R = window.NeoQcPrintRender;
    if (!R || typeof R.verdict !== 'function') return null;
    let eff = t;
    try { eff = reportEffectiveTicket(t); } catch (e) { eff = t; }
    const v = R.verdict(eff, appState.settings || {});
    return v && typeof v.overall === 'boolean' ? (v.overall ? 'passed' : 'failed') : null;
  } catch (e) { return null; }
}
async function loadRetest(ticketId, fresh) {
  const D = window.NeoQcData;
  if (!ticketId || !D || typeof D.qcRetestStatus !== 'function') return null;
  const c = retestCache.get(ticketId);
  if (!fresh && c && Date.now() - c.at < 30000) return c.data;
  try {
    const data = await D.qcRetestStatus(ticketId);
    retestCache.set(ticketId, { at: Date.now(), data: data });
    return data;
  } catch (e) {
    return { error: opsErrText(e) };
  }
}
const retestRefreshing = new Set();
async function renderRetestArea(hostId, anchor, t) {
  let host = document.getElementById(hostId);
  if (!host && anchor && anchor.parentNode) {
    host = document.createElement('div');
    host.id = hostId;
    host.className = 'qc-retest';
    host.setAttribute('role', 'status');
    anchor.parentNode.insertBefore(host, anchor.nextSibling);
  }
  if (!host) return;
  const id = t ? t.id : '';
  host.dataset.ticket = id;
  const note = t && t.diagnostics && t.diagnostics.__retest;
  if (!t || !t.stressSignedOff) {
    // Being tested again after an approval: say why.
    host.innerHTML = note && t && !t.stressSignedOff
      ? `<p class="qc-retest-note is-ok">Testing again, approved by ${escapeHtmlLite(note.approved_by || 'the owner')}: “${escapeHtmlLite(note.reason || '')}”. Run the stress test and sign off again.</p>`
      : '';
    return;
  }
  const s = await loadRetest(t.id);
  if (host.dataset.ticket !== id) return;          // another build is open now
  if (!s || s.error || !s.can_ask && !s.can_approve) { host.innerHTML = ''; return; }
  const who = s.approver || 'the owner';
  const r = s.latest;
  // Approved on the server, but this PC still has the signed-off copy: fetch it.
  if (r && r.status === 'approved' && !retestRefreshing.has(t.id) && (!t.stressSignedOffAt || Date.parse(r.decided_at) > Date.parse(t.stressSignedOffAt))) {
    retestRefreshing.add(t.id);
    host.innerHTML = '<p class="qc-retest-note is-ok">Test again was approved. Loading the build…</p>';
    try { await refreshTicketFromCloud(t.id); } catch (e) { /* the next poll brings it */ }
    setTimeout(() => retestRefreshing.delete(t.id), 60000);
    return;
  }
  const signed = Date.parse(t.stressSignedOffAt || '') || 0;
  let html = '';
  if (r && r.status === 'pending') {
    html = `<p class="qc-retest-note is-wait">Waiting for ${escapeHtmlLite(who)}’s approval to test again: “${escapeHtmlLite(r.reason)}” (asked by ${escapeHtmlLite(r.asked_by || 'someone')}).</p>` +
      (r.mine ? `<button type="button" class="qc-retest-link" data-retest-cancel="${escapeHtmlLite(String(r.id))}">Take the request back</button>` : '');
  } else {
    if (r && r.status === 'declined' && Date.parse(r.decided_at || '') > signed) {
      html += `<p class="qc-retest-note is-bad">Test again was declined by ${escapeHtmlLite(r.decided_by || who)}${r.note ? ': “' + escapeHtmlLite(r.note) + '”' : ''}.</p>`;
    }
    if (s.can_ask) {
      html += `<button type="button" class="secondary-btn qc-retest-btn" data-retest-ask="${escapeHtmlLite(t.id)}">Test again…</button>` +
        `<span class="qc-retest-hint">Needs ${escapeHtmlLite(who)}’s approval in Super admin.</span>`;
    }
  }
  host.innerHTML = html;
}
function repaintRetestAreas() {
  try { if (typeof renderClientStressProgress === 'function') renderClientStressProgress(); } catch (e) { /* the console may be closed */ }
  try {
    const t = editingTicketId ? appState.tickets.find(x => x.id === editingTicketId) : null;
    if (t) renderStressProgress(t);
  } catch (e) { /* the form may be closed */ }
}
async function askRetest(ticketId) {
  const t = appState.tickets.find(x => x.id === ticketId);
  const U = window.NeoQcUI, D = window.NeoQcData;
  if (!t || !U || typeof U.dialog !== 'function' || !D || typeof D.qcRetestRequest !== 'function') return;
  const verdict = qcVerdictOf(t);
  const s = await loadRetest(t.id, true);
  const who = (s && s.approver) || 'the owner';
  const body = document.createElement('div');
  body.className = 'qc-retest-dlg';
  body.innerHTML =
    `<p class="sv-hint">${verdict === 'failed' ? 'The QC report says this build <b>failed</b>.' : verdict === 'passed' ? 'The QC report says this build passed.' : ''} ` +
      `Once ${escapeHtmlLite(who)} approves it in Super admin, the sign-off is cleared and the build goes back to QC testing, on the bench. ` +
      `The earlier runs stay in its log.</p>` +
    `<label class="sv-field"><span>Why does it need testing again?</span>` +
      `<textarea data-f="reason" rows="3" maxlength="500" placeholder="e.g. CPU reached 98 °C; thermal paste redone, test again"></textarea></label>`;
  let sent = false;
  await U.dialog({
    title: 'Test this build again?', sub: `${t.customerName || 'Build'} · ${ticketCode(t.id)}`,
    body: body, okText: 'Ask for approval', busyText: 'Sending…',
    onOpen: (root) => { const a = root.querySelector('textarea'); if (a) a.focus(); },
    onOk: async () => {
      const reason = String((body.querySelector('[data-f="reason"]') || {}).value || '').replace(/\s+/g, ' ').trim();
      if (reason.length < 5) return 'Say why it needs testing again (a few words).';
      try { await D.qcRetestRequest(t.id, reason, verdict); } catch (e) { return opsErrText(e); }
      sent = true;
    }
  });
  if (!sent) return;
  retestCache.delete(t.id);
  showToast(`Sent to ${who} for approval. The build opens for testing once it is approved.`, 'success', 7000);
  repaintRetestAreas();
}
async function cancelRetest(id, btn) {
  const D = window.NeoQcData;
  if (!D || typeof D.qcRetestCancel !== 'function') return;
  if (btn) btn.disabled = true;
  try {
    await D.qcRetestCancel(id);
    retestCache.clear();
    showToast('Request taken back.', 'info');
  } catch (e) {
    showToast(opsErrText(e), 'error', 8000);
  }
  repaintRetestAreas();
}
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('[data-retest-ask]');
  if (a) { e.preventDefault(); askRetest(a.getAttribute('data-retest-ask')); return; }
  const c = e.target.closest && e.target.closest('[data-retest-cancel]');
  if (c) { e.preventDefault(); cancelRetest(c.getAttribute('data-retest-cancel'), c); }
});

document.addEventListener('DOMContentLoaded', () => {
  // Mode tabs
  const tabs = document.getElementById('c-stress-mode-tabs');
  if (tabs) tabs.addEventListener('click', e => {
    const t = e.target.closest('.stress-mode-tab');
    if (t) setClientStressMode(t.dataset.mode);
  });
  setClientStressMode('stability');
  // Update run-button label as modes switch even while disabled
  const runBtn = document.getElementById('btn-run-auto-diagnostics');
  if (runBtn && runBtn.dataset.label && !runBtn.disabled) runBtn.textContent = runBtn.dataset.label;

  // Client torture sign-off
  const tort = document.getElementById('c-btn-tortured-enough');
  if (tort) tort.addEventListener('click', async () => {
    const id = clientActiveTicketId();
    const t = id ? appState.tickets.find(x => x.id === id) : null;
    if (!t) { showToast('Select a build first.', 'warning'); return; }
    if (!(t.stressRuns > 0)) { showToast('Run at least one stress test before signing off.', 'warning'); return; }
    const tv = (t.specs && t.specs.__verify) || {};
    if (tv.buildStartedAt && !tv.buildFinishedAt) {
      // 1.22 — the build timer of this PC was never stopped.
      const ok = await showConfirm(`The build timer for this PC was started ${fmtWhenShort(tv.buildStartedAt)} and never stopped, so its build time is wrong. ` +
        'Ask the technician to open the build and stop it (it will ask when the assembly really finished). Sign off the stress testing anyway?',
        { title: 'Build timer still on', okText: 'Sign off anyway' });
      if (!ok) return;
      try { if (window.NeoActivity) window.NeoActivity.log('timer-left', 'Signed off with the build timer still running', null, t.id); } catch (e) {}
    }
    if (!(await showConfirm(signOffQuestion(t), { title: 'Stress testing done?', okText: 'Yes, sign off' }))) return;
    await finishBuildAfterSignOff(t);
    renderClientStressProgress();
  });
});

// Ctrl+Alt+T — reveal the 15-minute quick-Stability option (select users only)
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && (e.code === 'KeyT' || e.key === 't' || e.key === 'T')) {
    e.preventDefault();
    stabilityQuickUnlocked = true;
    const opt = document.getElementById('c-stability-quick-opt');
    if (opt) {
      opt.style.display = '';
      const sel = document.getElementById('c-stability-duration');
      if (sel) sel.value = '900';
      setClientStressMode('stability');
      showToast('Quick 15-minute Stability test unlocked for this session.', 'success');
    }
  }
});

// v1.8.2 — REBALANCE the Testing Client columns so left and right hold a
// similar amount. Done in JS (keeps all IDs/handlers). Result:
//   LEFT  = Spec Verification + Benchmark & Thermal
//   RIGHT = Case Port Certification + RGB Sync
// Previously the right column carried bench + port + rgb and ran far longer.
document.addEventListener('DOMContentLoaded', () => {
  const grid = document.querySelector('#client-screen .client-grid-row');
  const right = document.getElementById('client-panel-right');
  if (!grid || !right) return;
  const left = grid.querySelector('.client-panel');            // first panel = left
  const portrgb = document.querySelector('#client-screen .port-checker-section')
    || document.querySelector('.port-checker-section');
  if (!left || !right || left === right || !portrgb) return;
  // Move the Benchmark & Thermal content (all of the right panel) into the left.
  while (right.firstChild) left.appendChild(right.firstChild);
  // Move Case Port Certification + RGB into the now-empty right panel.
  right.appendChild(portrgb);
  portrgb.style.marginTop = '0';
});

// ═══════════════════════════════════════════════════════════
//  CATALOGUE EDITOR (v1.8.1) — admin settings
//  Search / edit / add / remove component_prices rows. Writes to Supabase and
//  keeps the in-memory catalogMatcher + local cache in sync.
// ═══════════════════════════════════════════════════════════
const CAT_EDITOR_CATEGORIES = ['cpu', 'gpu', 'ram', 'storage', 'psu', 'motherboard', 'cooler', 'case', 'other'];
let catEditorTimer = null;

function catEditorStatus(msg, isErr) {
  const el = document.getElementById('cat-editor-status');
  if (el) { el.textContent = msg || ''; el.style.color = isErr ? '#ef4444' : 'var(--text-muted)'; }
}

async function catEditorSearch(q) {
  const box = document.getElementById('cat-editor-results');
  if (!box) return;
  if (!supabaseClient) { box.innerHTML = '<div class="cat-editor-empty">Cloud catalogue not connected.</div>'; return; }
  q = (q || '').trim();
  if (q.length < 2) { box.innerHTML = '<div class="cat-editor-empty">Type at least 2 characters to search.</div>'; return; }
  catEditorStatus('Searching…');
  try {
    const { data, error } = await supabaseClient
      .from('component_prices')
      .select('sku, name, category, price_inr, source')
      .ilike('name', '%' + q + '%')
      .limit(40);
    if (error) throw error;
    catEditorStatus((data || []).length + ' result(s).');
    renderCatEditorRows(data || []);
  } catch (e) { catEditorStatus('Search failed: ' + e.message, true); }
}

function renderCatEditorRows(rows) {
  const box = document.getElementById('cat-editor-results');
  if (!box) return;
  if (!rows.length) { box.innerHTML = '<div class="cat-editor-empty">No matches.</div>'; return; }
  box.innerHTML = rows.map(r => {
    const opts = CAT_EDITOR_CATEGORIES.map(c => `<option value="${c}"${c === r.category ? ' selected' : ''}>${c}</option>`).join('');
    return `<div class="cat-editor-row" data-sku="${escapeHtmlLite(r.sku)}">
      <input class="cat-e-name" value="${escapeHtmlLite(r.name || '')}" placeholder="Name">
      <select class="cat-e-cat">${opts}</select>
      <input class="cat-e-price" type="number" value="${r.price_inr != null ? r.price_inr : ''}" placeholder="₹ price" style="width:96px;">
      <button type="button" class="cat-e-save" title="Save">💾</button>
      <button type="button" class="cat-e-del" title="Delete">🗑️</button>
    </div>`;
  }).join('');
}

async function catEditorSave(sku, row) {
  if (!supabaseClient) return;
  const name = row.querySelector('.cat-e-name').value.trim();
  const category = row.querySelector('.cat-e-cat').value;
  const priceRaw = row.querySelector('.cat-e-price').value.trim();
  const price_inr = priceRaw === '' ? null : parseFloat(priceRaw);
  if (!name) { catEditorStatus('Name cannot be empty.', true); return; }
  catEditorStatus('Saving…');
  try {
    const { error } = await supabaseClient.from('component_prices')
      .update({ name, category, price_inr, updated_at: new Date().toISOString(), needs_review: false })
      .eq('sku', sku);
    if (error) throw error;
    // keep the in-memory matcher current
    if (catalogMatcher && catalogMatcher._entries) {
      const m = catalogMatcher._entries.find(e => e.sku === sku);
      if (m) { m.name = name; m.category = category; m.price_inr = price_inr; }
    }
    catEditorStatus('Saved “' + name + '”.');
  } catch (e) { catEditorStatus('Save failed: ' + e.message, true); }
}

async function catEditorDelete(sku, row) {
  if (!supabaseClient) return;
  if (!(await showConfirm('Delete this component from the catalogue?', { title: 'Delete component', okText: 'Delete', danger: true }))) return;
  try {
    const { error } = await supabaseClient.from('component_prices').delete().eq('sku', sku);
    if (error) throw error;
    if (catalogMatcher && catalogMatcher._entries) {
      const i = catalogMatcher._entries.findIndex(e => e.sku === sku);
      if (i !== -1) catalogMatcher._entries.splice(i, 1);
    }
    row.remove();
    catEditorStatus('Deleted.');
  } catch (e) { catEditorStatus('Delete failed: ' + e.message, true); }
}

// 1.19.1: one box instead of three window.prompt()s (Electron has none, so
// "+ Add new" did nothing). A part that is already there is never overwritten.
const CAT_EDITOR_LABELS = { cpu: 'Processor', gpu: 'Graphics card', ram: 'RAM', storage: 'Storage', psu: 'Power supply', motherboard: 'Motherboard', cooler: 'Cooler', case: 'Cabinet', other: 'Other' };
async function catEditorAdd() {
  const u = window.NeoQcUI;
  if (!supabaseClient) { catEditorStatus('Cloud catalogue not connected.', true); return; }
  if (!currentProfile) { catEditorStatus('Sign in to add a part.', true); return; }
  if (!u || !u.dialog) return;
  const typed = (document.getElementById('cat-editor-search').value || '').trim();
  let added = '', existing = '';
  await u.dialog({
    title: 'Add a part',
    sub: 'It goes into the catalogue every PC uses',
    okText: 'Add part',
    body: '<div class="cat-add">' +
      '<label class="ops-field"><span>Name</span><input type="text" id="cat-add-name" maxlength="200" autocomplete="off" placeholder="MSI B850M Gaming Pro WiFi" value="' + escapeHtmlLite(typed) + '"></label>' +
      '<label class="ops-field"><span>Category</span><select id="cat-add-cat"><option value="">Choose</option>' +
        CAT_EDITOR_CATEGORIES.map(c => '<option value="' + c + '">' + (CAT_EDITOR_LABELS[c] || c) + '</option>').join('') + '</select></label>' +
      '<label class="ops-field"><span>Price in ₹ (leave empty if not known)</span><input type="number" id="cat-add-price" min="0" step="1" inputmode="numeric"></label>' +
      '</div>',
    onOk: async (root) => {
      const name = root.querySelector('#cat-add-name').value.replace(/\s+/g, ' ').trim();
      const category = root.querySelector('#cat-add-cat').value;
      const priceEl = root.querySelector('#cat-add-price');
      const priceRaw = priceEl.value.trim();
      if (name.length < 3) return 'Write the part’s name.';
      if (CAT_EDITOR_CATEGORIES.indexOf(category) === -1) return 'Choose a category.';
      const price_inr = priceRaw === '' ? null : Number(priceRaw);
      if ((priceEl.validity && priceEl.validity.badInput) || (price_inr !== null && !isFinite(price_inr))) return 'The price must be a number, or empty.';
      if (price_inr !== null && price_inr < 0) return 'The price can’t be below zero.';
      const client = supabaseClient;
      if (!client) return 'Not connected. Try again when you are online.';
      let slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
      if (!slug) slug = Date.now().toString(36);
      const sku = 'MANUAL-' + slug;
      const now = new Date().toISOString();
      try {
        // the same name, whatever its case (% _ and \ are the pattern's own signs)
        const same = await client.from('component_prices').select('sku, name').ilike('name', name.replace(/[\\%_]/g, '\\$&')).limit(1);
        if (same.error) throw same.error;
        if (same.data && same.data.length) { existing = same.data[0].name; return 'It is already in the catalogue: ' + existing + '.'; }
        const { error } = await client.from('component_prices').insert({
          sku, name, category, price_inr, source: 'admin-edit', source_method: 'catalogue-editor', fetched_at: now, updated_at: now, needs_review: false
        });
        if (error) {
          if (error.code === '23505') return 'A part with nearly the same name is already in the catalogue. Search for it and edit that one.';
          throw error;
        }
      } catch (e) { return 'It was not added: ' + (u.errText ? u.errText(e) : e.message); }
      if (catalogMatcher && catalogMatcher.addEntry) catalogMatcher.addEntry({ sku, name, category, price_inr });
      added = name;
    }
  });
  const box = document.getElementById('cat-editor-search');
  const show = added || existing;
  if (!show) return;
  if (box) box.value = show;
  await catEditorSearch(show);
  if (added) catEditorStatus('Added “' + added + '”.');
}

document.addEventListener('DOMContentLoaded', () => {
  const search = document.getElementById('cat-editor-search');
  const addBtn = document.getElementById('cat-editor-add');
  const box = document.getElementById('cat-editor-results');
  if (search) search.addEventListener('input', () => {
    clearTimeout(catEditorTimer);
    catEditorTimer = setTimeout(() => catEditorSearch(search.value), 250);
  });
  if (addBtn) addBtn.addEventListener('click', catEditorAdd);
  if (box) box.addEventListener('click', e => {
    const row = e.target.closest('.cat-editor-row');
    if (!row) return;
    const sku = row.dataset.sku;
    if (e.target.classList.contains('cat-e-save')) catEditorSave(sku, row);
    else if (e.target.classList.contains('cat-e-del')) catEditorDelete(sku, row);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1.14.1 — THE CUSTOMER WEBSITE (service.neotokyo.in)
// The customer's mobile on a build, its tracking link, WhatsApp, and the
// Customer view. The website address and the switch-over from the old site
// live in shared/service-catalog.js (one setting: trackLink, canTrackByLink,
// checkCustomerSite); nothing here hard-codes an address.
// ═══════════════════════════════════════════════════════════════════════════

function customerCatalog() { return window.NeoQcCatalog || null; }

// The 6-character build code the customer types (the last 6 of the id).
function buildTrackCode(ticket) { return ticket && ticket.id ? String(ticket.id).slice(-6).toUpperCase() : ''; }

function currentModalTicket() { return editingTicketId ? appState.tickets.find(t => t.id === editingTicketId) : null; }

// Show the saved number (international digits) the way people read it.
function formatPhoneForField(digits) {
  const d = String(digits || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2, 7) + ' ' + d.slice(7);
  return d ? '+' + d : '';
}

function setCustomerPhoneField(digits, isNew) {
  const input = document.getElementById('form-customer-phone');
  const req = document.getElementById('form-customer-phone-req');
  const hint = document.getElementById('form-customer-phone-hint');
  if (input) input.value = formatPhoneForField(digits);
  if (req) req.classList.toggle('hidden', !isNew);
  if (hint) {
    hint.textContent = isNew || digits
      ? 'The customer tracks this build online with the last 4 digits of this number.'
      : 'No number on this build yet: add it so the customer sees their full QC report online.';
  }
}

// → { phone: normalised digits or '', error: a message or null }
function checkCustomerPhoneField(isNew) {
  const raw = (document.getElementById('form-customer-phone').value || '').trim();
  const C = customerCatalog();
  if (!raw) {
    return isNew
      ? { phone: '', error: "Enter the customer's mobile number: they need it to follow the build online." }
      : { phone: '', error: null };
  }
  if (C && typeof C.isValidPhone === 'function' && !C.isValidPhone(raw)) {
    return { phone: '', error: "That mobile number doesn't look right. Use 10 digits, or + and the country code." };
  }
  return { phone: C && typeof C.normPhone === 'function' ? C.normPhone(raw) : raw.replace(/\D/g, ''), error: null };
}

// Asks service.neotokyo.in whether it is up, now and every hour. Once it has
// answered, tracking links and QR codes use it (and build links appear).
function startCustomerSiteCheck() {
  const C = customerCatalog();
  if (!C || typeof C.checkCustomerSite !== 'function') return;
  const run = () => C.checkCustomerSite().then(() => refreshCustomerButtons()).catch(() => {});
  run();
  setInterval(run, 60 * 60 * 1000);
}

function toggleHidden(id, show) { const el = document.getElementById(id); if (el) el.classList.toggle('hidden', !show); }

// The three footer buttons of the build window. A build code opens by link only
// on the new site, so they stay hidden until it is live: no dead links.
function refreshCustomerButtons() {
  const t = currentModalTicket();
  const C = customerCatalog();
  const code = buildTrackCode(t);
  const linkable = !!(t && C && typeof C.canTrackByLink === 'function' && C.canTrackByLink(code));
  const hasPhone = !!(t && C && t.customerPhone && C.phoneOk(C.normPhone(t.customerPhone)));
  toggleHidden('btn-track-copy', linkable);
  toggleHidden('btn-track-wa', linkable && hasPhone);
  toggleHidden('btn-customer-view', linkable && hasPhone);
}

// The browser clipboard first; then the main process ('sys:clipboard-write',
// needed from Electron 44, where the renderer lost the clipboard module); then
// the renderer module on older Electron.
async function copyPlainText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* next */ }
  try { const r = await ipcRenderer.invoke('sys:clipboard-write', String(text)); if (r !== false) return true; } catch (e) { /* no such handler: older build */ }
  try { require('electron').clipboard.writeText(text); return true; } catch (e) { return false; }
}

async function copyBuildTrackLink() {
  const t = currentModalTicket();
  const C = customerCatalog();
  if (!t || !C) return;
  const link = C.trackLink(buildTrackCode(t));
  if (await copyPlainText(link)) showToast('Tracking link copied: ' + link, 'success');
  else showToast('Could not copy. The link is ' + link, 'warning', 9000);
}

function buildWhatsAppText(t, link) {
  const first = String(t.customerName || '').trim().split(/\s+/)[0] || '';
  const hello = first ? 'Hi ' + first + ',' : 'Hello,';
  const lead = t.status === 'completed'
    ? ' your PC from Neo Tokyo Kochi is ready to collect. Its quality report is on the page below.'
    : ' you can follow your PC build at Neo Tokyo Kochi live, from parts to testing.';
  return hello + lead + '\nCode: ' + buildTrackCode(t) + '\nTrack it here: ' + link +
    '\nUse the last 4 digits of this phone number to open it.\n— Neo Tokyo';
}

function sendBuildWhatsApp() {
  const t = currentModalTicket();
  const C = customerCatalog();
  if (!t || !C) return;
  const phone = C.normPhone(t.customerPhone || '');
  if (!C.phoneOk(phone)) { showToast("Add the customer's mobile number and save the build first.", 'warning'); return; }
  const url = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(buildWhatsAppText(t, C.trackLink(buildTrackCode(t))));
  try {
    require('electron').shell.openExternal(url);
    // 1.18: logged on the Customer desk as "WhatsApp opened" (care.js).
    window.dispatchEvent(new CustomEvent('neo-wa-opened', { detail: { phone: phone, text: '', build: t.id } }));
  } catch (e) { showToast('Could not open WhatsApp.', 'error'); }
}

// The customer's page for any code (build, NT- or RM-), with the phone digits
// filled in, in its own window (main.js 'customer-view:open'). Shared with the
// service and RMA screens through window.NeoServiceCustomerView.
async function openCustomerView(code, phone) {
  const C = customerCatalog();
  const digits = String(phone || '').replace(/\D/g, '');
  if (!C || !code) return;
  if (!C.canTrackByLink(code)) { showToast('The customer page for builds opens once service.neotokyo.in is live.', 'info'); return; }
  if (digits.length < 4) { showToast('This ticket has no phone number to open the customer page with.', 'warning'); return; }
  try {
    const r = await ipcRenderer.invoke('customer-view:open', { url: C.trackLink(code), last4: digits.slice(-4), code: String(code) });
    if (!r || !r.ok) showToast((r && r.error) || 'Could not open the customer view.', 'error');
  } catch (e) {
    showToast('Could not open the customer view.', 'error');
  }
}
window.NeoServiceCustomerView = { open: openCustomerView };
