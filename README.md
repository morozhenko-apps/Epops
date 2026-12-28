# TeleDot

A self-hosted bridge between a private Telegram bot and an existing ChatGPT Dot.
Each owner runs a separate Cloudflare Worker. The proposed design uses MCP Events
for requests and an MCP tool for replies. No central TeleDot service is planned.

**Pre-alpha.** Includes the Telegram ingress validator and an [offline signed MCP event probe](docs/PROBE.md).
There is no deployable bot yet. Availability of event-triggered tasks and tool
approvals on the target account must be tested. Provider usage limits apply.

## Run locally

Use Node.js matching [.node-version](.node-version). Run `npm test` from the
repository root. The current suite needs no dependencies, accounts or credentials.
It executes TypeScript via Node's type stripping and does not type-check it.

## Contribute

Read [AGENTS.md](AGENTS.md) and the [engineering guide](docs/README.md).
Target pull requests at dev. Follow the [security policy](SECURITY.md) for private reports.

Independent project. No affiliation with OpenAI, Telegram or Cloudflare.
Licensed under [Apache-2.0](LICENSE).
