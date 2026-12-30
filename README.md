<p align="center">
  <img src="assets/epops-large.svg" alt="Epops logo" width="128">
</p>

<h1 align="center">Epops</h1>
<p align="center"><strong>Your ChatGPT Dot, in your private Telegram chat.</strong></p>

Epops is an open-source, self-hosted bridge for an existing ChatGPT Dot.
It lets you send messages, photos or photo albums to your own Telegram bot
and receive a reply or a personal notification in the same private chat.
Your computer does not need to be online.

Each owner deploys their own Cloudflare Worker and connects their own bot
and ChatGPT account. Epops is not a hosted service, and it does not provide
a ChatGPT account, a model or access to anyone else's bot.

## What works

- Private text messages and replies correlated to the original message,
  including bounded same-chat reply context.
- Single photos and bounded multi-photo albums with captions, read through
  an authenticated indexed tool rather than shared as public links.
- Informational owner reactions to confirmed outbound messages, where
  the Telegram private-chat update is supported.
- Personal notifications from the connected Dot, with optional safe Markdown
  for replies and notifications in unified real mode.
- Protected inbound documents up to 15 MiB in unified real mode; exact request
  access, no public file URLs and no persistent file bytes. Direct UTF-8 text
  is limited to 1 MiB; larger files use the protected binary resource.
- Separate owner authorization, encrypted temporary message data, bounded
  retries and duplicate protection.

The 0.3.0 source includes these capabilities. Document and Markdown paths
have passed isolated tests; their actual Telegram and Dot host behavior is
not yet verified. Live text, reply context, photo, album, notification and
private-owner reaction paths have been verified on one personal deployment. The project is still pre-alpha:
installation on a fresh independent account and all recovery scenarios
have not been verified live. Group chats, voice, video, outbound files and other
attachments are not supported as full media flows. Account access, event-triggered tasks, tool approvals
and provider usage limits must be checked for your own deployment.

## Set up Epops

You need your own Telegram bot, a Cloudflare account with Workers, D1 and KV,
a dedicated HTTPS hostname, and a ChatGPT Dot account that supports the
required MCP event and tool features.

Follow the [personal deployment guide](docs/PERSONAL_SETUP.md), including
the isolated synthetic test before enabling real message transport. The
real suite is off by default and uses one explicit enable switch. Keep all personal
configuration and credentials outside the repository.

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
