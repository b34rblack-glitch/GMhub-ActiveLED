---
name: release-module
description: Cut a release of this Foundry module — bump module.json version, commit, push to main. The existing GitHub Action then builds the zip and publishes the GitHub Release. Use when the user asks to "cut a release", "publish vX.Y.Z", or "bump and release".
---

# release-module

`.github/workflows/release-on-commit-module.yml` is already wired to fire
on any push to `main` that touches `module.json` — it zips the repo,
reads the new version, and publishes a GitHub Release with that tag.
This skill drives the one piece that's still manual: bumping the version
in `module.json` and getting a clean commit onto `main`.

## Inputs

Ask the user (only if not already specified) for:

1. **Bump level**: `patch` | `minor` | `major`, OR an explicit version.
   - patch: bug fix only (1.3.0 → 1.3.1)
   - minor: backwards-compatible feature (1.3.0 → 1.4.0)
   - major: breaking config/setting change (1.3.0 → 2.0.0)
2. **Release note**: one short line that will become the GitHub Release
   body (the workflow uses the head commit message as the release notes).

## Steps

1. Confirm working tree is clean and current branch is the one the user
   wants to release from. The workflow fires on `main`, so if releasing
   from anywhere else, the release won't actually happen until that
   branch merges to `main`.
   ```bash
   git status --short
   git branch --show-current
   ```
2. Read current version, compute new version:
   ```bash
   node -e '
     const fs = require("fs");
     const m = JSON.parse(fs.readFileSync("module.json","utf8"));
     console.log(m.version);
   '
   ```
3. Run the foundry-lint and i18n-parity skills' check scripts. Abort if
   either fails — a release with a broken module helps nobody.
4. Edit `module.json` to the new version (preserve the file's existing
   formatting). Only the `version` field changes.
5. Commit with a short, release-flavored message — this message becomes
   the release body:
   ```
   Release v<NEW>: <short release note>
   ```
6. Confirm with the user before pushing. Pushing to `main` triggers the
   release workflow and creates a public GitHub Release; that's not
   something to do silently.
7. Push:
   ```bash
   git push -u origin <branch>
   ```
   If `<branch>` is not `main`, remind the user the release will only
   actually fire once the change reaches `main` (e.g. via a merged PR).

## Don'ts

- Don't tag manually. The workflow creates the `vX.Y.Z` tag itself; a
  pre-existing tag will conflict and the release step will fail.
- Don't edit any other field in `module.json` as part of a release
  commit. Compatibility bumps, URL changes, etc. are separate commits
  so the release notes stay focused.
- Don't `--force` push. If you've made a mistake, cut another patch
  release rather than rewriting history.
- Don't run this skill while a release for the same version is already
  in-flight on GitHub Actions.
