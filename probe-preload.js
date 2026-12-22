/*
  probe-preload.js — the Neo Probe window's only way to main.js (1.24).
  Three things: read the probe's state (and hear when it changes), Continue in
  a case-port test (1.25), and "Stop and close". Nothing else is reachable
  from this window.
*/
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('neoProbe', {
  get: () => ipcRenderer.invoke('probe:get'),
  onState: (fn) => {
    if (typeof fn !== 'function') return () => {};
    const h = (_e, data) => { try { fn(data); } catch (e) { /* the page's own error */ } };
    ipcRenderer.on('probe:state', h);
    return () => ipcRenderer.removeListener('probe:state', h);
  },
  next: () => ipcRenderer.send('probe:continue'),
  quit: () => ipcRenderer.send('probe:quit')
});
