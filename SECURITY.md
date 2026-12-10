# Security policy

reliable-requests is published on npm and is still in the 0.x development series. The public API may change before 1.0.

## Supported versions

Security fixes target the latest published minor release line (currently 0.3.x), generally through a new patch or minor release. Older release lines are not maintained separately; upgrade to the latest available release. Development branches are not supported releases.

## Reporting a vulnerability

Do not publish exploitable details in an issue, pull request or public discussion. Use GitHub's private **Report a vulnerability** option in the repository's Security tab when available. If it is unavailable, open a short non-sensitive issue requesting a private contact method.

Include the affected version, environment, expected and actual behavior, a minimal reproduction, and the potential impact. Redact credentials, tokens, private prompts, identifiable data and non-public server URLs.

Reports are reviewed on a best-effort basis; no fixed response or remediation SLA is promised. Coordinate disclosure with the maintainer to allow time for a fix. When appropriate, fixes and affected versions will be communicated through release notes and GitHub security advisories.

For ordinary bugs, use the public issue template with sensitive data removed.

## Deployment boundaries

The demo server binds to 127.0.0.1 and only serves an explicit set of files. It neither proxies nor stores model requests. The browser client connects directly to a loopback model endpoint. Never expose development servers to public networks.
