// The website and the apps must always name the same database, and the website's
// security headers must allow every address the apps accept.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { ALLOWED } = require('../server-address');

test('server.json and the website settings name the same database and key', () => {
  const shared = JSON.parse(read('dashboard/server.json'));
  const window = {};
  new Function('window', read('dashboard/tracker/config.js'))(window);
  assert.strictEqual(window.NEO_TRACKER_CONFIG.supabaseUrl, shared.url);
  assert.strictEqual(window.NEO_TRACKER_CONFIG.supabaseKey, shared.anonKey);
});

test('the website may connect to every allowed database address', () => {
  for (const f of ['deploy/nas/server.js', 'netlify.toml']) {
    const connect = /connect-src ('self'[^;]+);/.exec(read(f))[1].split(/\s+/);
    for (const url of ALLOWED) {
      assert.ok(connect.includes(url), f + ' ' + url);
      assert.ok(connect.includes(url.replace('https:', 'wss:')), f + ' wss ' + url);
    }
  }
});
