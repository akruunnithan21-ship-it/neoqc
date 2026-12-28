// Neo Service PCs find Neo OS through latest.yml; Neo OS itself through neoos.yml.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { bridge } = require('../dev/release-feeds');
const cfg = require('../electron-builder.json');
const YML = 'version: 1.1.2\nfiles:\n  - url: Neo-OS-Setup-1.1.2.exe\n    sha512: abc\n    size: 1\npath: Neo-OS-Setup-1.1.2.exe\nsha512: abc\n';

test('the bridge changes the number and nothing else', () => {
  assert.strictEqual(bridge(YML, '1.28.0'), YML.replace('version: 1.1.2', 'version: 1.28.0'));
});
test('a number Neo Service 1.27.1 would ignore is refused', () => {
  for (const v of ['1.1.2', '1.27.9', '1.27.1', '', '2']) assert.throws(() => bridge(YML, v), v);
});
test('the installer replaces Neo Service, and Neo OS reads its own list', () => {
  assert.strictEqual(cfg.appId, 'com.neotokyo.neoqc', 'the same app to Windows, or both stay installed');
  assert.strictEqual(require('../package.json').name, 'neo-qc', 'the uninstaller looks for this data folder');
  assert.strictEqual(cfg.productName, 'Neo OS');
  assert.strictEqual(cfg.publish.channel, 'neoos');
});
