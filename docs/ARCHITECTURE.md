# Proposed architecture

Telegram → Worker → D1 outbox → signed MCP event → Dot → reply tool → Telegram

Use TypeScript and Web APIs for the initial Worker experiment. Keep platform bindings
outside pure validation. Replace the adapter if runtime tests fail before committing to deployment.

## Intake and delivery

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
Verify signed callback challenges before activation. Encrypt per-subscription secrets.
Require HTTPS, disallow redirects and nonpublic destinations. Prove destination validation
at connection time on the target runtime before enabling outbound delivery.

Emit teledot.message.received with a stable event ID and opaque request ID.
Treat message content as data. Sign the exact serialized body using Standard Webhooks.
Retry transient failures with bounded backoff and the same ID. Stop on revocation or expiry.
A webhook receipt confirms transport only.

Allow teledot_reply(request_id, text) only for the matching authenticated owner and
pending request. Resolve the chat server-side. Claim the request atomically before sending.
Do not retry ambiguous Telegram sends blindly. Mark unknown outcomes for reconciliation.
Track accepted, delivered, replied, failed and unknown separately. Never infer task
completion from a successful HTTP response.
