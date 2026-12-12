# Developer tooling

## actionlint

Install the system binary with `brew install actionlint`. Use version 1.7.12 to
match CI, which downloads that exact release and verifies its SHA-256 checksum
before extraction. Updating it requires reviewing the new version and checksum.

`pnpm lint:workflows` reads every GitHub Actions workflow and fails on syntax,
expression or scanner errors. ShellCheck integration is deliberately disabled
on both CI and local runs, so installing optional tools does not change results.
This is a separate command, not a new system-binary prerequisite for
`pnpm validate`. CI enforces it after installation with read-only permissions.

The wrapper explains missing binaries and propagates scanner exit statuses.
For local fixture checks, append a workflow path to the command.
