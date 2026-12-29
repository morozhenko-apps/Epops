# Offline event probe

Intent: exercise the [OpenAI event contract](https://developers.openai.com/plugins/build/mcp-events)
in isolation from the Worker transport. Run `node --test tests/probe.test.mjs`.
The receiver is an injected simulator on a reserved .invalid hostname. No network,
credentials, external identities or persistent state are involved. Roll back by
reverting the probe files. There is no migration.

The harness exercises authenticated-principal checks after authentication, challenge
verification, a signed synthetic event and a correlated MCP tool call. A 2xx proves
receipt only. The test receiver checks the exact body using an independent HMAC API.
The probe accepts a single active synthetic subscription, no replay and no key rotation.
Restarting drops all state. Never mount this harness as a public endpoint.

## Live gate

Use the separately authenticated [Worker probe](WORKER.md) for a live test.
Do not mount the offline harness or weaken its fixture URL check. Confirm a
signed synthetic event and correlated reply separately, then unsubscribe.
Use no real Telegram data and retain only sanitized acceptance results.
