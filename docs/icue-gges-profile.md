# ICUE Chatrooms engineering profile

**GGES 1.0.0 · Phase 3 media**  
Scope is authenticated Chatrooms, including private 1:1 DMs. The Support inbox, customer support chats, public chatbot, newsroom publishing, and HR use their existing contracts.

## Media contracts

| Use | Implemented contract |
| --- | --- |
| Ordinary JPEG photographs | The browser accepts up to 20 MiB, 24 megapixels, and 8192 pixels per side. It attempts WebP and uses JPEG where WebP encoding is unavailable. The longest edge steps from 1920 to 1600 to 1280 pixels if needed, with at most three qualities per size. Final bytes are capped at 500 KiB. |
| Screenshot and transparency | PNG and existing WebP attachments retain their source bytes and dimensions. The native server validates the container and decodes the image before publishing it. Animated still formats remain unsupported. |
| Send as original file | Keeps the source image bytes, including ICC, EXIF and any GPS data. The chooser discloses metadata retention. The original limit is 4 MiB, 16 megapixels and 8192 pixels per side. The authorized download returns those bytes. An optimized photo downloads as the optimized file that was sent. |
| Timeline thumbnail | A single verified WebP derivative per new still image, capped at 480 pixels and 60 KiB. The encoder reduces the edge for high-entropy images, preserving transparency. The preview and lightbox have separate checked requests. |
| MP4 | The existing 4 MiB, H.264/AAC and 30-second contract continues through the native transcoder. No new upload formats or storage provider. |
| Avatars | 256 × 256 pixels and 40 KiB is a proposed profile for a future Chatrooms avatar upload. Chatrooms currently has no avatar uploader. |

The browser renders oriented pixels into sRGB for optimized photographs. It removes private metadata and compares the decoded encoding against the input raster at the exact encoded resolution. The comparison samples 32 native-resolution rows. It checks mean RGB error and the fraction of pixels with large deviations. That metric describes compression at the delivered resolution. Resolution changes are reported separately. Small, already-clean JPEGs and existing WebP data avoid another lossy encode. The backend validates transmitted bytes independently, validates optimized metadata markers, fully decodes still images, then preserves the verified compressed bitstream. Canvas and decoder resources are released when work ends. Local draft previews use short-lived object URLs. Large JPEGs show their file tile immediately and receive an image preview after optimization.

One browser encoding job and at most two upload transfers run at a time. The preferred encoding path uses a worker. Browser capability failures can fall back to a single window encoder. The native server limits concurrent decoding, parallelism within the decoder, dimensions, allocation and execution time.

## Uploads, privacy and recovery

- One authenticated upload session binds a client UUID to the account, conversation, filename, format, byte count and SHA-256. Files transfer in at most four 1 MiB parts. Only the final part can be shorter. The accepted offset is durable, repeated parts must contain identical bytes, and finalization is leased. Small files use one part. Temporary bytes are held only in the private database until completion, cancellation or expiry.
- An hour of inactivity expires the writable transport lease. This moves managed Storage objects to review and can clear temporary database parts. A ready draft remains sendable while its exact objects are present and removal is unclaimed. Incomplete transfers reopen from the last retained offset. The expiry is separate from the proposed permanent-removal policy. The existing room cap is 200 MiB. New reservations include both managed variants, and each account can stage up to 32 MiB at once.
- The browser keeps prepared bytes and upload identity in IndexedDB under the account and conversation. WebKit can use an ArrayBuffer record when Blob storage is unavailable. Explicit logout and account switching clear the previous account's drafts even after leaving the Chatrooms route. Discovered membership removal clears drafts for the affected conversation. The editor retains Phase 1's conversation draft behavior.
- While files are processing or need attention, **Send without files** delivers the text or sticker and leaves the selected files in the composer. An unconfirmed attachment send or send without files keeps its exact payload and client ID for a reload in the same tab. Retrying that send does not wait for the file drafts to reload. A server rejection of unavailable files unlocks the composer so the sender can remove the unavailable file.
- Managed objects are written with upsert disabled. The manifest records the private `room-chat` bucket, full immutable key, Storage object ID and recorded version, byte size and SHA-256. The existing restrictive bucket policy denies direct browser access. Download and thumbnail requests recheck room or DM membership and object identity, then verify the bytes. They return private, no-store bytes with no signed or public URL.
- Removing an individual managed file retains its attachment and object identity. Its sender can Undo from the same message while the original is available and the room remains writable. A message that became empty when its only file was removed can be restored, including its unread behavior. Deleting a whole message keeps the media in recovery inventory and still erases the text. The ordinary timeline offers Undo for eligible file removals only.
- A conversation membership change leaves the attachment referenced for remaining participants. Replies store message IDs and can summarize currently visible attachments. They do not hold a second object. Edits of message text retain the original attachment links. Private DM administrators have the same membership requirements as other accounts.

## Inventory and guarded removal

| State | Evidence or action |
| --- | --- |
| Pending upload | The active transport or ready draft lease protects the manifest and any completed writes. |
| Referenced | A live attachment points to the original and thumbnail. |
| Abandoned | Cancellation or expiry left a managed object with a recorded identity. |
| Detached | A former attachment is retained with its original message link and detachment time. |
| Potential orphan | An object was observed without a trusted active reference, or the managed link disappeared. Historical observations and unknown identities remain protected. |
| Verified unused | A separate verification batch checked the trusted identity, live references, upload lease and holds. |
| Recovery hold | An explicit, audited hold is independent of retention. Release requires fresh verification and restarts inactivity. |
| Pending permanent removal | A durable token reserves the exact object after the worker repeats its checks. Restore, reuse and changes to holds are blocked while removal may be in flight. |
| Confirmed removal | Storage acknowledged the same object and the catalogue no longer contains its key. The actual reclaimed bytes are recorded once. An ambiguous result records zero bytes and remains under review. |

Inventory pages inspect up to 100 catalogue keys. Verification examines up to 25 managed candidates. The removal worker checks up to 10 records per invocation. Each path has a persisted cursor or claim. Room-scoped counters summarize registered bytes, including reserved manifests, and distinguish confirmed removal. Historical inventory is separately scoped. The application uses these registered-byte estimates for inventory telemetry. Ordinary loading and delivery never scan the Storage catalogue. Exact membership, file, manifest and catalogue lookups use their existing keys or the migration's indexes.

The existing Vault-authenticated HTTP worker accepts the separate `media_cleanup` steps `inventory`, `verify` and `remove`. No new schedule invokes them. A future operator and a future scheduler share the same single-object claim, check and acknowledgement flow. Before it calls the supported Storage removal API, a claim rechecks all applicable retention rules, live links, upload protection, recovery holds, provider identity and bucket versioning. Keys are never replaced by ICUE. A retry is bounded to five attempts. A missing object without an exact acknowledgement stays unconfirmed. [Supabase Storage delete API](https://supabase.com/docs/guides/storage/management/delete-objects)

**Proposed, inactive** · 24 hours from abandonment, 72 hours from verified orphan observation, seven days from detachment. The policy ships with permanent removal disabled and no eligibility cutoff. Enabling it requires explicit approval and an explicit earliest eligible upload date. It cannot make ambiguous historical objects eligible. Existing legacy file handling retains its original deletion queue and timing. The legacy job never removes a Phase 3 object.

## Local installation and verification

Phase 1 reply/reaction and Phase 2 DM/realtime migrations are prerequisites. Apply `20261208133212_room_chat_media_lifecycle.sql` in order after `20261208040158_room_chat_dm_receipts_realtime.sql`. Fresh installations use the generated `news-app/supabase/schema.sql`. The migration is additive to existing chat and attachment data. Deploy the native file function with the updated Chatrooms frontend when authorized. The Supabase Edge adapter retains the former still-image fallback and supports reading managed files and running the shared worker. Durable upload finalization needs the native FFmpeg adapter.

See [Phase 3 local verification](icue-chatrooms-phase3-verification.md) for the test results and measurements.
