# Personal deployment and staged activation

Epops is a single-owner, single-bot, single-Dot experiment. Use a dedicated
Telegram bot and Cloudflare Worker, D1 and KV under your own account. Do not
reuse another bot, shared user data or a live webhook. The source defaults to
no real transport, no scheduled trigger and no credentials. Approve each live
stage separately; stop on ambiguous provider acknowledgement, rather than retrying.

## 1. Prepare an isolated candidate

Use the reviewed revision, the exact version in `.node-version` and the lockfile.
From the repository root:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run bundle
```

The bundle command is dry-run. Verify CI for the exact revision and the
[release contract](RELEASE_CONTRACT.md). No credentials or real messages are
required for these checks.

For a new deployment, authenticate Wrangler for your intended account and
create one dedicated Worker, one D1 database and one KV namespace. Reuse an
existing verified Epops database and namespace when continuing a deployment.
Never recreate or replace them merely to rename a product. Use an ignored
local configuration derived from `wrangler.jsonc`; keep actual resource IDs,
account and host details outside Git. Verify the destination account,
`DB` D1 binding and `OAUTH_KV` KV binding before any mutation.

Set `workers_dev: false` and `preview_urls: false`. Use a unique Worker name and
an unused dedicated HTTPS hostname. Attach its custom domain through the
Cloudflare dashboard only after checking for existing routes/origins/DNS.
Do not declare or override an existing custom-domain route on a subsequent
non-interactive deployment. The Worker owns the whole dedicated hostname.

| Setting | Initial value / purpose |
| --- | --- |
| `ORIGIN` | Exact custom HTTPS origin, no path or trailing slash |
| `REDIRECT_URI` | `https://chatgpt.com/connector_platform_oauth_redirect`, the pinned RFC 9207 callback |
| `PROBE_ADMISSION_LIMIT` | Native rate-limit binding, unique numeric namespace in your account, initially 30 requests per 60 seconds per fixed operation key |
| `CALLBACK_CAPTURE_ENABLED` | Absent or `false` until the capture-only stage |
| `CALLBACK_DELIVERY_ENABLED` | Absent or `false` until separately verified |
| `CALLBACK_ORIGIN` | Absent until the exact event-receiver origin is observed and approved |
| `REAL_MESSAGE_ENABLED` | Absent or `false` |
| `REAL_TRANSPORT_ENABLED` | Absent or `false` |
| `REAL_PHOTO_ENABLED` | Absent or `false`; separate private-photo activation after text and tool-metadata acceptance |
| `REAL_NOTIFY_ENABLED` | Absent or `false`; separate private-notification activation after text and tool-metadata acceptance |
| Cron | Absent |

Generate an independent high-entropy 32-byte owner key (64 lowercase
hexadecimal characters); provision `OWNER_KEY` as a Worker secret. Keep its
owner-accessible copy in a password manager or a restricted local file. Never
paste keys, tokens, private URLs, user IDs or provider payloads into a chat,
command arguments, shell history, Git, screenshots or logs. For subsequent
configuration retain verified existing settings and secrets; do not rotate an
owner key or invalidate a valid grant unless explicitly required.

Use Wrangler's supported interactive secret input or an ephemeral restricted
secret file (0700 directory, 0600 file, removed immediately after verified
delivery). Do not use environment dumps or extract provider credentials.
Keep the Worker inaccessible until the intended domain and configuration
are verified. Follow [Worker acceptance](WORKER.md) for the initial OAuth
and synthetic event probe, separate callback origin capture and distinct
synthetic `STORAGE_KEY`. The real-message scope remains OFF while testing
the synthetic grant. After the probe, unsubscribe and verify no active
synthetic subscription or probe row remains.

## 2. Prepare real-message schema and pairing, transport OFF

For a fresh database apply the entire numbered migration sequence exactly
once. For an existing synthetic deployment, verify the existing 0001 ledger,
schema and foreign-key integrity, no unexpected rows, and the precise pending
numbered migrations (0002–0006 at the current source). Use D1 Time Travel to capture and verify a recovery point
before remote changes; never export private rows merely to validate them.
Review the exact SQL and current destination. Only then authorize application
of the pending migrations in numbered order.

Use the ignored configuration and selected account for all commands:

```sh
npx --no-install wrangler d1 migrations list DB --remote --config wrangler.local.jsonc
# Only after approval and verified recovery point:
npx --no-install wrangler d1 migrations apply DB --remote --config wrangler.local.jsonc
npx --no-install wrangler d1 migrations list DB --remote --config wrangler.local.jsonc
```

Verify the exact ledger order, each migration recorded once, expected schema
and constraints, foreign-key integrity, preservation of existing synthetic
state and no unexpected real-message or subscription rows. Stop on any
ambiguity; do not blindly replay a migration or restore D1.

Provision a **new independently generated** 32-byte AES key in standard
base64 as Worker secret `REAL_STORAGE_KEY`. It must not be the synthetic
`STORAGE_KEY`. Deploy the exact verified source with only the real-message
scope enabled (`REAL_MESSAGE_ENABLED: "true"`) and
`REAL_TRANSPORT_ENABLED: "false"`. Keep callback capture OFF and the exact
previously observed, reviewed public receiver origin. Preserve all existing
OAuth state, trusted redirect, limiter, domain, and verified secrets. Do not
create a Telegram webhook, scheduled trigger or real bot credentials at
this stage. Verify the actual serving version/configuration and OFF gate.

Connect the private plugin at the exact origin's `/api` with the single
explicit OAuth scope `message`. Do not request both `probe` and `message`.
Check the correct browser origin and exact requested scope before entering
the owner key. Reconnection is explicit; a previously granted synthetic token
is never broadened. Confirm one real event subscription and its challenge,
then check only aggregate state: one unexpired, encrypted grant-bound real
subscription, no real messages, no synthetic crossover. The real reply
transport remains unavailable until explicitly enabled. The callback-origin
precheck and native Cloudflare IP/TLS protections are not explicit
connection-address pinning; provider KV revocation propagation is eventual.

## 3. Identify the owner using your own new bot

Create a separate bot through Telegram's official BotFather. Keep the token
private. Use a trusted local client with hidden input and no token in process
arguments, history or printed URLs. Do not use third-party identity bots
or share your token with an unrelated service.

With explicit read-only approval, use the official
[Telegram Bot API](https://core.telegram.org/bots/api) `getMe` and
`getWebhookInfo` to verify the intended new bot and that no webhook exists.
Do not reuse a bot with an active webhook or pre-existing messages.

Send one unpredictable setup-only marker to the bot in its ordinary private
chat. Make one bounded `getUpdates` request without advancing the offset, and
without changing subscriptions or update types. Locally filter only the exact
marker, private chat, matching positive numeric chat and sender IDs, and a
non-bot sender. Keep only the verified owner ID for the restricted setup; do
not retain or report the marker, user details, token URL or raw update.
If the sole result is the intended setup update, separately approve its exact
acknowledgement with offset `update_id + 1`. Never acknowledge ambiguous or
unrelated updates, use a negative offset, or enable drop-pending-updates.
Stop if the bot or queue is not the expected fresh setup.

## 4. Explicitly enable private transport and maintenance

After verifying the grant, configure dedicated Worker secrets:

| Secret | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | The new bot's verified token |
| `TELEGRAM_OWNER_ID` | The verified positive numeric private chat/sender ID as a string |
| `TELEGRAM_WEBHOOK_SECRET` | A new independent random URL-safe secret, at least 32 characters |

No value belongs in the tracked config. Keep topic and group modes outside
the text MVP. Photo support requires a separately approved source/migration
activation, refreshed real tool metadata and task instructions, and one
synthetic private-photo test. Private notifications also stay OFF until the
notification migration, exact owner-only tool access and bounded live test are
approved. Configure the approved `REAL_TRANSPORT_ENABLED: "true"`
and a single one-minute Cron Trigger (`* * * * *`) on the same Worker.
Use a dedicated signed-off deployment/configuration step, not a new Worker.
Verify actual serving configuration and Cron readback before setting a webhook.

Check actual account limits and quotas first. A one-minute schedule adds
approximately 1,440 invocations per day before user traffic. The Worker
processes at most one event per immediate or scheduled tick and uses a small
bounded grant listing; incomplete listings fail closed. Every attempt must
still fit the account's actual subrequest and CPU limits. See
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).
Do not upgrade plans automatically or promise that a specific account will
fit until measured.

After separate approval, register the new bot's webhook at the exact
custom HTTPS origin plus `/telegram`. Use `setWebhook` with
`secret_token` equal to the dedicated webhook secret,
`allowed_updates: ["message"]`, `max_connections: 1`, and
`drop_pending_updates: false`. Never override an unexpected webhook.
Verify `getWebhookInfo` shows the exact URL, intended update type and
no unexpected pending updates or errors. The Bot API does not expose the
configured secret in this readback; test authenticated delivery.

## 5. Bounded live acceptance and rollback

Send **one synthetic plain-text** message in the approved private chat.
Verify the exact active real subscription, delivery to the Dot, one
correlated `epops_reply`, the Telegram message replying to the original
message, and exact D1 terminal receipt/erasure as aggregates. Check one
scheduled invocation and quota/CPU evidence; no blind retries and no real
personal message until this test completes. An event webhook HTTP success is
not proof that the Dot replied, and an ambiguous Telegram send is terminal
unknown, never an automatic resend.

## 6. Optional photo and notification capabilities

Before enabling either optional capability, confirm the applicable additive
migrations (0005 photo, 0006 notification) are recorded once, the existing
text subscription and message state are intact, and no new provider credentials
or permissions are introduced. Enable only the intended flag or flags.
Refresh the connected client's tool catalog without replacing the existing
message grant. Update the existing real event task to call `epops_read_photo`
for the attached pending request before replying; do not make a duplicate task.

Verify the photo capability with one synthetic captioned photo, actual image
content read by the Dot, one correlated reply and aggregate terminal erasure.
Verify notifications with one synthetic `epops_notify` call: an exact new
random UUIDv4 for that message, plain text, an accepted owner-chat delivery
and aggregate terminal receipt. Reuse an ID only for the same intent; do not
send a new ID after unknown delivery. The six-new-claims-per-minute limit is
per deployment; no caller can choose another recipient. No notification text
or persistent image bytes are stored. Test these live on each new deployment.

## 7. Rollback and retirement

To stop, disable real transport and the optional capabilities, stop/remove the exact bot webhook without
dropping pending updates, and pause/unsubscribe the exact real event task.
Revoke only its message grant if necessary, preserving unrelated probe grants.
Keep the new source/schema and bounded maintenance available for retention
cleanup; do not roll back to a build that cannot erase real-message payloads.
The logical message deadline is 24 hours; deduplication records expire after
seven days. Scheduled cleanup, provider availability and D1 Time Travel
physical retention are separate considerations. Verify zero active real
subscriptions and no unexplained pending work before declaring shutdown.
For complete retirement, explicitly approve any secret/resource deletion
after verifying ownership, data retention and recovery obligations.
