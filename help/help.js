/*
  Neo Service — Help (window.NeoHelp). 1.23.

  Owner, 9 Dec 2026: the app keeps growing, so every screen gets small round
  "?" buttons, and every module gets an ordered, supportive SOP — down to what
  a small coloured dot or icon means.

  THREE PIECES, all in this file:
    1. The "?" button. Clicking it opens a small card next to it: the short
       answer, and "Read the full guide". The buttons are NOT written into each
       module's HTML: every topic lists the places (CSS selectors) it explains,
       and a light watcher adds the button there when that place is on screen.
       So the modules' own files stay untouched, and a screen that re-renders
       gets its button back on its own.
    2. The Help drawer (F1, the "Help" item on the left supertab, or "Read the
       full guide"). A panel on the right, so the screen stays in view: search,
       "On this screen", every guide by module, and "Signs & colours" — every
       dot, chip, icon and colour in the app in one list.
    3. "Point at anything". In this mode a click explains what was clicked
       instead of doing it: a sign (a dot, a chip, an icon) by its own entry,
       anything else by the guide for the part of the screen it sits in.

  THE CONTENT lives in help/topics-*.js, one file per module. Each calls
  NeoHelp.add({...}) — the shape is documented at add() below. Writing a guide
  needs no change here.

  Nothing here reads or writes the server. Nothing here is a permission: a
  guide may describe a button somebody cannot use; it says who can.
  One setting, on this PC: "Show the ? buttons" (localStorage neo_help_buttons).
*/
(function () {
  'use strict';

  var PREF_KEY = 'neo_help_buttons';
  var SCAN_DELAY_MS = 50;    // the shortest gap between two scans (at most 20 a second)

  // The modules, in the order the library lists them.
  var MODULES = [
    { id: 'start',    label: 'Getting started' },
    { id: 'overview', label: 'Overview' },
    { id: 'care',     label: 'Customers' },
    { id: 'qc',       label: 'QC — builds' },
    { id: 'testrun',  label: 'Testing a PC' },
    { id: 'bench',    label: 'Bench' },
    { id: 'service',  label: 'Service' },
    { id: 'rma',      label: 'RMA' },
    { id: 'account',  label: 'Account, History & Settings' },
    { id: 'admin',    label: 'Leads & admin' }
  ];

  // Sign colours → the theme's own tokens, so every theme and accent works.
  var TONES = {
    danger:  ['var(--nt-danger-text, #B42318)',  'var(--nt-danger-tint, #FEE4E2)'],
    warning: ['var(--nt-warning-text, #8A4B00)', 'var(--nt-warning-tint, #FCEBD2)'],
    success: ['var(--nt-success-text, #146C34)', 'var(--nt-success-tint, #DCF5E3)'],
    info:    ['var(--nt-info-text, #24508F)',    'var(--nt-info-tint, #E6EEF9)'],
    brand:   ['var(--nt-brand, #DA1A5D)',        'var(--nt-brand-tint, rgba(218,26,93,.08))'],
    muted:   ['var(--text-muted, #5E5E5E)',      'var(--nt-sunken, rgba(0,0,0,.04))'],
    violet:  ['#7C3AED', 'rgba(124,58,237,.12)'],
    ink:     ['var(--text-dark, #25282A)',       'var(--nt-sunken, rgba(0,0,0,.04))']
  };

  var topics = {};          // id -> topic
  var order = [];           // ids in the order they were added
  var drawer = null, pop = null, explainBar = null;
  var history = [];         // drawer back stack: [{view, arg}]
  var scanTimer = null, observer = null;
  var explainOn = false, hoverEl = null;
  var lastFocus = null;

  // ── small helpers ──────────────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Guide text may use **bold** and `code` (keys, labels). Everything else is escaped.
  function rich(s) {
    return esc(s)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<kbd class="nh-k">$1</kbd>');
  }
  function arr(x) { return Array.isArray(x) ? x : (x == null ? [] : [x]); }
  function modLabel(id) {
    for (var i = 0; i < MODULES.length; i++) if (MODULES[i].id === id) return MODULES[i].label;
    return id || '';
  }
  function buttonsOn() {
    try { return localStorage.getItem(PREF_KEY) !== 'off'; } catch (e) { return true; }
  }
  function safeMatches(el, sel) {
    try { return !!(el && el.nodeType === 1 && el.matches(sel)); } catch (e) { return false; }
  }
  function safeAll(sel, root) {
    try { return (root || document).querySelectorAll(sel); } catch (e) { return []; }
  }
  // laidOut: on the active screen and given a box. Enough to place a ? (a
  // screen or dialog that is still fading in takes its ? along with it).
  // visible: also not faded out or hidden — a closed dialog is often only
  // faded (opacity 0 / visibility hidden), so F1 and "On this screen" use this.
  function laidOut(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('.screen') && !el.closest('.screen.active')) return false;
    return el.getClientRects().length > 0;
  }
  function visible(el) {
    if (!laidOut(el)) return false;
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    }
    return el.getClientRects().length > 0;
  }
  function activeScreenId() {
    var s = document.querySelector('.screen.active');
    return s ? s.id : '';
  }

  // ── the content API ────────────────────────────────────────────────────────
  /*
    NeoHelp.add({
      id:       'service.intake'            unique; module.something
      module:   'service'                   one of MODULES above
      title:    'Taking in a machine'
      summary:  'One or two plain sentences. Shown on the ? card.'
      who:      'Who can do this, exactly.'                    (optional)
      before:   ['What to have ready', …]                      (optional)
      steps:    ['Step one', 'Step two', …]                    the SOP, in order
                (a step may be { t: 'Step', tip: 'A helpful note' })
      signs:    [{ look: { kind, tone, text, glyph }, name, means, match }]
                 kind: 'chip' | 'dot' | 'icon' | 'bar' | 'text' | 'ring' | 'btn'
                 tone: a TONES key, or a #hex colour
                 match: CSS selector(s) for that sign on screen ("Point at anything")
      problems: [{ q: 'What went wrong', a: 'What to do' }]  (optional)
      tips:     ['…']                                         (optional)
      related:  ['other.topic', …]                            (optional)
      screen:   'service-screen'   F1 on this screen opens this topic first
      anchors:  [{ sel: '#x .y', place: 'append'|'prepend'|'after'|'before', big|small: true }]
                where its ? buttons go (only when that place is on screen).
                Convention: the screen's own guide puts a big ? at the end
                of the screen's header bar; sections put a normal one after
                their title.
      region:   ['#x .area']       "Point at anything" falls back to this guide
                                   for anything inside these places
      keywords: 'extra words people might search for'
    })
    Text fields accept **bold** and `Label` (drawn like a key).
  */
  function add(t) {
    if (!t || !t.id) return;
    if (!topics[t.id]) order.push(t.id);
    topics[t.id] = t;
    t._signs = arr(t.signs);
    scheduleScan();
  }
  function addMany(list) { arr(list).forEach(add); }

  function allTopics() { return order.map(function (id) { return topics[id]; }); }

  // ── the ? buttons ──────────────────────────────────────────────────────────
  function makeQ(topic, size) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'nh-q' + (size === 'small' ? ' nh-q-sm' : size === 'big' ? ' nh-q-lg' : '');
    b.dataset.nhTopic = topic.id;
    b.setAttribute('aria-label', 'Help: ' + topic.title);
    b.title = 'Help: ' + topic.title;
    b.textContent = '?';
    return b;
  }

  function placeButtons() {
    if (!buttonsOn()) return;
    order.forEach(function (id) {
      var t = topics[id];
      arr(t.anchors).forEach(function (a) {
        if (!a || !a.sel) return;
        var list = safeAll(a.sel);
        for (var i = 0; i < list.length; i++) {
          var host = list[i];
          if (!laidOut(host) || host.closest('.nh-drawer, .nh-pop')) continue;
          var mark = 'nh' + (a.place || 'append');
          var done = (host.getAttribute('data-nh') || '').split(' ');
          if (done.indexOf(t.id + ':' + mark) !== -1 && hasOwnButton(host, t.id, a.place)) continue;
          if (hasOwnButton(host, t.id, a.place)) continue;
          var b = makeQ(t, a.big ? 'big' : a.small ? 'small' : '');
          var place = a.place || 'append';
          if (place === 'after') host.insertAdjacentElement('afterend', b);
          else if (place === 'before') host.insertAdjacentElement('beforebegin', b);
          else if (place === 'prepend') host.insertAdjacentElement('afterbegin', b);
          else host.appendChild(b);
          done.push(t.id + ':' + mark);
          host.setAttribute('data-nh', done.filter(Boolean).join(' '));
        }
      });
    });
  }
  function hasOwnButton(host, id, place) {
    var probe;
    if (place === 'after') probe = host.nextElementSibling;
    else if (place === 'before') probe = host.previousElementSibling;
    else {
      for (var c = host.firstElementChild; c; c = c.nextElementSibling) {
        if (c.classList.contains('nh-q') && c.dataset.nhTopic === id) return true;
      }
      return false;
    }
    return !!(probe && probe.classList.contains('nh-q') && probe.dataset.nhTopic === id);
  }
  function removeButtons() {
    document.querySelectorAll('.nh-q:not(.nh-keep)').forEach(function (b) { b.remove(); });
    document.querySelectorAll('[data-nh]').forEach(function (h) { h.removeAttribute('data-nh'); });
  }
  // A scan costs about half a millisecond (60 spots, measured 9 Dec 2026), so
  // it runs right after the change that caused it — a microtask, which a
  // background window does not slow down the way it slows timers — at most
  // once every SCAN_DELAY_MS. A burst (a stress-test console printing lines)
  // waits for the next slot instead of scanning on every line.
  var lastScan = 0, scanQueued = false;
  function runScan() {
    scanQueued = false;
    lastScan = Date.now();
    placeButtons();
  }
  function scheduleScan() {
    if (scanQueued || scanTimer) return;
    var wait = SCAN_DELAY_MS - (Date.now() - lastScan);
    if (wait <= 0) {
      scanQueued = true;
      (typeof queueMicrotask === 'function' ? queueMicrotask : function (f) { Promise.resolve().then(f); })(runScan);
    } else {
      scanTimer = setTimeout(function () { scanTimer = null; runScan(); }, wait);
    }
  }
  function watch() {
    if (observer || typeof MutationObserver === 'undefined' || !document.body) return;
    observer = new MutationObserver(function (muts) {
      // Our own buttons going in must not wake the watcher again.
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'attributes') { scheduleScan(); return; }
        for (var j = 0; j < m.addedNodes.length; j++) {
          var n = m.addedNodes[j];
          if (!(n.nodeType === 1 && n.classList && n.classList.contains('nh-q'))) { scheduleScan(); return; }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) scheduleScan(); });
  }

  // ── the small card (popover) ───────────────────────────────────────────────
  function closePop() {
    if (pop) { pop.remove(); pop = null; }
  }
  function openPop(anchorEl, topic, opts) {
    closePop();
    opts = opts || {};
    pop = document.createElement('div');
    pop.className = 'nh-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', topic ? topic.title : 'Help');
    var html = '';
    if (opts.sign) {
      html += '<div class="nh-pop-eyebrow">What this is</div>' +
        '<div class="nh-pop-sign">' + signLook(opts.sign.look) +
        '<div><div class="nh-pop-title">' + esc(opts.sign.name) + '</div></div></div>' +
        '<p class="nh-pop-text">' + rich(opts.sign.means) + '</p>';
      if (topic) html += '<div class="nh-pop-from">Part of: ' + esc(topic.title) + '</div>';
    } else if (topic) {
      html += '<div class="nh-pop-eyebrow">' + esc(modLabel(topic.module)) + '</div>' +
        '<div class="nh-pop-title">' + esc(topic.title) + '</div>' +
        (opts.label ? '<div class="nh-pop-from">You pointed at: <strong>' + esc(opts.label) + '</strong></div>' : '') +
        '<p class="nh-pop-text">' + rich(topic.summary || '') + '</p>';
      var steps = arr(topic.steps).slice(0, 3);
      if (steps.length && !opts.label) {
        html += '<ol class="nh-pop-steps">' + steps.map(function (s) {
          return '<li>' + rich(typeof s === 'string' ? s : s.t) + '</li>';
        }).join('') + '</ol>' + (arr(topic.steps).length > 3 ? '<div class="nh-pop-more">…and ' + (arr(topic.steps).length - 3) + ' more steps in the guide</div>' : '');
      }
    } else {
      html += '<div class="nh-pop-title">' + esc(opts.label || 'This part of the screen') + '</div>' +
        '<p class="nh-pop-text">There is no guide for this exact spot yet. Open Help to search, or press <kbd class="nh-k">F1</kbd> for this screen\'s guide.</p>';
    }
    html += '<div class="nh-pop-foot">' +
      (topic ? '<button type="button" class="nh-btn nh-btn-primary" data-nh-act="guide">Read the full guide</button>' :
               '<button type="button" class="nh-btn nh-btn-primary" data-nh-act="home">Open Help</button>') +
      '<button type="button" class="nh-btn" data-nh-act="close">Close</button></div>';
    pop.innerHTML = html;
    document.body.appendChild(pop);
    pop.addEventListener('click', function (e) {
      var a = e.target.closest('[data-nh-act]');
      if (!a) return;
      e.stopPropagation();
      var act = a.getAttribute('data-nh-act');
      closePop();
      if (act === 'guide' && topic) openDrawer('topic', topic.id);
      if (act === 'home') openDrawer('home');
    });
    positionPop(anchorEl);
    var first = pop.querySelector('.nh-btn-primary');
    if (first && !opts.noFocus) first.focus({ preventScroll: true });
  }
  function positionPop(anchorEl) {
    if (!pop) return;
    var r = anchorEl && anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 2, bottom: innerHeight / 2 };
    var pw = pop.offsetWidth, ph = pop.offsetHeight, m = 10;
    var left = Math.min(Math.max(m, r.left + (r.right - r.left) / 2 - pw / 2), innerWidth - pw - m);
    var top = r.bottom + 8;
    if (top + ph > innerHeight - m) top = Math.max(m, r.top - ph - 8);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  // ── sign swatches ──────────────────────────────────────────────────────────
  function toneColors(tone) {
    if (TONES[tone]) return TONES[tone];
    if (/^#[0-9a-f]{3,8}$/i.test(tone || '')) return [tone, 'color-mix(in srgb, ' + tone + ' 14%, transparent)'];
    return TONES.muted;
  }
  function signLook(look) {
    look = look || {};
    var c = toneColors(look.tone);
    var st = '--nh-fg:' + c[0] + ';--nh-bg:' + c[1] + ';';
    var kind = look.kind || 'chip';
    var text = look.text || look.glyph || '';
    if (kind === 'dot') return '<span class="nh-sw nh-sw-dot" style="' + st + '" aria-hidden="true"></span>';
    if (kind === 'ring') return '<span class="nh-sw nh-sw-ring" style="' + st + '" aria-hidden="true"></span>';
    if (kind === 'bar') return '<span class="nh-sw nh-sw-bar" style="' + st + '" aria-hidden="true"></span>';
    // look.svg (1.25): the app's own line icon, as the shapes inside a 24 x 24 svg
    // (written in help/topics-*.js, never from data)
    if (kind === 'icon') return '<span class="nh-sw nh-sw-icon" style="' + st + '" aria-hidden="true">' +
      (look.svg ? '<svg viewBox="0 0 24 24">' + look.svg + '</svg>' : esc(text)) + '</span>';
    if (kind === 'btn') return '<span class="nh-sw nh-sw-btn" style="' + st + '" aria-hidden="true">' + esc(text) + '</span>';
    if (kind === 'text') return '<span class="nh-sw nh-sw-text" style="' + st + '" aria-hidden="true">' + esc(text) + '</span>';
    return '<span class="nh-sw nh-sw-chip" style="' + st + '" aria-hidden="true">' + esc(text) + '</span>';
  }

  // ── the drawer ─────────────────────────────────────────────────────────────
  function ensureDrawer() {
    if (drawer) return drawer;
    drawer = document.createElement('aside');
    drawer.className = 'nh-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-label', 'Help');
    drawer.innerHTML =
      '<div class="nh-d-head">' +
        '<button type="button" class="nh-d-back" data-nh-act="back" aria-label="Back" title="Back">‹</button>' +
        '<div class="nh-d-titles"><div class="nh-d-eyebrow">Neo Service</div><div class="nh-d-title">Help</div></div>' +
        '<button type="button" class="nh-d-x" data-nh-act="close" aria-label="Close help" title="Close (Esc)">×</button>' +
      '</div>' +
      '<div class="nh-d-search"><input type="search" class="nh-d-q" placeholder="Search help — e.g. assign, red dot, serial" aria-label="Search help"></div>' +
      '<div class="nh-d-body" tabindex="-1"></div>' +
      '<div class="nh-d-foot">' +
        '<button type="button" class="nh-btn" data-nh-act="explain">Point at anything</button>' +
        '<label class="nh-d-pref"><input type="checkbox" class="nh-d-pref-in"> Show the ? buttons</label>' +
      '</div>';
    document.body.appendChild(drawer);

    drawer.addEventListener('click', function (e) {
      var a = e.target.closest('[data-nh-act], [data-nh-go], [data-nh-mod]');
      if (!a) return;
      var act = a.getAttribute('data-nh-act');
      if (act === 'close') return closeDrawer();
      if (act === 'back') return goBack();
      if (act === 'explain') { closeDrawer(); return startExplain(); }
      if (act === 'signs') return show('signs');
      if (act === 'home') return show('home');
      if (act === 'print') return printTopic(a.getAttribute('data-nh-arg'));
      if (a.hasAttribute('data-nh-go')) return show('topic', a.getAttribute('data-nh-go'));
      if (a.hasAttribute('data-nh-mod')) return show('module', a.getAttribute('data-nh-mod'));
    });
    var q = drawer.querySelector('.nh-d-q');
    var qt = null;
    q.addEventListener('input', function () {
      clearTimeout(qt);
      qt = setTimeout(function () {
        var v = q.value.trim();
        if (v) show('search', v, true); else show('home', null, true);
      }, 120);
    });
    q.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        var first = drawer.querySelector('.nh-d-body [data-nh-go]');
        if (first) first.click();
      }
    });
    var pref = drawer.querySelector('.nh-d-pref-in');
    pref.checked = buttonsOn();
    pref.addEventListener('change', function () {
      try { localStorage.setItem(PREF_KEY, pref.checked ? 'on' : 'off'); } catch (e) { /* private mode */ }
      if (pref.checked) placeButtons(); else removeButtons();
    });
    return drawer;
  }

  function openDrawer(view, arg) {
    ensureDrawer();
    closePop();
    if (!drawer.classList.contains('open')) {
      lastFocus = document.activeElement;
      history = [];
    }
    drawer.classList.add('open');
    document.body.classList.add('nh-drawer-open');
    show(view || 'home', arg);
    setTimeout(function () {
      var q = drawer.querySelector(view === 'topic' ? '.nh-d-body' : '.nh-d-q');
      if (q) q.focus({ preventScroll: true });
    }, 60);
  }
  function closeDrawer() {
    if (!drawer) return;
    drawer.classList.remove('open');
    document.body.classList.remove('nh-drawer-open');
    if (lastFocus && lastFocus.focus && lastFocus.isConnected) { try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* gone */ } }
  }
  function goBack() {
    history.pop();
    var prev = history.pop();
    if (prev) show(prev.view, prev.arg); else show('home');
  }

  function show(view, arg, replace) {
    var body = drawer.querySelector('.nh-d-body');
    var q = drawer.querySelector('.nh-d-q');
    if (view !== 'search' && q.value && !replace) q.value = '';
    if (replace && history.length && (history[history.length - 1].view === 'search' || history[history.length - 1].view === 'home')) history.pop();
    history.push({ view: view, arg: arg });
    drawer.querySelector('.nh-d-back').style.visibility = history.length > 1 ? 'visible' : 'hidden';
    var html = '';
    if (view === 'topic') html = topicHtml(topics[arg]);
    else if (view === 'module') html = moduleHtml(arg);
    else if (view === 'signs') html = signsHtml();
    else if (view === 'search') html = searchHtml(arg);
    else html = homeHtml();
    body.innerHTML = html;
    body.scrollTop = 0;
  }

  function topicLink(t, sub) {
    return '<button type="button" class="nh-link" data-nh-go="' + esc(t.id) + '">' +
      '<span class="nh-link-t">' + esc(t.title) + '</span>' +
      (sub !== false ? '<span class="nh-link-s">' + esc(t.summary || '') + '</span>' : '') +
      '</button>';
  }

  function onThisScreen() {
    var sid = activeScreenId();
    var out = [], seen = {};
    // The screen's own guide first, then every guide whose spot is showing,
    // then any guide for an open dialog.
    allTopics().forEach(function (t) {
      if (t.screen && arr(t.screen).indexOf(sid) !== -1 && !seen[t.id]) { seen[t.id] = 1; out.push(t); }
    });
    allTopics().forEach(function (t) {
      if (seen[t.id]) return;
      var here = arr(t.anchors).some(function (a) {
        var l = safeAll(a.sel);
        for (var i = 0; i < l.length; i++) if (visible(l[i])) return true;
        return false;
      }) || arr(t.region).some(function (r) {
        var l = safeAll(r);
        for (var i = 0; i < l.length; i++) if (visible(l[i])) return true;
        return false;
      });
      if (here) { seen[t.id] = 1; out.push(t); }
    });
    return out;
  }

  function homeHtml() {
    var here = onThisScreen();
    var start = allTopics().filter(function (t) { return t.module === 'start'; });
    var html = '';
    if (here.length) {
      html += '<section class="nh-sec"><h3 class="nh-h">On this screen</h3>' + here.slice(0, 8).map(function (t) { return topicLink(t); }).join('') + '</section>';
    }
    if (start.length) {
      html += '<section class="nh-sec"><h3 class="nh-h">Start here</h3>' + start.map(function (t) { return topicLink(t, false); }).join('') + '</section>';
    }
    html += '<section class="nh-sec"><h3 class="nh-h">All guides</h3><div class="nh-mods">' +
      MODULES.map(function (m) {
        var n = allTopics().filter(function (t) { return t.module === m.id; }).length;
        if (!n) return '';
        return '<button type="button" class="nh-mod" data-nh-mod="' + esc(m.id) + '"><span>' + esc(m.label) + '</span><span class="nh-mod-n">' + n + '</span></button>';
      }).join('') + '</div></section>';
    var nSigns = allTopics().reduce(function (a, t) { return a + t._signs.length; }, 0);
    html += '<section class="nh-sec"><button type="button" class="nh-card-btn" data-nh-act="signs">' +
      '<span class="nh-card-ic" aria-hidden="true">◐</span><span><strong>Signs &amp; colours</strong><br><span class="nh-link-s">Every dot, chip, icon and colour in the app — ' + nSigns + ' explained.</span></span></button>' +
      '<button type="button" class="nh-card-btn" data-nh-act="explain"><span class="nh-card-ic" aria-hidden="true">⌖</span><span><strong>Point at anything</strong><br><span class="nh-link-s">Click any button, icon or colour on the screen to learn what it is. Esc to stop.</span></span></button></section>';
    html += '<p class="nh-hint">Tip: press <kbd class="nh-k">F1</kbd> on any screen for its guide. Look for the small <span class="nh-q nh-q-demo" aria-hidden="true">?</span> next to titles.</p>';
    return html;
  }

  function moduleHtml(mod) {
    var list = allTopics().filter(function (t) { return t.module === mod; });
    return '<div class="nh-t-eyebrow">All guides</div><h2 class="nh-t-title">' + esc(modLabel(mod)) + '</h2>' +
      '<section class="nh-sec">' + list.map(function (t) { return topicLink(t); }).join('') + '</section>';
  }

  function section(title, inner, cls) {
    return inner ? '<section class="nh-sec ' + (cls || '') + '"><h3 class="nh-h">' + esc(title) + '</h3>' + inner + '</section>' : '';
  }

  function signRows(list) {
    return '<ul class="nh-signs">' + list.map(function (s) {
      return '<li class="nh-sign">' + signLook(s.look) +
        '<div class="nh-sign-txt"><div class="nh-sign-name">' + esc(s.name) + '</div><div class="nh-sign-means">' + rich(s.means) + '</div></div></li>';
    }).join('') + '</ul>';
  }

  function topicHtml(t) {
    if (!t) return '<p class="nh-hint">That guide is not here any more.</p>';
    var html = '<div class="nh-t-eyebrow">' + esc(modLabel(t.module)) + '</div>' +
      '<h2 class="nh-t-title">' + esc(t.title) + '</h2>' +
      '<p class="nh-t-sum">' + rich(t.summary || '') + '</p>';
    if (t.who) html += '<div class="nh-who"><span class="nh-who-l">Who</span>' + rich(t.who) + '</div>';
    html += section('Before you start', arr(t.before).length ? '<ul class="nh-ul">' + arr(t.before).map(function (b) { return '<li>' + rich(b) + '</li>'; }).join('') + '</ul>' : '');
    html += section('Step by step', arr(t.steps).length ? '<ol class="nh-steps">' + arr(t.steps).map(function (s) {
      if (typeof s === 'string') return '<li><span>' + rich(s) + '</span></li>';
      return '<li><span>' + rich(s.t) + '</span>' + (s.tip ? '<div class="nh-tip">' + rich(s.tip) + '</div>' : '') + '</li>';
    }).join('') + '</ol>' : '');
    html += section('Signs & colours', t._signs.length ? signRows(t._signs) : '');
    html += section('Good to know', arr(t.tips).length ? '<ul class="nh-ul">' + arr(t.tips).map(function (b) { return '<li>' + rich(b) + '</li>'; }).join('') + '</ul>' : '');
    html += section('If something goes wrong', arr(t.problems).length ? arr(t.problems).map(function (p) {
      return '<details class="nh-faq"><summary>' + rich(p.q) + '</summary><div>' + rich(p.a) + '</div></details>';
    }).join('') : '');
    var rel = arr(t.related).map(function (id) { return topics[id]; }).filter(Boolean);
    html += section('Related guides', rel.length ? rel.map(function (r) { return topicLink(r, false); }).join('') : '');
    html += '<div class="nh-t-tools"><button type="button" class="nh-btn" data-nh-act="print" data-nh-arg="' + esc(t.id) + '">Print this guide</button></div>';
    return html;
  }

  function signsHtml(filter) {
    var html = '<div class="nh-t-eyebrow">Dictionary</div><h2 class="nh-t-title">Signs &amp; colours</h2>' +
      '<p class="nh-t-sum">Every dot, chip, icon and colour, grouped by where you meet it. Use the search box to find one by colour or word ("red", "late", "🔧").</p>';
    MODULES.forEach(function (m) {
      var list = [];
      allTopics().forEach(function (t) {
        if (t.module !== m.id) return;
        t._signs.forEach(function (s) { list.push({ s: s, t: t }); });
      });
      if (!list.length) return;
      html += '<section class="nh-sec"><h3 class="nh-h">' + esc(m.label) + '</h3><ul class="nh-signs">' + list.map(function (x) {
        return '<li class="nh-sign">' + signLook(x.s.look) + '<div class="nh-sign-txt"><div class="nh-sign-name">' + esc(x.s.name) +
          '</div><div class="nh-sign-means">' + rich(x.s.means) + '</div>' +
          '<button type="button" class="nh-sign-from" data-nh-go="' + esc(x.t.id) + '">' + esc(x.t.title) + ' ›</button></div></li>';
      }).join('') + '</ul></section>';
    });
    return html;
  }

  // ── search ─────────────────────────────────────────────────────────────────
  var COLOUR_WORDS = {
    red: 'danger', green: 'success', amber: 'warning', orange: 'warning', yellow: 'warning',
    blue: 'info', pink: 'brand', grey: 'muted', gray: 'muted', purple: 'violet', violet: 'violet', black: 'ink'
  };
  function norm(s) { return String(s || '').toLowerCase(); }
  function topicText(t) {
    if (t._text) return t._text;
    var parts = [t.title, t.summary, t.who, t.keywords, modLabel(t.module)]
      .concat(arr(t.before), arr(t.tips))
      .concat(arr(t.steps).map(function (s) { return typeof s === 'string' ? s : (s.t + ' ' + (s.tip || '')); }))
      .concat(arr(t.problems).map(function (p) { return p.q + ' ' + p.a; }));
    t._text = norm(parts.join(' '));
    return t._text;
  }
  function signText(s) {
    var l = s.look || {};
    return norm([s.name, s.means, l.text, l.glyph, l.tone, l.kind].join(' '));
  }
  function searchHtml(q) {
    var words = norm(q).split(/\s+/).filter(Boolean);
    var tones = words.map(function (w) { return COLOUR_WORDS[w]; }).filter(Boolean);
    var hitsT = [], hitsS = [];
    allTopics().forEach(function (t) {
      var txt = topicText(t), score = 0;
      var all = words.every(function (w) { return txt.indexOf(w) !== -1; });
      if (!all) {
        // A partial match still counts when most words hit (typos, extra words).
        var n = words.filter(function (w) { return txt.indexOf(w) !== -1; }).length;
        if (words.length < 3 || n < words.length - 1) n = 0;
        score = n;
      } else score = 10;
      words.forEach(function (w) { if (norm(t.title).indexOf(w) !== -1) score += 5; });
      if (score) hitsT.push({ t: t, score: score });
      t._signs.forEach(function (s) {
        var st = signText(s);
        var ok = words.every(function (w) { return st.indexOf(w) !== -1 || (COLOUR_WORDS[w] && (s.look || {}).tone === COLOUR_WORDS[w]); });
        if (ok || (tones.length && words.length === 1 && tones.indexOf((s.look || {}).tone) !== -1)) hitsS.push({ s: s, t: t });
      });
    });
    hitsT.sort(function (a, b) { return b.score - a.score; });
    var html = '';
    if (hitsT.length) html += '<section class="nh-sec"><h3 class="nh-h">Guides</h3>' + hitsT.slice(0, 12).map(function (h) { return topicLink(h.t); }).join('') + '</section>';
    if (hitsS.length) html += '<section class="nh-sec"><h3 class="nh-h">Signs &amp; colours</h3><ul class="nh-signs">' + hitsS.slice(0, 30).map(function (x) {
      return '<li class="nh-sign">' + signLook(x.s.look) + '<div class="nh-sign-txt"><div class="nh-sign-name">' + esc(x.s.name) +
        '</div><div class="nh-sign-means">' + rich(x.s.means) + '</div><button type="button" class="nh-sign-from" data-nh-go="' + esc(x.t.id) + '">' + esc(x.t.title) + ' ›</button></div></li>';
    }).join('') + '</ul></section>';
    if (!html) html = '<p class="nh-hint">Nothing matched “' + esc(q) + '”. Try a simpler word — the button\'s label, a colour ("red"), or what you want to do ("assign", "print").</p>';
    return html;
  }

  // ── printing one guide (an SOP sheet for the bench wall) ──────────────────
  function printTopic(id) {
    var t = topics[id];
    if (!t) return;
    var w = window.open('', '_blank', 'width=820,height=900');
    if (!w) return;
    var css = '';
    try {
      var link = document.querySelector('link[href$="help/help.css"]');
      if (link) css = '<link rel="stylesheet" href="' + esc(link.href) + '">';
    } catch (e) { /* none */ }
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(t.title) + ' — Neo Service SOP</title>' + css +
      '</head><body class="nh-print"><div class="nh-print-head">Neo Tokyo · Neo Service SOP</div>' + topicHtml(t) + '</body></html>');
    w.document.close();
    w.document.querySelectorAll('details').forEach(function (d) { d.open = true; });
    setTimeout(function () { try { w.focus(); w.print(); } catch (e) { /* closed */ } }, 300);
  }

  // ── Point at anything ──────────────────────────────────────────────────────
  function startExplain() {
    if (explainOn) return;
    explainOn = true;
    closePop();
    document.body.classList.add('nh-explaining');
    explainBar = document.createElement('div');
    explainBar.className = 'nh-explain-bar';
    explainBar.innerHTML = '<span class="nh-explain-dot" aria-hidden="true"></span><span><strong>Point at anything</strong> — click a button, icon, dot or colour to learn what it is. Nothing you click here will happen.</span>' +
      '<button type="button" class="nh-btn" data-nh-act="stop">Done (Esc)</button>';
    document.body.appendChild(explainBar);
    explainBar.querySelector('[data-nh-act="stop"]').addEventListener('click', stopExplain);
    document.addEventListener('click', explainClick, true);
    document.addEventListener('mousedown', swallow, true);
    document.addEventListener('mouseup', swallow, true);
    document.addEventListener('mouseover', explainHover, true);
  }
  function stopExplain() {
    if (!explainOn) return;
    explainOn = false;
    document.body.classList.remove('nh-explaining');
    if (explainBar) { explainBar.remove(); explainBar = null; }
    setHover(null);
    closePop();
    document.removeEventListener('click', explainClick, true);
    document.removeEventListener('mousedown', swallow, true);
    document.removeEventListener('mouseup', swallow, true);
    document.removeEventListener('mouseover', explainHover, true);
  }
  function ours(el) { return !!(el && el.closest && el.closest('.nh-pop, .nh-explain-bar, .nh-drawer')); }
  function swallow(e) {
    if (ours(e.target)) return;
    e.preventDefault(); e.stopPropagation();
  }
  function setHover(el) {
    if (hoverEl) hoverEl.classList.remove('nh-hover');
    hoverEl = el;
    if (hoverEl) hoverEl.classList.add('nh-hover');
  }
  // The thing under the pointer worth explaining: a known sign first, walking
  // up a few levels; else the nearest labelled control; else the region.
  function findSign(target) {
    var el = target;
    for (var d = 0; el && el !== document.body && d < 7; d++, el = el.parentElement) {
      for (var i = 0; i < order.length; i++) {
        var t = topics[order[i]];
        for (var j = 0; j < t._signs.length; j++) {
          var s = t._signs[j];
          if (s.match && safeMatches(el, s.match)) return { el: el, sign: s, topic: t };
        }
      }
    }
    return null;
  }
  function findRegionTopic(el) {
    var best = null, bestDepth = Infinity;
    order.forEach(function (id) {
      var t = topics[id];
      arr(t.region).concat(arr(t.anchors).map(function (a) { return a.regionSel || null; })).forEach(function (sel) {
        if (!sel) return;
        var n = el, depth = 0;
        while (n && n !== document.body) {
          if (safeMatches(n, sel)) { if (depth < bestDepth) { best = t; bestDepth = depth; } return; }
          n = n.parentElement; depth++;
        }
      });
    });
    if (best) return best;
    var sid = activeScreenId();
    for (var i = 0; i < order.length; i++) if (arr(topics[order[i]].screen).indexOf(sid) !== -1) return topics[order[i]];
    return null;
  }
  function labelOf(el) {
    var n = el.closest('button, a, [role="button"], label, input, select, textarea, [title], [aria-label], th, h1, h2, h3, h4') || el;
    var l = n.getAttribute('aria-label') || n.getAttribute('title') || n.getAttribute('placeholder') || (n.textContent || '').trim();
    l = String(l || '').replace(/\s+/g, ' ').trim();
    return { el: n, label: l.length > 70 ? l.slice(0, 68) + '…' : l };
  }
  function explainHover(e) {
    if (ours(e.target)) return setHover(null);
    var hit = findSign(e.target);
    setHover(hit ? hit.el : labelOf(e.target).el);
  }
  function explainClick(e) {
    if (ours(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    var q = e.target.closest('.nh-q');
    if (q && topics[q.dataset.nhTopic]) return openPop(q, topics[q.dataset.nhTopic], { noFocus: true });
    var hit = findSign(e.target);
    if (hit) { setHover(hit.el); return openPop(hit.el, hit.topic, { sign: hit.sign, noFocus: true }); }
    var lab = labelOf(e.target);
    setHover(lab.el);
    openPop(lab.el, findRegionTopic(lab.el), { label: lab.label, noFocus: true });
  }

  // ── wiring ─────────────────────────────────────────────────────────────────
  function screenTopic() {
    var sid = activeScreenId();
    // The screen's owner: the guide whose big ? (the header one) is showing.
    // Several guides may list the same screen; only one owns its header.
    for (var k = 0; k < order.length; k++) {
      var t = topics[order[k]];
      var owns = arr(t.anchors).some(function (a) {
        if (!a || !a.big) return false;
        var l = safeAll(a.sel);
        for (var i = 0; i < l.length; i++) if (visible(l[i])) return true;
        return false;
      });
      if (owns) return t;
    }
    for (var i = 0; i < order.length; i++) if (arr(topics[order[i]].screen).indexOf(sid) !== -1) return topics[order[i]];
    var open = onThisScreen();
    return open[0] || null;
  }

  function init() {
    // A click on any ? button, wherever it sits (inside rows that open on a
    // click, inside labels, inside forms): only the card opens.
    document.addEventListener('click', function (e) {
      if (explainOn) return;
      var q = e.target.closest && e.target.closest('.nh-q');
      if (q && !q.classList.contains('nh-q-demo')) {
        e.preventDefault(); e.stopPropagation();
        var t = topics[q.dataset.nhTopic];
        if (pop && pop.dataset.from === q.dataset.nhTopic) { closePop(); return; }
        openPop(q, t);
        if (pop) pop.dataset.from = q.dataset.nhTopic || '';
        return;
      }
      if (pop && !pop.contains(e.target)) closePop();
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'F1') {
        e.preventDefault();
        if (drawer && drawer.classList.contains('open')) return closeDrawer();
        var t = screenTopic();
        openDrawer(t ? 'topic' : 'home', t ? t.id : null);
        return;
      }
      if (e.key === 'Escape') {
        if (explainOn) { e.stopPropagation(); return stopExplain(); }
        if (pop) { e.stopPropagation(); return closePop(); }
        if (drawer && drawer.classList.contains('open')) { e.stopPropagation(); return closeDrawer(); }
      }
    }, true);
    window.addEventListener('resize', closePop);
    document.addEventListener('scroll', function (e) { if (pop && !(e.target && e.target.closest && e.target.closest('.nh-pop'))) closePop(); }, true);
    watch();
    scheduleScan();
  }

  window.NeoHelp = {
    add: add,
    addMany: addMany,
    open: function (id) { if (id && topics[id]) openDrawer('topic', id); else openDrawer('home'); },
    openForScreen: function () { var t = screenTopic(); openDrawer(t ? 'topic' : 'home', t ? t.id : null); },
    close: closeDrawer,
    explain: startExplain,
    topic: function (id) { return topics[id] || null; },
    topics: function () { return allTopics().slice(); },
    modules: function () { return MODULES.slice(); },
    rescan: scheduleScan,
    // Dev check (Super admin, console): which ? spots are missing on the screen showing now.
    audit: function () {
      var out = [];
      allTopics().forEach(function (t) {
        arr(t.anchors).forEach(function (a) {
          var l = safeAll(a.sel), n = 0;
          for (var i = 0; i < l.length; i++) if (visible(l[i])) n++;
          out.push({ topic: t.id, sel: a.sel, showing: n });
        });
      });
      return out;
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
