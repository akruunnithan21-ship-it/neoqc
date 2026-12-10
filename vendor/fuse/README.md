# Fuse.js 7.4.2 for the app window

Apache-2.0 (see `LICENSE`). `app.js` uses Fuse for the fallback part lists
(assets/component-data). Until Dec 2026 it did `require('fuse.js')`; the app
window has no Node any more (security list #3), Fuse 7 ships only CommonJS and
ES-module builds, and ES modules do not load from file:// pages.

`fuse.js` here is a wrapper: it runs the UNCHANGED
`node_modules/fuse.js/dist/fuse.min.cjs` (SHA-256
`4112165bb6c247df5a856b8924842b7685437bac7d2b6af2c263d18f5735244e`) inside a
function that gives it its own `module`/`exports`, then sets `window.Fuse`.
`bridge-require.js` answers `require('fuse.js')` with `window.Fuse`.

To update: install the new fuse.js, rebuild this file the same way (header, the
new dist/fuse.min.cjs unchanged, `window.Fuse = module.exports`), and update the
hash above.
