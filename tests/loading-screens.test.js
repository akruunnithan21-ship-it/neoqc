// The loading screens: every look can be drawn from files in this app, and the ERP window accepts the same names.
const fs = require('fs'), path = require('path'), assert = require('assert'), vm = require('vm'), ROOT = path.join(__dirname, '..'), read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const made = []; const el = () => ({ style: { setProperty(k, v) { made.push(v); } }, dataset: {}, classList: { add() {} }, appendChild() {}, querySelector: () => null, remove() {} });
const box = { document: { getElementById: () => null, createElement: () => { const e = el(); made.push(e); return e; }, head: el(), body: el() }, location: { href: 'file:///app/index.html' }, URL, setTimeout };
box.window = box; vm.runInNewContext(read('neo-loading.js'), box); const L = box.NeoLoading, ids = L.LOOKS.map((x) => x[0]);
const list = /const LOADS = (\[[^\]]+\])/.exec(read('web-main.js'))[1].replace(/'/g, '"');
assert.strictEqual(JSON.stringify(ids), JSON.stringify(JSON.parse(list)), 'web-main.js and neo-loading.js have the same looks');
for (const id of ids) {
  made.length = 0; const s = L.mount(null, id, { name: 'Neo <b>', base: 'loading/', art: 'loading/' }), html = s.el.innerHTML;
  assert.strictEqual(s.look, id); assert.ok(html.includes('class="nl-t"') && html.includes('Neo &lt;b&gt;'), id + ' has its line of text, and is escaped');
  const used = [...html.matchAll(/src="(loading\/[^"]+)"/g)].map((m) => m[1]).concat(made.filter((x) => typeof x === 'string').map((x) => x.replace(/^url\("file:\/\/\/app\/|"\)$/g, '')));
  assert.ok(used.length, id + ' has pictures'); for (const u of used) assert.ok(fs.existsSync(path.join(ROOT, u)), id + ' needs ' + u);
}
assert.strictEqual(L.pick('match', 'silk'), 'silk'); assert.strictEqual(L.pick('paper', 'silk'), 'paper'); assert.strictEqual(L.pick('', '../x'), 'board');
const page = read('index.html'); assert.ok(page.indexOf('id="splash-screen"') < page.indexOf('neo-loading.js') && page.indexOf('neo-loading.js') < page.indexOf('neo-splash.js'), 'drawn as soon as the page has it');
console.log('loading screens: ' + ids.length + ' looks, all files here');
