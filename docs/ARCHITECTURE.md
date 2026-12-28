# Proposed architecture

Telegram → Worker → D1 outbox → signed MCP event → Dot → reply tool → Telegram

Use TypeScript and Web APIs for the initial Worker experiment. Keep platform bindings
outside pure validation. Replace the adapter if runtime tests fail before committing to deployment.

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
an automatic retry. Explicit terminal failures also erase the payload. Compact
terminal status and deduplication IDs remain only until their seven-day deadline.

This source-only storage layer does not mount a real ingress route, send any
message or extend the existing synthetic OAuth grant. Real delivery and reply
authority require a separately reviewed owner grant, revocation contract and
runtime activation. All tests use synthetic local D1 and a temporary encryption key.

Authenticate the Telegram secret header before reading. Configure a random 32–256
character secret. Enforce an inclusive 1 MiB streamed limit. Accept only private owner
text. Acknowledge ignored updates without side effects. An accepted candidate still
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
claim invalidates completion. A failed renewal leaves the existing confirmed
subscription unchanged. Another active grant cannot silently take over the slot.
Only the exact message grant may subscribe, renew or unsubscribe; a probe grant
cannot read or reply to a real request. Recheck the provider's grant summary,
client existence, expiry, exact scope and resource before verification and before
activating its receipt. Background sending will require the same check. Provider
KV is eventually consistent: this does not prove instantaneous revocation across
regions or treat revocation of a single access token as revocation of its whole
grant. The runtime is separately default OFF (`REAL_TRANSPORT_ENABLED`), even when
the message OAuth scope is enabled. No real grant or provider credential is
provisioned by source changes. The first event claim durably binds its request
to the exact active verified grant/client; retries and replies require that
same binding. A new grant cannot silently adopt a previously dispatched request.
A grant listing is bounded to four results and any continuation fails closed.
Before every outgoing attempt recheck the grant and matching active subscription,
its expiry, current lease and logical payload deadline. The callback event ID
and occurrence timestamp remain stable across retries.

The exact HTTPS `/telegram` webhook authenticates its dedicated secret before
reading the body. Ordinary private text only; topic/ephemeral routing is not
part of this MVP. An accepted durable row triggers one immediate bounded
background attempt; an already accepted duplicate does not dispatch again.
The scheduled handler sweeps bounded expired state and handles at most one due
event, but no production Cron or webhook is enabled by this source. With no
confirmed current subscription, leave the undispatched row queued. The
transport uses a configured owner ID, bot token and dedicated webhook secret;
bot identity comes from the validated token prefix. Never use a caller-supplied
chat or message ID for replies; verify the decrypted stored bot/owner route.

Telegram replies use only fixed Bot API `sendMessage`, exact plain text and
`reply_parameters` referring to the original message with no send-without-reply.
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
