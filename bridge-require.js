/*
  bridge-require.js — the window's require(), built on window.neoBridge
  (preload.js). The page's FIRST script.

  Since security list #3 (Dec 2026) the app window has no Node. Many screens
  were written for the old window and ask, carefully guarded,
      var e = typeof require === 'function' ? require('electron') : null;
      if (e && e.ipcRenderer) …
  (the dev harness answers those with its own stub). This file answers them
  with the few things the bridge allows, so those screens keep working:
      require('electron')    → { ipcRenderer, shell.openExternal, clipboard.writeText, webFrame zoom }
      require('os')          → { hostname() }
      require('./package.json') → { version }
      require('fuse.js')     → window.Fuse (vendor/fuse)
  Anything else — fs, path, child_process, … — throws "Cannot find module",
  exactly what the guarded code already expects outside Electron. Nothing here
  can touch a file or start a program: it only forwards to the bridge, whose
  allowlists live in preload.js.

  It does nothing when require() already exists (an old window with Node, or
  the dev harness's stub) or when there is no bridge (a plain browser).
*/
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof window.require === 'function') return;
  var B = window.neoBridge;
  if (!B) return;

  // ipcRenderer.removeListener(channel, fn) needs the off() that on() returned.
  var offs = new Map(); // channel → Map(listener → [off, …])
  var ipcRenderer = {
    invoke: function () { return B.invoke.apply(null, arguments); },
    send: function () { B.send.apply(null, arguments); },
    on: function (channel, listener) {
      var off = B.on(channel, listener);
      var byFn = offs.get(channel) || new Map();
      offs.set(channel, byFn);
      var list = byFn.get(listener) || [];
      list.push(off);
      byFn.set(listener, list);
      return ipcRenderer;
    },
    removeListener: function (channel, listener) {
      var byFn = offs.get(channel);
      var list = byFn && byFn.get(listener);
      if (list && list.length) {
        list.pop()();
        if (!list.length) byFn.delete(listener);
      }
      return ipcRenderer;
    },
    // 1.24 — Neo Probe (probe-link.js): what a probe's bench run sends arrives
    // through the server, not from main.js. This hands it to the listeners the
    // page already has for those channels, exactly as main.js would ({} as the
    // event, then the payload). Only a bench run's live channels.
    emitLocal: function (channel, payload) {
      if (EMIT_LOCAL.indexOf(channel) === -1) return 0;
      var byFn = offs.get(channel);
      if (!byFn) return 0;
      var n = 0;
      Array.from(byFn.keys()).forEach(function (fn) {
        try { fn({}, payload); n++; } catch (e) { /* one listener's error stays its own */ }
      });
      return n;
    }
  };
  var EMIT_LOCAL = ['sys:diag-log', 'sys:diag-phase', 'sys:ram-update', 'sys:sensor-update', 'forge:log'];

  var electron = {
    ipcRenderer: ipcRenderer,
    // https only. window.open goes to main.js's setWindowOpenHandler, which
    // opens https links in the system browser and never in the app.
    shell: {
      openExternal: function (url) {
        var u = String(url || '');
        if (!/^https:\/\//i.test(u)) return Promise.reject(new Error('Only https links open outside the app.'));
        window.open(u, '_blank', 'noopener');
        return Promise.resolve();
      }
    },
    clipboard: {
      writeText: function (text) { B.invoke('sys:clipboard-write', String(text == null ? '' : text)).catch(function () {}); }
    },
    webFrame: {
      setZoomFactor: function (z) { B.setZoomFactor(z); },
      getZoomFactor: function () { return B.getZoomFactor(); }
    }
  };

  var modules = {
    'electron': function () { return electron; },
    'os': function () { return { hostname: function () { return B.hostname || ''; } }; },
    './package.json': function () { return { version: B.appVersion || '' }; },
    'fuse.js': function () { return window.Fuse; }
  };

  window.require = function (name) {
    var make = Object.prototype.hasOwnProperty.call(modules, name) ? modules[name] : null;
    var m = make ? make() : null;
    if (m) return m;
    var err = new Error("Cannot find module '" + name + "': the app window has no Node (use window.neoBridge).");
    err.code = 'MODULE_NOT_FOUND';
    throw err;
  };
})();
