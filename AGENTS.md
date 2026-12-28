# TeleDot engineering contract

## Start work

Fetch remote refs on every start or resume. Read this file, the [documentation index](docs/README.md),
relevant contracts, open issues and source at the same origin/dev revision.
Check the working tree and other worktrees. Create a dedicated task branch from verified
origin/dev. Reuse an existing branch only for its unfinished task. Preserve concurrent edits.
Keep code and documentation in separate commits. Write code, logs and documentation in English.

## Boundaries

One owner, one bot, one Dot per deployment. Keep ingress, routing, storage, MCP and
Telegram delivery separable. No personal identifiers, production data, credentials,
machine paths, private deployment details or task diaries in the repository.
Use synthetic fixtures and stable error codes. Never log raw exceptions, bodies,
chat IDs, bot API URLs, callback URLs or tokens. See [security policy](SECURITY.md).

## Delivery

Run focused tests during work and the full relevant suite at the final gate.
Add regression cases for behavior changes. Document intent and rollback before
changing architecture or persistence. Keep required checks intact. No manual CI
dispatch, repeated polling or external writes for routine validation.
Use PRs into dev. Never rewrite permanent branches or change protection settings.
An authorized merge into dev does not authorize promotion, tags or deployment.
Follow the [release contract](docs/RELEASE_CONTRACT.md). Keep this full file identical
on both branches at promotion. Report the exact revision, evidence, remaining risks and checks.

After an authorized merge fetch remote state and verify integration including squash merges.
Only clean up the task branch after checking its head, other worktrees, dependent work,
local changes and open PRs. Preserve any uncertain or unmerged ref. Never bulk-delete.
