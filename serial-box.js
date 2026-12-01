/*
  Neo Service 1.20 — the serial photo (owner, 1 Dec 2026).

  One box for a part's serial number: take or choose a clear photo, the serial is
  read out of it (serial-reader.js), and the person confirms it. Print that is
  hard to read: mark it on the photo, or type it twice and it is compared with
  what the photo shows. A second person can cross-check it without seeing it.

  NeoSerialBox
    panel(u)            → HTML: where the part stands (the RMA panel's Details)
    open(u, { onDone }) → the box for a part that exists; saves it
    capture(ctx)        → the box for a part being logged; resolves
                          { file, serial, method, again, note } or null
    cross(u, { onDone })→ the second person's check
    missing(u)          → true when the rule still holds this part back
*/
(function () {
  'use strict';

  function D() { return window.NeoQcData || null; }
  function U() { return window.NeoQcUI || null; }
  function R() { return window.NeoSerialReader || null; }
  function M() { return window.NeoSerialModel || null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(m, t) { if (typeof window.showToast === 'function') window.showToast(m, t || 'info'); }
  function errText(e) { var u = U(); return u && u.errText ? u.errText(e) : String((e && e.message) || e); }
  function trim(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function when(iso) { var u = U(); return u && u.fmtDateTime ? u.fmtDateTime(iso) : String(iso || ''); }
  function myEmail() { try { return String((typeof currentProfile !== 'undefined' && currentProfile && currentProfile.email) || '').toLowerCase(); } catch (e) { return ''; } }

  var HOW = { barcode: 'read from the barcode', text: 'read from the print', manual: 'typed twice by hand' };
  function missing(u) { return !!u && u.serial_rule === true && !u.serial_method && u.stage !== 'closed'; }

  // ── where the part stands ─────────────────────────────────────────────────
  function panel(u, may) {
    if (!u || (u.serial_rule === undefined && !u.serial_method)) return '';
    var act = function (a, label, cls) { return may ? '<button type="button" class="' + (cls || 'secondary-btn') + ' sv2-small" data-act="' + a + '">' + label + '</button>' : ''; };
    var head = '<h4 class="rma-sec-title">Serial number</h4>';
    if (u.serial_method === 'none') {
      return head + '<div class="sb-card is-ok"><div class="sb-card-m"><div class="sb-card-t">No serial number on this part</div><div class="sb-card-s">' + esc((u.serial_note || '') + (u.serial_by_name ? ' · ' + u.serial_by_name + ', ' + when(u.serial_at) : '')) + '</div></div><div class="sb-card-a">' + act('serial-photo', 'Change') + '</div></div>';
    }
    if (u.serial_method) {
      var cross = u.serial_cross_at ? '<span class="sb-tag ok">Cross-checked by ' + esc(u.serial_cross_name || u.serial_cross_by) + '</span>'
        : '<span class="sb-tag">Not cross-checked</span>';
      var mine = String(u.serial_by || '').toLowerCase() === myEmail();
      return head + '<div class="sb-card is-ok"><div class="sb-card-m"><div class="sb-sn">' + esc(u.serial || '') + '</div>' +
        '<div class="sb-card-s">' + esc((HOW[u.serial_method] || '') + (u.serial_by_name ? ' by ' + u.serial_by_name : '') + (u.serial_at ? ', ' + when(u.serial_at) : '')) + '</div>' + cross + '</div>' +
        '<div class="sb-card-a">' + (!u.serial_cross_at && !mine ? act('serial-cross', 'Cross-check') : '') + act('serial-photo', 'Change') + '</div></div>';
    }
    if (u.stage === 'closed') return '';
    return head + (u.serial_rule
      ? '<div class="sb-card is-need"><div class="sb-card-m"><div class="sb-card-t">A clear photo of the serial number is needed</div><div class="sb-card-s">Before it can go to the service centre. The serial is read from the photo.</div></div><div class="sb-card-a">' + act('serial-photo', 'Add the serial photo', 'primary-pink-btn') + '</div></div>'
      : '<div class="sb-card"><div class="sb-card-m"><div class="sb-card-t">No serial photo needed</div><div class="sb-card-s">This ticket was made before the rule, so it can move on without one.</div></div><div class="sb-card-a">' + act('serial-photo', 'Add one anyway') + '</div></div>');
  }

  // ── the box ───────────────────────────────────────────────────────────────
  // S: the state of the one box that is open.
  var S = null;
  function boxHtml() {
    return '<div class="sb" id="sb">' +
      '<div class="sb-left">' +
        '<div class="sb-drop" id="sb-drop" tabindex="0" role="group" aria-label="The photo of the serial number">' +
          '<div class="sb-empty" id="sb-empty"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5.500A1.500 1.500 0 0 1 5.500 4H8M16 4h2.500A1.500 1.500 0 0 1 20 5.500V8M20 16v2.500a1.500 1.500 0 0 1-1.500 1.500H16M8 20H5.500A1.500 1.500 0 0 1 4 18.500V16"/><path d="M7.500 9v6M10 9v6M12.500 9v6M14 9v6M16.500 9v6"/></svg>' +
            '<strong>Add a clear photo of the serial number</strong><span>Drop it here, paste it, or use the buttons below. Fill the photo with the label.</span></div>' +
          '<canvas id="sb-canvas" class="hidden"></canvas><video id="sb-video" class="hidden" muted playsinline></video>' +
          '<div class="sb-busy hidden" id="sb-busy"><i></i><span id="sb-step">Reading…</span></div>' +
        '</div>' +
        '<div class="sb-pick"><button type="button" class="secondary-btn sv2-small" data-sb="file">Choose a photo</button><button type="button" class="secondary-btn sv2-small" data-sb="cam">Use the webcam</button>' +
          '<button type="button" class="secondary-btn sv2-small hidden" data-sb="snap">Take the photo</button><button type="button" class="secondary-btn sv2-small hidden" data-sb="camoff">Close the webcam</button>' +
          '<button type="button" class="secondary-btn sv2-small hidden" data-sb="turn">Turn</button></div>' +
        '<input type="file" id="sb-file" accept="image/*" class="hidden">' +
        '<div class="sb-have hidden" id="sb-have"></div>' +
        '<p class="sb-hint" id="sb-hint"></p>' +
      '</div>' +
      '<div class="sb-right" id="sb-right" aria-live="polite"></div>' +
    '</div>';
  }
  function el(id) { return S && S.root ? S.root.querySelector('#' + id) : null; }
  function hide(id, v) { var e = el(id); if (e) e.classList.toggle('hidden', !!v); }
  function busy(text) { hide('sb-busy', !text); var s = el('sb-step'); if (s && text) s.textContent = text; setOk(); }
  function btn(a, v) { var e = S.root.querySelector('[data-sb="' + a + '"]'); if (e) e.classList.toggle('hidden', !v); }
  function setOk() {
    if (!S || !S.ok) return;
    var why = answer(true);
    S.ok.disabled = !!S.reading || !!S.saving || typeof why === 'string';
  }

  // What would be saved now: { serial, method, again, note } or the sentence
  // that says what is still missing. quiet = do not move the focus.
  function answer() {
    if (!S) return 'Closed.';
    if (!S.canvas && !S.mediaId) return 'Add a photo of the serial number first.';
    if (S.mode === 'none') {
      var note = trim((el('sb-why') || {}).value);
      return note.length < 4 ? 'Say why the part has no serial number.' : { method: 'none', note: note };
    }
    if (S.mode === 'manual') {
      var a = trim((el('sb-a') || {}).value), b = trim((el('sb-b') || {}).value), m = M();
      if (m.norm(a).length < 3) return 'Type the serial number.';
      if (!b) return 'Type it once more, reading the part again.';
      if (m.norm(a) !== m.norm(b)) return 'The two are not the same.';
      return { method: 'manual', serial: a, again: b };
    }
    var c = S.chosen;
    if (!c) return 'Choose the serial number, mark it on the photo, or type it.';
    if (c.method === 'text' && !S.looked && needsLook(c)) return 'Compare it with the part, then tick the box.';
    return { method: c.method, serial: c.serial };
  }
  function needsLook(c) { return !(S.read && S.read.sure && S.read.best === c && !(c.doubts || []).length); }

  function spell(c) {
    var v = String(c.serial), marks = {}, n = 0;
    (c.doubts || []).forEach(function (i) { marks[i] = 1; });
    return v.split('').map(function (ch) {
      var k = /[A-Za-z0-9]/.test(ch) ? n++ : -1;
      return k >= 0 && marks[k] ? '<mark title="Could be read two ways: check it on the part">' + esc(ch) + '</mark>' : esc(ch);
    }).join('');
  }
  function paintRight() {
    var host = el('sb-right');
    if (!host) return;
    var r = S.read, list = (r && r.candidates) || [], html = '';
    if (!S.canvas) {
      host.innerHTML = '<div class="sb-tips"><h4>A good photo</h4><ul><li>Close to the label, the serial in the middle.</li><li>Sharp: tap the label to focus, hold still.</li><li>No flash glare: tilt it a little.</li><li>The barcode in the photo too, when there is one.</li></ul></div>';
      setOk();
      return;
    }
    if (S.reading) { host.innerHTML = '<div class="sb-wait">Reading the photo…</div>'; setOk(); return; }
    if (S.error) html += '<div class="sb-warn">' + esc(S.error) + '</div>';
    if (S.mode === 'pick') {
      var c = S.chosen;
      if (c) {
        html += '<div class="sb-got ' + c.method + '"><div class="sb-k">' + (c.method === 'barcode' ? 'Read from the barcode' : 'Read from the print') + '</div><div class="sb-sn">' + spell(c) + '</div>' +
          '<div class="sb-why">' + esc(c.why.filter(function (w) { return w !== 'barcode' && w !== 'printed text'; }).join(' · ') || (c.method === 'barcode' ? c.format : 'Check it against the part')) + '</div></div>';
        if (c.method === 'text' && needsLook(c)) {
          html += '<label class="sb-look"><input type="checkbox" id="sb-look"' + (S.looked ? ' checked' : '') + '><span>I compared it with the part' + ((c.doubts || []).length ? '. The marked letters look alike (O and 0, I and 1, S and 5, B and 8).' : ', letter by letter.') + '</span></label>';
        }
      } else if (list.length) html += '<div class="sb-k">Which one is the serial number?</div>';
      else html += '<div class="sb-warn">No serial number was found in this photo. Draw a box around it on the photo, take a closer photo, or type it.</div>';
      var others = list.filter(function (x) { return x !== c; });
      if (others.length) {
        html += '<div class="sb-others"><div class="sb-k">' + (c ? 'Not this one?' : '') + '</div>' + others.slice(0, 5).map(function (x) {
          return '<button type="button" class="sb-cand" data-sb-cand="' + esc(x.norm) + '"><span class="sb-sn">' + esc(x.serial) + '</span><span>' + (x.method === 'barcode' ? 'Barcode' : 'Print') + '</span></button>';
        }).join('') + '</div>';
      }
    } else if (S.mode === 'manual') {
      html += '<div class="sb-k">Type it, reading the part</div>' +
        '<label class="ops-field"><span>Serial number</span><input type="text" id="sb-a" class="sb-in" maxlength="80" autocomplete="off" spellcheck="false" value="' + esc(S.typedA || '') + '"></label>' +
        '<label class="ops-field"><span>Once more, reading the part again</span><input type="text" id="sb-b" class="sb-in" maxlength="80" autocomplete="off" spellcheck="false" value="' + esc(S.typedB || '') + '"></label>' +
        '<div class="sb-comp" id="sb-comp"></div>';
    } else {
      html += '<div class="sb-k">This part has no serial number</div><label class="ops-field"><span>Why? (the sticker is gone, never had one…)</span><textarea id="sb-why" rows="2" maxlength="300">' + esc(S.noneWhy || '') + '</textarea></label>';
    }
    if (r && r.quality && r.quality.tips.length && !(S.chosen && S.chosen.method === 'barcode')) html += '<div class="sb-note">' + r.quality.tips.map(esc).join('<br>') + '</div>';
    if (r && r.history) html += r.history;
    html += '<div class="sb-ways">' +
      (S.mode !== 'pick' && list.length ? '<button type="button" class="sv-linkbtn" data-sb="pick">Back to what was read</button>' : '') +
      (S.mode !== 'manual' ? '<button type="button" class="sv-linkbtn" data-sb="manual">Type it myself</button>' : '') +
      (S.mode !== 'none' ? '<button type="button" class="sv-linkbtn" data-sb="none">There is no serial number on it</button>' : '') + '</div>';
    host.innerHTML = html;
    if (S.mode === 'manual') paintCompare();
    setOk();
  }
  // Typed against typed, and against what the photo shows.
  function paintCompare() {
    var host = el('sb-comp'), m = M();
    if (!host) return;
    var a = trim((el('sb-a') || {}).value), b = trim((el('sb-b') || {}).value), out = '';
    S.typedA = a; S.typedB = b;
    if (a && b && m.norm(a) !== m.norm(b)) {
      var d = m.compare(a, b);
      out += '<div class="sb-warn">The two are not the same' + (d.diffs.length ? ': look at character ' + d.diffs.map(function (i) { return i + 1; }).join(', ') : '') + '.</div>';
    } else if (a && b) out += '<div class="sb-good">Both are the same.</div>';
    if (m.norm(a).length >= 5 && S.read) {
      var c = m.checkTyped(a, S.read);
      if (c.state === 'match') out += '<div class="sb-good">The photo shows it too.</div>';
      else if (c.state === 'almost') out += '<div class="sb-warn">The photo reads <b>' + esc(c.with) + '</b>. Check character ' + c.diffs.map(function (i) { return i + 1; }).join(', ') + ' on the part: they look alike.</div>';
      else if (c.state === 'near') out += '<div class="sb-warn">The photo reads <b>' + esc(c.with) + '</b>, which is nearly the same. Check it on the part.</div>';
      else out += '<div class="sb-note">The photo could not confirm it, so ask someone else to cross-check it afterwards.</div>';
    }
    host.innerHTML = out;
    setOk();
  }

  // ── the photo on screen, with what was found ──────────────────────────────
  function draw(marquee) {
    var c = el('sb-canvas');
    if (!c || !S.canvas) return;
    var W = 620, H = 440, k = Math.min(W / S.canvas.width, H / S.canvas.height, 1.4);
    c.width = Math.round(S.canvas.width * k); c.height = Math.round(S.canvas.height * k);
    S.k = k;
    var x = c.getContext('2d');
    x.drawImage(S.canvas, 0, 0, c.width, c.height);
    var box = function (b, col, wide) { if (!b) return; x.lineWidth = wide; x.strokeStyle = col; x.strokeRect(b.x * k - 3, b.y * k - 3, b.w * k + 6, b.h * k + 6); };
    var cands = (S.read && S.read.candidates) || [];
    cands.forEach(function (d) { if (d !== S.chosen) box(d.box, 'rgba(255,255,255,0.75)', 1.5); });
    if (S.chosen && S.mode === 'pick') box(S.chosen.box, '#1fae6a', 3.5);
    if (marquee) { x.setLineDash([6, 4]); x.lineWidth = 2; x.strokeStyle = '#DA1A5D'; x.fillStyle = 'rgba(218,26,93,0.14)'; x.fillRect(marquee.x, marquee.y, marquee.w, marquee.h); x.strokeRect(marquee.x, marquee.y, marquee.w, marquee.h); x.setLineDash([]); }
  }
  function hint(t) { var h = el('sb-hint'); if (h) h.textContent = t || ''; }

  async function takePhoto(blob, opt) {
    var my = ++S.seq, s = S;
    opt = opt || {};
    closeCam();
    S.file = opt.mediaId ? null : blob; S.mediaId = opt.mediaId || null; S.uploaded = null;
    S.read = null; S.chosen = null; S.looked = false; S.mode = 'pick'; S.error = ''; S.reading = true;
    busy('Opening the photo…'); paintRight();
    try {
      var r = await R().read(blob, S.ctx, function (t) { if (S === s && s.seq === my) busy(t); });
      if (S !== s || s.seq !== my) return;
      S.canvas = r.canvas; S.read = r; S.chosen = r.best || null;
      if (!r.best && r.errors.length && !r.barcodes.length && !r.lines.length) S.error = r.errors[0];
    } catch (e) {
      if (S !== s || s.seq !== my) return;
      S.error = errText(e);
      try { var l = await R().load(blob); S.canvas = l.canvas; S.read = { candidates: [], lines: [], barcodes: [], quality: l.quality, errors: [] }; S.mode = 'manual'; }
      catch (e2) { S.canvas = null; S.file = null; S.mediaId = null; toast(S.error, 'error'); S.error = ''; }
      if (S !== s || s.seq !== my) return;
    }
    S.reading = false;
    busy('');
    hide('sb-empty', !!S.canvas); hide('sb-canvas', !S.canvas); btn('turn', !!S.canvas);
    hint(S.canvas ? 'Not right? Draw a box around the serial number on the photo.' : '');
    draw(); paintRight();
  }
  async function readMarked(rect) {
    var my = ++S.seq, s = S;
    S.reading = true; busy('Reading the part you marked…'); paintRight();
    try {
      var r = await R().readRegion(S.canvas, rect, S.ctx);
      if (S !== s || s.seq !== my) return;
      var old = (S.read && S.read.candidates) || [], merged = r.candidates.slice();
      old.forEach(function (c) { if (!merged.some(function (m) { return m.norm === c.norm; })) merged.push(c); });
      S.read = Object.assign({}, S.read, { candidates: merged.slice(0, 6), lines: r.lines.concat((S.read && S.read.lines) || []), barcodes: r.barcodes.concat((S.read && S.read.barcodes) || []), best: r.best, sure: r.sure });
      S.chosen = r.best || S.chosen; S.looked = false; S.mode = 'pick'; S.error = r.best ? '' : 'Nothing could be read there. Try a closer photo, or type it.';
    } catch (e) { if (S !== s || s.seq !== my) return; S.error = errText(e); }
    S.reading = false; busy(''); draw(); paintRight();
  }

  // ── webcam: it looks for a barcode while you aim ──────────────────────────
  async function openCam() {
    var s = S, v = el('sb-video');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('This PC can’t use a webcam here.', 'warning'); return; }
    try {
      var st = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, facingMode: 'environment' }, audio: false });
      if (S !== s) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
      S.stream = st; v.srcObject = st; await v.play();
    } catch (e) { toast(/denied|notallowed/i.test(String(e.name)) ? 'The camera is blocked for this app in Windows settings.' : /notfound/i.test(String(e.name)) ? 'No webcam was found on this PC.' : 'The webcam did not start.', 'warning'); return; }
    hide('sb-video', false); hide('sb-canvas', true); hide('sb-empty', true);
    btn('cam', false); btn('snap', true); btn('camoff', true); btn('turn', false);
    hint('Hold the label close to the camera. A barcode is picked up by itself.');
    var again = async function () {
      if (S !== s || !S.stream) return;
      try {
        var f = frame(v);
        if (f) {
          var codes = await R().barcodes(f, { quick: true });
          if (S !== s || !S.stream) return;
          var p = M().pick({ barcodes: codes, lines: [] }, Object.assign({ learned: R().learned() }, S.ctx));
          if (p.candidates.length) { snap(); return; }
        }
      } catch (e) { /* the next look may do better */ }
      s.camTimer = setTimeout(again, 450);
    };
    s.camTimer = setTimeout(again, 700);
  }
  function frame(v) {
    if (!v || !v.videoWidth) return null;
    var c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0);
    return c;
  }
  function snap() {
    var c = frame(el('sb-video'));
    if (!c) return;
    c.toBlob(function (b) { if (S && b) takePhoto(new File([b], 'serial-' + Date.now() + '.jpg', { type: 'image/jpeg' })); }, 'image/jpeg', 0.94);
  }
  function closeCam() {
    if (!S) return;
    clearTimeout(S.camTimer);
    if (S.stream) { S.stream.getTracks().forEach(function (t) { t.stop(); }); S.stream = null; }
    var v = el('sb-video'); if (v) v.srcObject = null;
    hide('sb-video', true); hide('sb-canvas', !S.canvas); hide('sb-empty', !!S.canvas);
    btn('cam', true); btn('snap', false); btn('camoff', false); btn('turn', !!S.canvas);
  }
  function turn() {
    if (!S.canvas || S.reading) return;
    var c = R().rotated(S.canvas, 90);
    c.toBlob(function (b) {
      if (!S || !b) return;
      var f = new File([b], (S.file && S.file.name) || 'serial.jpg', { type: 'image/jpeg' });
      takePhoto(f, {});
    }, 'image/jpeg', 0.95);
  }

  // ── wiring of one box ─────────────────────────────────────────────────────
  function bind(root) {
    S.root = root.querySelector('#sb');
    S.ok = root.querySelector('.ops-dialog-ok');
    S.root.addEventListener('click', function (e) {
      var cand = e.target.closest('[data-sb-cand]');
      if (cand) { var n = cand.getAttribute('data-sb-cand'); S.chosen = S.read.candidates.filter(function (c) { return c.norm === n; })[0] || null; S.looked = false; draw(); paintRight(); return; }
      var b = e.target.closest('[data-sb]');
      if (!b) return;
      var a = b.getAttribute('data-sb');
      if (a === 'file') el('sb-file').click();
      else if (a === 'cam') openCam();
      else if (a === 'snap') snap();
      else if (a === 'camoff') closeCam();
      else if (a === 'turn') turn();
      else if (a === 'pick' || a === 'manual' || a === 'none') { S.mode = a; if (a === 'manual' && S.chosen && !S.typedA) S.typedA = ''; draw(); paintRight(); var f = el(a === 'manual' ? 'sb-a' : 'sb-why'); if (f) f.focus(); }
      else if (a.indexOf('have:') === 0) useSaved(a.slice(5));
    });
    S.root.addEventListener('change', function (e) {
      if (e.target.id === 'sb-file') { var f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) takePhoto(f); }
      else if (e.target.id === 'sb-look') { S.looked = e.target.checked; setOk(); }
    });
    S.root.addEventListener('input', function (e) {
      if (e.target.id === 'sb-a' || e.target.id === 'sb-b') paintCompare();
      else if (e.target.id === 'sb-why') { S.noneWhy = e.target.value; setOk(); }
    });
    // A barcode scanner types and presses Enter: it fills a box, never saves.
    S.root.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || !e.target || e.target.tagName !== 'INPUT') return;
      e.preventDefault();
      if (e.target.id === 'sb-a' && el('sb-b')) el('sb-b').focus();
    });
    var drop = el('sb-drop');
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault(); drop.classList.remove('over');
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && /^image\//.test(f.type || 'image/')) takePhoto(f);
    });
    S.onPaste = function (e) {
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) if (/^image\//.test(items[i].type)) { var f = items[i].getAsFile(); if (f) { e.preventDefault(); takePhoto(f); return; } }
    };
    document.addEventListener('paste', S.onPaste);
    // mark the serial on the photo
    var cv = el('sb-canvas'), from = null;
    var at = function (e) { var r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height }; };
    var rect = function (a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }; };
    cv.addEventListener('pointerdown', function (e) { if (S.reading || !S.canvas) return; from = at(e); cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', function (e) { if (from) draw(rect(from, at(e))); });
    cv.addEventListener('pointerup', function (e) {
      if (!from) return;
      var m = rect(from, at(e)); from = null;
      if (m.w < 14 || m.h < 8) { draw(); return; }
      readMarked({ x: m.x / S.k, y: m.y / S.k, w: m.w / S.k, h: m.h / S.k });
    });
    cv.addEventListener('pointercancel', function () { from = null; draw(); });
    paintRight();
  }
  async function useSaved(id) {
    var row = (S.have || []).filter(function (m) { return String(m.id) === String(id); })[0], s = S;
    if (!row || !row.url) return;
    busy('Opening the photo…');
    try {
      var resp = await fetch(row.url);
      if (!resp.ok) throw new Error('The photo could not be opened.');
      var b = await resp.blob();
      if (S !== s) return;
      await takePhoto(b, { mediaId: row.id });
    } catch (e) { if (S === s) { busy(''); toast(errText(e), 'error'); } }
  }
  // Photos already on the part (and its ticket item): one may show the serial.
  async function loadSaved(u) {
    var s = S, d = D();
    try {
      var rows = await d.media({ caseId: u.id, itemId: u.service_item_id || undefined });
      if (S !== s) return;
      S.have = rows.filter(function (m) { return m.url && /\.(?:jpe?g|png|webp)$/i.test(String(m.path || '')) && (!m.from_item || m.role === 'serial_label'); })
        .sort(function (a, b) { return (b.role === 'serial_label' ? 1 : 0) - (a.role === 'serial_label' ? 1 : 0); }).slice(0, 6);
      var h = el('sb-have');
      if (!h || !S.have.length) return;
      h.classList.remove('hidden');
      h.innerHTML = '<span>Photos already on this ticket</span><div>' + S.have.map(function (m) { return '<button type="button" data-sb="have:' + esc(m.id) + '" title="Read the serial from this photo"><img src="' + esc(m.url) + '" alt="' + esc(m.role === 'serial_label' ? 'Serial number photo' : 'Photo') + '"></button>'; }).join('') + '</div>';
    } catch (e) { /* they can still add one */ }
  }

  function start(ctx) {
    if (S) return false;
    S = { ctx: ctx || {}, root: null, ok: null, seq: 0, mode: 'pick', canvas: null, file: null, mediaId: null, read: null, chosen: null, looked: false, reading: false, saving: false };
    return true;
  }
  function stop() {
    if (!S) return;
    closeCam();
    if (S.onPaste) document.removeEventListener('paste', S.onPaste);
    S.seq++;
    S = null;
  }
  async function show(title, sub, onOk) {
    var u = U();
    var node = document.createElement('div');
    node.innerHTML = boxHtml();
    try {
      return await u.dialog({ title: title, sub: sub, body: node, okText: 'Save the serial number', wide: true,
        onOpen: function (root) { root.closest('.ops-dialog-card').classList.add('sb-dialog'); bind(root); if (S.after) S.after(); },
        onOk: onOk });
    } finally {
      var card = document.querySelector('.ops-dialog-card.sb-dialog');
      if (card) card.classList.remove('sb-dialog');
      stop();
    }
  }
  function ctxOf(u) { return { brand: u.brand || '', kind: u.kind || '', modelName: [u.brand, u.model].filter(Boolean).join(' ') === '' ? '' : (u.model || ''), known: u.serial ? [u.serial] : [] }; }

  // A part that exists.
  async function open(u, opt) {
    opt = opt || {};
    if (!u || !D() || !U()) return;
    if (!R() || !M()) { toast('The serial reader is missing from this build.', 'error'); return; }
    if (!start(ctxOf(u))) return;
    S.after = function () { loadSaved(u); };
    var saved = null;
    await show('Serial number', (u.public_code || '') + ' · ' + [u.brand, u.model].filter(Boolean).join(' '), async function () {
      var a = answer();
      if (typeof a === 'string') return a;
      var s = S;
      S.saving = true; setOk();
      try {
        if (!S.mediaId && !S.uploaded) {
          busy('Saving the photo…');
          S.uploaded = await D().uploadMedia({ caseId: u.id, itemId: u.service_item_id || undefined, file: S.file, role: 'serial_label' });
          if (S !== s) return false;
        }
        busy('Saving the serial number…');
        saved = await D().setSerial(u.id, Object.assign({}, a, { mediaId: S.mediaId || (S.uploaded && S.uploaded.id) }));
      } catch (e) {
        if (S === s) { S.saving = false; busy(''); setOk(); }
        return errText(e);
      }
      if (S === s) { S.saving = false; busy(''); }
      return true;
    });
    if (saved) {
      if (R().forget) R().forget();
      toast(saved.serial_method === 'none' ? 'Recorded: no serial number on it.' : 'Serial number saved.', 'success');
      if (opt.onDone) opt.onDone(saved);
    }
  }
  // A part being logged: nothing is saved here.
  async function capture(ctx) {
    if (!U()) return null;
    if (!R() || !M()) { toast('The serial reader is missing from this build.', 'error'); return null; }
    if (!start(ctx)) return null;
    var out = null;
    await show('Serial number', [ctx.brand, ctx.modelName].filter(Boolean).join(' ') || 'New part', async function () {
      var a = answer();
      if (typeof a === 'string') return a;
      out = Object.assign({ file: S.file }, a);
      return true;
    });
    return out;
  }
  // The second person: shown the photo, never the serial.
  async function cross(u, opt) {
    opt = opt || {};
    var ui = U();
    if (!ui || !u) return;
    var done = false;
    var node = document.createElement('div');
    node.innerHTML = '<p class="cd-muted" style="margin-bottom:12px;">Read the serial number on the part itself and type it. It is compared with what is on record.</p>' +
      '<label class="ops-field"><span>Serial number on the part</span><input type="text" id="sb-cross" class="sb-in" maxlength="80" autocomplete="off" spellcheck="false"></label>';
    node.addEventListener('keydown', function (e) { if (e.key === 'Enter') e.preventDefault(); });
    await ui.dialog({ title: 'Cross-check the serial number', sub: (u.public_code || '') + ' · ' + [u.brand, u.model].filter(Boolean).join(' '), body: node, okText: 'Compare',
      onOk: async function (root) {
        var v = root.querySelector('#sb-cross').value;
        if (M().norm(v).length < 3) return 'Type the serial number you read on the part.';
        try {
          if (!(await D().crossSerial(u.id, v))) { done = true; return 'That is not what is on record. Read both again. If yours is right, use “Change” to correct it.'; }
        } catch (e) { return errText(e); }
        done = true;
        toast('Cross-checked: the same serial number.', 'success');
        return true;
      } });
    if (done && opt.onDone) opt.onDone();
  }

  window.NeoSerialBox = { panel: panel, open: open, capture: capture, cross: cross, missing: missing, HOW: HOW };
})();
