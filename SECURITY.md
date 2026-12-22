# Security policy

## Reporting a vulnerability

Please report security issues **privately**, never in a public issue, pull request or discussion.

Use GitHub's private vulnerability reporting: on this repository, open **Security → Report a vulnerability**. Include
the package and its version, what an attacker can do, and the steps to reproduce it. If you cannot use GitHub, write
to **team@foliwake.org**.

You get an answer within three working days. We confirm the issue, agree a disclosure date with you, release the fix
as a new version of the packages, with a note in their `CHANGELOG.md`, and then publish an advisory that credits you,
unless you prefer not to be named.

## Supported versions

The packages are in public beta and share one version. Security fixes go into the latest published release; there are
no long-term support branches yet.

## Scope

In scope: every package published from this repository (the `@foliwake/*` packages, `foliwake` and
`create-foliwake`). The engine (server, dashboard, delivery, Docker image) lives in
[foliwake/foliwake](https://github.com/foliwake/foliwake) and has its own policy.
