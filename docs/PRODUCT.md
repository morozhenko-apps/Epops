# Product and roadmap

Give a single owner a lightweight Telegram conversation with their existing Dot.
Do not require access to unrelated chats, mailbox history, a second model or shared hosting.
Keep the service usable while the owner's computer is off.

1. Prove the cloud path with a private authenticated MCP endpoint and one synthetic
   event. Confirm the Dot can return the exact unique marker via the reply tool.
   Record any approval prompt and elapsed time. Stop rollout if unattended replies fail.
2. Connect Telegram ingress to durable state and route text replies to the originating
   message. Test timeouts, retries, restarts and subscription renewal.
3. Ship a reproducible installation guide with per-owner secrets, D1 migrations,
   account pairing, a connection test, revocation and uninstall. Verify on a fresh account.
4. Provide separate, default-OFF single-photo retrieval and personal outbound
   notifications. Verify the image is actually usable by the Dot and the
   notification reached the private owner chat.
5. Evaluate albums, voice, documents, video and additional clients separately.

The personal live text round trip and the single-photo and notification
round trips are verified on one deployment. Fresh independent installation,
subscription renewal and full live recovery acceptance remain separate gates.
The project is pre-alpha, with no central hosted instance or shared account.

Slack, email fallback, group access, automatic approvals, shared tenancy and analytics
are outside the initial release. Report provider limits without promising unlimited use.
