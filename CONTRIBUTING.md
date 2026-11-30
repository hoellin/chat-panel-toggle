# Contributing

Bug reports are welcome through the [bug form](https://github.com/hoellin/chat-panel-toggle/issues/new?template=bug.yml), and vulnerabilities through private reporting, as [SECURITY.md](SECURITY.md) explains. Pull requests are by invitation.

There is no code of conduct; [GitHub's Acceptable Use Policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies) apply.

## Code

- `src/core.ts` decides each next step from an explicit state and imports nothing.
- `src/adapter.ts` reads the state of Obsidian and Claudian, performs each step, and waits for its effect.
- `src/main.ts` registers the commands, watches for the floating box, and holds the queue that runs all work.
- `src/private.ts` declares the undocumented surfaces of Obsidian and Claudian that the plugin uses.
- `scripts/` builds `main.js`, runs the checks, rebuilds `main.js` from the tracked files alone, lets into CI's workspace only the artefact files expected, with their digests, and checks that a release's tag, version files, and changelog agree.
- `tools/` holds the format, lint, type, unit, and mutation tooling, and the unit tests.
- `e2e/` holds the end-to-end suite and `pins.json`, which names each Obsidian, chromedriver, and Claudian build the suite runs, bar the canary's, with its SHA-256 digest.

`tools/` and `e2e/` have lockfiles of their own, so that building needs only the root lockfile, which holds esbuild and, as a peer dependency that `npm ci --omit=peer` leaves out, Obsidian's typings. A pull request that moves `e2e/`'s typings moves the root's too, as a unit test requires. [DECISIONS.md](DECISIONS.md) gives the reasons for the design.

## Checks

```sh
npm ci --ignore-scripts
npm ci --ignore-scripts --prefix tools
npm ci --ignore-scripts --prefix e2e
npm run check
npm run mutation
```

`npm run check` checks formatting, lints, type-checks, runs the unit tests, which must cover every line and branch of `src/core.ts`, builds `main.js`, and checks that the tracked files alone reproduce it; it runs every step, then names those that failed. `npm run mutation` runs the mutation tests of the core, which fail on any surviving mutant.

On `main` and on pull requests into it, CI runs both on Node 26, along with:

- `obsidianmd/obsidian-workflows`, Obsidian's action mirroring the community directory's checks
- `eslint-plugin-obsidianmd` as built from a pinned commit of its `master` branch
- the build under Node 22, 24, and 26, compared byte for byte with the checked one
- actionlint and zizmor on the workflows
- the end-to-end suite

Every push to another branch runs `npm run check`.

The end-to-end suite runs in CI, through `.github/actions/e2e`: each cell fetches the builds it needs, checks them against `e2e/pins.json`, and runs the suite on a desktop of its own, since the tests check which window has the keyboard. Run by hand, the CI workflow can run one cell, chosen specs, or a sweep across the pinned Claudian or Obsidian releases, with or without the checks beyond `npm run check`, which always runs, since every cell tests the `main.js` it builds.
