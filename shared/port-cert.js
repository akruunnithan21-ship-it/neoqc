/*
  shared/port-cert.js — one case port, tested by hand (1.25).

  Someone at the PC unplugs the test drive, presses Continue and plugs it into
  one front port; Windows must show a new device there, give it a drive letter,
  and carry 48 MB out and back. Headphone and microphone jacks: Windows must
  report the plug.

  These rules used to live inside app.js. Neo Probe (phase 3) runs the same
  test on a customer's PC with the steps on its own screen, so they are here
  once: app.js (this PC) and probe-main.js (the probe's PC) both call run(),
  and both show describe(step).

  No screens and no Windows calls in here:
    run({
      port: { label, type }, passed: [{ label, socketKey }],
      snapshot(parts)  → Promise<data | null>     (port_test.ps1 -Mode snapshot)
      iotest(letter, mb) → Promise<{ ok, data, error }>   (-Mode iotest)
      waitContinue()   → Promise<true | false>    (false = cancelled, timed out)
      step(s)          { n, of, kind, label, data, needsContinue, leftMs?, … }
      live()           → false once the test was cancelled or replaced
    }) → { passed, detail, socketKey, deviceName, panel, location, writeMBps, readMBps }
         or { cancelled: true }
*/
(function (global) {
  'use strict';

  var TYPES = {
    'usb-a': { name: 'USB-A', data: true },
    'usb-c': { name: 'USB-C', data: true },
    'headphone': { name: 'Headphone jack', data: false },
    'mic': { name: 'Microphone jack', data: false },
    'cardreader': { name: 'Card reader', data: true }
  };
  var PLUG_MS = 60000, LETTER_MS = 20000, POLL_MS = 600, IO_MB = 48;

  function isData(type) { return !!(TYPES[type] && TYPES[type].data); }

  function deviceKeys(snap) {
    var set = new Set();
    ((snap && snap.usbDevices) || []).forEach(function (d) { set.add(d.instanceId); });
    return set;
  }
  // The drive letter that was not there before the plug.
  function newLetter(snap, baseline) {
    var had = new Set(), letter = null;
    ((baseline && baseline.usbDisks) || []).forEach(function (d) { (d.driveLetters || []).forEach(function (l) { had.add(l); }); });
    ((snap && snap.usbDisks) || []).forEach(function (d) { (d.driveLetters || []).forEach(function (l) { if (!had.has(l)) letter = l; }); });
    return letter;
  }
  // What Windows' firmware table says about the socket (a hint, never a verdict:
  // desktop boards often leave front headers unmarked or mark them wrongly).
  function panelNote(dev) {
    if (!dev || !dev.panel || dev.panel === 'unknown') return '';
    if (dev.panel === 'back') return ' Windows lists this socket on the back panel — make sure the drive is in the front port.';
    return ' Windows lists this socket on the ' + dev.panel + ' panel.';
  }
  // "Port_#0002.Hub_#0001" → "port 2, hub 1"
  function socketName(location) {
    var m = String(location || '').match(/Port_#0*(\d+)\.Hub_#0*(\d+)/i);
    return m ? 'port ' + m[1] + ', hub ' + m[2] : (location || '?');
  }

  // The words for a step: plain text, the same on this PC and on the probe.
  function describe(s) {
    s = s || {};
    var of = s.of || (s.data === false ? 2 : 3);
    var out = { n: s.n || 1, of: of, title: '', text: '', pct: 0, needsContinue: !!s.needsContinue };
    var label = s.label || 'the port';
    if (s.kind === 'unplug') {
      out.title = s.data ? 'Unplug the test drive' : 'Unplug the headphones';
      out.text = s.data ? 'Make sure the test pendrive or SSD is not plugged in anywhere on the PC, then press Continue.'
        : 'Make sure nothing is plugged into ' + label + ', then press Continue.';
      out.pct = 10;
    } else if (s.kind === 'baseline') {
      out.title = 'Reading what is plugged in now';
      out.text = 'This takes a few seconds. Do not plug anything in yet.';
      out.pct = 25;
    } else if (s.kind === 'plug') {
      out.title = s.data ? 'Plug the test drive into ' + label + ' now' : 'Plug headphones into ' + label + ' now';
      out.text = 'Use that exact socket.';
      out.pct = 45;
    } else if (s.kind === 'letter') {
      out.title = 'Found ' + (s.device || 'a USB device');
      out.text = 'On ' + socketName(s.location) + '. Waiting for its drive letter.';
      out.pct = 60;
    } else if (s.kind === 'iotest') {
      out.title = 'Writing to the drive and reading it back';
      out.text = 'On ' + socketName(s.location) + ', drive ' + (s.letter || '?') + ':. Leave it plugged in.';
      out.pct = 75;
    }
    return out;
  }

  async function run(o) {
    var port = o.port || {};
    var label = String(port.label || 'the port');
    var data = isData(port.type);
    var others = o.passed || [];
    var live = o.live || function () { return true; };
    var now = o.now || Date.now;
    var sleep = o.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var plugMs = o.plugMs || PLUG_MS, letterMs = o.letterMs || LETTER_MS, pollMs = o.pollMs || POLL_MS;
    var CANCELLED = { cancelled: true };
    var info = {};
    var step = function (s) {
      if (!live() || !o.step) return;
      o.step(Object.assign({ of: data ? 3 : 2, label: label, data: data, needsContinue: false }, s));
    };
    var fail = function (detail) { return Object.assign({ passed: false, detail: detail }, info); };

    step({ n: 1, kind: 'unplug', needsContinue: true });
    var go = await o.waitContinue();
    if (go === false || !live()) return CANCELLED;

    step({ n: 1, kind: 'baseline' });
    var base = await o.snapshot(data ? 'devices,disks' : 'audio');
    if (!live()) return CANCELLED;
    if (!base) return fail('Could not read device list from Windows.');
    var had = deviceKeys(base);
    var hadAudio = new Set((base.audioEndpoints || []).map(function (a) { return a.instanceId; }));

    step({ n: 2, kind: 'plug', leftMs: plugMs });
    var until = now() + plugMs;
    while (now() < until) {
      await sleep(pollMs);
      if (!live()) return CANCELLED;
      var snap = await o.snapshot(data ? 'devices' : 'audio');
      if (!live()) return CANCELLED;
      if (!snap) continue;

      if (!data) {
        var plugged = (snap.audioEndpoints || []).filter(function (a) { return !hadAudio.has(a.instanceId); });
        if (!plugged.length) continue;
        info.deviceName = plugged[0].name;
        return Object.assign({ passed: true, detail: 'Jack detected the plug — Windows registered “' + plugged[0].name + '”.' }, info);
      }

      var fresh = (snap.usbDevices || []).filter(function (d) { return !had.has(d.instanceId); });
      if (!fresh.length) continue;
      var dev = fresh.find(function (d) { return !d.status || d.status === 'OK'; }) || fresh[0];
      var where = 'socket ' + (dev.location || '?');
      info.socketKey = dev.socketKey;
      info.deviceName = dev.busDesc || dev.name;
      info.panel = dev.panel || null;
      info.location = dev.location || null;

      if (dev.status && dev.status !== 'OK') {
        return fail('Windows saw a device on ' + where + ' but it did not start (' + dev.status + '). Check the front-panel USB header cable.');
      }
      var twin = others.find(function (p) { return p && p.socketKey && p.socketKey === dev.socketKey; });
      if (twin) {
        return fail('That is the same socket that passed as “' + twin.label + '”. Plug the drive into “' + label + '” and test again.');
      }

      // Which drive letter did it bring? That's what data goes through.
      // Mounting can lag the device by a few seconds, so wait for it.
      step({ n: 3, kind: 'letter', device: info.deviceName || null, location: info.location });
      var letter = null, letterUntil = now() + letterMs;
      while (!letter && now() < letterUntil) {
        var disks = await o.snapshot('disks');
        if (!live()) return CANCELLED;
        letter = newLetter(disks, base);
        if (!letter) await sleep(800);
      }
      if (!live()) return CANCELLED;
      if (!letter) {
        return fail('Device detected on ' + where + ' but Windows gave it no drive letter within ' + Math.round(letterMs / 1000) +
          ' s. Use a formatted pendrive; if it still has no letter, the port powers the device but data isn’t usable.');
      }

      step({ n: 3, kind: 'iotest', letter: letter, location: info.location });
      var io = await o.iotest(letter, IO_MB);
      if (!live()) return CANCELLED;
      if (!io || !io.ok || !io.data || !io.data.ok) {
        var err = (io && io.data && io.data.error) || (io && io.error) || 'I/O test failed';
        // A full test drive is the drive's fault, not the port's.
        if (/not enough space|disk is full|space on the disk/i.test(String(err))) {
          return fail('The port works (Windows saw the drive on ' + where + '), but the test drive is full, so no data could be written. Free at least 64 MB on it, or use another pendrive, and test this port again.');
        }
        return fail('Device appeared but data transfer failed: ' + err);
      }
      var d = io.data;
      info.writeMBps = d.writeMBps;
      info.readMBps = d.readMBps;
      return Object.assign({ passed: true,
        detail: 'Verified on ' + where + ' — wrote & read back ' + d.testedMB + ' MB intact · ' + d.writeMBps + ' MB/s write, ' + d.readMBps + ' MB/s read.' + panelNote(dev) }, info);
    }
    if (!live()) return CANCELLED;
    return fail(data
      ? 'Nothing appeared within ' + Math.round(plugMs / 1000) + ' s. This port is not delivering a working connection (check the internal header cable).'
      : 'No jack-detection event within ' + Math.round(plugMs / 1000) + ' s. Either the jack is not wired, or this audio driver does not report jack presence.');
  }

  var api = { run: run, describe: describe, TYPES: TYPES, isData: isData, socketName: socketName, newLetter: newLetter, panelNote: panelNote, IO_MB: IO_MB };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') global.NeoPortCert = api;
})(typeof window !== 'undefined' ? window : this);
