# Release contract

Require explicit owner authorization for promotion, deployment and publication.
Freeze the candidate SHA, version, enabled targets and rollback revision. Verify
current dev ancestry, exact test results, dependency locks when present and
[acceptance gates](qa/MATRIX.md). Do not silently skip an enabled target. The MCP server version is owned by
`src/version.ts` and must match the source release tag in both the
synthetic and real scopes. The independent self-hosted acceptance status
determines whether the release remains a prerelease.

Promote reviewed changes to main via PR with the full AGENTS.md. Use a single
deployment owner per environment. No concurrent Git and manual deployments.
Apply additive, backward-compatible D1 migrations first. Test recovery on a disposable
database. Keep secrets outside Git and build artifacts.

Verify the deployed revision, schema, owner-only rejection and a synthetic round trip
before declaring success. On regression pause ingress and retries, preserve pending
records and restore the last compatible Worker. Avoid destructive schema reversal.
Report source integration, publication and live acceptance separately.
