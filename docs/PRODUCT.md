# Product and roadmap

Give one owner a lightweight Telegram conversation with their existing Dot.
Do not require unrelated chats, mailbox history, another model or shared hosting.
Keep the service usable while the owner's computer is off.

## Current scope

The 0.3.0 self-hosted pre-alpha source supports private text and replies with
bounded same-chat context, single photos, bounded multi-photo albums,
informational owner reactions, personal outbound notifications, protected inbound
documents up to 15 MiB and optional single-message Markdown. New document and
Markdown paths have isolated source acceptance; live Telegram and Dot host
handling still require verification. Existing text, photo, album and
notification paths are verified on one personal deployment; reaction receipt
still depends on the provider. The real suite uses one explicit enable switch,
with compatible legacy configuration. There is no central hosted instance or
shared account. Each owner provides the required accounts and
deployment; see [personal setup](PERSONAL_SETUP.md).

## Remaining acceptance

- Independent fresh-account setup, exact grant and subscription renewal.
- Restart, timeouts, retries, revocation, retention and retirement.
- Account-specific provider limits and tool/event availability.

## Roadmap

Planned, not released or date commitments:

- Improve truthful, owner-visible message-delivery status, without
  confusing transport receipts with completed tasks.
- Verify readable single-message Markdown and copyable code in the actual
  Telegram deployment; unsupported syntax remains literal.
- Guided fresh-account setup, connection renewal, restart recovery,
  installation, updates and retirement.
- Verify inbound private documents (including text logs) within the 15 MiB
  limit and authenticated request lifetime. Binary host support needs direct
  synthetic acceptance; review outbound files separately before enabling them.
- Evaluate voice and video separately, then pending-task actions and
  notification grouping under their own privacy and lifecycle review.

Multi-user or group access, a hosted service, another AI model or server,
automatic approvals, shared tenancy, analytics and alternate messaging
channels require a separate scope decision. Do not promise unlimited use.
