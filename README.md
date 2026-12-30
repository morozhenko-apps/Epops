<p align="center">
  <img src="assets/epops-large.svg" alt="Epops logo" width="128">
</p>

<h1 align="center">Epops</h1>
<p align="center"><strong>Talk to your ChatGPT Dot through Telegram.</strong></p>

Epops connects your existing ChatGPT Dot to your own Telegram bot.
Send a message, share a photo or receive a reminder in a private Telegram
chat without opening ChatGPT. Your computer does not need to stay online.

## What you can do

- Send text messages to your Dot and receive replies in Telegram.
- Reply to earlier messages to continue a conversation.
- Share photos and photo albums with captions.
- Receive personal notifications from your Dot.
- React to messages where Telegram supports private-chat reactions.
- Share documents up to 15 MiB and receive formatted replies (live testing pending).

## Getting started

You run your own copy of Epops on Cloudflare Workers and connect your own
Telegram bot and ChatGPT Dot. You need a Cloudflare account with Workers,
D1 and KV, an HTTPS hostname, and access to the required MCP event and tool
features in ChatGPT.

Follow the [setup guide](docs/PERSONAL_SETUP.md) to connect your accounts.
Real message transport is disabled until you explicitly enable it.
Keep your credentials outside the repository.

Epops is self-hosted software, not a shared chatbot service. It does not
provide a ChatGPT account or a separate AI model.

## Current limitations

Version 1.0.0 is the first major release. Text, replies, photos, albums, notifications
and private-owner reactions have been verified on one personal deployment.
Document handling and Markdown formatting have passed isolated tests,
but still need live verification. Direct text document reading is limited
to 1 MiB; larger documents use protected binary access.

Group chats, voice, video and outbound files are not supported as full
media flows. Independent installation and recovery testing remain outstanding.
Availability also depends on your account features, tool approvals and
provider usage limits.

## Development

Use Node.js matching [.node-version](.node-version). From the repository root:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run bundle
```

These checks use synthetic local fixtures and require no cloud credentials.
The [engineering guide](docs/README.md) describes the architecture,
acceptance gates and release contract.

## Feedback

[Issues](https://github.com/morozhenko-apps/Epops/issues) are welcome for bug
reports and feature requests. Please use synthetic examples and do not post
credentials, personal messages, chat IDs or private deployment information.

External pull requests are not accepted. Report security issues privately
following the [security policy](SECURITY.md).

Independent project. No affiliation with OpenAI, Telegram or Cloudflare.
Licensed under [Apache-2.0](LICENSE).
