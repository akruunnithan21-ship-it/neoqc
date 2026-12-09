# Website vendor files

Third-party scripts the website (staff portal) serves itself. Until 9 Dec 2026
they came from cdn.jsdelivr.net, and the site's Content-Security-Policy allowed
any script from there. jsDelivr serves every npm package, so an injected
`<iframe srcdoc>` could load anyone's code with the page's rights (security
list #11). Now script-src is 'self' only.

| File | Source | SHA-256 |
|------|--------|---------|
| `supabase-js/supabase.js` | npm `@supabase/supabase-js@2.120.0` `dist/umd/supabase.js` (same file as the desktop app's `vendor/supabase-js`, see its README) | `41d8bb734a812c41b876a55beb410fe817b5f3910effa2c0cae5199efdd1e474` |
| `pdfjs/pdf.min.js` | npm `pdfjs-dist@3.11.174` `build/pdf.min.js` | `5b5799e6f8c680663207ac5b42ee14eed2a406fa7af48f50c154f0c0b1566946` |
| `pdfjs/pdf.worker.min.js` | npm `pdfjs-dist@3.11.174` `build/pdf.worker.min.js` | `feabdf309770ed24bba31a5467836cdc8cf639c705af27d52b585b041bb8527b` |

- pdfjs-dist 3.11.174 package integrity (package-lock.json):
  `sha512-TdTZPf1trZ8/UFu5Cx/GXB7GZM30LT+wWUNfsi6Bq8ePLnb+woNKtDymI2mxZYBpMbonNFqKmiz684DIfnd8dA==`.
  Both pdf.js files are byte-identical to what jsDelivr served for that version
  on 9 Dec 2026.
- pdf.js 3.x has CVE-2024-4367 (a malicious PDF runs script). The page turns it
  off with `isEvalSupported: false` (dashboard/app.js `qbExtractPdfText`), and
  the CSP has no 'unsafe-eval'. Upgrading pdf.js is security list #18.
- Licences: supabase-js MIT, pdf.js Apache-2.0 (the `LICENSE` file in each folder).

To update one: take a version that has been out for a week or more, check it
against the npm registry's integrity, copy the file unchanged, and update the
table above.
