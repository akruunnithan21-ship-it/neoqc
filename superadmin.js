/*
  Neo Service 1.23 — the Super admin panel.

  Developer, 7 Dec 2026: "give me the superadmin power and an option in the
  left tab where the settings and other modules are located. i will call that
  the left supertab from now on."

  The left supertab (shell.js rail) shows "Super admin" to tier 5 only
  (modules.js: needs { tier: 5 }). The panel asks for the password once (the
  owner tools' lock, NeoOwnerTools.unlock) and then puts every admin tool that
  already exists in one place. It adds no new powers of its own: each tile
  opens the tool that has always done the job.

    Look into  — Activity log, PCs, Crash reports, History
    Fix        — Owner tools for one build, Deleted tickets
    Set up     — the Settings tabs (People & access, QC & Testing, Tracker
                 portal, Updates & about, Advanced)
    This PC    — app version, PC name, cloud connection, demo data, waiting events

  window.NeoSuperAdmin = { open(), close(), isOpen() }.
*/
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function prof() { try { return typeof currentProfile !== 'undefined' ? currentProfile : null; } catch (e) { return null; } }
  function cloud() { try { return typeof supabaseClient !== 'undefined' && !!supabaseClient; } catch (e) { return false; } }
  function tickets() { try { return (typeof appState !== 'undefined' && appState && appState.tickets) || []; } catch (e) { return []; } }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function isSuper() { var p = prof(); return !!(p && p.active !== false && Number(p.tier) >= 5); }

  var host = null;

  var ICON = {
    log: '<path d="M8 6h12M8 12h12M8 18h12"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
    pc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    crash: '<path d="M12 3.5 2.5 20h19Z"/><path d="M12 10v4.5M12 17.2v.3"/>',
    history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4.5V9H8"/><path d="M12 7.5V12l3 2"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L4 16.7 7.3 20l5.3-5.3a4 4 0 0 0 5.1-5.4l-2.4 2.4-2.6-.7-.7-2.6Z"/>',
    bin: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
    people: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0"/><path d="M15.5 5.2a3.2 3.2 0 0 1 0 5.6M17.2 13.6a5.5 5.5 0 0 1 3.3 5"/>',
    gauge: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="m12 16 3.5-5"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5Z"/>',
    update: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4.5h-4.5"/>',
    sliders: '<path d="M5 4v16M12 4v16M19 4v16"/><circle cx="5" cy="9" r="2"/><circle cx="12" cy="15" r="2"/><circle cx="19" cy="7" r="2"/>'
  };
  function svg(k) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICON[k] || '') + '</svg>'; }

  // [action, icon, title, what it does]
  var GROUPS = [
    ['Look into', [
      ['activity', 'log', 'Activity log', 'Who signed in, and what they opened, saved, tested and printed, on which PC.'],
      ['pcs', 'pc', 'PCs', 'Every PC running Neo Service: who used it last and its version.'],
      ['crashes', 'crash', 'Crash reports', 'Why Neo Service stopped on a PC, with Windows’ own events.'],
      ['history', 'history', 'History', 'Every finished build, repair and warranty claim.']
    ]],
    ['Fix', [
      ['owner', 'wrench', 'Owner tools for a build', 'Correct a build’s report figures, status or checks. Type its code below.'],
      ['deleted', 'bin', 'Deleted tickets', 'Service and RMA tickets that were deleted, with the reason. Restore one.']
    ]],
    ['Set up', [
      ['tab-people', 'people', 'People & access', 'Staff, designations, ranks, module roles and technician pools.'],
      ['tab-thresholds', 'gauge', 'QC & Testing', 'The QC limits: temperatures, Cinebench, FurMark and SSD minimums.'],
      ['tab-portal', 'globe', 'Tracker portal', 'The customer tracking website and its links.'],
      ['tab-updates', 'update', 'Updates & about', 'This app’s version and updates.'],
      ['tab-advanced', 'sliders', 'Advanced', 'Demo data and the rest of the system settings.']
    ]]
  ];

  function tile(t) {
    var owner = t[0] === 'owner';
    return '<div class="sa-tile' + (owner ? ' sa-tile-form' : '') + '">' +
      '<button type="button" class="sa-go" data-sa="' + esc(t[0]) + '">' +
        '<span class="sa-ic">' + svg(t[1]) + '</span>' +
        '<span class="sa-t"><b>' + esc(t[2]) + '</b><span>' + esc(t[3]) + '</span></span>' +
      '</button>' +
      (owner ? '<div class="sa-code"><input type="text" id="sa-code" maxlength="8" placeholder="Build code, e.g. NDLNZ9" aria-label="Build code" autocomplete="off">' +
        '<button type="button" class="secondary-btn" data-sa="owner">Open</button></div>' : '') +
    '</div>';
  }

  function shell() {
    var p = prof() || {};
    return '<div class="own-sheet sa-sheet" role="dialog" aria-modal="true" aria-label="Super admin">' +
      '<header class="own-head"><div><div class="own-eyebrow">Super admin</div><h2 class="own-title">Every admin tool in one place</h2>' +
        '<div class="sa-who">' + esc([p.full_name, p.designation, 'Rank ' + (p.tier || '?')].filter(Boolean).join(' · ')) + '</div></div>' +
        '<div class="own-head-acts"><button type="button" class="own-x" aria-label="Close" title="Close (Esc)">×</button></div></header>' +
      '<div class="own-body sa-body">' +
        GROUPS.map(function (g) {
          return '<section class="sa-group"><h3>' + esc(g[0]) + '</h3><div class="sa-grid">' + g[1].map(tile).join('') + '</div></section>';
        }).join('') +
        '<section class="sa-group"><h3>This PC</h3><dl class="sa-facts" id="sa-facts"><div><dt>Loading…</dt><dd></dd></div></dl></section>' +
      '</div>' +
      '<footer class="own-foot">Only rank 5 sees Super admin. Each tile opens the tool that has always done the job; nothing here changes data by itself.</footer>' +
    '</div>';
  }

  async function facts() {
    var box = host && host.querySelector('#sa-facts');
    if (!box) return;
    var rows = [];
    var ver = '';
    try { ver = await require('electron').ipcRenderer.invoke('app:get-version'); } catch (e) { ver = ''; }
    var pc = '';
    try { pc = typeof window.thisPcName === 'function' ? window.thisPcName() : ''; } catch (e) { pc = ''; }
    var waiting = null;
    try { waiting = window.NeoActivity && typeof window.NeoActivity.pending === 'function' ? await window.NeoActivity.pending() : null; } catch (e) { waiting = null; }
    var demo = false;
    try { demo = !!(window.NeoQcData && window.NeoQcData.isDemo && window.NeoQcData.isDemo()); } catch (e) { demo = false; }
    rows.push(['Neo Service', ver ? 'Version ' + ver : '—']);
    rows.push(['This PC', pc || '—']);
    rows.push(['Cloud', cloud() && navigator.onLine ? 'Connected' : 'Not connected', cloud() && navigator.onLine ? 'ok' : 'warn']);
    rows.push(['Demo data', demo ? 'On (practice tickets)' : 'Off', demo ? 'warn' : '']);
    rows.push(['Builds on this PC', String(tickets().length)]);
    if (waiting != null) rows.push(['Activity waiting to send', String(waiting)]);
    if (!host) return;
    box.innerHTML = rows.map(function (r) {
      return '<div' + (r[2] ? ' class="is-' + r[2] + '"' : '') + '><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
    }).join('');
  }

  function findBuild(code) {
    var c = String(code || '').replace(/^#/, '').trim().toLowerCase();
    if (c.length < 4) return null;
    var list = tickets();
    for (var i = 0; i < list.length; i++) {
      var id = String(list[i] && list[i].id || '').toLowerCase();
      if (id === c || id.slice(-c.length) === c) return list[i];
    }
    return null;
  }

  function act(a) {
    if (a === 'activity' || a === 'pcs' || a === 'crashes') {
      if (window.NeoActivityView) { close(); window.NeoActivityView.open({ tab: a }); }
      return;
    }
    if (a === 'history') { if (window.NeoHistory) { close(); window.NeoHistory.open(); } return; }
    if (a === 'deleted') { if (window.NeoTicketDelete && window.NeoTicketDelete.openList) { close(); window.NeoTicketDelete.openList(); } return; }
    if (a === 'owner') {
      var inp = host && host.querySelector('#sa-code');
      var code = inp ? inp.value : '';
      if (!code.trim()) { if (inp) inp.focus(); toast('Type the build’s code first (the 6 letters after #).', 'info'); return; }
      var t = findBuild(code);
      if (!t) { toast('No build with the code ' + code.trim().toUpperCase() + ' on this PC.', 'warning'); return; }
      close();
      if (window.NeoOwnerTools) window.NeoOwnerTools.open(t.id);
      return;
    }
    if (/^tab-/.test(a)) {
      close();
      if (typeof window.openSettingsModal === 'function') {
        window.openSettingsModal();
        setTimeout(function () {
          var b = document.querySelector('.settings-tab-btn[data-tab="' + a + '"]');
          if (b) b.click();
        }, 60);
      }
    }
  }

  function close() {
    if (!host) return;
    host.remove();
    host = null;
  }
  function isOpen() { return !!host; }

  async function open() {
    if (!isSuper()) { toast('Super admin is for rank 5.', 'warning'); return false; }
    // The same lock as the owner tools: the password, checked with the server.
    if (window.NeoOwnerTools && typeof window.NeoOwnerTools.unlock === 'function') {
      if (!(await window.NeoOwnerTools.unlock())) return false;
    }
    close();
    host = document.createElement('div');
    host.className = 'own-overlay sa-overlay';
    host.innerHTML = shell();
    document.body.appendChild(host);
    host.addEventListener('click', function (e) {
      if (e.target === host || e.target.closest('.own-x')) { close(); return; }
      var b = e.target.closest('[data-sa]');
      if (b) act(b.getAttribute('data-sa'));
    });
    host.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'Enter' && e.target && e.target.id === 'sa-code') { e.preventDefault(); act('owner'); }
    });
    var first = host.querySelector('.sa-go');
    if (first) { try { first.focus({ preventScroll: true }); } catch (e) { /* focus is a nicety */ } }
    facts();
    return true;
  }

  var css = document.createElement('style');
  css.textContent =
    '.sa-sheet{width:min(1080px,100%);height:auto;max-height:calc(100vh - 60px)}' +
    '.sa-who{margin-top:4px;font-size:.8rem;color:var(--text-muted)}' +
    '.sa-body{display:flex;flex-direction:column;gap:18px}' +
    '.sa-group h3{margin:0 0 10px;font-size:.7rem;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--text-muted)}' +
    '.sa-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px}' +
    '.sa-tile{display:flex;flex-direction:column;border-radius:14px;background:var(--nt-sunken);border:1px solid var(--nt-hairline);overflow:hidden}' +
    '.sa-go{display:flex;align-items:flex-start;gap:12px;width:100%;padding:13px 14px;border:0;background:none;text-align:left;cursor:pointer;color:var(--text-dark);font:inherit}' +
    '.sa-go:hover{background:var(--nt-brand-tint)}.sa-go:focus-visible{outline:2px solid var(--primary-pink);outline-offset:-2px}' +
    '.sa-ic{flex:none;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:var(--nt-surface);border:1px solid var(--nt-hairline);color:var(--nt-brand)}' +
    '.sa-ic svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}' +
    '.sa-t{display:flex;flex-direction:column;gap:3px;min-width:0}.sa-t b{font-size:.9rem}.sa-t span{font-size:.76rem;line-height:1.35;color:var(--text-muted)}' +
    '.sa-code{display:flex;gap:8px;padding:0 14px 13px}.sa-code input{flex:1;min-width:0;height:34px;padding:4px 10px;border-radius:9px;border:1px solid var(--nt-input-border);background:var(--nt-surface);color:var(--text-dark);font:inherit;font-size:.84rem;text-transform:uppercase}' +
    '.sa-code .secondary-btn{padding:6px 12px;border-radius:9px;font-size:.8rem}' +
    '.sa-facts{margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px}' +
    '.sa-facts>div{padding:10px 12px;border-radius:12px;background:var(--nt-sunken);border:1px solid var(--nt-hairline)}' +
    '.sa-facts dt{font-size:.68rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)}' +
    '.sa-facts dd{margin:3px 0 0;font-size:.9rem;font-weight:650}' +
    '.sa-facts .is-ok dd{color:var(--nt-success-text)}.sa-facts .is-warn dd{color:var(--nt-warning-text)}';
  document.head.appendChild(css);

  window.NeoSuperAdmin = { open: open, close: close, isOpen: isOpen };
})();
