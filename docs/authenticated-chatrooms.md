# Authenticated ICUE chatrooms

Contact links open the public form at `/contact`. A separate Chatrooms navigation
item appears for signed-in accounts with an internal Chatrooms role. It opens
`/newsroom/chatrooms` in the selected language. The English landing site hands
both destinations to the Vietnamese host, where Chatrooms checks its own session
and room memberships. Signed-out users who open Chatrooms directly see the
sign-in screen. Customers can still open assigned rooms through the existing
Chatrooms links in the portal and team chat.

## Accounts and access

Every room request checks the signed-in account against `auth.users` and the
current database-owned `profiles.role`. Email must be confirmed; anonymous,
deleted and banned accounts are denied. Editable user metadata never grants a
role. Public signup continues to create a `customer`.

- The member commons admits explicitly assigned `member`, `author`, `manager`,
  `admin` and `owner` accounts. Customers cannot list or open it.
- Customers see only private rooms to which they have been added.
- Managers, admins and owners can create private rooms with multiple customers,
  add/remove participants, and archive/reopen their own assigned rooms. A
  privileged role alone does not expose another manager's private room.
- Removal revokes access to messages and downloads on subsequent requests.
  Archiving preserves readable history and stops new messages/uploads.
- New chat roles do not gain newsroom publishing, business-table or general
  Storage permissions. Existing author/admin access remains intact.

## Chat aliases

Internal accounts can set a chat alias in the sidebar's My Account panel. It
is shown in messages, the Members directory and direct messages, always with
the account's real full name in smaller text beside it, so colleagues can tell
who it is. The newsroom display name and author byline are unchanged.

- An alias is 2–40 characters, without line breaks or double spaces. It must
  differ, ignoring case, from every other alias and from other internal
  accounts' display names and full names, so it cannot impersonate a colleague.
- Setting, changing or removing an alias is allowed once every 30 days,
  enforced by `room_chat_set_alias` in the database. The panel asks for
  confirmation first and shows the next allowed date. Saving the same alias
  again does not use up the change.
- Aliases are stored in the locked-down `icue_rooms.aliases` table. Only
  current internal accounts show an alias; a demoted or banned account's alias
  stops appearing. Customers cannot set one.

## Direct messages

Internal accounts (`member`, `author`, `manager`, `admin`, `owner`) can open a
one-to-one conversation with another internal account from the Members
directory. Customers cannot start, receive or see direct messages.

- A DM is a `dm` room with exactly two participants. `icue_rooms.direct_rooms`
  holds one row per account pair, so either side reopening the conversation
  reaches the same room. Opening locks both accounts, which serializes
  concurrent opens.
- Only the two participants can read messages or download files. A privileged
  role grants nothing: managers cannot list a DM's participants, read its
  network records, add members or archive it, even in their own DMs.
- A DM is read-only when either side is no longer an active internal account
  (demoted, banned, unconfirmed or deleted). The demoted side loses access on
  its next request. The other side keeps its history but cannot send, edit,
  delete or upload. Restoring the role reopens the same conversation.
- Each account can open 30 new DMs per day. Existing DMs always reopen, and
  DMs do not count toward the room-creation limit.
- Messages, edits, uploads and downloads go through the same checked RPCs and
  media pipeline as rooms. Messages are protected by server-side access
  checks, not end-to-end encryption.
- DMs use the conversation sidebar and compact composer. Each participant has
  a persistent last-read cursor and unread count. The badge and separator track
  unread incoming messages. Old messages begin with no recorded receipt.
- Receipts advance when the leading unread messages enter the visible timeline
  in a focused, foreground thread. They never move backwards. When earlier
  unread messages are outside the loaded page, use the earlier-unread control
  to reach them. A sender sees Sent after the server confirms the message and
  Read when the peer's cursor passes it.
- Online and offline describe activity in this particular DM. Unknown covers
  an unconfirmed or interrupted connection. Multiple open tabs or devices have
  independent presence. Typing is throttled and expires after about six seconds.

Raw room tables are in the unexposed `icue_rooms` schema with RLS and revoked
browser access. Public RPC wrappers use invoker rights; checked private
implementations provide the only data path. Private files cannot be fetched
directly through public Storage or a guessed URL.

## Messages and interface

The chatrooms and the signed-in customer portal (saved support chats) share one
chat header in the newsroom's style. It has the site drawer, the ICUE brand with
a Chat badge, the app switcher, Chatrooms and Support chats navigation (plus the
Support inbox for admins, whose access the inbox itself still enforces), Main
Site and News links, the language switcher and sign-in/sign-out. Newsroom-only
tools (article search, article notifications, author tools) are left out.
Signing in from it returns to the chatrooms; signing out keeps the visitor on
the current page's sign-in screen, and the portal still runs its own sign-out
cleanup. The portal's sign-in screen keeps its existing split layout.

The desktop sidebar lists Rooms and Direct messages and saves its width on the
device. Members opens the full directory and presence controls. Mobile opens
the selected thread at full width with a back button. The message history
scrolls independently of the header and composer, and remembers the reading
position when switching conversations or loading earlier messages. Each conversation's text draft survives a reload in the same tab. Attachment and recording drafts survive
a reload on the same device while the account and room are still authorized. Chatrooms share the newsroom light/dark
preference. New controls have English and Vietnamese copy.

The compact Tiptap composer grows as you type. Its formatting row opens with
the formatting button or Cmd+Shift+X (Ctrl+Shift+X elsewhere). The device
remembers an explicit open or closed choice. The row includes bold, italic,
underline, strikethrough, text size, text colour, clear formatting, bulleted
and numbered lists, increase/decrease indent, undo, redo and a taller editor
toggle. Enter sends. Shift+Enter starts a new paragraph or list item.

In Rooms, Reply adds a dismissible quote. The database stores the original
message ID and checks that it belongs to the same room. The timeline derives
the preview from readable history, shows an unavailable label for erased or
missing originals, and loads 50-message pages when jumping back.

Rooms have five preset reactions. A message can hold one of each emoji per
account. The checked reaction RPC sets or removes the caller's reaction, so
repeating a request is safe. An RLS-protected activity row notifies Realtime
subscribers to refresh through the same checked message API. The signal holds
a revision and room ID. Counts and quote previews come from the checked read.
The existing 2.5-second visible refresh covers gaps and reconnects.

DMs use one private Realtime subscription per signed-in tab for inbox updates,
typing and presence. Inbox events carry only the participant's checked state.
The server checks both active participants before broadcasting a transient
event to the peer's account topic. The client sends one typing signal at most
every 2.5 seconds during continuous typing and keeps no typing rows in the
application's chat tables.

The DM timeline loads 50 messages initially. Edits, sends, and deletions
invalidate individual IDs. Reconnect reads the indexed change cursor in
50-change pages, including removal markers for physically deleted messages.
The client yields after three pages and continues from its last applied
cursor. Stable client IDs reconcile sends whose response was interrupted.
An idle visible DM rechecks membership and inbox state every 20 seconds.
The regular directory heartbeat also runs without fetching the member list
while a DM is open and the Members panel is closed.

Rich content is a bounded JSON document, validated again in PostgreSQL by
`icue_rooms.validate_document` and rendered with React elements. Lists nest at
most three levels. Text size is limited to small, large and huge (11, 17 and
22 px) and text colour to an eight-colour palette; the values in
`news-app/src/lib/roomDocument.js` and the database function must stay
identical. The browser drops unrecognised colours or sizes (for example from
pasted text) before sending, and the database rejects them, so no free-form
CSS reaches a message. Links, images, headings, scripts, arbitrary HTML,
arbitrary SVG and unsupported marks cannot enter the message document. A
stored document is limited to 64,000 bytes. Messages allow 4,000 text characters, five
files, and 30 sends per account per minute. Stable message IDs make uncertain
send retries idempotent and reject a changed payload under the same ID.

Wave, heart and celebration stickers use application-owned animated SVGs.
They respect reduced-motion preferences. Uploaded SVGs are intentionally
unsupported. Animated PNG/WebP uploads are rejected; use a sticker or MP4.

## Media verification and deletion

The [ICUE Chatrooms GGES profile](icue-gges-profile.md) documents Phase 3 uploads,
private thumbnails, recovery, and the inactive retention proposals. The earlier
file protocol described below remains available for existing clients.

The website uses the native Netlify `room-chat-files` function. It accepts PNG,
JPG/JPEG, WebP and MP4, **4 MiB per file**, with MP4 limited to **30 seconds**,
H.264 video and optional AAC audio. The smaller file cap accommodates Netlify's
buffered binary request limits. Video is rewritten to at most 1280 × 720.

Each upload follows this sequence:

1. Bound the request body and verify the current account and room membership.
   A database budget limits attempts before expensive decoding, including
   corrupt/rejected attempts: 20 per account per 10 minutes.
2. Match the extension, declared MIME and actual file signature. Native FFmpeg
   and FFprobe fully decode/rewrite media, remove metadata and reject unsupported,
   corrupt, truncated or overly complex input. Native processing has concurrency,
   duration, pixel, memory-allocation, protocol and execution-time bounds.
3. Reserve the regenerated file's size/hash in PostgreSQL, upload only those
   bytes to the private `room-chat` bucket, then finalize through a service-only
   RPC. Raw uploads are temporary and removed even on processing failure.
4. Every download checks current membership and verifies the stored byte size
   and SHA-256. A corrupt stored object is revoked, queued and removed.

Incomplete or invalid input never becomes a downloadable object. Interrupted
reservations and unsent files expire after one hour. Deleted-account files and
discarded files enter a durable physical-deletion queue. The existing
five-minute Vault-authenticated cleanup dispatcher now calls both support and
room workers. Deletion is acknowledged only after Storage confirms success;
failures retry. A room holds at most 200 MiB of reserved/stored files.

The Supabase Edge `room-chat-files` adapter uses pinned ImageMagick WASM to fully
decode, strip and reencode still images (4 MiB / 8 megapixels). It supplies the
scheduled cleanup endpoint and can provide an image-only fallback. MP4 fails
closed there because Edge has no full native transcoder. The website uses the
native function for all supported formats. Media verification is not a claim
of universal malware detection; keep native decoder dependencies maintained.

## IP and VPN signals

The native `room-chat-network` function obtains IP exclusively from Netlify's
server `context.ip`; it ignores browser-provided IPs and forwarding headers.
Auth verifies the token, and a checked room bootstrap verifies the current
account before recording. Without a trusted IP, the log records unavailable.

Only authorized room managers can inspect recent participant observations.
Logs retain seven days; cleanup removes older rows. The workspace discloses IP
logging and the external lookup. VPN/proxy results are advisory, with no
automatic access denial.

Lookup uses **keyless proxycheck.io v3**, which offers 100 free checks per server
IP per day. No API key, credits, subscription or paid fallback is accepted by
this integration. A six-hour per-instance cache reduces requests. Exhaustion,
missing flags or provider failure returns `unknown`; a negative provider result
means `not_detected`, not proof of absence. Set
`ROOM_CHAT_DISABLE_FREE_VPN_LOOKUP=true` to retain IP logging without any external
lookup. A website cannot reliably detect a visitor's firewall; firewall status
always remains unknown.

Provider documentation: <https://proxycheck.io/api/>. Trusted IP context:
<https://docs.netlify.com/build/functions/api/>.

## Release and verification

1. Apply `news-app/supabase/migrations/20261109071612_authenticated_chatrooms.sql`
   to the existing configured project through the normal migration workflow.
   Fresh installations use the generated `schema.sql` instead. The migration
   must be run as a whole: new enum values commit before use. The later room
   migrations through `20261112081500_room_direct_messages.sql` (direct
   messages), `20261112090000_room_rich_text.sql` (lists, text colour and
   size) and `20261112100000_room_chat_alias.sql` (chat aliases) apply in
   order after it. Phase 1 then requires
   `20261204173354_room_chat_replies_reactions.sql`, which adds the reply
   reference, reaction storage and checked activity signal. The generated
   `schema.sql` includes it for fresh installations.
   Phase 2 requires `20261208040158_room_chat_dm_receipts_realtime.sql` next.
   It backfills existing DM inbox rows without assuming past messages were read,
   adds bounded cursor APIs, and installs scoped policies on
   `realtime.messages`. Keep the existing `supabase_realtime` publication
   enabled for the participant state table. Apply the SQL before releasing the
   Phase 2 client. A Phase 1 client can still use the existing message APIs.
   Phase 3 adds `20261208133212_room_chat_media_lifecycle.sql` for durable
   uploads and managed file recovery. Phase 4 adds
   `20261209035131_room_chat_voice_messages.sql` for voice validation,
   waveform metadata and DM voice interactions. Use the matching native file
   function with the Phase 4 client.
2. Deploy the Supabase Edge `room-chat-files` function with its pinned Deno lock
   and gateway JWT verification disabled for Vault-authenticated Cron calls.
   The handler itself verifies account access through checked RPCs and verifies
   cleanup through the existing Vault key; gateway JWT checks cannot authorize
   that scheduled call.
   Preserve the existing support cleanup configuration/Vault secret. Its
   endpoint must use the project's standard `*.supabase.co` URL. On a fresh
   installation, provision the existing `icue_support.install_cleanup` first.
3. Build/deploy the site and Netlify functions together. Runtime-only
   `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are required
   by the native functions. Never expose the service key via `VITE_*`. The
   deployment configuration bundles the pinned platform FFmpeg/FFprobe binaries.
   Use a Linux x64 Netlify build; native modules must be installed on that target.
4. Assign chat roles through existing privileged administration. Signup cannot
   self-select staff/member roles. Verify one member, two isolated customers and
   a manager before inviting production participants.

Checks: `npm test`, `npm run test:database`, and `npm run build:newsroom`.
The SQL runner tests both fresh and upgraded schemas in disposable PostgreSQL.
The security suites cover auth, room/file isolation, malformed rich content,
retries, role revocation, quotas, byte integrity, cleanup and network trust.
Native-media tests exercise real decoder binaries; `FFMPEG_BIN` can select an
existing maintained binary for local testing. The Deno image decoder suite is:

```sh
deno test --allow-read --node-modules-dir=none \
  --config news-app/supabase/functions/room-chat-files/deno.json \
  news-app/supabase/functions/room-chat-files/imageSanitizer.test.ts
```

No production users, customer messages or production Storage objects were
created by this implementation's isolated tests.

## Chatrooms roadmap

| Phase | Release scope |
| --- | --- |
| 1 | Authenticated rooms, the shared Chatrooms layout, the composer, and room replies and reactions. |
| 2 | Private DMs with participant-scoped Realtime, read cursors, presence, typing and reconnection. |
| 3 | Durable media uploads, thumbnails, draft recovery, private delivery and guarded attachment lifecycle management. The proposed permanent-removal policy requires explicit approval. |
| 4 | Asynchronous voice messages in rooms and DMs. The pilot uses a 60-second and 1 MB cap, on-demand playback, and the shared media lifecycle. Implemented and tested locally. See the [verification report](icue-chatrooms-phase4-verification.md). |
| 5 | Administration dashboard. Deferred. |
