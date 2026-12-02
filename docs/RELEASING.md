# Releasing reliable-requests

Version 0.2.0 was published to [npm](https://www.npmjs.com/package/reliable-requests/v/0.2.0) on 2026-11-30 by `stairrax`. Package preparation was merged through [PR #12](https://github.com/Stairrax/reliable-requests/pull/12). See the [validation record](NPM_VALIDATION_2026-11-30.md) and [release notes](RELEASE_NOTES_0.2.0.md). Version 0.2.1 was subsequently published manually.

## Package review

- Confirm the npm package name immediately before publishing. A registry 404 indicates no published package, but does not reserve the name or guarantee npm will accept it.
- Review the contents reported by `npm pack --dry-run` and preserve the MIT copyright and permission notice.
- The maintainer has confirmed authorship of the project apart from AI-assisted contributions. The repository history inspected during preparation attributes all existing commits to Stairrax; this is supporting evidence, not proof of every line's origin. No third-party runtime dependencies or third-party source notices were found in `src/`. The usage guide records that the implementation was independently written, without copied source from helper-with-conspects.
- Recheck provenance for any additional code introduced before release. TypeScript is a development dependency and is not bundled into the package.
- Leave the v0.1.0 tag and GitHub release unchanged. They retain GPL-3.0-only; the new release uses MIT.

## Validation

```bash
npm ci
npm run check
npm pack --dry-run
```

`npm run check` includes existing runtime tests plus an actual archive installation in an isolated temporary application. It exercises HTTP, both stream protocols, public errors, metrics, and TypeScript consumers in NodeNext and Bundler modes. The negative type fixtures must produce their expected diagnostics. Browser CI also verifies that the public entry loads in Chromium, Firefox, and WebKit.

Optional real-model runs remain documented in the usage guide. Live forced interruption with LM Studio and llama.cpp passed in the [December 2 manual runs](LIVE_TESTS_2026-12-02.md). The same record documents live llama.cpp browser checks, phase-timeout runs on all three servers and bounded stress runs (reduced workload on LM Studio). The record also includes successful preflight header captures on all three servers, with LM Studio requiring CORS to be enabled in the tested configuration. Wider browser/server/model coverage remains a separate task.

## Automated releases with npm Trusted Publishing

The `.github/workflows/publish.yml` workflow validates a stable GitHub Release, checks that its tag equals `v` plus the package version and that its commit is on main, runs `npm run check`, and prepares an archive. Only the release publication job receives OIDC permission. It verifies the archive checksum and publishes the archive to npm with provenance. Pull requests and ordinary manual workflow dispatches validate the package without publishing. An explicitly confirmed manual dispatch on main can publish the existing latest stable GitHub Release; prereleases are excluded. Both publication paths share a concurrency group and refuse versions already published or older than an existing stable npm version.

After this workflow is merged into main, configure the package on npmjs.com under Settings → Trusted publishing:

- Provider: GitHub Actions
- Organization or user: Stairrax
- Repository: reliable-requests
- Workflow filename: publish.yml
- Environment name: leave empty
- Allowed actions: enable direct npm publish; dist-tag management is not required.

See the [npm trusted publishing guide](https://docs.npmjs.com/trusted-publishers/). Configure the connection shortly before the next release: npm requires the first successful publication within two days of creating the connection. If it expires, delete it and recreate it. No npm token or GitHub secret is required.

For each new stable version:

1. Update package.json, package-lock.json and CHANGELOG.md.
2. Run the validation checks and merge the version change to main after CI passes.
3. Create and publish a GitHub Release with a matching new tag (for example v0.2.2), targeting the verified main commit.
4. Check the Publish npm package workflow and verify the new version on the registry. Confirm the published archive by installing it in a fresh consumer.

Do not recreate an old release or reuse an already published npm version. A manual workflow dispatch with publication unchecked is validation only. An unsuccessful publish must be investigated in GitHub Actions; do not assume the release reached npm.

### Retry an unpublished stable release using GitHub Actions

If the release event did not start a run, open the Publish npm package workflow, choose Run workflow on main, enter the existing version without `v` and check Publish the verified existing release to npm. The workflow requires the latest published stable GitHub Release, checks out its unchanged tag, verifies the manifest and main ancestry, and confirms that the package source files match the workflow's main commit. It revalidates the package and checks the registry before publication. Leave the checkbox unchecked for validation only. Do not move or recreate the tag. The OIDC provenance identifies the main workflow invocation; the verified archive is built from the release tag. The workflow filename and trusted-publisher settings remain unchanged.

## Manual fallback

Use a new version number for subsequent npm releases; do not try to republish 0.2.0. After maintainer review, verify npm account access and rerun the checks. Inspect the final upload with `npm publish --dry-run` before publishing with `npm publish --access public`. Complete the registry's authentication challenge when prompted. Do not commit tokens or credentials.

After publication, install the exact new version in a fresh application and repeat consumer checks against the registry package. Date the changelog and update the documentation. Create the corresponding GitHub release from the verified source commit.
