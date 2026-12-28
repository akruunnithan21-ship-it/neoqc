/*
  release-feeds.js: the two update lists every Neo OS release carries. Run after the build: node dev/release-feeds.js 1.28.0
    neoos.yml   made by electron-builder. Neo OS 1.1.2 and later read it.
    latest.yml  the same file and the same installer, with a higher number: PCs still on Neo Service (1.27.1 and
                before) read this one and only take a number above their own. Raise it a little at every release.
  Release tag: neo-os-<version>. Files: the installer, its .blockmap, Neo-Probe-<version>.exe, neoos.yml, latest.yml.
*/
'use strict';
const fs = require('fs');
const path = require('path');

function bridge(neoos, label) {
  if (!/^1\.(2[89]|[3-9]\d|\d{3,})\.\d+$/.test(label)) throw new Error('The number for Neo Service PCs must be 1.28.0 or higher.');
  if (!/^version: \d+\.\d+\.\d+\r?$/m.test(neoos) || !/Neo-OS-Setup-/.test(neoos)) throw new Error('neoos.yml is not the one expected.');
  return neoos.replace(/^version: .*$/m, 'version: ' + label);
}
module.exports = { bridge };

if (require.main === module) {
  const dist = path.join(__dirname, '..', 'dist');
  fs.writeFileSync(path.join(dist, 'latest.yml'), bridge(fs.readFileSync(path.join(dist, 'neoos.yml'), 'utf8'), process.argv[2] || ''));
  console.log('latest.yml written as ' + process.argv[2]);
}
