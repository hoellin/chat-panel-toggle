# Security policy

## Reporting a vulnerability

Report a vulnerability privately, not in a public issue: on this repository's Security and quality tab, select Report a vulnerability to open [the report form](https://github.com/hoellin/chat-panel-toggle/security/advisories/new). Without a GitHub account, report it to [Obsidian's support](https://obsidian.md/help/resources).

No response time is promised.

## Scope

This policy covers the plugin and its release process, from the workflows that build, test, and attest each release to the published releases, which [README.md](README.md) shows how to verify. Claudian and Obsidian are outside it: report a vulnerability in Claudian to [its maintainer](https://github.com/YishenTu/claudian), and one in Obsidian to Obsidian's support.

## Supported versions

Fixes ship in new releases; only the newest release is supported.

## Known gaps

Every tool and build that CI runs, beyond GitHub's runner images and the signed Ubuntu packages that apt installs, is checked against a lockfile, a pinned commit, or a SHA-256 digest before use, except:

- Node, when `actions/setup-node` downloads it instead of finding it on the runner image.
- The lint tools that the `obsidianmd/obsidian-workflows` action installs without a lockfile. The workflow passes that install npm settings that refuse install scripts, git dependencies, and versions published in the last seven days. The action passes even when that install or its scan fails; its job summary then reads Inconclusive.
- The builds the canary runs to try new releases as they come out, each while it is not pinned: Claudian's newest release; Obsidian's newest public release, whose file names and Electron version the canary then reads, unchecked, from the version list on the default branch of wdio-obsidian-service, the suite's test service; and that Electron version's chromedriver, checked only against the digests Electron lists beside it. Whatever that list says, the canary takes each build from Claudian's, Obsidian's, or Electron's own releases, and no release depends on it.

The digests pinned for the installers of Obsidian 1.5.11, the old installer in the end-to-end tests, are those of their first download, since GitHub records none for them.

Obsidian's community directory scans each release of a listed plugin and checks that its `main.js` matches a build of the source; the first release comes before the listing, so it is published before either check.
