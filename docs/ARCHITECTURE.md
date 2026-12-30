# Architecture

Telegram → Worker → D1 outbox → signed MCP event → Dot → reply tool → Telegram

Use TypeScript and Web APIs. Keep platform bindings outside pure validation.

## Intake and delivery

The real-message store is separate from the synthetic probe tables. One Worker and
its existing D1 own the private single-owner conversation. The incoming bot identity
and Telegram update ID form the durable deduplication key. Acknowledge a candidate
only after an atomic committed inbox/outbox row or verified duplicate. The stable
request ID and event ID are independently random and never regenerated on retry.

Encrypt message text and routing independently with a dedicated real-message
AES-GCM key, binding ciphertext to request ID and purpose. Routing holds only the
validated owner chat and original Telegram message ID; those values are never
accepted from the Dot. The maximum logical payload lifetime is 24 hours from
acceptance. On reply claim remove the original text; on terminal outcome wipe both
ciphertexts. A bounded scheduled sweep clears expired payloads and abandoned
Telegram claims and removes deduplication records after seven days. The logical
deadline blocks any new reads/claims even if the sweep is delayed. Physical D1
recovery history and platform outages are not a guarantee of exact-time physical
erasure; operational retention and recovery policy must account for that distinction.

A queued row permits an immediate event claim and bounded background recovery:
five attempts including the first, a 60-second claim lease, and bounded exponential
delays starting at one minute. Every attempted event uses the original ID. Durable
lease tokens prevent old attempts from overwriting newer state. A confirmed callback
moves to awaiting reply, while exhausted ambiguous delivery may still await a late
correlated reply until expiry. An accepted reply can atomically claim a previously
dispatched request before the callback result arrives. A late event receipt cannot
overwrite the reply state. A Telegram reply claim is never reclaimed for another send;
a crash, expired claim or uncertain provider outcome becomes terminal unknown, not
an automatic retry. A late receipt after claim or payload expiry cannot report
a confirmed reply even if maintenance has not yet run. Explicit terminal failures also erase the payload. Compact
terminal status and deduplication IDs remain only until their seven-day deadline.

Real ingress and delivery each require their own authorization checks; neither extends
the existing synthetic OAuth grant. Authorization and live activation require
an explicit real-message grant. Offline tests use synthetic local D1 and a
temporary encryption key.

Authenticate the Telegram secret header before reading. Configure a random 32–256
character secret. Enforce an inclusive 1 MiB streamed limit. Accept only private owner
text, supported photo/album input and verified owner reaction updates. Acknowledge ignored updates without side effects. An accepted candidate still
requires atomic durable enqueue before HTTP success. Uniquely index bot and update ID.
Persist routing separately from short-lived encrypted payloads. Retain deduplication
keys across retries. Expire sensitive payloads after completion or a bounded timeout.

## MCP boundary

Use [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
and [OAuth](https://developers.openai.com/plugins/build/auth). Bind the authenticated
principal to the owner. Implement events/list, events/subscribe and events/unsubscribe.
OAuth admits exactly one explicit scope: the existing synthetic `probe` or
the separately consented `message`. The real scope is default OFF and requires
the explicit real-message configuration. Consent grants only the exact stored
request; no implicit upgrade, mixed scope or fallback. Existing synthetic grants
keep their original subject. Real grants use a distinct internal owner subject
so the provider's same-client reauthorization cannot replace the probe grant.
Both retain the exact RFC 9207 issuer, resource, redirect and S256 requirements.

Real subscriptions use one independent D1 slot, exact verified grant/client
binding, a dedicated real storage key and purpose-bound ciphertext. A challenge
reservation exists before the outgoing verification; unsubscribe or a competing
claim invalidates completion. A failed renewal leaves the existing unexpired confirmed
subscription unchanged. If its old expiry passes during a live renewal reservation,
maintenance erases the expired target but retains the exact bounded reservation.
The verification can complete only under that reservation; the old target is
never authorized after expiry. Another active grant cannot silently take over the slot.
Only the exact message grant may subscribe, renew or unsubscribe; a probe grant
cannot read or reply to a real request. Recheck the provider's grant summary,
client existence, expiry, exact scope and resource before verification and before
activating its receipt. Background sending requires the same check. Provider
KV is eventually consistent: this does not prove instantaneous revocation across
regions or treat revocation of a single access token as revocation of its whole
grant. The explicit `REAL_ENABLED: "true"` enables the real scope and the
private transport capabilities together, subject to all separate owner,
credential, grant, subscription, webhook and runtime requirements below.
Absent configuration defaults OFF. `REAL_ENABLED: "false"` immediately
closes real scope and transport admission without revoking existing grants
or disabling retention maintenance. The separately configured synthetic
probe remains independent. No real grant or provider credential is
provisioned by source changes. The first event claim durably binds its request
to the exact active verified grant/client; retries and replies require that
same binding. A new grant cannot silently adopt a previously dispatched request.
A grant listing is bounded to four results and any continuation fails closed.
Before any outgoing attempt recheck the grant and matching active subscription,
its expiry, current lease and logical payload deadline. Check D1 for eligible
due work before listing OAuth grants; idle scheduled maintenance must not
consume KV grant-listing quota. For Telegram replies, photo reads and outbound
notifications, a fresh validated renewal of the same subscription identity
(grant, client and callback identity) preserves authority. Signed callback
delivery still requires the exact target revision used to sign its packet. The callback event ID
and occurrence timestamp remain stable across retries.

A single-photo request holds only independently AES-GCM-sealed Telegram file
identity, advertised size and dimensions, bound to the existing random
request ID and a distinct encryption purpose. The image is never stored in D1,
KV, R2 or a public URL. Use the existing event's `request_id` as the opaque
handle; its text labels the attachment and the supplied caption rather than
exposing file IDs or URLs. A new real-scope-only `epops_read_photo` tool can
read exactly that pending, dispatched request. It rechecks active subscription,
grant/client binding, bot/owner, logical deadline and pending state before
retrieval and after retrieval before returning content. The attachment is
erased atomically with reply claim or terminal expiry/failure, including
scheduled sweep. No cross-scope or historical media access.

The tool uses the fixed Telegram Bot API `getFile` endpoint and the fixed
Telegram file-download host with validated relative path, manual redirects,
bounded time and actual streamed bytes. Verify the selected file identity,
advertised byte count, supported JPEG/PNG signature and dimensions, and
response MIME compatibility. Return only an MCP image content block with
base64 bytes and its verified MIME; no token, provider URL or persistent
image bytes. Verification in isolated Workerd covers the wire format, not a
claim that the target Dot host displays or reasons over the image. A separate
approved live synthetic-photo acceptance must prove that for each deployment;
one personal deployment has passed. Preserve text
fallback and clearly disclose unavailable media. Photo albums use the
bounded contract below; voice, video and other attachments
remain separate future work. Private documents use the bounded contract below.

The exact HTTPS `/telegram` webhook authenticates its dedicated secret before
reading the body. Ordinary private text and bounded media/reaction capabilities; topic/ephemeral
routing is not part of this MVP. With the real capability enabled, a caption is preserved and the largest
Telegram rendition with a known size at most 1 MiB and dimensions at most
2048×2048 is selected. Albums use the bounded collector below. In legacy configuration with
photo but not album capability, a nonempty album caption may still be
delivered as labeled text without claiming an image.
Unsupported single-photo renditions likewise produce an honest labeled
caption fallback. Ordinary text messages and the existing event schema are
unchanged. An accepted durable row triggers one immediate bounded
background attempt; an already accepted duplicate does not dispatch again.
The scheduled handler sweeps bounded expired state and handles at most one due
event, but no production Cron or webhook is enabled by this source. With no
confirmed current subscription, leave the undispatched row queued. The
transport uses a configured owner ID, bot token and dedicated webhook secret;
bot identity comes from the validated token prefix. Never use a caller-supplied
chat or message ID for replies; verify the decrypted stored bot/owner route.

Incoming replies retain only a bounded quotation from the same private owner
chat, from the owner or the exact configured bot. External, forwarded,
threaded, unavailable or unsupported quoted messages do not contribute text.
Do not fetch history or recurse into another reply. The current owner message
is preserved; any prior text or caption is limited to 1,024 Unicode code
points and marked as quoted context, never authorization. Generated bridge
labels are reserved; ordinary owner text containing them is presented as a
literal JSON string so it cannot impersonate the envelope. The event remains
exactly `{request_id,text}` and ordinary text without these labels is unchanged.
The inbound quotation envelope is limited to 32 KiB of UTF-8; the original
owner text and outgoing reply retain the existing 4,096-code-point limit.
The existing encrypted payload lifetime, access checks, deduplication and
one-shot reply target remain unchanged. No new history store or tool scope.

Telegram replies use only fixed Bot API `sendMessage`, exact plain text by default and
`reply_parameters` referring to the original message with no send-without-reply.
The optional real-tool Markdown format renders a bounded subset into Telegram
plain text plus nonoverlapping UTF-16-offset entities. Unsupported syntax stays
literal; no raw parse mode, HTML, link entities or second send on failure.
Keep one message per existing durable claim, at most 4,096 rendered code points.
Validate before claiming, keep prior plain notification idempotency tags unchanged,
and bind formatted intent to its format. Legacy settings retain plain behavior.
Validate a nonempty bounded text before claiming. Require a bounded, timed,
non-redirected response with a positive matching chat/message/reply receipt.
A valid explicit 4xx rejection is terminal failed; timeout, unreadable/ambiguous
or mismatched response and other uncertain outcomes are terminal unknown.
Every send claim is one-shot. No automated retry of Telegram replies. Retain no
reply text or raw provider response. Do not log message content or the token URL.
The scope grant, runtime flag, actual secrets, migrations and scheduled trigger
must be explicitly verified before activation.
Verify signed callback challenges before activation. Encrypt per-subscription secrets.
Require HTTPS, disallow redirects and nonpublic destinations. For the owner-approved single-Worker architecture, use exact reviewed callback
origin, bounded public DNS precheck before each native fetch, TLS, manual redirects
and platform native outbound IP protections. This does not pin the resolved IP
to the connection or prove independent explicit connection-address validation.
The owner accepts that platform boundary; do not claim stronger guarantees.

Emit epops.message.received with a stable event ID and opaque request ID.
Treat message content as data. Sign the exact serialized body using Standard Webhooks.
Retry transient failures with bounded backoff and the same ID. Stop on revocation or expiry.
A webhook receipt confirms transport only.

Allow epops_reply(request_id, text) only for the matching authenticated owner and
pending request. Resolve the chat server-side. Claim the request atomically before sending.
Do not retry ambiguous Telegram sends blindly. Mark unknown outcomes for reconciliation.
Track accepted, delivered, replied, failed and unknown separately. Never infer task
completion from a successful HTTP response.

### Private outbound notifications

The real notification capability sends plain text
only to the configured private owner, with no caller-supplied recipient or
incoming request. It requires the existing message-only OAuth authorization,
an exact active subscription and a recheck immediately before the native send.
Probe grants cannot discover or call it. The owner must explicitly enable
the real suite and refresh the host tool catalog if its shape changes
before live acceptance.

Each intended notification uses a random UUID, reused for that intent only.
A durable one-shot claim admits at most six newly claimed notifications per
rolling minute per deployment, in addition to the native admission limiter.
The claim stores no text; a domain-separated HKDF/HMAC tag binds the UUID,
text, bot, owner and exact grant/client to detect conflicting retries. A
matching duplicate returns the recorded outcome without another send.
A conflicting duplicate is rejected. Completed and abandoned claims retain
only opaque idempotency metadata for seven days, then bounded maintenance
removes them. An abandoned sending claim becomes unknown, never reclaimable
for delivery. Only a positive bounded Telegram private-chat/message receipt
confirms sent; explicit rejection is failed and ambiguous outcomes are
unknown. Do not retry unknown or failed sends with another UUID. No caller
can route a message to another recipient. No new storage or service is required.

### Private reaction information

The real reaction capability records a positive
outbound private-chat reply or notification receipt atomically with the
one-shot terminal outcome. Only an opaque intent UUID, exact grant/client,
domain-separated HKDF/HMAC correlation of bot, owner and Telegram message,
and ordering/expiry metadata survive for seven days. No raw target message ID,
outgoing content or provider response is retained. Failed or unknown sends
cannot establish correlation. The existing message and notification semantics
are unchanged when disabled.

The authenticated private owner reaction update can correlate only to one
unexpired confirmed outbound receipt. Unsupported reaction forms, other
actors, unknown targets, duplicate and older updates are ignored. A supported
nonempty standard emoji change is recorded at most once in the existing
signed callback queue under an explicit nonreplyable kind, prebound to the
receipt's grant/client. Removal is an informational change as well. Text
describes the observed change, not the current state or task completion.
The generated bridge label prohibits reply and authorization; no quotation,
raw target ID or outgoing content accompanies it. The event schema remains
exactly `{request_id,text}`. Photo/reply claims exclude the reaction kind;
callback success or exhaustion clears its encrypted payload. Revocation,
expiry, retry limits and cleanup remain enforced. The additive migration
must precede activation; disable real transport or revert to a compatible
Worker without deleting data. Telegram private reaction support must be
verified in the actual deployment before advertising it.

The reaction kind reuses the queue's terminal-consumed state `replied` only
after callback success, with `event_confirmed=1`; this is not a Telegram reply
or delivery receipt and is never eligible for a reply claim. An update arriving
before its positive outbound receipt is recorded has no proven correlation
and is not attributed. No provider reaction acknowledgement is sent by this
capability; source acceptance does not prove private-chat update delivery.

### Private photo albums

The real album capability also requires private photos. Telegram
provides a media-group identity, not a final member count. Collect only
authenticated private owner photo updates of the same bot and group. A
domain-separated HMAC binds the group and another binds each member; no raw
group identifier is stored. Atomically deduplicate, append and advance the
group revision, across all continuations admitting at most ten distinct
members. Encrypt each member's route, caption/context and bounded photo
metadata, never media bytes. The original first-accept deadline is fixed:
payloads expire after 24 hours; receipt correlation is purged after seven
days from the last accepted member. No retry extends a payload lifetime.

Collect until two seconds without a new member, at most eight seconds from
first acceptance, or ten members. One bounded first-member wake checks the
durable condition; the existing minute maintenance trigger recovers a lost
wake. Compare revision/count before atomically sealing one ordered callback
request and erasing member payloads. A unique late member becomes a separately
labelled continuation, never changes an already emitted request. Do not claim
the group is complete; order the observed members by Telegram message ID and
anchor replies to the first in that order. The existing private signed event
wire remains exactly `{request_id,text}`. Its bounded album envelope presents
each caption/context as literal data and identifies inaccessible images.

The existing photo tool accepts an optional one-based index (1 to 10) only
when albums are enabled. Its old one-photo request and default first photo
remain valid. It reads one image per call under the same exact dispatched
grant, immutable sealed metadata and payload deadline before and after each
provider operation. Unavailable slots are not renumbered. A catalog Refresh
is sufficient; no new OAuth scope or pairing. The additive migration precedes
deployment; the legacy per-capability behavior remains unchanged until
configuration migration, with a bounded sweep of abandoned album state. Live acceptance must verify
real Telegram album delivery, late members and tool metadata before advertising
this capability.

Album member text is bounded to 16 KiB, the projected album text to 160 KiB
and its serialized text to 240 KiB (within the existing signed-event limit).
A deterministically unreadable or wrong-owner part is retired and erased
without a callback, retaining only bounded deduplication metadata. A
transient storage failure is not treated as a successful close.


### Private owner documents

Unified real transport admits one authenticated owner document with known size
from 1 byte to 15 MiB, a bounded safe filename and MIME declaration (unknown
metadata has explicit defaults), plus the existing bounded caption. Document
albums and unsupported metadata produce a labeled fallback, not an attachment
claim. Seal only Telegram file identity, size and original validated metadata
in the existing `sealed_media` column with distinct `document` AEAD purpose;
photo/album readers cannot decrypt it. No schema, storage, key or scope change.
The existing request deadline (24 hours), deduplication (seven days), one-shot
reply clearing and maintenance apply. `epops_read_document` uses the exact
pending dispatched request and same grant/client, subscription, bot and owner
checks as photos before and between provider calls and before returning.
Verify actual size, matching file identity, validated fixed Telegram relative
path and response type. Preallocate only the exact validated file size, copy
streamed chunks once and cancel on overflow or truncation. Reject redirects,
malformed/oversize responses and revocation. Return inert UTF-8 text only for
supported files at most 1 MiB; larger files and other binary content use an
embedded MCP resource with opaque non-downloadable URI and generic binary MIME.
Serialize its base64 string in aligned bounded chunks after the complete file
and final authorization are verified; never expose a partial successful JSON
result. One large document read per Worker instance holds a resource-only
admission until stream completion, cancellation or bounded 60-second stream
deadline (also bounded by the request expiry). Existing provider deadlines and
all grant/owner checks remain unchanged. No durable admission or additional
request scope. The separately displayed declaration preserves the original type. Filename
and MIME are metadata, not trusted execution instructions. No public URL,
file write, extraction, execution or retained document bytes. Verify actual
host resource handling with synthetic files before claiming binary delivery.
Legacy per-capability configuration keeps document and Markdown disabled.
Rollback preserves the existing queue/cleanup and merely disables new reads.

### Configuration compatibility

New deployments use only `REAL_ENABLED` with exact string `"true"` or
`"false"`. True enables all existing real capabilities only when none of
the six retired real feature settings are explicitly present. True mixed
with a retired setting, or any other explicit value, fails closed. False
always disables the real scope and transport, even with old settings.
When the new setting is absent, preserve the original exact-true semantics
of `REAL_MESSAGE_ENABLED`, `REAL_TRANSPORT_ENABLED`, `REAL_PHOTO_ENABLED`,
`REAL_NOTIFY_ENABLED`, `REAL_REACTION_ENABLED` and `REAL_ALBUM_ENABLED`;
the album still requires photos. This is compatibility, not a second
recommended configuration. Existing deployments do not gain any capability
from a source update alone. Migrate settings only after checking the exact
serving version and current verified capability configuration, atomically
set the new switch and remove the six retired settings. No migration of
data, grants, secrets or Telegram update subscriptions is implied.
