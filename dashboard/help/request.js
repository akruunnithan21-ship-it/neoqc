/*
  The website's "raise a ticket" form (service.neotokyo.in/help/). Three short
  steps for a repair or a warranty claim; the paper ticket on the side fills in
  as the customer answers and prints the code at the end.
  Rules and lists: request-core.js. Sending: web_request, then each photo goes
  to the place the server named for it and web_photo_done puts it on the ticket
  (sql/service-v2.31.sql). No build step; the site's CSP allows no inline script.
*/
(function () {
  'use strict';
  var R = window.NeoRequest, CFG = window.NEO_TRACKER_CONFIG || {}, SHOP = CFG.shop || {};
  var root = document.documentElement;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ICON = {
    wrench: '<path d="M14.7 6.3a4.2 4.2 0 0 0-5.6 5.3l-5.5 5.5a1.9 1.9 0 0 0 2.7 2.7l5.5-5.5a4.2 4.2 0 0 0 5.3-5.6l-2.6 2.6-2.3-.5-.5-2.3z"/>',
    shield: '<path d="M12 3l7.5 3v5.6c0 4.4-3.1 8.2-7.5 9.4-4.4-1.2-7.5-5-7.5-9.4V6z"/><path d="M8.8 12.2l2.2 2.2 4.2-4.4"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
    arrowL: '<path d="M19 12H5M11 6l-6 6 6 6"/>', arrowR: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/>',
    phone: '<path d="M6.6 3.5h2.8l1.4 4.2-2 1.3a12 12 0 0 0 6.2 6.2l1.3-2 4.2 1.4v2.8a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/>',
    camera: '<path d="M4 8h3.2l1.6-2.5h6.4L16.8 8H20a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.2" r="3.6"/>',
    tower: '<rect x="6" y="2.5" width="12" height="19" rx="2"/><path d="M9 6h6M9 9h6"/><circle cx="12" cy="15" r="2.6"/>',
    laptop: '<rect x="4.5" y="4.5" width="15" height="10.5" rx="1.6"/><path d="M2.5 19h19l-1.6-4H4.1z"/>',
    monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    router: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.5h.01M10.5 16.5h.01M17 13V8M13.8 6.5a4.5 4.5 0 0 1 6.4 0M11.7 4.3a7.5 7.5 0 0 1 10.6 0"/>',
    gpu: '<rect x="2.5" y="6" width="19" height="11" rx="2"/><circle cx="9" cy="11.5" r="3"/><path d="M15 10h3.5M15 13h3.5M5 17v3"/>',
    disk: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 12h6"/><circle cx="17" cy="12" r="1"/>',
    memory: '<rect x="3" y="7" width="18" height="9" rx="1.5"/><path d="M7 10.5v2M11 10.5v2M15 10.5v2M6 16v3M10 16v3M14 16v3M18 16v3"/>',
    plug: '<path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4"/>',
    board: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><rect x="7" y="7" width="6" height="6" rx="1"/><path d="M16.5 7v6M7 16.5h6M16.5 16.5h.01"/>',
    cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
    fan: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="12" cy="12" r="1.8"/><path d="M12 10.2c-.6-2.6.4-4.2 2.2-4.2 1.5 0 1.9 2.2-.6 4.9M13.8 12c2.6-.6 4.2.4 4.2 2.2 0 1.5-2.2 1.9-4.9-.6M12 13.8c.6 2.6-.4 4.2-2.2 4.2-1.5 0-1.9-2.2.6-4.9M10.2 12c-2.6.6-4.2-.4-4.2-2.2 0-1.5 2.2-1.9 4.9.6"/>',
    more: '<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>',
    store: '<path d="M4 10v10h16V10M3 10l2-6h14l2 6zM9 20v-6h6v6"/>',
    house: '<path d="M3.5 11L12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/>',
    screen: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M10.5 7.5v5l4-2.5z"/>',
    box: '<path d="M12 3l8 4.2v9.6L12 21l-8-4.2V7.2z"/><path d="M4 7.2l8 4.3 8-4.3M12 11.5V21"/>'
  };
  Object.assign(ICON, {
    power: '<path d="M12 3v9"/><path d="M6.6 7a8 8 0 1 0 10.8 0"/>', screenOff: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4M9 7.500l6 5M15 7.500l-6 5"/>',
    restart: '<path d="M4 12a8 8 0 1 1 2.500 5.800M4 20v-5h5"/>', bsod: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 9v.01M8 12v.01M15 8c-2 1.500-2 3.500 0 5M9 21h6"/>',
    hourglass: '<path d="M7 3h10M7 21h10M8 3v4l4 5 4-5V3M8 21v-4l4-5 4 5v4"/>', thermo: '<path d="M14 14.5V5a2 2 0 0 0-4 0v9.500a4 4 0 1 0 4 0z"/><path d="M12 9v8"/>',
    window: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 4v16M4 12h16"/>', game: '<path d="M7 8h10a4 4 0 0 1 4 4.500c0 3-1.200 5-3 5-1.600 0-2.200-2-3.500-2h-5c-1.300 0-1.900 2-3.500 2-1.800 0-3-2-3-5A4 4 0 0 1 7 8z"/><path d="M8 11v3M6.500 12.500h3M15.500 12v.01M17.500 13.500v.01"/>',
    noNet: '<path d="M4 9.500a12 12 0 0 1 4-2.300M20 9.500a12 12 0 0 0-8-3M7 13a7.500 7.500 0 0 1 3-1.700M17 13a7.500 7.500 0 0 0-1.500-1M12 18v.01M4 4l16 16"/>',
    up: '<circle cx="12" cy="12" r="8.500"/><path d="M12 16V8M8.500 11.500L12 8l3.500 3.500"/>', brush: '<path d="M14 4l6 6-7 2.500L11.500 11zM11.500 11L4 18.500V20h3l6-7.500"/>', ask: '<circle cx="12" cy="12" r="8.500"/><path d="M9.700 9.500a2.400 2.400 0 1 1 3.300 2.200c-.7.300-1 .8-1 1.600M12 16.500v.01"/>',
    battery: '<rect x="3" y="8" width="15" height="9" rx="2"/><path d="M21 11v3M6.500 11v3"/>', keys: '<rect x="3" y="7" width="18" height="11" rx="2"/><path d="M7 11v.01M11 11v.01M15 11v.01M17.500 11v.01M8 14.500h8"/>', drop: '<path d="M12 3.500c3.500 4.500 5.500 7 5.500 10a5.500 5.500 0 0 1-11 0c0-3 2-5.500 5.500-10z"/>',
    lines: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 4v13M11 4v13M16 4v13M9 21h6"/>', crack: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M14 4l-3 5 3 2-3 6M9 21h6"/>', print: '<path d="M7 9V4h10v5M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v6H7z"/>',
    file: '<path d="M7 3h7l4 4v14H7zM14 3v4h4M10 14l1.500 1.500L15 12"/>', sound: '<path d="M4 10v4h3l4 3.500v-11L7 10zM15 9.500a4 4 0 0 1 0 5M17.500 7a7.500 7.500 0 0 1 0 10"/>', flame: '<path d="M12 3c1 3.500 5 5.500 5 10a5 5 0 0 1-10 0c0-2 1-3 1.800-4 .5 1.200 1.200 1.800 2 2C11 8 11 5.500 12 3z"/>', usb: '<path d="M12 20V4M12 4l-2 2.500M12 4l2 2.500M12 16l-4-2.500V11M12 14l4-2.500V9M8 9.500v.01M16 7.500v.01"/><circle cx="12" cy="20" r="1"/>'
  });
  // The picture for an answer, from its own words.
  var PIC = [[/internet|wi-?fi|lan\b/i, 'noNet'], [/lines|pixel|flicker/i, 'lines'], [/crack|damage/i, 'crack'], [/picture/i, 'screenOff'], [/blue/i, 'bsod'], [/restart|on and off/i, 'restart'], [/windows/i, 'window'], [/game/i, 'game'], [/hot|cooling/i, 'thermo'], [/fan|pump/i, 'fan'],
    [/slow|hangs/i, 'hourglass'], [/battery/i, 'battery'], [/keyboard/i, 'keys'], [/spill|leak/i, 'drop'], [/upgrade/i, 'up'], [/clean/i, 'brush'], [/printer/i, 'print'], [/files/i, 'file'], [/noise|loud/i, 'sound'], [/smell/i, 'flame'], [/usb|port/i, 'usb'], [/new pc/i, 'tower'], [/turn on|power|shuts|start/i, 'power'], [/crash/i, 'restart']];
  function picFor(l) { var p = PIC.filter(function (x) { return x[0].test(l); })[0]; return p && ICON[p[1]] ? p[1] : 'ask'; }
  function sym(l, on) { return '<label class="sym"><input type="checkbox" name="faults" value="' + esc(l) + '"' + (on ? ' checked' : '') + '><span><i>' + ic(picFor(l)) + '</i>' + esc(l) + '</span></label>'; }
  function ic(n) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + (ICON[n] || '') + '</svg>'; }

  // ── The answers so far ──
  var DRAFT = 'neo-help:draft', MAX_PHOTOS = 4;
  var HOURS = SHOP.hours || 'Mon to Sat, 9:30 am to 7 pm';
  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    return [].map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  }
  var S;
  function fresh(kind) {
    var keep = S || {};
    return { id: newId(), kind: kind, step: 1, device: '', faults: [], text: '', photos: [], way: '', area: '', address: '', when: '', from: '', model: '', serial: null, bill: null, name: keep.name || '', phone: keep.phone || '', code: '', had: null, picNote: '' };
  }
  // A refresh keeps what was typed (this tab only). The photos are too big for
  // this: only how many there were goes here (had), see "Photos through a reload".
  function saveDraft() {
    try { sessionStorage.setItem(DRAFT, JSON.stringify(Object.assign({}, S, { photos: [], serial: null, bill: null, had: S.had || R.picCount(S) }))); } catch (e) { /* not kept */ }
  }
  function dropDraft() { try { sessionStorage.removeItem(DRAFT); } catch (e) { /* nothing to drop */ } }
  function readDraft() {
    try {
      var d = JSON.parse(sessionStorage.getItem(DRAFT) || 'null');
      return d && !d.code && Array.isArray(d.faults) && (d.kind === 'service' || d.kind === 'warranty') ? Object.assign(fresh(d.kind), d) : null;
    } catch (e) { return null; }
  }
  // /help/#warranty opens the claim; /help/#visit a repair with a visit picked.
  function kindOfHash() { return /^#(warranty|claim|part)$/.test(location.hash) ? 'warranty' : /^#(service|visit|pc|laptop|monitor|other)\b/.test(location.hash) ? 'service' : ''; }
  // Runs when the page opens, and again when only the ending of the address is changed.
  function arrive() {
    var want = kindOfHash(), d = readDraft();
    if (!S || (want && want !== S.kind)) S = d && (!want || want === d.kind) ? d : fresh(want || 'service');
    if (location.hash === '#visit' && !S.way) S.way = 'visit';
    var hit = location.hash.match(/^#(pc|laptop|monitor|other)(?:=(\w+))?$/), f = hit && (R.FAULTS[hit[1]] || []).filter(function (x) { return x[1] === hit[2]; })[0];
    if (hit && !(history.state && history.state.rq)) { S = Object.assign(fresh('service'), { device: hit[1], faults: f ? [f[0]] : [] }); history.replaceState({ rq: 1 }, '', '#pc'); }
    // Every step has its number in the history, so an entry without one is a new address.
    if (!(history.state && history.state.rq)) history.replaceState({ rq: 1 }, '');
    S.step = R.reach(S, history.state.rq);
  }
  var before = readDraft();
  arrive();

  var rq = $('#rq'), stepEl = $('#rq-step'), errEl = $('#rq-err'), tk = $('#tk'), nextB = $('#rq-next'), backB = $('#rq-back');
  var W = function () { return S.kind === 'warranty'; };

  // ── Pieces ──
  function tile(d) { return '<label class="pick"><input type="radio" name="device" value="' + d.key + '"' + (S.device === d.key ? ' checked' : '') + '><span>' + (W() ? ic(d.icon) : window.NeoArt[d.key]()) + esc(d.label) + '<span class="tick">' + ic('check') + '</span></span></label>'; }
  function chip(name, label, on, type) { return '<label class="chip"><input type="' + (type || 'checkbox') + '" name="' + name + '" value="' + esc(label) + '"' + (on ? ' checked' : '') + '><span>' + esc(label) + '</span></label>'; }
  function way(name, v, icon, title, sub) { return '<label class="way"><input type="radio" name="' + name + '" value="' + v + '"' + (S[name] === v ? ' checked' : '') + '><span>' + ic(icon) + '<span><b>' + title + '</b><small>' + esc(sub) + '</small></span><span class="dot2"></span></span></label>'; }
  function photoBox(slot, label, sub, pic) {
    var f = S[slot];
    if (f) return '<div class="snap has"><img src="' + f.url + '" alt=""><b>' + label + '</b><button type="button" class="snap-x" data-drop="' + slot + '" aria-label="Remove the photo of the ' + label.toLowerCase() + '">' + ic('x') + '</button></div>';
    return '<label class="snap">' + pic + '<span>' + label + '<br><small>' + sub + '</small></span><input type="file" accept="image/*" data-slot="' + slot + '"></label>';
  }
  function picNote() { return S.picNote ? '<p class="note pic-note">' + ic('info') + '<span>' + esc(S.picNote) + '</span></p>' : ''; }
  function photosHtml() {
    return picNote() + '<div class="snaps">' + S.photos.map(function (p, i) { return '<div class="snap has"><img src="' + p.url + '" alt=""><button type="button" class="snap-x" data-drop="' + i + '" aria-label="Remove photo ' + (i + 1) + '">' + ic('x') + '</button></div>'; }).join('') +
      (S.photos.length < MAX_PHOTOS ? '<label class="snap">' + ic('camera') + '<span>' + (S.photos.length ? 'Add another' : 'Add a photo') + '</span><input type="file" accept="image/*" multiple data-slot="photos"></label>' : '') + '</div>';
  }
  var WANT = /^(I want an upgrade|Clean-up and service|Not sure|Something else)$/;
  function symsHtml() {
    var all = R.labelsFor(S), on = function (l) { return sym(l, S.faults.indexOf(l) !== -1); };
    var bad = all.filter(function (l) { return !WANT.test(l); }), want = all.filter(function (l) { return WANT.test(l); });
    return '<div class="syms">' + bad.map(on).join('') + '</div>' + (want.length > 1 ? '<p class="sym-or">Nothing broken?</p>' : want.length ? '<div class="sym-gap"></div>' : '') + (want.length ? '<div class="syms">' + want.map(on).join('') + '</div>' : '');
  }
  // Came by tapping the PC: the drawing stays beside the form. The plain buttons open the form without it.
  var withArt = false;
  function drawn() { if (kindOfHash()) withArt = /^#(pc|laptop|monitor|other|part)\b/.test(location.hash); return withArt; }
  // The bench: the device they picked, with the part it is about lit up.
  function artName() { return W() ? (S.device === 'monitor' ? 'monitor' : 'pc') : (S.device || 'pc'); }
  function bench() {
    rq.classList.toggle('plain', !drawn());
    if (!drawn()) return;
    var name = artName(), key = S.kind + name, say = W() ? (S.device ? '' : 'Tap the part here, or pick it from the list') : S.device ? '' : 'Pick what needs fixing';
    var spots = [$('#bench'), $('#bench-m')].filter(Boolean);
    spots.forEach(function (b) {
      if (b.dataset.key !== key) { b.dataset.key = key; b.innerHTML = window.NeoArt[name]() + '<p class="bench-say"></p>'; }
      b.classList.toggle('pickable', W());
      $('.bench-say', b).textContent = S.faults.length ? S.faults.slice(0, 2).join(', ') + (S.faults.length > 2 ? ' and ' + (S.faults.length - 2) + ' more' : '') : say;
      if (W()) window.NeoArt.light(b, S.device === 'monitor' ? 'screen' : window.NeoArt.LIGHT.part[S.device], '');
      else window.NeoArt.lightFor(b, S.device, R.keysFor(S));
    });
  }
  function moreHtml() {
    if (!S.device) return '';
    return (drawn() ? '<div class="bench-m"><div class="bench" id="bench-m" aria-hidden="true"></div></div>' : '') + '<fieldset class="q q-in"><legend>What\'s it doing? <span>Pick any that fit</span></legend>' + symsHtml() + '</fieldset>' +
      '<div class="q-in"><label class="q-l" for="text">Tell us more <span>Optional</span></label><textarea class="input" id="text" name="text" rows="3" maxlength="1000" placeholder="' + (W() ? 'When did it start? What have you tried?' : 'When did it start? Did anything change before that?') + '">' + esc(S.text) + '</textarea></div>' +
      (W() ? '' : '<div class="q-in"><p class="q-l">Photos <span>Optional, up to 4</span></p>' + photosHtml() + '</div>');
  }
  function visitHtml() {
    if (S.way !== 'visit') return '';
    return '<div class="two q-in"><div class="field"><label for="area">Your area</label><input class="input" id="area" name="area" autocomplete="address-level2" maxlength="120" placeholder="Kakkanad" value="' + esc(S.area) + '"></div>' +
      '<div class="field"><label for="address">House or office address <span class="opt">(optional)</span></label><input class="input" id="address" name="address" autocomplete="street-address" maxlength="300" value="' + esc(S.address) + '"></div></div>' +
      '<fieldset class="q q-in"><legend>When suits you? <span>We\'ll call to fix the time</span></legend><div class="chips">' + R.WHEN.map(function (w) { return chip('when', w, S.when === w, 'radio'); }).join('') + '</div></fieldset>';
  }
  function boughtHtml() {
    if (!S.from) return '';
    var note = S.from === 'elsewhere' ? '<p class="note q-in">' + ic('info') + '<span>We can still send it to the brand for you. There is a handling charge, and we tell you the amount before we send anything.</span></p>' : '';
    return note + '<div class="field q-in"><label for="model">Brand and model <span class="opt">(optional)</span></label><input class="input" id="model" name="model" maxlength="120" placeholder="It is on the box or the sticker" value="' + esc(S.model) + '"></div>' +
      '<div class="q-in"><p class="q-l">Two photos speed this up <span>Optional</span></p>' + picNote() + '<div class="snaps s2">' +
      photoBox('serial', 'Serial sticker', 'On the part itself', '<span class="pic" aria-hidden="true">S/N<mark>2411 07KD 5521</mark><i></i></span>') +
      photoBox('bill', 'Your bill', 'Paper or a screenshot', '<span class="pic" aria-hidden="true">TAX INVOICE<hr><mark>Date 14/03/2026</mark><hr>Total</span>') + '</div></div>';
  }
  function group(legend, cls, html, more) {
    return '<fieldset class="q"><legend class="sr-only">' + legend + '</legend><div class="' + cls + '">' + html + '</div></fieldset><div id="more" class="st-more">' + more + '</div>';
  }
  function stepHtml() {
    var h;
    if (S.step === 1) {
      h = W() ? 'Which part is faulty?' : 'What needs fixing?';
      return [h, group(h, W() ? 'tiles t3' : 'tiles dev', (W() ? R.PARTS : R.DEVICES).map(tile).join(''), moreHtml())];
    }
    if (S.step === 2 && W()) {
      h = 'Where did you buy it?';
      return [h, group(h, 'ways', way('from', 'neo_tokyo', 'store', 'From Neo Tokyo', 'On its own or inside a PC we built') + way('from', 'elsewhere', 'box', 'Somewhere else', 'Another shop or online') + way('from', 'unknown', 'info', 'Not sure', "We'll check for you"), boughtHtml())];
    }
    if (S.step === 2) {
      h = 'Where should we look at it?';
      return [h, group(h, 'ways', way('way', 'shop', 'store', "I'll bring it to the shop", HOURS) + way('way', 'visit', 'house', 'Come to my home or office', 'We call first to fix a time') +
        (R.canRemote(S) ? way('way', 'online', 'screen', 'Fix it online', 'We connect to your PC while you watch') : ''), visitHtml())];
    }
    return ['How do we reach you?', '<div class="two"><div class="field"><label for="name">Your name</label><input class="input" id="name" name="name" autocomplete="name" maxlength="80" value="' + esc(S.name) + '"></div>' +
      '<div class="field"><label for="phone">Mobile number</label><div class="tel"' + (/^\s*\+/.test(S.phone) ? ' data-intl' : '') + '><b aria-hidden="true">+91</b><input class="input" id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="20" placeholder="10 digits" value="' + esc(S.phone) + '"></div></div></div>' +
      (W() ? '<fieldset class="q"><legend>How will the part reach us?</legend><div class="ways">' + way('way', 'shop', 'store', "I'll bring it to the shop", HOURS) + way('way', 'courier', 'box', "I'll send it by courier", 'We message you the address to send it to') + '</div></fieldset>' : '') +
      '<p class="note">' + ic('info') + '<span>We only use your number to talk to you about this ' + (W() ? 'claim' : 'job') + '. Its last 4 digits also open your ticket on this site.</span></p>'];
  }

  // ── The paper ticket ──
  var last = {};
  function rows() {
    var d = R.find(W() ? R.PARTS : R.DEVICES, S.device);
    var where = { shop: 'Bring to the shop', visit: 'Visit' + (S.area ? ', ' + S.area : ''), online: 'Online session', courier: 'By courier' }[S.way] || '';
    var r = [[W() ? 'Part' : 'Device', d ? R.plain(d.label) + (W() && S.model ? ', ' + S.model : '') : ''], ['Problem', S.faults.join(', ') || S.text]];
    if (W()) r.push(['Bought', { neo_tokyo: 'Neo Tokyo', elsewhere: 'Somewhere else', unknown: 'Not sure' }[S.from] || '']);
    r.push([W() ? 'Coming' : 'Where', where + (S.way === 'visit' && S.when ? ', ' + S.when.replace(/^(Any|Week)/, function (w) { return w.toLowerCase(); }) : '')], ['Name', S.name], ['Phone', S.phone]);
    return r;
  }
  function drawTicket() {
    bench();
    tk.innerHTML = '<div class="tk-h"><img src="/brand/mark.svg" alt=""><div><b>' + esc(SHOP.name || 'Neo Tokyo Kochi') + '</b><span>' + (W() ? 'Warranty claim' : 'Service ticket') + '</span></div></div><dl>' +
      rows().filter(function (r, i) { return i < 2 || r[1] || S.code; }).map(function (r) { var ink = r[1] && !last[r[0]] && !S.code; last[r[0]] = r[1]; return '<div><dt>' + r[0] + '</dt><dd' + (ink ? ' class="ink"' : '') + '>' + esc(r[1]) + '</dd></div>'; }).join('') +
      '</dl><div class="tk-code">' + (S.code ? '<span>Your ticket code</span><strong>' + esc(S.code) + '</strong><span>Opens with the last 4 digits of your phone</span>' : '<span>Your code prints here when you send it</span>') + '</div>';
  }

  // ── Drawing a step ──
  function draw(dir) {
    var s = stepHtml();
    rq.dataset.kind = S.kind;
    document.querySelectorAll('.seg a').forEach(function (a) { if (a.dataset.kind === S.kind) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    $('#rq-prog').innerHTML = '<ol aria-hidden="true">' + [W() ? 'The part' : "What's wrong", W() ? 'Where from' : 'Where', 'You'].map(function (t, i) { return '<li class="' + (i < S.step ? 'on' : '') + '"><b>' + t + '</b></li>'; }).join('') + '</ol><span class="sr-only">Step ' + S.step + ' of 3</span>';
    stepEl.innerHTML = '<div class="st" data-dir="' + (dir || '') + '"><div class="st-head"><h1 id="rq-h" tabindex="-1">' + s[0] + '</h1></div>' + s[1] + '</div>';
    backB.hidden = S.step === 1;
    nextLabel();
    err('');
    if (keptId && keptId !== S.id) forgetPics(); // a new form: the old one's photos go
    drawTicket(); saveDraft();
    if (dir) { window.scrollTo(0, 0); $('#rq-h').focus({ preventScroll: true }); }
  }
  function nextLabel() { nextB.innerHTML = S.step === 3 ? 'Send my request' : 'Continue' + ic('arrowR'); }
  function more() { var m = $('#more'); if (m) m.innerHTML = S.step === 1 ? moreHtml() : W() ? boughtHtml() : visitHtml(); }
  function err(msg, sel) {
    errEl.hidden = !msg; errEl.textContent = msg || '';
    var el = msg && sel && $(sel, stepEl);
    if (el) { el.setAttribute('aria-invalid', 'true'); el.focus(); }
    if (msg) errEl.scrollIntoView({ block: 'nearest' });
  }

  // ── Photos: made small on the phone first. That also drops the place and
  // the camera details a photo carries. ──
  function shrink(file, side) {
    return new Promise(function (ok, no) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { if (b) ok({ blob: b, url: URL.createObjectURL(b) }); else no(new Error('no picture')); }, 'image/jpeg', 0.85);
      };
      img.onerror = function () { URL.revokeObjectURL(url); no(new Error('not a picture')); };
      img.src = url;
    });
  }
  function drop(p) { if (p) URL.revokeObjectURL(p.url); }

  // ── Photos through a reload ──
  // Some phones reload the page when the camera opens. Until the ticket is
  // sent, the photos wait in this browser's own store on the customer's phone.
  // Photos of a form that was never sent go when the form is next opened, once
  // they are two hours old. No store (blocked, full, slow): the form works the
  // same, and says so if a photo was lost.
  var ADDING = 'neo-help:adding', OLD = 2 * 3600e3, keptId = '', queue = Promise.resolve(), restoring = null;
  function nothing() { return null; }
  function store(mode, work) {
    return new Promise(function (ok, no) {
      var o = indexedDB.open('neo-help', 1);
      o.onupgradeneeded = function () { o.result.createObjectStore('photos', { keyPath: 'id' }); };
      o.onerror = o.onblocked = function () { no(o.error || new Error('blocked')); };
      o.onsuccess = function () {
        var db = o.result, t, r;
        try { t = db.transaction('photos', mode); r = work(t.objectStore('photos')); } catch (e) { db.close(); return no(e); }
        t.oncomplete = function () { db.close(); ok(r && r.result); };
        t.onerror = t.onabort = function () { db.close(); no(t.error); };
      };
    });
  }
  // One after another, so an older set of photos can never land last.
  function later(job) { queue = queue.then(job).catch(nothing); }
  function keepPics() {
    saveDraft();
    if (!R.picCount(S)) return forgetPics();
    var id = keptId = S.id, bytes = function (p) { return p ? p.blob.arrayBuffer() : null; }, all = S.photos.concat(S.serial, S.bill), n = S.photos.length;
    later(function () {
      return Promise.all(all.map(bytes)).then(function (b) {
        return store('readwrite', function (s) { return s.put({ id: id, at: Date.now(), photos: b.slice(0, n), serial: b[n], bill: b[n + 1] }); });
      });
    });
  }
  function forgetPics() {
    var id = keptId; keptId = '';
    if (id) later(function () { return store('readwrite', function (s) { return s.delete(id); }); });
  }
  function sweepPics(mine) {
    later(function () {
      return store('readwrite', function (s) {
        s.openCursor().onsuccess = function () {
          var c = this.result; if (!c) return;
          if (c.value.id !== mine && !(Date.now() - c.value.at < OLD)) c.delete();
          c.continue();
        };
      });
    });
  }
  // Was a photo being added when the page went? Set as the picker opens.
  function adding(on) { try { if (on) sessionStorage.setItem(ADDING, '1'); else sessionStorage.removeItem(ADDING); } catch (e) { /* no note then */ } }
  function wasAdding() { try { return !!sessionStorage.getItem(ADDING); } catch (e) { return false; } }
  function restorePics() {
    var at = S, half = wasAdding(), back = S.had !== null;
    adding(false); sweepPics(S.id);
    if (before && before.id !== S.id && before.had) keptId = before.id; // the address asked for another form: draw() lets these go
    if (!back) return;
    if (!S.had && !half) { S.had = null; return; }
    var pic = function (b) { if (!b) return null; var f = new Blob([b], { type: 'image/jpeg' }); return { blob: f, url: URL.createObjectURL(f) }; };
    var load = S.had ? store('readonly', function (s) { return s.get(at.id); }) : Promise.resolve(null);
    restoring = Promise.race([load, new Promise(function (ok) { setTimeout(ok, 3000); })]).catch(nothing).then(function (rec) {
      restoring = null;
      if (at !== S || S.code) return;
      if (rec) { keptId = S.id; S.photos = rec.photos.map(pic); S.serial = pic(rec.serial); S.bill = pic(rec.bill); }
      var here = S.step === (W() ? 2 : 1), had = S.had, got = R.picCount(S), say = R.lostPhotos(had, got, half, here);
      S.had = null; S.picNote = R.lostPhotos(had, got, half, true);
      if (here) more();
      saveDraft();
      if (!say) return;
      if (!here) return err(say);
      $('#rq-live').textContent = say;
      var note = $('.pic-note', stepEl); if (note) note.scrollIntoView({ block: 'center' });
    });
  }
  async function addFiles(input) {
    var slot = input.dataset.slot, files = [].slice.call(input.files), at = S, bad = 0;
    if (!files.length) return adding(false);
    input.closest('.snap').classList.add('busy');
    if (restoring) await restoring;
    files = files.slice(0, slot === 'photos' ? MAX_PHOTOS - S.photos.length : 1);
    for (var i = 0; i < files.length; i++) {
      try {
        var p = await shrink(files[i], slot === 'serial' ? 2400 : 1800);
        if (at !== S || S.code) { adding(false); return drop(p); }
        if (slot === 'photos') S.photos.push(p); else { drop(S[slot]); S[slot] = p; }
        S.picNote = ''; keepPics();
      } catch (e) { bad++; }
    }
    adding(false);
    if (S.step === (slot === 'photos' ? 1 : 2)) more();
    if (bad) err(bad === 1 ? 'One picture could not be read. Try a screenshot of it, or leave it out.' : 'Some pictures could not be read. Try screenshots of them, or leave them out.');
  }

  // ── Sending ──
  function call(path, body, headers, ms) {
    var stop = new AbortController(), t = setTimeout(function () { stop.abort(); }, ms);
    return fetch(CFG.supabaseUrl + path, {
      method: 'POST', body: body, signal: stop.signal, cache: 'no-store',
      headers: Object.assign({ Accept: 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + CFG.supabaseKey }, headers)
    }).then(function (res) {
      return res.text().then(function (txt) {
        var b = null; try { b = txt ? JSON.parse(txt) : null; } catch (e) { b = null; }
        if (!res.ok) { var x = new Error((b && b.message) || 'HTTP ' + res.status); x.status = res.status; throw x; }
        return b;
      });
    }).finally(function () { clearTimeout(t); });
  }
  function rpc(fn, args) { return call('/rest/v1/rpc/' + fn, JSON.stringify(args), { 'Content-Type': 'application/json' }, 25000); }
  async function sendPhoto(p) {
    try { await call('/storage/v1/object/service-media/' + p.path, p.blob, { 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }, 90000); }
    catch (e) { if (!e.status || e.status >= 500) throw e; /* already up from an earlier try: the next call tells */ }
    await rpc('web_photo_done', { p_path: p.path });
  }
  async function sendPhotos(list) {
    var el = $('#rq-photos'), left = [];
    if (!list.length || !el) return;
    window.addEventListener('beforeunload', stay);
    for (var i = 0; i < list.length; i++) {
      el.innerHTML = '<span class="btn-spin" aria-hidden="true"></span><span>Adding your photo' + (list.length > 1 ? 's, ' + (i + 1) + ' of ' + list.length : '') + '. Keep this page open.</span>';
      try { await sendPhoto(list[i]); } catch (e) { left.push(list[i]); }
    }
    window.removeEventListener('beforeunload', stay);
    if (!left.length) { el.innerHTML = ic('check') + '<span>Your photo' + (list.length > 1 ? 's are' : ' is') + ' on the ticket.</span>'; return; }
    el.innerHTML = ic('info') + '<span>' + (left.length === 1 ? 'One photo' : left.length + ' photos') + ' did not go through. Your ticket is fine. <button type="button" class="link-btn">Try again</button></span>';
    $('button', el).addEventListener('click', function () { sendPhotos(left); });
  }
  function stay(e) { e.preventDefault(); e.returnValue = ''; }

  async function send() {
    nextB.disabled = true; backB.disabled = true; nextB.innerHTML = '<span class="btn-spin" aria-hidden="true"></span>Sending';
    var at = S, res;
    if (restoring) await restoring;
    try { res = await rpc('web_request', { p: R.payload(S) }); if (!res || !res.code) throw new Error('no code'); }
    catch (e) { nextB.disabled = false; backB.disabled = false; nextLabel(); return err(R.sorry(e, navigator.onLine === false)); }
    nextB.disabled = false; backB.disabled = false;
    at.code = res.code; dropDraft(); forgetPics(); remember();
    done(); sendPhotos(R.placePhotos(at, res.photos));
  }
  // "Open my ticket" should open it, not ask for the code again. A phone keeps
  // the ticket like any other it checked (unless that is switched off); a
  // computer may be shared, so there it opens once, from this tab.
  function remember() {
    var pin = R.last4(S.phone), kind = W() ? 'warranty' : 'repair', d = R.find(W() ? R.PARTS : R.DEVICES, S.device);
    try { sessionStorage.setItem('neo-tracker:open', JSON.stringify({ code: S.code, pin: pin, kind: kind })); } catch (e) { /* they type the digits */ }
    try {
      if (root.getAttribute('data-device') !== 'phone' || localStorage.getItem('neo-tracker:remember') === '0') return;
      var KEY = 'neo-tracker:saved:v1', list = JSON.parse(localStorage.getItem(KEY) || '[]');
      list = (Array.isArray(list) ? list : []).filter(function (s) { return s && s.code !== S.code; });
      list.unshift({ code: S.code, pin: pin, kind: kind, title: (W() && S.model) || R.plain(d.label), short: 'Sent to our team', tone: 'shop', seen: Date.now() });
      localStorage.setItem(KEY, JSON.stringify(list.slice(0, 12)));
    } catch (e) { /* storage blocked: the code still works */ }
  }

  function done() {
    rq.classList.add('sent'); $('#rq-form').hidden = true;
    var first = esc(S.name.trim().split(/\s+/)[0]), d = $('#rq-done');
    var bring = W() ? 'The part, and your bill if you have it.' : S.device === 'laptop' ? 'The laptop and its charger.' : S.device === 'pc' ? 'Just the PC. Leave the cables and monitor at home.' : 'The device and its power cable.';
    var next = [['phone', 'We call you', 'To confirm the details' + (S.way === 'visit' || S.way === 'online' ? ' and fix a time.' : '.')],
      S.way === 'visit' ? ['house', 'We come to you', 'Your ticket shows the visit time and who is coming.'] : S.way === 'online' ? ['screen', 'We connect', 'You see everything we do on your screen.'] : S.way === 'courier' ? ['box', 'You send the part', 'Write the code on the box. ' + bring] : ['store', 'You bring it in', bring],
      W() ? ['shield', 'We make the claim', 'Every step with the brand shows on your ticket.'] : ['wrench', 'We fix it', 'You approve the price before we start.']];
    d.innerHTML = '<div class="done"><div class="st-head"><h1 id="done-h" tabindex="-1">Got it, ' + first + '.</h1><p class="st-sub">Your ' + (W() ? 'claim' : 'ticket') + ' is with our team. Keep the code: it opens your ticket any time.</p></div>' +
      '<p class="rq-photos" id="rq-photos" role="status"></p>' +
      '<div class="btn-row"><a class="btn btn-primary" href="/t/' + encodeURIComponent(S.code) + '">Open my ticket' + ic('arrowR') + '</a><button type="button" class="btn btn-ghost" id="copy">' + ic('copy') + '<span>Copy the code</span></button></div>' +
      '<ol class="nexts">' + next.map(function (n) { return '<li>' + ic(n[0]) + '<b>' + n[1] + '</b><span>' + n[2] + '</span></li>'; }).join('') + '</ol>' +
      '<p><button type="button" class="link-btn" id="again">Raise another one</button></p></div>';
    d.hidden = false; drawTicket(); window.scrollTo(0, 0); $('#done-h').focus({ preventScroll: true });
    $('#rq-live').textContent = 'Sent. Your ticket code is ' + S.code.split('').join(' ');
  }

  // ── Events ──
  stepEl.addEventListener('change', function (e) {
    var t = e.target; if (t.type === 'file') { addFiles(t); return; }
    if (t.name === 'device') { S.device = t.value; S.faults = []; if (S.way === 'online') S.way = ''; more(); }
    else if (t.name === 'faults') { S.faults = [].map.call(stepEl.querySelectorAll('[name=faults]:checked'), function (x) { return x.value; }); if (S.way === 'online' && !R.canRemote(S)) S.way = ''; }
    else if (t.name === 'way') { S.way = t.value; if (S.step === 2) more(); }
    else if (t.name === 'from') { S.from = t.value; more(); }
    else if (t.name === 'when') S.when = t.value;
    err(''); drawTicket(); saveDraft();
  });
  stepEl.addEventListener('input', function (e) {
    var t = e.target; if (['text', 'area', 'address', 'model', 'name', 'phone'].indexOf(t.name) === -1) return;
    S[t.name] = t.value; t.removeAttribute('aria-invalid');
    if (t.name === 'phone') t.parentNode.toggleAttribute('data-intl', /^\s*\+/.test(t.value));
    err(''); drawTicket(); saveDraft();
  });
  document.addEventListener('pointerdown', function () { adding(false); });
  stepEl.addEventListener('cancel', function () { adding(false); }, true);
  stepEl.addEventListener('click', function (e) {
    if (e.target.type === 'file') { adding(true); return; }
    var b = e.target.closest('[data-drop]'); if (!b) return;
    if (/^\d$/.test(b.dataset.drop)) drop(S.photos.splice(+b.dataset.drop, 1)[0]); else { drop(S[b.dataset.drop]); S[b.dataset.drop] = null; }
    keepPics(); more(); var f = $('.snap input', stepEl); if (f) f.focus();
  });
  document.querySelector('.rq-side').addEventListener('click', function (e) {
    var g = W() && S.step === 1 && e.target.closest('[data-part]'), k = g && { gpu: 'gpu', ssd: 'ssd', ram: 'ram', psu: 'psu', board: 'motherboard', net: 'motherboard', cooler: 'cooler', fans: 'cooler' }[g.getAttribute('data-part')];
    var i = k && $('.pick input[value="' + k + '"]', stepEl); if (i) i.click();
  });
  $('#rq-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (nextB.disabled) return;
    var bad = R.check(S, S.step); if (bad) return err(bad[0], bad[1]);
    if (S.step === 3) { send(); return; }
    S.step++; history.pushState({ rq: S.step }, ''); draw('fwd');
  });
  // The phone's own Back button goes one step back; it never loses the form.
  backB.addEventListener('click', function () { history.back(); });
  window.addEventListener('popstate', function () {
    if (S.code) { location.replace('/'); return; }
    if (!(history.state && history.state.rq)) {
      if (kindOfHash()) { last = {}; arrive(); draw('back'); }
      else history.replaceState({ rq: S.step }, ''); // "Skip to the form" (#main): the same step, not a new form
      return;
    }
    var want = R.reach(S, history.state.rq), dir = want < S.step ? 'back' : 'fwd', other = kindOfHash() && kindOfHash() !== S.kind;
    if (other) { S = fresh(kindOfHash()); last = {}; want = 1; }
    if (want === S.step && !other && rq.classList.contains('plain') === !drawn() && $('.st', stepEl)) return;
    S.step = want; draw(dir);
  });
  document.addEventListener('click', function (e) {
    var seg = e.target.closest('.seg a');
    if (seg) {
      e.preventDefault(); if (seg.dataset.kind === S.kind || nextB.disabled) return;
      var back = S.step - 1;
      S = fresh(seg.dataset.kind); last = {};
      history.replaceState({ rq: 1 }, '', drawn() ? (W() ? '#part' : '#pc') : '#' + S.kind); draw();
      if (back) $('#rq-h').focus({ preventScroll: true });
      return;
    }
    if (e.target.closest('#again')) { S = fresh(S.kind); last = {}; rq.classList.remove('sent'); $('#rq-form').hidden = false; $('#rq-done').hidden = true; history.replaceState({ rq: 1 }, ''); draw('fwd'); return; }
    var c = e.target.closest('#copy');
    if (c && navigator.clipboard) navigator.clipboard.writeText(S.code).then(function () { $('span', c).textContent = 'Copied'; }, function () { /* the code is on the ticket */ });
  });

  document.querySelectorAll('[data-ic]').forEach(function (n) { n.outerHTML = ic(n.dataset.ic); });
  restorePics();
  draw();
})();
