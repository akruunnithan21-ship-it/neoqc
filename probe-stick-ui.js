/*
  Neo Service 1.26 — Settings → Updates & about → Neo Probe: make or update the
  probe USB stick. The work happens in the main process (probe-stick.js); this
  draws it. Also the notice when an old probe stick is plugged in.

    stick:status(force)  { ok, sticks: [{ letter, label, size, free, probe, state, tidy }], latest, error, busy }
    stick:make(letter)   { ok, letter, version, named } or { ok: false, code, error }
    stick:cancel()
    stick:progress       { letter, step: start|download|copy|check|finish, done, total }
    stick:plugged        a drive was plugged in

  window.NeoProbeStick = { open, update(letter), html(model) }
  html() is the whole screen as text, from plain data, so tests can read it.
*/
(function () {
  'use strict';

  var RELEASES = 'https://github.com/akruunnithan21-ship-it/neoqc/releases/latest';
  var LOOK_EVERY = 3000;
  var ICONS = {
    usb: '<path d="M8 10V3h8v7"/><path d="M10.5 6v1.5"/><path d="M13.5 6v1.5"/><rect x="6" y="10" width="12" height="11" rx="2.5"/>',
    ok: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/>',
    warn: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    tick: '<path d="m5 12.5 4.5 4.5L19 7.5"/>'
  };
  function icon(name, cls) { return '<svg class="ps-ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + ICONS[name] + '</svg>'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function gb(n) { n = Number(n) || 0; var g = n / 1073741824; return g >= 1 ? (Math.round(g * 10) / 10) + ' GB' : Math.round(n / 1048576) + ' MB'; }
  function mb(n) { return Math.round((Number(n) || 0) / 1048576); }

  // ── the screen, from plain data ───────────────────────────────────────────
  // model: { status, job: {letter, step, done, total}, results: { E: {…} }, seen: { E: stick } }
  function line(tone, text) {
    var i = tone === 'ok' ? 'ok' : (tone === 'warn' || tone === 'bad' ? 'warn' : '');
    return '<div class="ps-line ' + (tone || '') + '" role="status">' + (i ? icon(i, 'sm') : '') + '<span>' + esc(text) + '</span></div>';
  }
  function button(act, letter, text, main, off) {
    return '<button type="button" class="' + (main ? 'primary-pink-btn' : 'secondary-btn') + '" data-ps="' + act + '" data-ps-letter="' + esc(letter) + '"' + (off ? ' disabled' : '') + '>' + esc(text) + '</button>';
  }
  function row(mark, stick, body, act, wide) {
    var name = stick ? esc(stick.label || 'USB stick') + '<small>Drive ' + esc(stick.letter) + ', ' + gb(stick.size) + '</small>' : 'Plug in a USB stick';
    return '<div class="ps-row"><span class="ps-mark ' + mark + '">' + icon('usb') + '</span><div><div class="ps-name">' + name + '</div>' + body + '</div>' +
      (act || '<span></span>') + (wide ? '<div class="ps-wide">' + wide + '</div>' : '') + '</div>';
  }
  function percent(job) { return job && job.total ? Math.max(0, Math.min(100, Math.round(100 * job.done / job.total))) : 0; }
  function amount(job, word) { return job.total ? word + ', ' + mb(job.done) + ' of ' + mb(job.total) + ' MB' : word; }
  var ORDER = ['download', 'copy', 'check'];
  function nowText(job) {
    return job.step === 'download' ? amount(job, 'Downloading') : job.step === 'copy' ? amount(job, 'Copying') : job.step === 'check' ? amount(job, 'Checking the copy') : '';
  }
  function working(stick, job, latest) {
    var at = job.step === 'finish' ? 3 : ORDER.indexOf(job.step);
    var names = [['Download', 'Downloaded'], ['Copy', 'Copied'], ['Check the copy', 'Checked']];
    var steps = names.map(function (n, i) {
      if (i < at) return '<span class="done">' + icon('tick', 'sm') + n[1] + '</span>';
      if (i === at) return '<span class="now"><i class="dot"></i><b data-ps-now>' + esc(nowText(job)) + '</b></span>';
      return '<span><i class="dot"></i>' + n[0] + '</span>';
    }).join('');
    var v = latest ? ' ' + latest.version : '';
    var text = job.step === 'download' ? 'Downloading Neo Probe' + v + '. The next stick will not need this step.'
      : job.step === 'start' ? 'Getting ready.' : 'Copying Neo Probe' + v + '. Leave the stick in.';
    var pct = job.step === 'finish' ? 100 : percent(job);
    return row('on', stick, line('', text), button('cancel', stick.letter, 'Cancel', false, job.step === 'finish' || job.stopping),
      '<div class="ps-bar" role="progressbar" aria-label="Making the probe stick" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i style="width:' + pct + '%"></i></div><div class="ps-steps">' + steps + '</div>');
  }
  var NEXT = '<ol class="ps-next"><li><span>Plug it into the customer’s PC.</span></li><li><span>Open the stick and double-click <b>Start Neo Probe</b>.</span></li><li><span>Press <b>Yes</b>. The code appears.</span></li></ol>';

  function stickRow(s, m) {
    var r = m.results[s.letter], busy = !!m.job, latest = m.status && m.status.latest;
    if (m.job && m.job.letter === s.letter) return working(s, m.job, latest);
    if (r && r.ok) {
      return row('ok', s, line('ok', 'Ready, with Neo Probe ' + r.version + '. You can take it out.') + (r.named ? '' : line('', 'Windows would not rename the stick, so it keeps its old name.')),
        button('make', s.letter, 'Copy again', false, busy), NEXT);
    }
    if (r && r.code === 'cancelled') return row('', s, line('', r.error), button('make', s.letter, 'Start again', true, busy));
    if (r) return row('bad', s, line('bad', r.error), button('make', s.letter, 'Try again', true, busy));
    var v = s.probe ? s.probe.version : '';
    if (s.state === 'old') return row('warn', s, line('warn', 'Has Neo Probe ' + v + '. The newest is ' + latest.version + '.'), button('make', s.letter, 'Update stick', true, busy));
    if (s.state === 'current' && s.tidy) return row('on', s, line('', 'Has the newest Neo Probe, ' + v + ', but not as "Start Neo Probe".'), button('make', s.letter, 'Tidy up', false, busy));
    if (s.state === 'current') return row('ok', s, line('ok', 'Up to date, with Neo Probe ' + v + '.'), button('make', s.letter, 'Copy again', false, busy));
    if (s.state === 'unknown') return row('', s, line('', 'Has Neo Probe ' + (v || '(version not known)') + '. Could not check for a newer one.'), button('make', s.letter, 'Update stick', false, busy));
    return row('on', s, line('', 'No Neo Probe on it yet.'), button('make', s.letter, 'Make probe stick', true, busy));
  }

  function html(m) {
    var st = m.status, out = '', note = '';
    if (!st) out = row('', null, line('', 'Looking for USB sticks.'));
    else if (!st.ok && !m.job) out = '<div class="ps-row"><span class="ps-mark bad">' + icon('usb') + '</span><div><div class="ps-name">USB sticks</div>' + line('bad', st.error) + '</div>' + button('look', '', 'Try again', false) + '</div>';
    else {
      var sticks = (st.sticks || []).slice();
      // The stick being written stays on screen even if a look misses it.
      if (m.job && !sticks.some(function (s) { return s.letter === m.job.letter; })) sticks.unshift(m.seen[m.job.letter] || { letter: m.job.letter, label: '', size: 0 });
      out = sticks.length ? sticks.map(function (s) { return stickRow(s, m); }).join('')
        : row('', null, line('', 'It shows up here by itself. It needs about ' + (st.latest ? Math.ceil((mb(st.latest.size) + 16) / 10) * 10 : 380) + ' MB free. External hard drives are not listed.'));
      if (st.error && !m.job) note = '<p class="ps-note">' + esc(st.error) + ' <button type="button" class="ps-link" data-ps="look">Check again</button></p>';
    }
    return '<div class="ps-box">' + out + '</div>' + note +
      '<p class="ps-note">Your own files on the stick are kept. The stick is renamed to NEO PROBE. <button type="button" class="ps-link" data-ps="page">Download the file instead</button></p>';
  }

  // ── the page ──────────────────────────────────────────────────────────────
  var model = { status: null, job: null, results: {}, seen: {} };
  var drawn = '', timer = null, looking = false, mine = false, bound = false, notice = null;

  function ipc() {
    try { var e = typeof require === 'function' ? require('electron') : null; return e && !e.harness && e.ipcRenderer && e.ipcRenderer.invoke ? e.ipcRenderer : null; }
    catch (x) { return null; }
  }
  function root() { return document.getElementById('ps-root'); }
  function showing() {
    var modal = document.getElementById('settings-modal'), tab = document.getElementById('tab-updates');
    return !!(modal && modal.classList.contains('active') && tab && !tab.classList.contains('hidden'));
  }
  // Drawn again only when something changed, and the focused button keeps the
  // focus: a new button under the pointer would swallow a click.
  function draw() {
    var el = root(); if (!el) return;
    var next = html(model);
    if (next === drawn) return;
    drawn = next;
    var f = document.activeElement, key = f && el.contains(f) && f.getAttribute('data-ps') ? [f.getAttribute('data-ps'), f.getAttribute('data-ps-letter') || ''] : null;
    el.innerHTML = next;
    if (key) {
      var same = Array.prototype.filter.call(el.querySelectorAll('[data-ps]'), function (b) { return !b.disabled && (b.getAttribute('data-ps-letter') || '') === key[1]; });
      var to = same.filter(function (b) { return b.getAttribute('data-ps') === key[0]; })[0] || same[0];
      if (to) to.focus();
    }
  }
  function onProgress(p) {
    if (!p || !p.letter) return;
    var was = model.job;
    model.job = { letter: p.letter, step: p.step, done: p.done, total: p.total, stopping: !!(was && was.stopping) };
    if (was && was.letter === p.letter && was.step === p.step) {
      // The same step moved on: only the bar and its numbers.
      var el = root(), bar = el && el.querySelector('.ps-bar'), now = el && el.querySelector('[data-ps-now]');
      if (bar && now) {
        var pct = percent(model.job);
        bar.firstChild.style.width = pct + '%';
        bar.setAttribute('aria-valuenow', String(pct));
        now.textContent = nowText(model.job);
        drawn = '';
        return;
      }
    }
    draw();
  }

  async function look(force) {
    var i = ipc();
    if (!i) { model.status = { ok: false, sticks: [], latest: null, error: 'USB sticks can only be made in the installed app.' }; draw(); return; }
    if (looking || mine) return;     // no other work on the stick while it is written
    looking = true;
    try {
      var s = await i.invoke('stick:status', force === true);
      model.status = s;
      (s.sticks || []).forEach(function (x) { model.seen[x.letter] = x; });
      if (s.ok) {
        // A stick that was taken out takes its "Ready" or error with it. The
        // letter alone proves nothing: the next stick often gets the same one,
        // so "Ready" also needs the probe that was put there.
        Object.keys(model.results).forEach(function (l) {
          var x = s.sticks.filter(function (y) { return y.letter === l; })[0], r = model.results[l];
          if (!x || (r.ok && (!x.probe || x.probe.version !== r.version))) delete model.results[l];
        });
      }
      // The window was reloaded while a stick was being made: it carries on in
      // the main process, and this follows it until it ends.
      if (!mine) {
        if (s.busy && !model.job) model.job = { letter: s.busy, step: 'start', done: 0, total: 0 };
        else if (!s.busy) model.job = null;
      }
    } catch (e) { model.status = { ok: false, sticks: [], latest: null, error: 'Could not read the USB sticks. Try again.' }; }
    finally { looking = false; }
    draw();
  }

  async function make(letter) {
    var i = ipc();
    if (!i || mine || model.job || !letter) return;
    mine = true;
    delete model.results[letter];
    model.job = { letter: letter, step: 'start', done: 0, total: 0 };
    draw();
    var r;
    try { r = await i.invoke('stick:make', letter); }
    catch (e) { r = { ok: false, code: 'failed', error: 'That did not work. Try again.' }; }
    mine = false; model.job = null;
    model.results[letter] = r || { ok: false, code: 'failed', error: 'That did not work. Try again.' };
    await look(false);
    draw();
    // Left Settings meanwhile: say how it ended.
    if (!showing()) {
      if (r && r.ok) toast('The probe stick is ready, with Neo Probe ' + r.version + '.', 'success', 'ok');
      else if (r && r.code !== 'cancelled') toast('The probe stick was not made. ' + r.error, 'error', 'warn');
    }
  }

  function open() {
    bind();
    if (timer) clearInterval(timer);
    timer = setInterval(function () {
      var modal = document.getElementById('settings-modal');
      if (!modal || !modal.classList.contains('active')) { clearInterval(timer); timer = null; return; }
      if (showing()) look(false);
    }, LOOK_EVERY);
    draw();
    if (showing()) look(false);
  }

  function bind() {
    if (bound) return;
    var modal = document.getElementById('settings-modal'); if (!modal) return;
    bound = true;
    modal.addEventListener('click', function (e) {
      if (e.target.closest('.settings-tab-btn[data-tab="tab-updates"]')) { setTimeout(function () { look(false); }, 0); return; }
      var b = e.target.closest('#ps-root [data-ps]'); if (!b || b.disabled) return;
      var act = b.getAttribute('data-ps');
      if (act === 'make') make(b.getAttribute('data-ps-letter'));
      else if (act === 'look') look(true);
      else if (act === 'cancel') { if (model.job) model.job.stopping = true; draw(); var i = ipc(); if (i) i.invoke('stick:cancel').catch(function () {}); }
      else if (act === 'page') {
        try { require('electron').shell.openExternal(RELEASES); }
        catch (x) { toast('Open the Neo Service releases page in your browser to get Neo Probe.', 'info', 'usb'); }
      }
    });
  }

  // ── an old probe stick was plugged in ─────────────────────────────────────
  function toast(text, type, iconName, ms, action) {
    if (typeof window.showToast !== 'function') return null;
    return window.showToast(text, type, ms || 8000, { iconSvg: icon(iconName), action: action });
  }
  // Only for people who test builds; nobody else has a use for the stick.
  function mayProbe() {
    var m = window.NeoQcModules;
    try { return !!(m && typeof m.canOpen === 'function' && (m.canOpen('builds') || m.canOpen('bench'))); } catch (e) { return false; }
  }
  async function onPlugged() {
    // An error or "Stopped" belonged to the stick that was in before.
    Object.keys(model.results).forEach(function (l) { if (!model.results[l].ok) delete model.results[l]; });
    // Read again even if the letter is known: it can be another stick.
    if (showing()) { look(true); return; }
    var i = ipc();
    if (!i || mine || !mayProbe()) return;
    var s;
    try { s = await i.invoke('stick:status', true); } catch (e) { return; }
    var old = s && s.ok && !s.busy ? s.sticks.filter(function (x) { return x.state === 'old'; })[0] : null;
    if (!old) return;
    if (typeof notice === 'function') notice();
    notice = toast('This probe stick has Neo Probe ' + old.probe.version + '. The newest is ' + s.latest.version + '.', 'warning', 'warn', 20000,
      { label: 'Update stick', fn: function () { if (typeof notice === 'function') notice(); notice = null; update(old.letter); } });
  }
  // Settings opens on the Neo Probe section, so the progress is in view.
  async function update(letter) {
    if (typeof window.openSettingsModal === 'function') window.openSettingsModal();
    var tab = document.querySelector('.settings-tab-btn[data-tab="tab-updates"]');
    if (tab) tab.click();
    var el = root(); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
    // The stick may have been swapped since the notice: only an old one is touched.
    var i = ipc(), s = null;
    try { s = i ? await i.invoke('stick:status', true) : null; } catch (e) { s = null; }
    if (s && s.ok) { model.status = s; s.sticks.forEach(function (x) { model.seen[x.letter] = x; }); draw(); }
    if (s && s.ok && s.sticks.some(function (x) { return x.letter === letter && x.state === 'old'; })) make(letter);
  }

  if (typeof document !== 'undefined') {
    var start = ipc();
    if (start && start.on) {
      try {
        start.on('stick:progress', function (e, p) { onProgress(p); });
        start.on('stick:plugged', function () { onPlugged(); });
      } catch (e) { /* an older main process */ }
    }
  }
  window.NeoProbeStick = { open: open, update: update, html: html };
})();
