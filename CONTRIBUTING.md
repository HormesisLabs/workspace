# Contributing

Outside pull requests, issues and discussions are welcome. Contributions are
accepted under [Apache-2.0](LICENSE), with a Developer Certificate of Origin
(DCO) 1.1 sign-off on every commit. By signing off you certify the contribution
under https://developercertificate.org/ (including your right to submit it and
the public record of your contribution and sign-off).

Use `git commit -s` to add `Signed-off-by: Your Name <you@example.com>`.
Use your own name and email; do not sign off for someone else. No CLA is required.

For bugs, include reproduction steps, expected and actual results, your OS and
app version, and relevant logs with private information removed. Report security
issues privately as described in [SECURITY.md](SECURITY.md).

## Building and checking a change

```bash
npm ci
node node_modules/electron/install.js
npm run rebuild:native
npm run build:mcp
npm run dev
npm run typecheck
npx vitest run --maxWorkers=1
npm run test:mcp
```

Keep pull requests focused, explain the user-visible effect, and include tests
for behavior changes. See [docs/build.md](docs/build.md) for source-build defaults and
[TRADEMARKS.md](TRADEMARKS.md) before distributing a fork.

Please follow the [code of conduct](CODE_OF_CONDUCT.md) in project spaces.
