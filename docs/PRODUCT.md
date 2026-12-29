# Product and roadmap

Give one owner a lightweight Telegram conversation with their existing Dot.
Do not require unrelated chats, mailbox history, another model or shared hosting.
Keep the service usable while the owner's computer is off.

## Current scope

The 0.2.0 self-hosted pre-alpha supports private text and replies with
bounded same-chat context, single photos, bounded multi-photo albums,
informational owner reactions and personal outbound notifications. The
private paths are verified on one personal deployment; real reaction
receipt still depends on the provider and deployment. The real suite
uses one explicit enable switch, with compatible legacy configuration. There is no central hosted
instance or shared account. Each owner provides the required accounts and
deployment; see [personal setup](PERSONAL_SETUP.md).

## Remaining acceptance

- Independent fresh-account setup, exact grant and subscription renewal.
- Restart, timeouts, retries, revocation, retention and retirement.
- Account-specific provider limits and tool/event availability.

## Roadmap

Planned, not released or date commitments:

- Improve truthful, owner-visible message-delivery status, without
  confusing transport receipts with completed tasks.
- Improve readable responses, Markdown and copyable code where Telegram
  supports them safely.
- Guided fresh-account setup, connection renewal, restart recovery,
  installation, updates and retirement.
- Prioritize private document and file transfer next, starting with owner-sent
  Telegram files (including text logs). Require bounded size and retention,
  request-scoped authenticated MCP access, preserved filename/type/caption,
  explicit delivery or rejection status, no public download URLs and no
  automatic execution. Review outbound file delivery separately before enabling it.
- Evaluate voice and video separately, then pending-task actions and
  notification grouping under their own privacy and lifecycle review.

Multi-user or group access, a hosted service, another AI model or server,
automatic approvals, shared tenancy, analytics and alternate messaging
channels require a separate scope decision. Do not promise unlimited use.
