# Releasing 0.2.0

Version 0.2.0 was published to [npm](https://www.npmjs.com/package/reliable-requests/v/0.2.0) on 2026-11-30 by `stairrax`. Package preparation was merged through [PR #12](https://github.com/Stairrax/reliable-requests/pull/12). See the [validation record](NPM_VALIDATION_2026-11-30.md) and [release notes](RELEASE_NOTES_0.2.0.md). Publication is not automated.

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

## Future publications

Use a new version number for subsequent npm releases; do not try to republish 0.2.0. After maintainer review, verify npm account access and rerun the checks. Inspect the final upload with `npm publish --dry-run` before publishing with `npm publish --access public`. Complete the registry's authentication challenge when prompted. Do not commit tokens or credentials.

After publication, install the exact new version in a fresh application and repeat consumer checks against the registry package. Date the changelog and update the documentation. Create the corresponding GitHub release from the verified source commit.
