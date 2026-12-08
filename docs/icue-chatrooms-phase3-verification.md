# ICUE Chatrooms Phase 3 local verification

The tests used disposable Supabase Auth, PostgREST, Realtime, PostgreSQL 17 and Storage, with the actual newsroom route and native file function on localhost. The browsers used DOM, computed-style and API assertions. Synthetic attachments and accounts were confined to the test stack.

## Results

| Check | Result |
| --- | --- |
| Repository tests | `npm test` passed 583 tests, including five new focused media tests. Newsroom lint and generated-schema verification passed. |
| Database upgrade | 16 SQL suites passed for a fresh schema and the same 16 passed for the migration replay. The upgrade preserved an existing DM, its read state, and its legacy attachment. |
| Build and Edge | The newsroom Vite build passed. Deno type-check and the existing ImageMagick sanitizer tests passed. The site used the native file function for the durable upload tests. |
| Browser matrix | Chrome 158 and WebKit 26.5 each passed desktop and mobile emulation in English and Vietnamese, in light and dark mode, with reduced motion. Checks covered the compact composer, photo selection, per-file errors, a stable thumbnail, fullscreen lightbox, and attachment-only rendering. |
| Transfer and permissions | Both engines passed cancellation, reload, resume at 1 MiB, a lost part response, a lost finalization response, a lost message response, exact PNG and transparency downloads, an EXIF-rotated preview, account switching and draft removal. A non-member admin was denied. Revocation denied the removed reader while the remaining participant kept access. The SQL suite also revoked uploader access after the finalization lease had been acquired. |
| Recovery and cleanup | Undo restored the original object ID and preserved DM unread arithmetic. A removal claim in a separate transaction blocked restore. The local worker confirmed 3,389,832 reclaimed bytes for the source and 20,982 for its thumbnail through the real Storage API. Tests also covered a holds check, object-version mismatch, and ambiguous provider results. The local policy was returned to disabled. |
| Phase 1 and 2 | The earlier browser suites passed again for layout, draft and scroll behavior, replies and reactions, DM receipts, Realtime and reconnect, and the Support inbox Open/Resolved filters, availability, and visitor permissions. |
| Database advisors | The local security and performance advisors reported no warnings on the new media objects. They reported 33 warnings on existing RLS policy patterns outside the new subsystem. |

Initial browser runs exposed WebKit worker codec and IndexedDB Blob limitations. The final passes used a window encoder fallback and durable ArrayBuffer records where needed. The test harness was also corrected to allow same-origin Blob image requests and to replay exact multipart bytes when WebKit's interception exposed only the multipart headers.

## Local measurements

The photo fixture was a 12,540,673-byte, 5000 × 3864 progressive JPEG with an EXIF orientation and GPS tag. The screenshot PNG used small text and fine lines. A separate 3,389,832-byte RGBA PNG exercised four-part uploads. Tests checked the original PNG bytes exactly and checked that the optimized JPG/WebP no longer contained the source metadata.

| Measurement | Chrome | WebKit |
| --- | ---: | ---: |
| Optimized photograph | 498,856 B WebP, 1484 × 1920 | 465,333 B JPEG, 989 × 1280 |
| Photograph bytes saved | 96.0% | 96.3% |
| Encoder time, separate single-file sample | 1.52 s | 1.77 s |
| Mean RGB error on an equal-resolution comparison, out of 255 | 2.80 | 2.58 |
| Local completion for photo, screenshot and rejected file | 1.86 s | 2.61 s |
| Text send through local delivery while two files were in progress | 114 ms | 67 ms |
| Stored bytes for final photo, screenshot and both thumbnails | 753,716 B | 720,789 B |
| Estimated first-view image egress with just the two thumbnails | 69,140 B | 69,736 B |
| JS heap before selection and after the files settled | 34.6 MB to 41.8 MB | Unavailable in this engine |

The thumbnail estimate is approximately 90% less than fetching both sent files for their first display. A full-size view or download adds the file bytes. The timings are local single-run measurements. The concurrent UI run included a controlled 350 ms delay on session creation. Both successful uploads in each engine completed. One malformed file per engine was intentionally rejected, and simulated response losses were recovered. A production failure rate needs a larger sample under production traffic.

PostgreSQL `pg_stat_statements` measured five application RPCs for the one-part PNG and eight for the four-part PNG. The sequence is session creation, one write per part, finalization claim, manifest reservation and completion. These counts exclude Storage's internal queries and independent room polling. The screenshot took 243 ms end to end without an artificial delay, including 206 ms for finalization. The RGBA PNG took 1.15 s, including 880 ms for validating it and making the private derivative. This part of the measurement used HTTP against the local file function.

With 10,000 historical rows and 100 managed candidates, PostgreSQL used the partial verification index and read 25 IDs in 0.032 ms. The room summary used its primary-key scope index and returned in 0.017 ms. These are local query executions. They exclude worker checks, network latency and provider billing.

## Deployment boundary and remaining coverage

The ordered [media lifecycle migration](../news-app/supabase/migrations/20261208133212_room_chat_media_lifecycle.sql) follows the Phase 2 DM migration. The client and native file function use the migration's new RPCs. See the [ICUE GGES profile](icue-gges-profile.md) for the exact contract and disabled retention settings. Deployment, production load and egress billing, physical mobile Safari, and native browser/worker memory peaks were outside local verification. The browser heap figures are sampled JavaScript heap only. No automatic Phase 3 retention schedule is configured.

Changes are limited to the Chatrooms workspace, composer, message and media UI, scoped draft and uploader code, native and Edge file handlers, the additive migration and generated schema, test fixtures and the Chatrooms engineering documentation.

## December 9, 2026 local rerun

The ICUE main-site checkout already contained the media migration and lifecycle backend. The follow-up changed the composer and browser draft handling described in the [ICUE GGES profile](icue-gges-profile.md#uploads-privacy-and-recovery).

- `npm test` passed 587 JavaScript tests, including three new regressions, and completed newsroom lint and generated-schema verification. The fresh schema and the ordered upgrade each passed all 16 SQL suites, including the legacy DM and attachment fixture. Support alert migration reapplication also passed in each schema.
- Chrome 158 and WebKit 26.5 passed every desktop and mobile-emulation combination in English and Vietnamese, in both light and dark themes, with reduced motion. The runs covered valid and malformed files, concurrent transfers, stable thumbnails, the lightbox, exact-byte downloads, and an administrator outside a private conversation.
- Both browsers verified sending text in the same room with an upload still in flight, reusing the exact request and client ID after reload, recovering the draft after a server file rejection, and clearing raw IndexedDB records after signing out from the Support portal. The transfer rerun covered cancellation, resuming at the confirmed offset, lost responses after chunk, finalization and message operations, and access revocation with the other participant retaining access.
- The disposable Storage run confirmed receipt of removal for the original and thumbnail and verified that an active removal claim blocked restoration. The fixture reclaimed 3,410,814 bytes. The Phase 1 and Phase 2 Chrome regressions passed, including the Support inbox and private realtime behavior.

The first browser attempts encountered local harness setup failures. Reading JSON from `supabase status` and selecting the installed Chrome executable allowed the affected suites to finish. The durable transfer and malformed-file tests introduced failures deliberately to verify recovery.

| Repeat measurement | Chrome | WebKit |
| --- | ---: | ---: |
| 12,540,673 B JPEG after optimization | 498,856 B WebP (96.0% smaller) | 465,333 B JPEG (96.3% smaller) |
| Encode time and mean RGB error at delivered resolution | 1.44 s and 2.80 / 255 | 1.75 s and 2.58 / 255 |
| Same-room text delivery with an upload paused | 83–94 ms | 74–76 ms |
| Referenced Storage bytes for the photo, screenshot and their thumbnails | 753,716 B | 720,789 B |
| Estimated first-view egress for the two thumbnails | 69,140 B | 69,736 B |

At 50 ms intervals, Chrome's page JavaScript heap measured 38.2 MB before selection, a sampled high of 42.9 MB across 36 samples, and 37.8 MB after the files settled. Browser-native buffers and worker memory need separate instrumentation. WebKit does not expose the page heap metric used here.

The one-part PNG completed in 205 ms with five application RPCs. The four-part transparent PNG completed in 1.07 s with eight. Both uploads succeeded in the measurement run. The local sample is too small to estimate production failure rates. With 10,000 historical records and 100 managed candidates, the partial verification index returned a batch of 25 in 0.025 ms. The indexed inventory query completed in 0.019 ms.

Physical mobile Safari, production traffic and billed egress remain unverified. The existing Phase 3 migration and native file handler are rollout prerequisites. The proposed permanent-removal windows remain disabled.
