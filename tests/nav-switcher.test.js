// The module switcher: its files are on the page in the right order, the bridge lets its list through, and it names only screens this app has.
const fs = require('fs'), path = require('path'), assert = require('assert'), ROOT = path.join(__dirname, '..'), read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const page = read('index.html'), shell = read('shell.js'), nav = read('neo-nav.js');
assert.ok(page.includes('href="neo-nav.css"'), 'its styles are on the page');
assert.ok(page.indexOf('src="shell.js"') > 0 && page.indexOf('src="shell.js"') < page.indexOf('src="neo-nav.js"'), 'shell.js (NeoNavHost) comes first');
assert.ok(/EVENTS = new Set\(\[[\s\S]*?'web:modules'[\s\S]*?\]\)/.test(read('preload.js')), 'the page may hear web:modules');
assert.ok(read('web-main.js').includes("send('web:modules'") && read('app.js').includes("ipcRenderer.on('web:modules'"), 'sent and heard');
const what = [...(/NAV_WHAT = \{([^}]+)\}/.exec(shell) || [])[1].matchAll(/(\w+): '/g)].map((m) => m[1]), reg = [...read('modules.js').matchAll(/\{ id: '(\w+)'/g)].map((m) => m[1]);
assert.ok(what.length >= 6); what.forEach((id) => { assert.ok(reg.includes(id), id + ' is a screen of this app'); assert.ok(new RegExp('\\b' + (id === 'builds' ? 'qc' : id) + ': \\[').test(nav), id + ' has its icon and colour'); });
assert.ok(!/Neo Service|https?:\/\/(?!www\.w3\.org)/.test(nav), 'no old name and no address in it');
console.log('module switcher: ' + what.length + ' screens');
