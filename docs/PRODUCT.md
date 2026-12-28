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
4. Evaluate attachments, voice, task updates and additional clients separately.

Slack, email fallback, group access, automatic approvals, shared tenancy and analytics
are outside the initial release. Report provider limits without promising unlimited use.
