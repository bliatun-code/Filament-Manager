# Update Metadata Channel

Release builds made with an explicitly configured, anonymously readable
metadata endpoint support the manual **Check for updates** action
and optional automatic update notifications. When automatic checking is
enabled, the app waits briefly after startup and checks at most once per 24
hours. The banner appears when this device can upgrade to a newer version
or switch to the official build of its current version. Disabled channels,
unavailable metadata and failed checks stay silent. Download and
installation always remain manual.

The canonical release workflow uses this public endpoint.

```text
FILAMENT_MANAGER_UPDATE_METADATA_URL=https://api.github.com/repos/bliatun-code/Filament-Manager/releases/latest
```

## Public metadata contract

Custom or non-canonical distribution builds may set:

```text
FILAMENT_MANAGER_UPDATE_METADATA_URL=https://updates.example.org/filament-manager/latest.json
```

The endpoint must:

- be public and require no token, cookie, client certificate, or other secret;
- use HTTPS without embedded credentials, query parameters, or a fragment;
- return a successful response without redirects;
- return at most 64 KiB of JSON in this form:

  ```json
  {
    "tag_name": "v1.2.3"
  }
  ```

The semantic version is sufficient for a version check. The canonical GitHub
endpoint can additionally provide the local desktop's installer. The release
must have a stable `vMAJOR.MINOR.PATCH` tag and list one uploaded, nonempty
asset matching the exact name and URL for that tag. macOS uses the Universal
DMG and Windows x64 uses the NSIS setup EXE. The app opens the official package
in the browser only when the user selects it. **View release** remains pinned
to the project's GitHub release page and works with tag-only feeds, missing
assets and unsupported platforms. In the Client's device panel, the download
belongs to **This device**. The Host's platform is unknown and its update still
uses the release page.

### Comparing builds of the same version

Only the canonical endpoint above can establish an official release. The
response must have the exact stable tag, `draft: false` and `prerelease: false`.
The workflow names releases `Filament Manager v1.2.3 · Build 123`, using
the same run ID that both installers embed. Only that exact title format
with 1–16 ASCII digits supplies a build number. Older titles still identify
a published version. The app leaves the number unknown and ignores the
GitHub release ID, commit, description and asset names when reading it.

At equal semantic versions, a test build can switch to the official build
even for an older title. A release build gets that offer only if the
published build number is known and differs from its own. Local and
unrecognized builds keep the version comparison alone. Build numbers are
opaque strings. A larger number never takes precedence over a version.

The Client can reuse a successful background check in **App versions**
when only the verified Host needs a different build. This leaves the local
banner hidden. Dismissing a same-version offer applies to that version and
published build number, independently of a previous version upgrade.

Do not place access tokens in the URL. Invalid configuration, an absent
endpoint, redirects, network failures, non-success responses, oversized
responses, malformed JSON, and invalid release versions all fail closed. An
absent or invalid endpoint is reported as a disabled update channel without
making a network request; failures from a configured public endpoint are
reported as unavailable release information. These details remain visible from
the manual action. Automatic checks notify only for `UPDATE_AVAILABLE`
and `OFFICIAL_BUILD_AVAILABLE` on the local device.

## Publication model

Keep the metadata and download locations anonymously readable for official
releases.

The URL is compiled into the application. Changing it therefore requires a new
build. Release CI reads `vars.FILAMENT_MANAGER_UPDATE_METADATA_URL` for both
macOS and Windows builds. A canonical tag release fails validation unless that
variable exactly names the GitHub `releases/latest` API shown above. Manual
workflow-dispatch and non-canonical builds may still leave it unset, producing
the disabled channel used for release-candidate testing. The sanitized support
file deliberately does not include the metadata URL.

## Build identity in support files

The build script records non-secret identity fields for the sanitized
`filament-manager-support-v2` file:

- `build.number` comes from `FILAMENT_MANAGER_BUILD_NUMBER` (1–16 ASCII
  digits). The release workflow sets it to the same GitHub Actions run ID
  for macOS and Windows. For other paired builds, use the same value on
  every target.
  A local build without this variable derives a 12-digit fingerprint from
  source inputs, including uncommitted desktop and Companion code.
- `build.commit`: `FILAMENT_MANAGER_BUILD_COMMIT`, or the validated
  `GITHUB_SHA`, otherwise `unknown`;
- `build.target`: `FILAMENT_MANAGER_BUILD_TARGET`, or Cargo's target triple;
- `build.distribution_channel` comes from
  `FILAMENT_MANAGER_DISTRIBUTION_CHANNEL`. The release workflow explicitly
  sets `github-release` for a tag push in the canonical repository and
  `ci-artifact` for manual candidates and other repositories. Without a
  setting, builds default to `ci-artifact` on GitHub Actions and
  `development` elsewhere.

These fields identify the binary being diagnosed without exposing the local
database path, repository checkout path, update endpoint, credentials, or
inventory data.

Library status compares the version, number and build type of a verified
Host with the local Client. The health response and paired desktop headers
expose only `release`, `test`, `local` or `unknown` as the type. Older peers
may omit these fields. A cached snapshot cannot establish a current Host
build type. The Host shows each paired desktop's last report in the
current session. These labels are self-reported display metadata. Pairing
and advertised capabilities still govern access and protocol features.
