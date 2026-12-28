/*
  data-carry.js: Neo OS 1.0.0 to 1.1.1 was a separate app beside Neo Service, with its own data folder
  (%APPDATA%\\neo-os). From 1.1.2 there is one app, on Neo Service's folder (%APPDATA%\\neo-qc).
  At its first start this brings over what only the old folder has:
    - a PC that never had Neo Service: its builds, settings and sign-in;
    - otherwise: builds that never reached the server, and activity lines not sent yet.
  The old folder is left where it is, with a note in it, so this runs once.
*/
'use strict';
const fs = require('fs');
const path = require('path');

const NOTE = 'moved-to-one-app.json';
// The sign-in is in Local Storage. The database goes last: without it, all of this is tried again.
const KEEP = ['Local Storage', 'activity', 'dialog-folders.json', 'picked-tools.json', 'database'];
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const when = (t) => Date.parse((t && (t.updatedAt || t.createdAt)) || '') || 0;
// Never uploaded, or its last upload failed. The sample builds (t_mock…) are not anyone's work.
const waiting = (t) => !!t && !!t.id && !/^t_mock/.test(String(t.id)) && (t.uploadPending === true || !t.cloudSynced);

// The builds `from` has that must not be lost, put into `into`. Returns how many.
function carryBuilds(from, into) {
  let n = 0;
  if (!Array.isArray(into.tickets)) into.tickets = [];
  (Array.isArray(from.tickets) ? from.tickets : []).filter(waiting).forEach((t) => {
    const i = into.tickets.findIndex((x) => x && x.id === t.id);
    if (i !== -1 && when(into.tickets[i]) >= when(t)) return;
    const copy = Object.assign({}, t, { uploadPending: true });   // sent by the next sync
    if (i === -1) into.tickets.push(copy); else into.tickets[i] = copy;
    n++;
  });
  const ids = (Array.isArray(from.pendingQueueSends) ? from.pendingQueueSends : []).filter((id) => into.tickets.some((t) => t && t.id === id));
  if (ids.length) into.pendingQueueSends = Array.from(new Set([].concat(into.pendingQueueSends || [], ids)));
  return n;
}

// Returns { how: 'none' | 'done' | 'moved' | 'merged' | 'failed', builds }. Never throws: Neo OS must open.
function carry(appData, log) {
  const L = log || { info() {}, warn() {} };
  const old = path.join(appData, 'neo-os'), now = path.join(appData, 'neo-qc');
  const oldDb = path.join(old, 'database', 'db.json'), nowDb = path.join(now, 'database', 'db.json');
  try {
    // The installer moves the old folder aside while the old app is removed. Cut short there: put it back.
    if (!fs.existsSync(old) && fs.existsSync(old + '.keep')) fs.renameSync(old + '.keep', old);
    if (!fs.existsSync(oldDb)) return { how: 'none', builds: 0 };
    if (fs.existsSync(path.join(old, NOTE))) return { how: 'done', builds: 0 };
    if (!fs.existsSync(nowDb)) {   // Windows may show the folder already: Electron makes it before this runs
      KEEP.forEach((f) => { if (fs.existsSync(path.join(old, f))) fs.cpSync(path.join(old, f), path.join(now, f), { recursive: true, force: true }); });
      fs.writeFileSync(path.join(old, NOTE), JSON.stringify({ at: new Date().toISOString(), all: true }));
      L.info('[carry] everything came over from the old Neo OS');
      return { how: 'moved', builds: 0 };
    }
    let builds = 0;
    const from = json(oldDb);
    if (from) {
      const into = json(nowDb);
      if (!into) { L.warn('[carry] this PC\'s own data could not be read; nothing changed'); return { how: 'failed', builds: 0 }; }
      builds = carryBuilds(from, into);
      if (builds) {
        fs.copyFileSync(nowDb, nowDb + '.before-one-app');
        fs.writeFileSync(nowDb + '.new', JSON.stringify(into, null, 2));
        fs.renameSync(nowDb + '.new', nowDb);
      }
    } else { L.warn('[carry] the old Neo OS data could not be read'); return { how: 'failed', builds: 0 }; }
    let lines = '';
    try { lines = fs.readFileSync(path.join(old, 'activity', 'queue.jsonl'), 'utf8').trim(); } catch (e) { /* none */ }
    if (lines) {
      fs.mkdirSync(path.join(now, 'activity'), { recursive: true });
      const q = path.join(now, 'activity', 'queue.jsonl');
      let has = ''; try { has = fs.readFileSync(q, 'utf8'); } catch (e) { /* none yet */ }
      fs.writeFileSync(q, has + (has && !has.endsWith('\n') ? '\n' : '') + lines + '\n');
    }
    fs.writeFileSync(path.join(old, NOTE), JSON.stringify({ at: new Date().toISOString(), builds }));
    L.info('[carry] brought over from the old Neo OS: ' + builds + ' build(s)');
    return { how: 'merged', builds };
  } catch (e) {
    L.warn('[carry] ' + (e && e.message));
    return { how: 'failed', builds: 0 };
  }
}

module.exports = { carry, carryBuilds, NOTE };
