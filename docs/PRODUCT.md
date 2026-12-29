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

## Candidates for future work

These are proposals, not release commitments or implemented capabilities.

- Improve owner-only status, reactions, long responses and safe diagnostics.
  No public diagnostics, message content or sensitive identifiers.
- Guided independent setup and verified install, update, uninstall and recovery.
- Documents in both directions and media albums, only after reviewing
  supported transport, limits and privacy. Evaluate video and other clients
  separately.
- Voice and reply context, subject to platform permission and support.
- Pending task management, interactive actions and notification grouping,
  subject to their own authorization and lifecycle review.

Multi-user or group access, a hosted service, another AI model or server,
automatic approvals, shared tenancy, analytics and alternate messaging
channels require a separate scope decision. Do not promise unlimited use.
