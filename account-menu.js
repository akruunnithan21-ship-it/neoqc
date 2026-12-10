/*
  Neo Service 1.19 — the account menu (owner, 30 Nov 2026: "open the user
  pillbox to see options regarding the account logged in").

  The titlebar pill opens it: who is signed in, what they did today and what is
  with them now, the theme and size of this PC, their PIN, the rest of their
  account on the staff website, updates, and Sign out.

  Reads NeoQcData.myToday(). Writes: the theme and size (this PC's settings,
  through app.js setThemeChoice and NeoPrefs) and the person's own PIN
  (Supabase auth, after checking the current one). PINs are never stored,
  logged or put in an error. window.NeoAccount = { toggle, close, isOpen }.
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function U() { return window.NeoQcUI || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function app(read, dflt) { try { var v = read(); return v === undefined ? dflt : v; } catch (e) { return dflt; } }
  function profile() { return app(function () { return typeof currentProfile !== 'undefined' ? currentProfile : null; }, null); }
  function client() { return app(function () { return typeof supabaseClient !== 'undefined' ? supabaseClient : null; }, null); }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function errText(e) { var u = U(); return u && u.errText ? u.errText(e) : String((e && e.message) || e); }

  // The staff website's own profile page: photo, mobile number and PIN.
  var ACCOUNT_URL = 'https://service.neotokyo.in/staff/?view=profile';
  var THEMES = [['light', 'Light'], ['dark', 'Dark'], ['sand', 'Sand'], ['midnight', 'Midnight'], ['system', 'Match Windows']];
  var SIZES = [['0.9', '90%'], ['1', '100%'], ['1.1', '110%'], ['1.25', '125%']];
  var IC = {
    work: '<path d="M4 7h16v12H4z"/><path d="M9 7V5h6v2"/><path d="m8.5 13 2.3 2.3L15.5 11"/>',
    pin: '<rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    web: '<circle cx="12" cy="12" r="8.2"/><path d="M3.8 12h16.4M12 3.8c2.6 2.3 2.6 14.1 0 16.4M12 3.8c-2.6 2.3-2.6 14.1 0 16.4"/>',
    update: '<path d="M4.5 12a7.5 7.5 0 0 1 13-5.1L20 9.5"/><path d="M20 5v4.5h-4.5"/><path d="M19.500 12a7.500 7.500 0 0 1-13 5.100L4 14.500"/><path d="M4 19v-4.500h4.500"/>',
    news: '<path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.500 6.500l2 2M15.500 15.500l2 2M17.500 6.500l-2 2M8.500 15.500l-2 2"/>',
    log: '<path d="M6 4.500h12A1.500 1.500 0 0 1 19.500 6v12A1.500 1.500 0 0 1 18 19.500H6A1.500 1.500 0 0 1 4.500 18V6A1.500 1.500 0 0 1 6 4.500z"/><path d="M8 9h8M8 12.500h8M8 16h5"/>',
    out: '<path d="M14 4.500h-7A1.500 1.500 0 0 0 5.500 6v12A1.500 1.500 0 0 0 7 19.500h7"/><path d="M11 12h9.500M17 8.500l3.500 3.500-3.500 3.500"/>',
    go: '<path d="M8 16 16 8M9.500 8H16v6.500"/>', next: '<path d="m9.500 6.500 5.500 5.500-5.500 5.500"/>'
  };
  function svg(k) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + IC[k] + '</svg>'; }

  var root = null, anchor = null, today = null, seq = 0;

  function version() {
    return app(function () { return require('./package.json').version; }, '') || app(function () { return (document.querySelector('[data-app-version]') || {}).textContent.replace(/^v/, ''); }, '');
  }
  function themeNow() { return app(function () { return themeChoiceFromSettings(appState.settings); }, document.body.classList.contains('dark-mode') ? 'dark' : 'light'); }
  function sizeNow() { return window.NeoPrefs ? String(window.NeoPrefs.get('zoom')) : '1'; }

  function isOpen() { return !!(root && root.classList.contains('open')); }
  function row(act, icon, title, sub, end) {
    return '<button type="button" class="am-row" role="menuitem" data-am="' + act + '">' + svg(icon) + '<span class="am-row-m"><span>' + esc(title) + '</span>' +
      (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' + (end || '') + '</button>';
  }
  function html() {
    var p = profile() || {};
    var name = p.full_name || p.email || '';
    var av = p.avatar_url && /^https:\/\//i.test(p.avatar_url)
      ? '<span class="am-av" style="background-image:url(&quot;' + esc(p.avatar_url.replace(/["'()\\]/g, encodeURIComponent)) + '&quot;)"></span>'
      : '<span class="am-av">' + esc((name || '?').charAt(0).toUpperCase()) + '</span>';
    var t = themeNow(), z = sizeNow();
    var sum = today === null ? 'Loading…' : today.error ? 'Could not load' :
      (today.done.length ? today.done.length + (today.done.length === 1 ? ' thing done' : ' things done') : 'Nothing recorded yet') + ', ' + (today.now.length ? today.now.length + ' with you now' : 'nothing with you now');
    return '<div class="am-head">' + av + '<div class="am-head-m"><strong>' + esc(name) + '</strong>' +
        (p.designation ? '<span>' + esc(p.designation) + '</span>' : '') + (p.email ? '<span class="am-mail">' + esc(p.email) + '</span>' : '') + '</div></div>' +
      '<div class="am-sec">' + row('today', 'work', 'My work today', sum, '<span class="am-end">' + svg('next') + '</span>') + '</div>' +
      '<div class="am-sec"><div class="am-l">Theme on this PC</div><div class="am-themes" role="radiogroup" aria-label="Theme">' + THEMES.map(function (x) {
        return '<button type="button" role="radio" aria-checked="' + (t === x[0]) + '" class="am-theme t-' + x[0] + (t === x[0] ? ' on' : '') + '" data-am-theme="' + x[0] + '" title="' + esc(x[1]) + '"><i aria-hidden="true"></i><span>' + esc(x[1]) + '</span></button>';
      }).join('') + '</div><div class="am-l">Size</div><div class="am-sizes" role="radiogroup" aria-label="Size">' + SIZES.map(function (x) {
        return '<button type="button" role="radio" aria-checked="' + (z === x[0]) + '" class="am-size' + (z === x[0] ? ' on' : '') + '" data-am-size="' + x[0] + '">' + x[1] + '</button>';
      }).join('') + '</div></div>' +
      '<div class="am-sec">' + row('pin', 'pin', 'Change my PIN', '') +
        row('web', 'web', 'Edit my account on the website', 'Photo and mobile number', '<span class="am-end">' + svg('go') + '</span>') + '</div>' +
      // 1.22 — the owner's activity log: who did what, on which PC.
      (Number(p.tier) >= 5 ? '<div class="am-sec">' + row('activity', 'log', 'Activity log', 'Who did what, on which PC', '<span class="am-end">' + svg('next') + '</span>') + '</div>' : '') +
      '<div class="am-sec">' + row('update', 'update', 'Check for updates', version() ? 'You have v' + version() : '') + row('news', 'news', 'What’s new', '') + '</div>' +
      '<div class="am-sec">' + row('out', 'out', 'Sign out', '') + '</div>';
  }
  function paint() {
    if (!root) return;
    var f = document.activeElement && root.contains(document.activeElement) ? document.activeElement.getAttribute('data-am') : null;
    root.innerHTML = html();
    if (f) { var n = root.querySelector('[data-am="' + f + '"]'); if (n) n.focus(); }
  }
  function place() {
    var r = anchor.getBoundingClientRect();
    root.style.top = Math.round(r.bottom + 8) + 'px';
    root.style.right = Math.max(10, Math.round(window.innerWidth - r.right)) + 'px';
  }
  function open(a) {
    if (!profile()) return;
    anchor = a || document.getElementById('titlebar-user');
    if (!root) {
      root = document.createElement('div');
      root.id = 'account-menu';
      root.className = 'am';
      root.setAttribute('role', 'menu');
      root.setAttribute('aria-label', 'Your account');
      document.body.appendChild(root);
      root.addEventListener('click', onClick);
      document.addEventListener('mousedown', function (e) { if (isOpen() && !root.contains(e.target) && !(anchor && anchor.contains(e.target))) close(); });
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', function () { if (isOpen()) place(); });
    }
    today = null;
    paint();
    place();
    root.classList.add('open');
    if (anchor) anchor.setAttribute('aria-expanded', 'true');
    var first = root.querySelector('[data-am]');
    if (first) first.focus();
    loadToday();
  }
  function close(focusBack) {
    if (!isOpen()) return;
    root.classList.remove('open');
    if (anchor) { anchor.setAttribute('aria-expanded', 'false'); if (focusBack) anchor.focus(); }
  }
  function toggle(a) { if (isOpen()) close(true); else open(a); }
  async function loadToday() {
    var d = D(), mine = ++seq, r;
    try { r = d && d.myToday ? await d.myToday() : { done: [], now: [] }; } catch (e) { r = { error: errText(e), done: [], now: [] }; }
    if (mine !== seq) return;
    today = r;
    if (isOpen()) paint();
  }
  function onKey(e) {
    if (!isOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    var items = Array.prototype.slice.call(root.querySelectorAll('button'));
    var i = items.indexOf(document.activeElement);
    e.preventDefault();
    (items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length] || items[0]).focus();
  }
  function onClick(e) {
    var th = e.target.closest('[data-am-theme]');
    if (th) {
      var c = th.getAttribute('data-am-theme');
      if (typeof window.setThemeChoice === 'function') window.setThemeChoice(c);
      else { document.body.classList.toggle('dark-mode', c === 'dark' || c === 'midnight'); document.body.classList.toggle('light-mode', !(c === 'dark' || c === 'midnight')); }
      paint();
      var t2 = root.querySelector('[data-am-theme="' + c + '"]'); if (t2) t2.focus();
      return;
    }
    var sz = e.target.closest('[data-am-size]');
    if (sz) { if (window.NeoPrefs) window.NeoPrefs.set('zoom', sz.getAttribute('data-am-size')); setTimeout(function () { paint(); if (isOpen()) place(); }, 60); return; }
    var a = e.target.closest('[data-am]');
    if (!a) return;
    var act = a.getAttribute('data-am');
    close();
    if (act === 'today') showToday();
    else if (act === 'pin') pinDialog();
    else if (act === 'web') { var u = U(); if (!u || !u.openExternal || u.openExternal(ACCOUNT_URL) === false) toast('Open ' + ACCOUNT_URL + ' in a browser.', 'info'); }
    else if (act === 'update') checkUpdates();
    else if (act === 'activity') { close(); if (window.NeoActivityView) window.NeoActivityView.open(); else toast('The activity log is not loaded.', 'warning'); }
    else if (act === 'news') { var n = document.getElementById('changelog-modal'); if (n) n.classList.add('active'); else toast('What’s new shows in the app.', 'info'); }
    else if (act === 'out') { if (typeof window.confirmSignOut === 'function') window.confirmSignOut(); else toast('Sign out works in the app.', 'info'); }
  }

  // ── my work today ─────────────────────────────────────────────────────────
  function hm(v) {
    var d = new Date(v), h = d.getHours(), m = d.getMinutes();
    return (h % 12 || 12) + ':' + (m < 10 ? '0' : '') + m + (h < 12 ? ' am' : ' pm');
  }
  function openWork(kind, id) {
    if (kind === 'build') { if (window.NeoBuildSummary) window.NeoBuildSummary.open(id); }
    else if (window.NeoTicketSummary) { if (kind === 'rma') window.NeoTicketSummary.openUnit(id); else window.NeoTicketSummary.openJob(id); }
  }
  function showToday() {
    var u = U(), t = today || { done: [], now: [] };
    if (!u) return;
    var list = function (items, time) {
      return '<ul class="am-list">' + items.map(function (x) {
        return '<li><button type="button" class="am-item" data-k="' + esc(x.kind) + '" data-id="' + esc(x.id) + '">' + (time ? '<span class="am-t">' + esc(hm(x.at)) + '</span>' : '') +
          '<span class="am-item-m"><span>' + esc(x.title) + '</span><small>' + esc([x.who, x.code].filter(Boolean).join(', ')) + '</small></span></button></li>';
      }).join('') + '</ul>';
    };
    u.dialog({
      title: 'My work today', sub: (profile() || {}).full_name || '', cancelText: null, okText: 'Close', wide: true,
      body: (t.error ? '<p class="cd-note">' + esc(t.error) + '</p>' : '') +
        '<h3 class="am-h">With you now <span>' + t.now.length + '</span></h3>' + (t.now.length ? list(t.now, false) : '<p class="am-none">Nothing is assigned to you.</p>') +
        '<h3 class="am-h">Done today <span>' + t.done.length + '</span></h3>' + (t.done.length ? list(t.done, true) : '<p class="am-none">Nothing recorded in your name yet today.</p>'),
      onOpen: function (el) {
        el.addEventListener('click', function (e) {
          var b = e.target.closest('.am-item');
          if (!b) return;
          var x = el.querySelector('.ops-dialog-ok');
          if (x) x.click();
          setTimeout(function () { openWork(b.getAttribute('data-k'), b.getAttribute('data-id')); }, 60);
        });
      }
    });
  }

  // ── my PIN ────────────────────────────────────────────────────────────────
  // The website's rule (dashboard/app.js): digits only, at least 6, at least 8
  // from tier 4, up to 20 (security #6, Dec 2026: a longer PIN is much harder
  // to guess). It is the same sign-in everywhere: this app, NeoHR, the website.
  function weak(p) {
    if (/^(\d)\1+$/.test(p)) return true;
    return '01234567890123456789'.indexOf(p) !== -1 || '98765432109876543210'.indexOf(p) !== -1;
  }
  function pinDialog() {
    var u = U(), p = profile(), c = client();
    if (!u || !p) return;
    var need = Number(p.tier) >= 4 ? 8 : 6;
    var f = function (id, label, ac) {
      return '<div class="cd-f"><label class="cd-f-l" for="' + id + '">' + label + '</label><input type="password" id="' + id + '" class="am-pin" inputmode="numeric" maxlength="24" autocomplete="' + ac + '"></div>';
    };
    u.dialog({
      title: 'Change my PIN', sub: p.email || '', okText: 'Change PIN',
      body: f('am-pin0', 'Current PIN', 'current-password') + f('am-pin1', 'New PIN (' + need + ' to 20 digits)', 'new-password') + f('am-pin2', 'New PIN again', 'new-password') +
        '<p class="cd-muted">The same PIN signs you in to Neo Service, NeoHR and the staff website. Nobody else can see it.</p>',
      onOk: async function (el) {
        var a = el.querySelector('#am-pin0'), b = el.querySelector('#am-pin1'), d = el.querySelector('#am-pin2');
        var old = a.value, n1 = b.value.trim(), n2 = d.value.trim();
        if (!old) return 'Type your current PIN.';
        if (!/^\d+$/.test(n1) || n1.length < need || n1.length > 20) return 'The new PIN needs ' + need + ' to 20 digits.';
        if (n1 !== n2) return 'The two new PINs are not the same.';
        if (n1 === old) return 'The new PIN is the same as the current one.';
        if (weak(n1)) return 'That PIN is too easy to guess. Choose another.';
        if (!c || !c.auth) return 'Not connected. Try again when you are online.';
        var r;
        try { r = await c.auth.signInWithPassword({ email: p.email, password: old }); } catch (e) { return 'Could not check the current PIN. Try again.'; }
        if (r && r.error) { a.value = ''; return /invalid|credentials/i.test(String(r.error.message)) ? 'The current PIN is not right.' : 'Could not check the current PIN. Try again.'; }
        try { r = await c.auth.updateUser({ password: n1 }); } catch (e) { r = { error: e }; }
        if (r && r.error) return 'The PIN was not changed: ' + String(r.error.message || 'try again').slice(0, 120);
        a.value = b.value = d.value = '';
        toast('PIN changed. Use the new one next time you sign in.', 'success');
      }
    });
  }

  async function checkUpdates() {
    var ipc = app(function () { return ipcRenderer; }, null);
    if (!ipc || app(function () { return require('electron').harness; }, false)) { toast('Updates are checked in the installed app.', 'info'); return; }
    toast('Checking for updates…', 'info');
    var r;
    try { r = await ipc.invoke('update:check-now'); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r || !r.ok) toast('Could not check: ' + ((r && r.error) || 'try again in a minute.'), 'warning');
    else if (r.available) toast('Neo Service ' + r.latest + ' is available. Use the pill at the top to download it.', 'info');
    else toast('Neo Service is up to date (v' + (r.current || version()) + ').', 'success');
  }

  window.NeoAccount = { toggle: toggle, close: close, isOpen: isOpen };
})();
