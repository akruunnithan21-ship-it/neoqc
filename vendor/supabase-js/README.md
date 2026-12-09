# supabase-js 2.120.0

The Supabase client, MIT licence (see `LICENSE`).

- Source: npm `@supabase/supabase-js@2.120.0` (published 30 Nov 2026 with a
  provenance attestation), `dist/umd/supabase.js` copied unchanged.
- Package integrity (matches the npm registry):
  `sha512-OYTEJXaNElU3rx1lyIIsaA2kiGGN0yKDCWRhoYfL528hHyHAjiHaQw8Hulte+xRTaUkYLOCs2USyaGiL9xgRlA==`
- `supabase.js` SHA-256:
  `41d8bb734a812c41b876a55beb410fe817b5f3910effa2c0cae5199efdd1e474`
- It is the same code jsDelivr served for `@supabase/supabase-js@2` on 9 Dec 2026
  (jsDelivr only adds a comment header).
- Added 9 Dec 2026 (security list #1) with the owner's approval.

Loaded by `index.html` as a plain script (it defines the global `supabase`).
Before, the window downloaded "the newest 2.x" from jsDelivr on every start: a
bad release or a CDN problem would have run with full access to the shop PC.
Now nothing is fetched at run time, and the window's CSP allows scripts only
from the app's own files.

To update: pick a version that has been out for a week or more, `npm pack` it,
check the integrity against `npm view @supabase/supabase-js@X dist.integrity`,
copy `dist/umd/supabase.js`, and update this file.
