# Release Integrity And Supply Chain

The [tagged release workflow](../../.github/workflows/release-build.yml)
publishes after verifying the installer artifacts, checksums, source SBOM, and
required provenance. The candidate packages are downloaded and installed from
the verified workflow artifacts. The Universal 2 DMG is tested on native Apple
Silicon and Intel runners. The Windows gate tests clean NSIS installation and
upgrades from the pinned published MSI and NSIS installers. The Windows
installer and installed executable must both report Authenticode `NotSigned`.

Immediately after upload, the macOS and Windows build jobs download their
own ZIP by artifact ID. If GitHub returns HTTP 404, the job retries after
2, 4, 8 and 16 seconds. The job checks the ZIP against the upload digest
before extraction, then verifies the installer checksum before testing it.
Other HTTP errors and checksum mismatches stop the job immediately.

Release publication uses the separate `github-release` environment and an
exact `refs/tags/v<package-version>` source check. The GitHub environment must
also be configured to accept only `v*` tags. One tag ruleset restricts creation
to the release maintainer; a second prevents updates, non-fast-forward changes,
and deletion. The publish job resolves the remote tag again immediately before
creating a draft and requires it to still point to the workflow commit. It
uploads without replacement, verifies the remote asset names and sizes against
the local verified set, and only then publishes. If the job fails before
publication, it removes only the draft created by that run. Apple credentials
remain isolated in the separate `macos-release` environment. The Intel smoke
receives no signing or notarization secrets; it uses the public
`EXPECTED_APPLE_TEAM_ID` repository variable to verify the already signed
artifact.

GitHub release immutability applies after publication and only to releases
created after the repository setting was enabled. Drafts remain editable so
the workflow can upload and verify the complete asset set before making it
public.

## Release Assets

A tagged release contains:

- the Developer ID-signed, notarized, and stapled Universal 2 DMG for Apple
  Silicon and Intel;
- the unsigned per-user Windows x64 NSIS installer (`_x64-setup.exe`);
- one SHA-256 manifest for each installer;
- `Filament-Manager_<version>_source.spdx.json`, an SPDX 2.3 source dependency
  SBOM;
- `SHA256SUMS-sbom.txt` for that SBOM; and
- when the repository is public, a Sigstore JSON bundle containing GitHub
  artifact attestations for the DMG and NSIS installer.

The source SBOM is generated from a clean checkout with a pinned Syft version,
then checked by the repository's fail-closed validator. It describes
dependencies discoverable from the source tree and lockfiles. It can include
development and build dependencies; it is not an exact inventory of files or
runtime libraries inside either installer.

The scheduled dependency-security workflow separately checks both npm
lockfiles and the Cargo graph for live vulnerability advisories and license
policy violations. See
[Dependency Security And License Policy](DEPENDENCY_SECURITY.md). These
network-dependent checks deliberately remain outside the deterministic
`npm run verify` gate.

## Verify Checksums

Use the platform-specific instructions for the installer itself:

- [macOS installation and verification](MACOS_DISTRIBUTION.md)
- [Windows installation and verification](WINDOWS_DISTRIBUTION.md)

On macOS or Linux, the SBOM checksum can be checked with:

```bash
sha256sum --check SHA256SUMS-sbom.txt
```

On macOS systems without `sha256sum`, use:

```bash
expected="$(awk '{print $1}' SHA256SUMS-sbom.txt)"
actual="$(shasum -a 256 Filament-Manager_*_source.spdx.json | awk '{print $1}')"
test "$actual" = "$expected"
```

When the matching source tag is checked out, the SBOM shape, application
version, package graph, and privacy contract can also be validated with:

```bash
version="<version>"
node scripts/verify-release-sbom.mjs \
  "Filament-Manager_${version}_source.spdx.json" \
  --expected-package=bambu-filament-manager \
  --expected-version="$version"
```

## Verify Public Build Provenance

GitHub artifact attestations are generated only for public tag releases. The
public release cannot be published unless both installers are rechecked and
attested in the separate least-privilege provenance job.

With GitHub CLI installed, verify a downloaded installer against the tagged
release workflow:

```bash
gh attestation verify Filament-Manager_<version>_<platform>.<ext> \
  --repo bliatun-code/Filament-Manager \
  --signer-workflow bliatun-code/Filament-Manager/.github/workflows/release-build.yml \
  --source-ref refs/tags/v<version>
```

Retain the release's `.sigstore.json` bundle for offline verification.

Checksums prove byte identity with the published manifests, and attestations
bind public installer artifacts to the release workflow and source tag. Neither
is proof that an artifact is vulnerability-free. Report security concerns
through [the security policy](../../SECURITY.md).

The repository is public. Follow
[Public Repository Security](PUBLIC_REPOSITORY.md) for the current full-history
secret-scanning procedure and the separate clean-mirror audit used for future
source exports. The ordinary public-readiness check covers the current tree
only.

## Retaining releases

Publish from the maintainer workstation with the signed tag, GitHub CLI and
access to the local release archive. Use the version from the release commit.

```sh
npm run release:publish -- "v<version>"
```

Replace `v<version>` with the signed tag. The command verifies the tag, pushes
it to the canonical repository, waits for the successful tag workflow for that
commit and runs retention. If the workstation goes offline or the process
stops, rerun the same command. It resumes when the same tag already exists on
GitHub. The hosted workflow includes the recovery command in its summary.

Retention keeps the three newest stable releases by publication date, the
release marked Latest, the shared MSI fixture archive, and the release pinned
for NSIS upgrades. It reads both Windows manifests from the same commit on
the canonical `main` and checks the pinned downloads before planning any
removals. Drafts and prereleases stay in place. See the
[MSI migration manifest](../../scripts/windows-nsis-msi-sources.json) and the
[NSIS upgrade manifest](../../scripts/windows-nsis-upgrade-source.json).

Preview the current keep and removal lists with the following command.

```sh
npm run release:retention
```

The archive defaults to `~/Documents/Filament Manager Studies/GitHub release archive`.
Set `FILAMENT_RELEASE_ARCHIVE_DIR` before publication to use another durable
local directory. For a standalone run after publication,
`npm run release:retention -- --apply --tag "v<version>" --archive-dir "<directory>"`
uses the specified archive and requires the tag to be the current Latest.

Before removing any eligible GitHub release entry, the local command archives
the release metadata and every uploaded asset, including its installers,
checksums, SBOM and provenance. It verifies the downloaded bytes against
GitHub's asset sizes and SHA-256 digests and checks published checksum files.
The command deletes whole release entries only after archive verification.
The original Git tags and source commits remain available for historical links
and database fixtures.

### Windows MSI migration fixtures

The four original per-user x64 installers from v0.33.0, v0.34.0, v0.35.0 and
v0.35.1 are distributed as individual assets in a dedicated immutable GitHub
prerelease. Its tag is recorded in the MSI migration manifest. Retention
checks the published archive and each asset's digest against the manifest,
so the original release entries can be archived locally and removed.
[Windows MSI fixture archive](https://github.com/bliatun-code/Filament-Manager/releases/tag/windows-msi-migration-fixtures-v1)

Use the following procedure to create or recover a fixture archive.

1. Take the original MSI files from the published releases or the verified
   local copies under `<archive-dir>/<version-tag>/published-assets/`. Verify
   each filename and SHA-256 against the MSI migration manifest.
2. Upload the files to a draft under a dedicated fixture tag. Confirm the
   four asset names, sizes and SHA-256 digests, publish as a prerelease with
   Latest disabled, and confirm GitHub reports it as immutable. Use a new
   fixture tag and update the manifest when replacing a published archive.
3. Test the archive on a pull request. All six Windows NSIS pilot migration
   scenarios must pass with the pinned files, along with the release
   rehearsal's migration from v0.35.1. Once `main` uses the verified archive,
   the normal local retention command can archive and remove eligible release
   entries. [Windows NSIS pilot](../../.github/workflows/windows-nsis-pilot.yml)
