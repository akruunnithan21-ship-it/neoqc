/*
  web-preload.js: the only way the website's pages (erp.neotokyo.in, shown inside the Neo OS window)
  reach Neo OS. They can open another Neo OS screen, use the window buttons and say the person picked
  another theme, colour or loading screen. They get no files, no session and no answer back. web-main.js checks each call.
*/
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('NeoApp', {
  open: (id) => ipcRenderer.send('neoweb:open', String(id)),
  win: (action) => ipcRenderer.send('neoweb:window', String(action)),
  look: (l) => ipcRenderer.send('neoweb:look', { theme: String((l && l.theme) || ''), accent: String((l && l.accent) || ''), loading: String((l && l.loading) || '') })
});
