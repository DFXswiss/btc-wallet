All commits should have one of the following prefixes: REL, FIX, ADD, TST, OPS, DOC. For example `"ADD: new feature"`.
Adding new feature is ADD, fixing a bug is FIX, something related to infrastructure is OPS etc.

Commits should be atomic: one commit - one feature, one commit - one bugfix etc.

When you tag a new release, use the following example:
`git tag -m "REL v1.4.0: 157c9c2" v1.4.0 -s`
You may get the commit hash from git log. Don't forget to push tags `git push origin --tags`

Alternative way to tag: `git tag -a v6.0.0 2e1a00609d5a0dbc91bcda2421df0f61bdfc6b10 -m "v6.0.0" -s`

When tagging a new release, make sure to increment version in package.json and other files (we have a script for that: `./scripts/edit-version-number.sh`)  
In the commit where you up version you can have the commit message as
`"REL vX.X.X: Summary message"`.


Do *not* add new dependencies. Bonus points if you manage to actually remove a dependency.
The Spark wallet is the exception: `@breeztech/breez-sdk-spark-react-native` is the wallet itself and stays. Its Node build `@breeztech/breez-sdk-spark` is a dev dependency for the funded end-to-end tests only, where it drives a second Spark wallet; it is never part of the app.

Every pull request and every push to `develop` runs the `Tests` workflow (`lint` and `unit`) on GitHub-hosted runners; the push run gives the `develop` → `main` release pull request, which auto-release-pr opens with `GITHUB_TOKEN` and which therefore starts no pull request workflow, its results on the same commit; a pull request that touches the handbook also runs `Handbook Build Check`. Every workflow run started by a pull request or by a push of a branch must end within 10 minutes, waiting included; a job's `timeout-minutes` is a guard, not the way to meet that rule. The only exception is the store release `release.yml`, started by the `vX.Y.Z` tag that `auto-tag.yml` pushes after a push to `develop`: it publishes builds (macOS + store uploads, 32-40 minutes in its last runs) and is not a check of a pull request. Workflows that run only on manual dispatch or on a schedule are outside the rule.

End-to-end tests (Detox, Android) take about an hour, so they run only when started by hand: **Actions → Tests e2e Android → Run workflow** on the branch (check **funded** for the suites that move real sats); see `tests/e2e/README.md`.
