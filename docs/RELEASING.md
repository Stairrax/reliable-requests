# Releasing 0.2.0

The package preparation was merged through [PR #12](https://github.com/Stairrax/reliable-requests/pull/12). See the [validation record](NPM_VALIDATION_2026-11-30.md) and prepared [release notes](RELEASE_NOTES_0.2.0.md). No npm publication is automated. The `private` flag has been removed for the first publication. The maintainer has verified CLI login as `stairrax`; publication must be run from that authenticated environment.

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

Optional real-model runs remain documented in the usage guide. Live forced interruption with LM Studio and llama.cpp is still unverified; do not describe it as passing.

## Publication

After maintainer review, verify access to the intended npm account, confirm the name, confirm that `private` is absent and rerun the checks. Use `npm publish --dry-run` to inspect the final upload before explicitly publishing. Do not commit tokens or credentials.

Publish version 0.2.0 with `npm publish --access public`, then install `reliable-requests@0.2.0` in a fresh application and repeat the consumer checks against the registry package. After successful publication, date the changelog entry. Only after successful publication should the README advertise `npm install reliable-requests` without the archive preparation step. Create the v0.2.0 GitHub release from the verified commit.
