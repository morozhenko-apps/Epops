# Synthetic Worker acceptance

This isolated build sends only random markers. No Telegram token, real messages or
production data. Deploy to a disposable account or dedicated resources only after
owner approval. No deploy job runs in CI.

## Local verification

Use the pinned Node version. Run npm ci --ignore-scripts, npm run check, npm test
and npm run bundle. The Worker test uses real OAuth code flow with S256 and a
browser-bound approval, local KV and D1, and a simulated outbound receiver. No
request goes to the fixture hostname. The deployment command in bundle is dry-run.

## Private staging

1. Authenticate Wrangler with the intended account and check wrangler whoami.
   Run commands with the project-local npx --no-install wrangler. Create a dedicated
   D1 database (d1 create epops-probe) and KV namespace (kv namespace create OAUTH_KV).
   Reuse verified resources if the dedicated instance already exists.
   Work in an ignored .wrangler/stage directory or a private checkout. Copy wrangler.jsonc
   to wrangler.local.jsonc alongside the original. Set database_id and KV id on the
   corresponding bindings. Do not commit resource IDs. Use --config wrangler.local.jsonc
   on every subsequent Wrangler command.
2. Set vars.ORIGIN to the exact HTTPS Worker origin without a trailing slash.
   Set vars.REDIRECT_URI to the [stable ChatGPT OAuth redirect](https://developers.openai.com/plugins/build/auth#redirect-url), `https://chatgpt.com/connector_platform_oauth_redirect`. This probe uses the pinned provider RFC 9207 issuer-identification contract: protected-resource authorization server and AS issuer match ORIGIN exactly, and successful and validated error redirects carry that same issuer. Require that exact callback, never a path prefix or arbitrary registered redirect. Set vars.CALLBACK_ORIGIN to a separately
   verified OpenAI event receiver HTTPS origin under openai.com or chatgpt.com.
   The OAuth redirect and the event callback are distinct. OAuth-only pairing can be exercised before CALLBACK_ORIGIN is provisioned. If unknown, event subscription and delivery remain fail-closed; do not infer a callback from the OAuth URI. Never log the callback path, subscription body or secret.
3. Apply d1 migrations apply DB --remote on this empty staging database. Run deploy.
   Provision OWNER_KEY via secret put OWNER_KEY (use a unique random 32-byte value
   encoded as hex) and STORAGE_KEY via secret put STORAGE_KEY (independent 32 random
   bytes in standard base64). Use a password manager. Neither belongs in vars or Git.
4. Provision `PROBE_ADMISSION_LIMIT` before pairing with a reviewed finite
   admission budget. Missing admission fails closed; the native limit is
   per location, not global. Dynamic registration requires the configured
   redirect and public PKCE clients. The pinned provider's 90-day sliding
   registration lifetime renews on successful token exchanges after half-life.
   Registration does not grant authorization. Missing clients must register
   again with owner consent. Public discovery remains available; OAuth/MCP
   bodies are capped at 256 KiB and challenge responses at 4 KiB of actual
   streamed bytes. Verify the callback origin and outbound safeguards before
   live delivery.
5. Connect ORIGIN/api as a private OAuth plugin with dynamic registration and probe
   scope. Verify the approval page origin before entering OWNER_KEY. The consent page uses `strict-origin`: browser form POST must retain the exact same-origin `Origin` header, while referrer paths and query parameters remain suppressed. Do not accept `Origin: null` or cross-origin form submissions. Confirm event
   discovery. Ask the Dot to subscribe to epops.message.received and call
   epops_reply once with request_id and text exactly as received. Never request
   automatic approval of unrelated actions.
6. Use a protected local client to send one authenticated POST /probe; do not
   expose the owner key in arguments or logs. A 409 means no unique active
   subscription. Read its returned opaque ID through authenticated
   GET /probe?id=ID within ten minutes; require received=1 and replied=1.
   Keep the ID transient. Check whether unattended delivery worked, without
   storing event payloads or detailed traces. Unsubscribe after acceptance.
   Do not resend a timed-out probe blindly.

## Callback-origin discovery (capture only)

Before authorizing any outgoing callback, enable only `CALLBACK_CAPTURE_ENABLED`
while `CALLBACK_DELIVERY_ENABLED` is absent/false and no callback origin or
storage key is provisioned. The authenticated owner requests one synthetic
subscription. Validate the existing event contract and HTTPS OpenAI/ChatGPT
hostname, record only its canonical origin in the fixed `probe:callback-origin:v1`
KV slot for ten minutes, and return the normal callback verification failure.
No subscription is activated, no challenge or event is sent, and no callback
URL path, query, secret or payload is retained. A previously observed valid
origin in the slot is not intentionally overwritten or extended; KV is not an
atomic compare-and-set. The owner independently reviews the exact origin via
restricted Wrangler KV readback; never use this observation as automatic
outbound authority. Disable capture after the review. The slot expires on its
own; no public read route is introduced.

Delivery is a separate explicit default-OFF control: `CALLBACK_DELIVERY_ENABLED`
requires capture OFF, an exact reviewed origin and the independent storage key.
For the synthetic trial, before every challenge or delivery, resolve the exact
configured callback hostname (not the supplied URL) through Cloudflare's fixed
[DNS-over-HTTPS JSON resolver](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/).
Require complete, bounded successful A and AAAA responses, exact questions,
a single acyclic CNAME chain, and at least one address in total; a family may
have no records. Reject malformed, unrelated, special-purpose, private or
reserved addresses in either family, including mixed public/private responses.
Use short bounded requests, no redirects and no response caching in the Worker.
The subsequent native fetch uses only the validated exact HTTPS origin, with
redirects disabled and the deployed platform's [outbound IP protections](https://developers.cloudflare.com/workers/runtime-apis/fetch/#outbound-fetch-ip-protections).
DNS precheck is not connection-address pinning: resolution may change before
native fetch. The independently enabled real-message runtime uses the same
boundary. No personal data may traverse the probe scope. Disable delivery if
these safeguards cannot be verified.

## Synthetic probe limits and rollback

This is a manual single-owner probe. Subscription ciphertext includes callback URL
and signing keys. D1 also holds opaque IDs, synthetic markers and flags. Expired
records are swept on the next probe. Grant revocation is not yet linked to subscription
cleanup. Unsubscribe first, disconnect the plugin, remove the staging Worker and
dispose of its dedicated KV and D1 after confirming their identities only when
retiring the entire dedicated instance. On an incident disable ingress and
delivery first. A code rollback alone cannot revoke grants. A lost storage key
requires clean re-pairing. The separate real-message runtime can reuse this
instance’s dedicated KV and D1 with its additive schema and separate encryption
key. See [personal setup](PERSONAL_SETUP.md) for staged activation and rollback.

## Dedicated custom domain

Choose an unused hostname in your Cloudflare zone. Attach the custom domain through
the dashboard only after verifying no existing route, origin or DNS conflict.
Do not declare or overwrite an existing custom-domain route in a non-interactive
Wrangler deployment. Disable `workers_dev` and `preview_urls`. Set `vars.ORIGIN`
to the HTTPS origin without a path. The Worker owns the entire hostname so OAuth
discovery and authorization can use root-level routes. Register the MCP endpoint
at `https://dot.example.com/api`. An anonymous POST should return 401 and the
protected resource metadata should advertise that exact endpoint. Leave owner
access disabled until the redirect URI is verified. Remove the custom domain
from the Worker to detach the hostname during teardown.
