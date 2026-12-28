// Neo OS 1.1.2 is one app on Neo Service's data folder: nothing only the separate Neo OS had may be lost.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { carry, NOTE } = require('../data-carry');

function pc(folders) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'carry-'));
  for (const [name, files] of Object.entries(folders)) for (const [f, body] of Object.entries(files)) {
    const p = path.join(root, name, f); fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
  }
  return { root, db: () => JSON.parse(fs.readFileSync(path.join(root, 'neo-qc', 'database', 'db.json'), 'utf8')), at: (...p) => path.join(root, ...p) };
}
const DB = 'database/db.json';

test('a PC with Neo Service only: nothing to do', () => {
  const p = pc({ 'neo-qc': { [DB]: { tickets: [{ id: 'a' }] } } });
  assert.strictEqual(carry(p.root).how, 'none');
  assert.strictEqual(p.db().tickets.length, 1);
});
test('a new PC: nothing to do', () => { assert.strictEqual(carry(pc({}).root).how, 'none'); });

test('a PC with the separate Neo OS only keeps everything, sign-in too', () => {
  const p = pc({ 'neo-os': { [DB]: { tickets: [{ id: 'a' }] }, 'Local Storage/x': 'session' }, 'neo-qc': { 'Preferences': '{}' } });
  assert.strictEqual(carry(p.root).how, 'moved');
  assert.strictEqual(p.db().tickets[0].id, 'a');
  assert.ok(fs.existsSync(p.at('neo-qc', 'Local Storage', 'x')));
  assert.strictEqual(carry(p.root).how, 'done');
});

test('both apps: unsent builds come over and are marked to be sent; the rest is untouched', () => {
  const p = pc({
    'neo-qc': { [DB]: { tickets: [
      { id: 'same', updatedAt: '2026-12-28T10:00:00Z', cloudSynced: true, v: 'service' },
      { id: 'older', updatedAt: '2026-12-01T10:00:00Z', cloudSynced: true, v: 'service' }], settings: { theme: 'dark' }, pendingQueueSends: ['z'] }, 'activity/queue.jsonl': '{"id":"1"}' },
    'neo-os': { [DB]: { tickets: [
      { id: 'same', updatedAt: '2026-12-20T10:00:00Z', uploadPending: true, v: 'os' },
      { id: 'older', updatedAt: '2026-12-28T10:00:00Z', cloudSynced: true, uploadPending: true, v: 'os' },
      { id: 'new', createdAt: '2026-12-28T10:00:00Z', v: 'os' },
      { id: 'sent', cloudSynced: true, v: 'os' }, { id: 't_mock1' }], settings: { theme: 'light' }, pendingQueueSends: ['new', 'gone'] }, 'activity/queue.jsonl': '{"id":"2"}\n' }
  });
  assert.deepStrictEqual(carry(p.root), { how: 'merged', builds: 2 });
  const d = p.db(), by = (id) => d.tickets.find((t) => t.id === id);
  assert.strictEqual(by('same').v, 'service');
  assert.strictEqual(by('older').v, 'os');
  assert.strictEqual(by('new').uploadPending, true);
  assert.ok(!by('sent') && !by('t_mock1'));
  assert.strictEqual(d.settings.theme, 'dark');
  assert.deepStrictEqual(d.pendingQueueSends, ['z', 'new']);
  assert.strictEqual(fs.readFileSync(p.at('neo-qc', 'activity', 'queue.jsonl'), 'utf8'), '{"id":"1"}\n{"id":"2"}\n');
  assert.ok(fs.existsSync(p.at('neo-os', NOTE)) && fs.existsSync(p.at('neo-os', DB)), 'the old folder stays');
  assert.strictEqual(carry(p.root).how, 'done');
  assert.strictEqual(p.db().tickets.length, 3);
});

test('an install cut short leaves the old folder moved aside: it is put back and used', () => {
  const p = pc({ 'neo-qc': { [DB]: { tickets: [] } }, 'neo-os.keep': { [DB]: { tickets: [{ id: 'new', createdAt: '2026-12-26T00:00:00Z' }] } } });
  assert.strictEqual(carry(p.root).builds, 1);
  assert.ok(fs.existsSync(p.at('neo-os', DB)) && !fs.existsSync(p.at('neo-os.keep')));
  assert.strictEqual(p.db().tickets[0].id, 'new');
});

test('a data file that cannot be read is never overwritten', () => {
  const p = pc({ 'neo-qc': { [DB]: '{broken' }, 'neo-os': { [DB]: { tickets: [{ id: 'new' }] } } });
  assert.strictEqual(carry(p.root).how, 'failed');
  assert.strictEqual(fs.readFileSync(p.at('neo-qc', DB), 'utf8'), '{broken');
  assert.ok(!fs.existsSync(p.at('neo-os', NOTE)), 'tried again next time');
});
