/*
  dev/quiet-build.js — the release build with little output (1.23; owner:
  "optimise build and tests for low token usage without making the output
  longer"). Same steps as `npm run build` (build-helper selector, then
  electron-builder with electron-builder.json); the full log goes to a file.

    node dev/quiet-build.js [--log <file>] [extra electron-builder args]
    npm run build:quiet

  Prints: one result line (time, version), each new installer file with its
  size, real warnings and errors (at most 10 lines), and the log's path. On a
  failure, the last 15 lines of the log instead. Run it in the clean
  worktree, as the release notes say (it builds whatever folder it is in).
*/
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.join(__dirname, '..');
var args = process.argv.slice(2);
var at = args.indexOf('--log');
var logPath = at === -1 ? path.join(ROOT, 'dist', 'build.log') : path.resolve(args[at + 1]);
var extra = at === -1 ? args : args.slice(0, at).concat(args.slice(at + 2));
var started = Date.now();
fs.mkdirSync(path.dirname(logPath), { recursive: true });
var log = fs.openSync(logPath, 'w');

function step(cmd, argv) {
  // The Windows shell needs a path with spaces in quotes (C:\Program Files\…).
  if (process.platform === 'win32' && /\s/.test(cmd) && !/^".*"$/.test(cmd)) cmd = '"' + cmd + '"';
  fs.writeSync(log, '\n$ ' + cmd + ' ' + argv.join(' ') + '\n');
  // One command line for the Windows shell (.cmd files need it); arguments are
  // quoted here, so Node's DEP0190 warning (args + shell) does not apply.
  var r = process.platform === 'win32'
    ? cp.spawnSync([cmd].concat(argv.map(function (a) { return /[\s"]/.test(a) ? '"' + String(a).replace(/"/g, '\\"') + '"' : a; })).join(' '), { cwd: ROOT, stdio: ['ignore', log, log], shell: true })
    : cp.spawnSync(cmd, argv, { cwd: ROOT, stdio: ['ignore', log, log] });
  return r.status === 0;
}

var builder = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');
var ok = step(process.execPath, [path.join(ROOT, 'build-helper.js'), 'selector']) &&
         step(builder, ['--config', 'electron-builder.json'].concat(extra));
fs.closeSync(log);

var text = fs.readFileSync(logPath, 'utf8');
var lines = text.split(/\r?\n/).map(function (l) { return l.replace(/\x1b\[[0-9;]*m/g, '').trimEnd(); }).filter(Boolean);
var secs = Math.round((Date.now() - started) / 1000);
var took = secs >= 60 ? Math.floor(secs / 60) + 'm' + (secs % 60) + 's' : secs + 's';
var version = '';
try { version = require(path.join(ROOT, 'package.json')).version; } catch (e) { version = '?'; }
var rel = path.relative(process.cwd(), logPath) || logPath;

if (!ok) {
  console.log('build: FAILED after ' + took + ' (' + version + '). Last lines (full log: ' + rel + '):');
  console.log(lines.slice(-15).map(function (l) { return '  ' + l.slice(0, 220); }).join('\n'));
  process.exit(1);
}
console.log('build: ok in ' + took + ' (' + version + ')');
var dist = path.join(ROOT, 'dist');
(fs.existsSync(dist) ? fs.readdirSync(dist) : []).forEach(function (f) {
  var p = path.join(dist, f), st = fs.statSync(p);
  if (!st.isFile() || st.mtimeMs < started || !/\.(exe|blockmap|yml|zip)$/i.test(f)) return;
  console.log('  ' + f + '  ' + (st.size >= 1048576 ? (st.size / 1048576).toFixed(1) + ' MB' : Math.round(st.size / 1024) + ' KB'));
});
// Real warnings only: electron-builder's routine notes are left in the log.
var NOISE = /duplicate dependency references|default Electron icon|author is missed|asar usage is disabled|description is missed|skipped macOS|DeprecationWarning/i;
var warn = lines.filter(function (l) { return /\b(error|warn(ing)?)\b|⨯/i.test(l) && !NOISE.test(l); }).slice(0, 10);
if (warn.length) console.log('warnings:\n' + warn.map(function (l) { return '  ' + l.slice(0, 220); }).join('\n'));
console.log('log: ' + rel);
