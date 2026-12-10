# ICUE Newsroom Chatrooms verification

Local verification used disposable PostgreSQL and Supabase Auth, PostgREST, Storage and Realtime. The browser tests exercised the Newsroom Chatrooms route and native file function with synthetic accounts and recordings.

## Phase 2 completion matrix

| Requirement | Status | Evidence or limit |
| --- | --- | --- |
| Private one-to-one conversations and participant isolation | Complete and verified | Both participants reopened the same DM. An outside admin was denied timeline, file, receipt, broadcast and inbox access. |
| Persistent unread counts and separators | Complete and verified | The fresh and upgrade SQL suites checked unread state. Chrome confirmed badges and the unread separator after reload and navigation through earlier messages. |
| Monotonic read cursors and receipts | Complete and verified | SQL checked out-of-order receipts. Chrome showed Sent and Read across separate browser contexts. |
| Read status only in the active conversation | Complete and verified | Background and unfocused tabs left the cursor unchanged. Reading resumed in the visible, focused thread. |
| Throttled typing and automatic expiration | Complete and verified | Private broadcast reached only the peer, throttled during typing and expired. The application stores no typing rows. |
| Online, offline and unknown presence | Complete and verified | Chrome exercised connected, disconnected and uncertain DM presence. |
| Reconnect, missed events and deduplication | Complete and verified | Chrome caught up with three bounded delta requests for 120 missed changes. A lost response produced one authoritative message. |
| Multi-tab and multi-device synchronization | Complete and verified | Multiple tabs and independent browser contexts synchronized through actual Realtime. Physical devices remain untested. |
| Account switching and access revocation | Complete and verified | Browser and SQL tests denied revoked access and cleared the previous account's visible conversations. |
| Conversation-specific drafts | Complete and verified | Drafts survive navigation and reload in the same tab. Browser tests preserved text and the quote while recording. |
| Historical access for remaining authorized participants | Complete and verified | Role revocation denied the removed participant, while the partner kept readable history and media. This check covered access removal and archiving. |
| Bounded queries and scoped subscriptions | Partially implemented | Timeline reads and deltas use indexed 50-row pages. Chrome recorded one presence RPC, one bootstrap and one transient signal in a 25-second idle DM. Each signed-in tab uses one private inbox subscription. Bootstrap still returns the participant's full conversation list. |
| Responsive layouts, both themes and both languages | Complete and verified | Chrome exercised desktop and touch layouts in English and Vietnamese with light and dark themes. |

## Phase 3 completion matrix

| Requirement | Status | Evidence or limit |
| --- | --- | --- |
| Adaptive compression and thumbnails | Complete and verified | Chrome delivered a 498,856-byte WebP and WebKit a 465,333-byte JPEG from the same 12.54 MB photograph. Both displayed private thumbnails. |
| Orientation, transparency and screenshot legibility | Complete and verified | The regression used an EXIF-rotated photo, a transparent PNG and a small-text screenshot. The exact PNG bytes survived download. |
| Unnecessary sensitive image metadata | Partially implemented | Optimized JPEGs strip metadata. The durable path preserves native PNG and WebP bytes, including any metadata in those files. |
| Original-file option | Complete and verified | Browser checks covered the disclosure, EXIF preview and exact original-file downloads. |
| Immediate local previews | Complete and verified | File tiles appeared on selection and displayed local image previews before upload. Large JPEGs display their image after optimization. |
| Bounded compression and upload concurrency | Complete and verified | One photo encoder queues work and two transfers run at a time. Browser tests exercised parallel uploads while text delivery remained available. |
| Per-attachment progress, cancellation and retry | Complete and verified | Chrome and WebKit confirmed cancellation, progress and resumption at the acknowledged offset. |
| Durable sessions and interruption recovery | Complete and verified | Real Storage and PostgREST exercised reload, replayed upload parts and lost finalization responses. |
| Upload deduplication and idempotent submission | Complete and verified | Replaying a stable client ID produced one managed attachment and one message. Changing the bytes or frozen payload under the same ID was rejected. |
| Account-scoped attachment drafts | Complete and verified | Browser tests confirmed recovery on reload and purge on account change, sign-out or discovered loss of access. |
| Private storage and conversation authorization | Complete and verified | Checked downloads verified content and object identity. Outside accounts were denied, including admins outside private conversations. |
| Attachment references and lifecycle | Complete and verified | Real storage and SQL checks exercised attach, detach, Undo and a concurrent removal claim. |
| Protection of referenced, historical and recovery-held media | Complete and verified | Worker checks refused referenced and held objects. Unmanaged historical observations stayed guarded. |
| Abandoned, detached, potential orphan and verified-unused states | Complete and verified | SQL exercised the separate transitions and required recorded object identity for verification. |
| Bounded cleanup and physical deletion safeguards | Complete and verified | Local cleanup established the required lease, hold, reference and acknowledgement checks. Chrome's isolated worker run acknowledged 3,410,814 reclaimed bytes for the source and its thumbnail. |
| Persisted storage statistics | Complete and verified | SQL and the prior Phase 3 measurement exercised stored room counters and indexed candidate selection. [Phase 3 measurement](icue-chatrooms-phase3-verification.md) |
| Temporary browser resources | Complete and verified | A Chrome probe observed worker termination and five Blob URL releases across draft removal, submission, closing the lightbox and switching conversations. Native image-decoder memory remains unmeasured. |

The repository and disposable database ship with permanent removal disabled and no eligible-upload cutoff. The local removal regression explicitly enabled its disposable fixture and restored the disabled setting. No new schedule invokes the managed worker. Production policy state was outside this local check.

The user-facing room actions are archive and participant removal. Archiving preserves readable history. Removing a participant revokes that account's access without changing the media references for remaining participants. The browser exercised that behavior with a recording uploaded by the removed participant. Deleting a message is a conversation-wide action and uses the existing detachment and recovery rules.

## Corrections and Phase 4 behavior

- Text, stickers and quote references now persist per conversation in the same tab. Logout and discovered revocation remove the applicable drafts.
- The composer releases the microphone on Stop, Discard, navigation or permission loss. Preview remains local until Send voice message. The text draft and other attachments are preserved.
- Only voice-related replies and reactions were added to DMs. The existing participant feed carries their updates and remains independent of waveform and playback events.
- The voice message uses one managed attachment and the existing idempotent send. The microphone prefers Opus. The native verifier publishes one mono 40 kbps MP3, derives the 48 waveform values, and checkpoints verified bytes before writing to private Storage. The player requests audio after Play and manages one active resource per workspace.
- The mobile composer keeps its compact height with the microphone's 44-pixel touch target.

## Representative local measurements

The HTTP samples used macOS-synthesized speech and the same native verification path as the app. Encoded time includes probe, decode, mono MP3 encoding and waveform generation. Upload time ends at Storage finalization. Confirmation also includes the message RPC.

| Source recording | Source audio | Private stored file and first-play audio egress | Native verification and encoding | Upload | Confirmation |
| --- | ---: | ---: | ---: | ---: | ---: |
| 6.0 s WebM Opus | 31,860 B | 30,476 B | 201 ms | 285 ms | 296 ms |
| 15.0 s WebM Opus | 79,070 B | 75,476 B | 220 ms | 310 ms | 316 ms |
| 59.6 s WebM Opus | 311,527 B | 298,556 B | 422 ms | 597 ms | 604 ms |
| 59.6 s MP4 AAC | 315,668 B | 298,556 B | 362 ms | 508 ms | 514 ms |

The 59.6-second multipart requests contained 312,038 and 316,177 bytes respectively, including form overhead. One fresh send used three browser file requests and one message request. First playback added one file request. PostgreSQL recorded six application RPCs through confirmation and one for the checked download. Idle audio and pause/resume used zero additional file requests.

The Chrome and WebKit voice workflow measured 61–90 ms from Stop to preview. Deliberate playback started in 53–68 ms on desktop Chrome, 149–172 ms in Firefox, and 376 ms on the mobile WebKit retry. Successfully sending the 4–6 second clips took 394–400 ms on localhost. A separate upload took 1,668 ms with two deliberately lost acknowledgements, including a held request during conversation switching.

Chrome automatically stopped a one-minute capture at 59.7 seconds and submitted 299,036 stored bytes after an explicit upload cancellation and retry. Across 600 samples at 100 ms intervals, the page's JavaScript heap was 35.9 MB before recording, peaked at 48.7 MB, and measured 36.1 MB after preview. The isolated Node process sampled 178.6–179.5 MB RSS while verifying the 59.6-second Opus file. The AAC sample measured 183.9–189.8 MB. FFmpeg child RSS, full browser process memory and production bandwidth and latency remain unmeasured.

## Verification and rollout

- All 589 JavaScript tests, Newsroom lint and the production build passed. The Deno adapter passed type-checking and all four decoder tests. All 17 SQL suites passed on both a fresh database and an ordered upgrade, including an existing DM with legacy and managed attachments. Native FFmpeg fixtures covered WebM Opus, Ogg Opus, MP4 AAC, the size and duration boundaries, unsupported tracks and corrupt media. SQL covered upload ownership, role revocation, quotas and holds, replayed submission and reaction delivery without unread inflation.
- Local Supabase advisors reported 33 warnings on existing policies outside Chatrooms.
- Browser checks with Chrome 158 and WebKit 26.5 exercised rooms and DMs with separate authorized and unauthorized accounts, including cross-engine playback. WebKit recorded in its preferred WebM Opus format and through the AAC fallback. The checks covered microphone grant, simulated denial, missing hardware and permission interruption, preview, re-record, draft reload, conversation switches, lost upload and send responses, reaction and quote handling, playback retry, private Storage and attachment Undo. Mobile coverage used touch emulation. Installed Firefox reported version 161 through WebDriver BiDi, played the outputs from both Opus and AAC inputs, recorded WebM Opus, and sent a recording that Chrome played.
- Phase 1 and Phase 2 browser regressions passed. Phase 3's media matrix, parallel composer, durable recovery and cleanup suites passed in Chrome and WebKit. The initial regression runs required a compact mobile layout correction and reruns of two timing-sensitive browser checks.
- The app uses authenticated downloads with temporary local Blob URLs. Browser tests covered failed requests and fresh retries.
- Physical microphones, physical phones, and production traffic and billing were outside the local tests.

Apply the [Phase 4 migration](../news-app/supabase/migrations/20261209035131_room_chat_voice_messages.sql) after the Phase 3 media migration. Fresh installs use the [generated schema](../news-app/supabase/schema.sql). Voice requires the matching native file function and Chatrooms frontend. The [engineering profile](icue-gges-profile.md) and [roadmap](authenticated-chatrooms.md#chatrooms-roadmap) record the pilot contracts and release order.

## Changed files

| Area | Files |
| --- | --- |
| Chatrooms route and styles | [ChatRooms.jsx](../news-app/src/pages/ChatRooms.jsx), [ChatRooms.css](../news-app/src/pages/ChatRooms.css) |
| Composer and timeline | [RoomComposer.jsx](../news-app/src/components/RoomComposer.jsx), [RoomMessage.jsx](../news-app/src/components/RoomMessage.jsx), [RoomQuote.jsx](../news-app/src/components/RoomQuote.jsx), [roomTimeline.js](../news-app/src/lib/roomTimeline.js), [roomChatCopy.js](../news-app/src/lib/roomChatCopy.js) |
| Recording and playback | [RoomVoiceComposer.jsx](../news-app/src/components/RoomVoiceComposer.jsx), [RoomVoicePlayer.jsx](../news-app/src/components/RoomVoicePlayer.jsx), [useRoomVoiceRecording.js](../news-app/src/hooks/useRoomVoiceRecording.js), [roomVoicePlayback.js](../news-app/src/lib/roomVoicePlayback.js) |
| Durable drafts and upload pipeline | [useRoomAttachments.js](../news-app/src/hooks/useRoomAttachments.js), [roomAttachmentDrafts.js](../news-app/src/lib/roomAttachmentDrafts.js), [roomImageOptimization.js](../news-app/src/lib/roomImageOptimization.js) |
| Native file service and shared handler | [room-chat-files.mjs](../netlify/functions/room-chat-files.mjs), [room-media.mjs](../netlify/functions/lib/room-media.mjs), [handler.mjs](../news-app/supabase/functions/room-chat-files/handler.mjs), [voiceFormat.mjs](../news-app/supabase/functions/room-chat-files/voiceFormat.mjs) |
| Database and test coverage | [Voice migration](../news-app/supabase/migrations/20261209035131_room_chat_voice_messages.sql), [generated schema](../news-app/supabase/schema.sql), [SQL voice tests](../news-app/supabase/tests/room_voice_messages.sql), [database test runner](../scripts/test-newsroom-database.mjs), [native media tests](../tests/security/room-native-media.test.mjs) |
| Documentation | This report, the [engineering profile](icue-gges-profile.md) and [Chatrooms roadmap](authenticated-chatrooms.md#chatrooms-roadmap) |
