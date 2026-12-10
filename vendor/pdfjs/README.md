# pdf.js 3.11.174 (browser build) for the app window

Apache-2.0 (see `LICENSE`). Security list #3 (Dec 2026): the app window has no
Node any more, so it can no longer `require('pdfjs-dist/legacy/build/pdf.js')`.
`invoice-ocr.js` renders scanned invoice pages with this browser build instead.

| File | Source | SHA-256 |
|------|--------|---------|
| `pdf.min.js` | npm `pdfjs-dist@3.11.174` `build/pdf.min.js` | `5b5799e6f8c680663207ac5b42ee14eed2a406fa7af48f50c154f0c0b1566946` |
| `pdf.worker.min.js` | npm `pdfjs-dist@3.11.174` `build/pdf.worker.min.js` | `feabdf309770ed24bba31a5467836cdc8cf639c705af27d52b585b041bb8527b` |

The same files as the website's `dashboard/vendor/pdfjs/` and the installed
`node_modules/pdfjs-dist` (package integrity in package-lock.json). CVE-2024-4367
stays off: `isEvalSupported: false` at every `getDocument`. Upgrading pdf.js is
security list #18.
