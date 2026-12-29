# Security

This project is pre-alpha. Use synthetic data for testing.
Keep tokens in Worker Secrets and local development secrets in ignored files.
Never include identifiers, tokens, signed URLs, message bodies or credentials in reports.
Rotate exposed credentials and revoke affected subscriptions immediately.

Operational diagnostics use bounded aggregate outcomes or fixed error codes
only. Do not log successful message traffic, raw exceptions, bodies, headers,
credentials, provider URLs, message or account identifiers. Keep any necessary
sanitized reproduction and deployment-specific acceptance evidence restricted,
not in public issues, commit history, or persistent verbose traces.

Report vulnerabilities privately to contact@morozhenko.com with the affected revision,
minimal sanitized reproduction and expected impact. Avoid public issues for disclosures.
