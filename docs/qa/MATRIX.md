# Acceptance matrix

| Gate | Stimulus | Required evidence |
| --- | --- | --- |
| Local ingress | Missing config, invalid secret, wrong method | No body read |
| Local ingress | Foreign sender, group, bot, forwarded or empty text | Ignored without dispatch |
| Local ingress | Invalid JSON or UTF-8, split code point, lying size header | Reject malformed input, allow exact cap, cancel on overflow |
| Storage | Concurrent duplicate and crash after enqueue | One durable job, restart resumes |
| OAuth | Wrong resource, redirect, missing owner configuration or limiter, oversized bodies | No grant or registration; discovery remains available; limits enforced before parsing |
| MCP | Oversized verification response | No subscription activated |
| MCP | Wrong principal, expired subscription, invalid challenge or redirect | No application data sent |
| MCP | Renew, unsubscribe, replay same ID | One active subscription, no post-revocation dispatch |
| Cloud | Unique event from test tenant | Dot calls reply tool with matching marker and request ID |
| Telegram | Two overlapping tasks finish in reverse order | Correct private replies, no duplicates |
| Recovery | Timeout after Telegram accepts send | Unknown status, no automatic duplicate |
| Privacy | Inspect synthetic failure logs and teardown | No message content or secrets, revoked access stays revoked |

Ingress and selected MCP cases run offline with a simulated receiver. Cloud acceptance remains pending. Record live evidence against a specific SHA.
