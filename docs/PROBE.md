# Offline event probe

Intent: exercise the [OpenAI event contract](https://developers.openai.com/plugins/build/mcp-events)
before committing to a Worker transport. Run `node --test tests/probe.test.mjs`.
The receiver is an injected simulator on a reserved .invalid hostname. No network,
credentials, external identities or persistent state are involved. Roll back by
reverting the probe files. There is no migration.

The harness exercises authenticated-principal checks after authentication, challenge
verification, a signed synthetic event and a correlated MCP tool call. A 2xx proves
receipt only. The test receiver checks the exact body using an independent HMAC API.
The probe accepts a single active synthetic subscription, no replay and no key rotation.
Restarting drops all state. Never mount this harness as a public endpoint.

## Live gate

Before using a real Dot, implement OAuth, authenticated MCP HTTP framing, encrypted
persistent subscriptions with rotation, bounded retries and connection-time outbound
address enforcement. Do not remove the fixture URL check to enable live delivery.
Confirm the plugin lists teledot.message.received, subscribe the Dot and ask it to echo
the synthetic marker through teledot_reply using the original request_id. Record
receipt and reply separately, including approval prompts and latency. Unsubscribe
and verify no further delivery. Use no real Telegram data during this gate.
