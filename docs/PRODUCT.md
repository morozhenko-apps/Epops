# Product and roadmap

Give one owner a lightweight Telegram conversation with their existing Dot.
Do not require unrelated chats, mailbox history, another model or shared hosting.
Keep the service usable while the owner's computer is off.

## Current scope

The self-hosted pre-alpha supports private text and replies, optional single
photos with captions, and personal outbound notifications. These initial
round trips are verified on one deployment. There is no central hosted
instance or shared account. Each owner provides the required accounts and
deployment; see [personal setup](PERSONAL_SETUP.md).

## Remaining acceptance

- Independent fresh-account setup, exact grant and subscription renewal.
- Restart, timeouts, retries, revocation, retention and retirement.
- Account-specific provider limits and tool/event availability.

## Roadmap

Planned, not released or date commitments:

- Recognize replies in the same private conversation, with bounded quoted
  context. Recognize owner reactions and show truthful message-delivery status.
- Read multi-photo albums as one request, with explicit handling of delayed
  or unavailable media. Retain the single-photo and text experience.
- Improve readable responses, Markdown and copyable code where Telegram
  supports them safely.
- Guided fresh-account setup, connection renewal, restart recovery,
  installation, updates and retirement.
- Evaluate documents, voice and video separately, then pending-task actions
  and notification grouping under their own privacy and lifecycle review.

Multi-user or group access, a hosted service, another AI model or server,
automatic approvals, shared tenancy, analytics and alternate messaging
channels require a separate scope decision. Do not promise unlimited use.
