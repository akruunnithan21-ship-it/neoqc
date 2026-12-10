/*
  tests/run.js — every test, little output (1.23; owner: "optimise build and
  tests for low token usage without making the output longer").

    node tests/run.js                 every tests/*.test.js     (npm test)
    node tests/run.js invoice         only files whose name has "invoice"
    node tests/run.js --sql sql/service-v2.25.tests.sql [more.sql …]
                                      also those SQL test files, against a
                                      THROWAWAY PostgreSQL copy (PGPORT,
                                      PGDATABASE, PGUSER; PSQL = psql path)

  All passing → ONE line. A failure → its file name and its last 8 lines
  only. The test files are run 4 at a time; each still exits 1 on a failure.
*/
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.join(__dirname, '..');
var args = process.argv.slice(2);
var sqlAt = args.indexOf('--sql');
var sqlFiles = sqlAt === -1 ? [] : args.slice(sqlAt + 1);
var filter = (sqlAt === -1 ? args : args.slice(0, sqlAt)).join(' ').trim().toLowerCase();
var started = Date.now();

function tail(text, n) {
  return String(text || '').split(/\r?\n/).map(function (l) { return l.trimEnd(); }).filter(Boolean)
    .slice(-n).map(function (l) { return '  ' + (l.length > 200 ? l.slice(0, 197) + '…' : l); }).join('\n');
}

function runOne(file) {
  return new Promise(function (resolve) {
    var out = '';
    var child = cp.spawn(process.execPath, [file], { cwd: ROOT });
    child.stdout.on('data', function (d) { out += d; });
    child.stderr.on('data', function (d) { out += d; });
    child.on('close', function (code) { resolve({ file: file, ok: code === 0, out: out }); });
  });
}

async function runJs() {
  var dir = path.join(ROOT, 'tests');
  var files = fs.readdirSync(dir).filter(function (f) { return /\.test\.js$/.test(f) && (!filter || f.toLowerCase().indexOf(filter) !== -1); })
    .sort().map(function (f) { return path.join(dir, f); });
  var results = [], next = 0;
  async function worker() {
    while (next < files.length) results.push(await runOne(files[next++]));
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return results;
}

function runSql(file) {
  var psql = process.env.PSQL || (process.platform === 'win32' && fs.existsSync('C:/Program Files/PostgreSQL/18/bin/psql.exe')
    ? 'C:/Program Files/PostgreSQL/18/bin/psql.exe' : 'psql');
  var r = cp.spawnSync(psql, ['-q', '-X', '-v', 'ON_ERROR_STOP=1', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '-f', file],
    { cwd: ROOT, encoding: 'utf8' });
  var out = (r.stdout || '') + (r.stderr || '') + (r.error ? String(r.error.message) : '');
  return { file: file, ok: r.status === 0 && !/ERROR:|FAIL/.test(out), out: out };
}

(async function () {
  var results = await runJs();
  sqlFiles.forEach(function (f) { results.push(runSql(f)); });
  var bad = results.filter(function (r) { return !r.ok; });
  bad.forEach(function (r) { console.log('FAIL ' + path.relative(ROOT, r.file) + '\n' + tail(r.out, 8)); });
  var secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log('tests: ' + (results.length - bad.length) + '/' + results.length + ' ok' + (bad.length ? ', ' + bad.length + ' failed' : '') + ' in ' + secs + 's');
  process.exit(bad.length ? 1 : 0);
})();
