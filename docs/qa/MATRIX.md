# Acceptance matrix

| Gate | Stimulus | Required evidence |
| --- | --- | --- |
| Local ingress | Missing config, invalid secret, wrong method | No body read |
| Local ingress | Foreign sender, group, bot, forwarded or empty text | Ignored without dispatch |
| Local ingress | Invalid JSON or UTF-8, split code point, lying size header | Reject malformed input, allow exact cap, cancel on overflow |
| Storage | Concurrent duplicate and crash after enqueue | One atomic encrypted row, original stable request/event IDs, restart resumes |
| Real storage | Event lease/CAS, expired lease, bounded attempts, late receipt/reply race | Same event ID; stale attempts cannot overwrite reply state |
| Real storage | Reply claim, explicit/unknown outcome, abandoned claim | One claim only, no blind Telegram resend, terminal payload wipe |
| Real storage | Twenty-four-hour and seven-day deadlines, corrupted ciphertext | No expired payload read/claim; bounded erasure and dedup purge; authentication failure denies decryption |
| OAuth | Wrong resource, exact redirect, issuer, missing owner configuration or limiter, oversized bodies | No grant or invalid redirect; discovery remains available; limits enforced before parsing |
| OAuth | RFC 9207 approval, denial and validated protocol error | Matching issuer in resource/AS metadata and both response kinds; exact stable callback, preserved state, no code on error |
| OAuth lifetime | Registered client across one-hour access expiry, successful refresh near registration half-life, unused client | Bounded DCR record survives token expiry; active exchange renews its TTL; failed exchange does not extend an unused registration; grant revocation remains authoritative |
| OAuth-only | Callback origin absent | OAuth and discovery work; event subscription and delivery remain closed |
| Real OAuth | Explicit message singleton, probe token, mixed or disabled scope | Separate owner subject and exact stored consent; no automatic upgrade or cross-scope access |
| Real grant | Revoked/expired grant, missing client, wrong resource, ambiguous listing | No challenge or background send authority; provider KV propagation limitation remains documented |
| Real subscription | Concurrent verification, renewal failure, unsubscribe in flight | Independent grant-bound slot, exact CAS receipt, no takeover or stale activation |
| OAuth browser consent | Same-origin HTML form, null or foreign Origin | Strict-origin policy retains exact Origin without full Referer; null and foreign origins rejected before consent consumption |
| MCP | Oversized verification response | No subscription activated |
| MCP | Wrong principal, expired subscription, invalid challenge or redirect | No application data sent |
| MCP | Renew, unsubscribe, replay same ID | One active subscription, no post-revocation dispatch |
| Capture | Missing or conflicting mode, invalid provider URL, repeated capture | Default denied; at most one expiring origin-only slot; no D1 subscription or outbound challenge |
| DNS | Exact configured origin, A/AAAA and CNAME, malformed/empty/mixed/nonpublic replies or redirect | Both families checked with fixed resolver; only public answers permit one native callback attempt; no connection pinning claim |
| Cloud | Unique event from test tenant | Dot calls reply tool with matching marker and request ID |
| Telegram | Authenticated private text, duplicate, no active grant, expired or changed grant | One durable job; no implicit dispatch/retarget; background gate default OFF |
| Photo | Disabled, single valid rendition/caption, oversized/unsupported or album | Existing text unchanged; bounded file metadata encrypted, explicit caption fallback, no album assembly |
| Photo | Foreign grant/request, expired or claimed row, invalid path/size/MIME/signature, revocation during retrieval | No image result or provider fetch without exact authority; no persistent bytes or exposed URL |
| Photo | Actual isolated image content and separate host acceptance | Verified MCP image block in local test; actual Dot image interpretation remains a live gate |
| Telegram | Two overlapping tasks finish in reverse order | Correct private replies, no duplicates |
| Telegram | Reply 4xx, malformed/oversized/mismatched receipt, redirect, timeout, concurrent claim | Positive receipt only; explicit failure or terminal unknown; no blind resend |
| Notification | Disabled, probe or different grant, invalid UUID/text, recipient supplied | No send or claim; exact message grant and configured private owner only |
| Notification | Same intent, conflicting reuse, concurrent rate cap, explicit or unknown receipt, expired lease | At most six new claims/minute, one send per UUID, no text stored, terminal outcome and bounded seven-day purge |
| Recovery | Timeout after Telegram accepts send | Unknown status, no automatic duplicate |
| Privacy | Inspect synthetic failure logs and teardown | No message content or secrets, revoked access stays revoked |

Ingress and selected MCP cases run offline with a simulated receiver. The initial text, photo and notification round trips were verified on one personal deployment of the reviewed source (text at `0ea7bf1`, photo and notification at `b671dee`). This does not establish fresh-account setup, every provider condition or all recovery behavior. Record further live evidence against a specific SHA.
