/*
  Raising a ticket from the website: the lists, the checks and what is sent.
  No page code in here, so tests/request-core.test.js can run it. The server
  (web_request, sql/service-v2.31.sql) checks everything again.
  Loaded by dashboard/help/index.html as window.NeoRequest. No build step.
*/
(function (global) {
  'use strict';

  // What the customer taps on the left, the shop's own fault key on the right
  // (the keys in shared/service-catalog.js).
  var DEVICES = [
    { key: 'pc', label: 'PC', icon: 'tower' }, { key: 'laptop', label: 'Laptop', icon: 'laptop' },
    { key: 'monitor', label: 'Monitor', icon: 'monitor' }, { key: 'other', label: 'Something else', icon: 'router' }
  ];
  var FAULTS = {
    pc: [["Won't turn on", 'no_power'], ['No picture', 'no_display'], ['Restarts by itself', 'random_restart'], ['Blue screen', 'bsod'], ['Slow or hangs', 'slow'],
      ['Too hot', 'overheating'], ['Loud fans', 'noisy_fans'], ["Windows won't start", 'wont_boot_os'], ['Games crash or stutter', 'game_crash'], ['No internet', 'no_internet'],
      ['I want an upgrade', 'upgrade_request'], ['Clean-up and service', 'cleaning_maintenance'], ['Not sure', 'general_checkup']],
    laptop: [["Won't turn on", 'no_power'], ['Broken or flickering screen', 'laptop_screen'], ['Battery or charging', 'laptop_battery'], ['Keyboard or touchpad', 'laptop_keyboard'],
      ['Slow or hangs', 'slow'], ['Too hot', 'overheating'], ["Windows won't start", 'wont_boot_os'], ['Liquid spill', 'liquid_spill'], ['Wi-Fi trouble', 'wifi_issue'],
      ['I want an upgrade', 'upgrade_request'], ['Not sure', 'general_checkup']],
    monitor: [['No picture', 'no_display'], ['Lines, spots or flicker', 'monitor_issue'], ['Cracked or broken', 'physical_damage'], ['Not sure', 'general_checkup']],
    other: [['Printer setup', 'printer_setup'], ['Wi-Fi or router setup', 'network_setup'], ['Set up a new PC at my place', 'new_installation'], ['Recover lost files', 'data_recovery'], ['Something else', 'general_checkup']]
  };
  // Faults we can look at over the internet: the PC still starts.
  var REMOTE = ['bsod', 'slow', 'wifi_issue', 'printer_setup', 'game_crash', 'general_checkup'];
  var PARTS = [
    { key: 'gpu', label: 'Graphics card', icon: 'gpu' }, { key: 'ssd', label: 'SSD or hard drive', icon: 'disk' }, { key: 'ram', label: 'RAM', icon: 'memory' },
    { key: 'psu', label: 'Power supply', icon: 'plug' }, { key: 'motherboard', label: 'Mother\u00ADboard', icon: 'board' }, { key: 'cpu', label: 'Processor', icon: 'cpu' },
    { key: 'monitor', label: 'Monitor', icon: 'monitor' }, { key: 'cooler', label: 'Cooler or fan', icon: 'fan' }, { key: 'other', label: 'Another part', icon: 'more' }
  ];
  var SYMPTOMS = {
    gpu: ['No picture', 'Lines or dots on screen', 'Crashes in games', 'Fan not spinning', 'Too hot'],
    ssd: ['Not detected', 'Very slow', 'Files going missing', 'Clicking noise'], ram: ['Not detected', 'Blue screens', "PC won't start with it"],
    psu: ['No power', 'Shuts down under load', 'Burning smell', 'Loud fan'], motherboard: ['No power', 'No picture', 'USB ports dead', 'RAM slot not working', 'No LAN or Wi-Fi'],
    cpu: ['No picture', 'Crashes', 'Too hot'], monitor: ['No picture', 'Lines on screen', 'Dead pixels', 'Flickers', 'Port not working'],
    cooler: ['Not cooling', 'Loud or grinding', 'Pump not running', 'Leaking'], other: ['Not working', 'Works on and off', 'Damaged when I got it']
  };
  var WHEN = ['Any day', 'Weekday morning', 'Weekday evening', 'Saturday'];

  function find(list, k) { return list.filter(function (d) { return d.key === k; })[0]; }
  function plain(s) { return String(s).replace(/\u00AD/g, ''); }
  function isWarranty(S) { return S.kind === 'warranty'; }
  function labelsFor(S) { return !S.device ? [] : isWarranty(S) ? SYMPTOMS[S.device] || [] : (FAULTS[S.device] || []).map(function (f) { return f[0]; }); }
  function keysFor(S) {
    if (isWarranty(S) || !S.device) return [];
    return FAULTS[S.device].filter(function (f) { return S.faults.indexOf(f[0]) !== -1; }).map(function (f) { return f[1]; });
  }
  function canRemote(S) {
    if (isWarranty(S) || ['pc', 'laptop', 'other'].indexOf(S.device) === -1 || !S.faults.length) return false;
    var k = keysFor(S);
    return k.length === S.faults.length && k.every(function (x) { return REMOTE.indexOf(x) !== -1; });
  }

  // 10 digits starting 6 to 9 (with or without 0 / 91 / +91), or + and a
  // number from another country, as long as the server's phone_ok takes it.
  function abroad(v) { return /^\s*\+/.test(v) && !/^\s*\+\s*91/.test(v); }
  function phoneOk(v) {
    var d = String(v || '').replace(/\D/g, '');
    if (abroad(v)) return (d.length >= 12 && d.length <= 15) || /^(965|968|973|974)\d{8}$/.test(d);
    return /^[6-9]\d{9}$/.test(d.replace(/^(0|91)(?=\d{10}$)/, ''));
  }
  function last4(v) { return String(v || '').replace(/\D/g, '').slice(-4); }

  // The first thing missing on a step: [what to say, where], or null.
  function check(S, step) {
    var W = isWarranty(S);
    if (step === 1) {
      if (!S.device) return [W ? 'Pick the part first.' : 'Pick what needs fixing first.', '.pick input'];
      if (!S.faults.length && !S.text.trim()) return ['Pick what it is doing, or tell us in your own words.', '[name=faults]'];
    } else if (step === 2) {
      if (W && !S.from) return ['Pick where you bought it. "Not sure" is fine.', '[name=from]'];
      if (!W && !S.way) return ['Pick where we should look at it.', '[name=way]'];
      if (S.way === 'visit' && !S.area.trim() && !S.address.trim()) return ['Tell us your area, so we know where to come.', '#area'];
    } else {
      if (!/[^\d\s.,'-]/.test(S.name)) return ['Tell us your name.', '#name'];
      if (!phoneOk(S.phone) && abroad(S.phone) && S.phone.replace(/\D/g, '').length > 7) return ['We cannot use that number here. Please give us an Indian mobile number.', '#phone'];
      if (!phoneOk(S.phone)) return ['Check the mobile number. It needs 10 digits, or a + and the country code.', '#phone'];
      if (W && !S.way) return ['Pick how the part will reach us.', '[name=way]'];
    }
    return null;
  }
  // How far the answers reach: the step a reload or the Back button may show.
  function reach(S, want) {
    for (var n = 1; n < want; n++) if (check(S, n)) return n;
    return Math.max(1, Math.min(3, want || 1));
  }

  // What goes to the server. photos = which places we need for them.
  function payload(S) {
    var W = isWarranty(S), visit = S.way === 'visit';
    return {
      request_id: S.id, kind: W ? 'warranty' : 'service', device: S.device,
      faults: S.faults.slice(), fault_keys: keysFor(S), text: S.text.trim(), way: S.way,
      area: visit ? S.area.trim() : '', address: visit ? S.address.trim() : '', when: visit ? S.when : '',
      from: W ? S.from : '', model: W ? S.model.trim() : '',
      name: S.name.trim(), phone: S.phone.trim(), photos: wanted(S).map(function (w) { return w.role; })
    };
  }
  // The photos in the order they are asked for: [{role, blob}].
  function wanted(S) {
    if (!isWarranty(S)) return S.photos.map(function (p) { return { role: 'other', blob: p.blob }; });
    return [['serial_label', S.serial], ['invoice', S.bill]].filter(function (x) { return x[1]; }).map(function (x) { return { role: x[0], blob: x[1].blob }; });
  }
  // Each photo with the file name the server gave for it.
  function placePhotos(S, places) {
    var left = (places || []).slice();
    return wanted(S).map(function (w) {
      var i = left.map(function (p) { return p.role; }).indexOf(w.role);
      return i === -1 ? null : { path: left.splice(i, 1)[0].path, blob: w.blob };
    }).filter(Boolean);
  }

  // After a reload: what to say when photos did not come back. had = how many
  // there were, got = how many the phone still holds, adding = one was being
  // taken or read when the page went, here = the photo boxes are on this step.
  function picCount(S) { return S.photos.length + (S.serial ? 1 : 0) + (S.bill ? 1 : 0); }
  function lostPhotos(had, got, adding, here) {
    var n = Math.max(0, (had || 0) - got), it = n > 1 ? 'them' : 'it';
    if (!n && !adding) return '';
    var what = n > 1 ? 'The page reloaded and your photos were lost.' : n ? 'The page reloaded and your photo was lost.' : 'The page reloaded while you were adding a photo, so that one did not come through.';
    if (!here) return what + ' Go back to add ' + it + ' again, or send your request without ' + it + '.';
    return what + ' Please add ' + it + ' again.' + (adding ? ' If this keeps happening, take the photo with your camera app first and then pick it here, or carry on without it.' : '');
  }

  // A server or network error in the customer's words.
  function sorry(err, offline) {
    var m = String((err && err.message) || '');
    if (/^NEO_[A-Z_]+:/.test(m)) return m.replace(/^NEO_[A-Z_]+:\s*/, '');
    if (offline) return "You're offline. Connect to the internet and send it again. Nothing you typed is lost.";
    if (err && err.status) return 'Something went wrong at our end. Wait a minute and send it again. Nothing you typed is lost.';
    return 'It did not go through. Check your internet and send it again. Nothing you typed is lost.';
  }

  var api = { DEVICES: DEVICES, FAULTS: FAULTS, PARTS: PARTS, SYMPTOMS: SYMPTOMS, WHEN: WHEN, REMOTE: REMOTE, find: find, plain: plain, labelsFor: labelsFor, keysFor: keysFor,
    canRemote: canRemote, phoneOk: phoneOk, last4: last4, check: check, reach: reach, payload: payload, placePhotos: placePhotos, picCount: picCount, lostPhotos: lostPhotos, sorry: sorry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.NeoRequest = api;
})(typeof window !== 'undefined' ? window : this);
