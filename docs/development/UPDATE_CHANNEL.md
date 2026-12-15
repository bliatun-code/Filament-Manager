# Update Metadata Channel

Release builds made with an explicitly configured, anonymously readable
metadata endpoint support the manual **Check for updates** action
and optional automatic update notifications. When automatic checking is
enabled, the app waits briefly after startup and checks at most once per 24
hours. The automatic path shows a banner only when a newer version exists;
up-to-date, disabled-channel, unavailable-metadata, and other failure results
stay silent. Download and installation always remain manual.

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

Do not place access tokens in the URL. Invalid configuration, an absent
endpoint, redirects, network failures, non-success responses, oversized
responses, malformed JSON, and invalid release versions all fail closed. An
absent or invalid endpoint is reported as a disabled update channel without
making a network request; failures from a configured public endpoint are
reported as unavailable release information. These details remain visible from
the manual action. Automatic checks suppress them and notify only for
`UPDATE_AVAILABLE`.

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
- `build.distribution_channel`: an explicit
  `FILAMENT_MANAGER_DISTRIBUTION_CHANNEL`, otherwise `github-release` for tag
  builds, `ci-artifact` for other GitHub Actions builds, or `development`.

These fields identify the binary being diagnosed without exposing the local
database path, repository checkout path, update endpoint, credentials, or
inventory data.

The Library status screen compares the verified Host version and build
number with the local Client. Older Hosts can omit the build number. The
Host also displays the last version and number a paired desktop reported
in the current Host session. Build numbers are opaque identifiers for
diagnostics. Use semantic versions for update ordering and the advertised
capabilities for protocol features.
