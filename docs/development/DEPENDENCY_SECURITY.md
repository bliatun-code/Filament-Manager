# Dependency Security And License Policy

The supply-chain workflow checks the two npm lockfiles and the Cargo workspace
for matching dependency pull requests, every Tuesday at 04:27 UTC, and when
started manually from GitHub Actions. The live advisory queries and
`cargo deny` deliberately stay outside `npm run verify`: they depend on registry
state or an extra audit tool, while `verify` must remain a repeatable source and
build gate. The deterministic npm lockfile policy is also exercised by the
ordinary script test suite.

The desktop smoke and installer release jobs use pinned npm 12.2.3 with its
default policy of blocking dependency install scripts. CI also uses npm 12 to
generate and verify both historical release database fixtures on Linux and
verify the downloaded v0.28 fixture on Windows. The fixture generators use the
native SQLite binaries bundled with the locked packages.

The reviewed Rust release has one version source, `rust-toolchain.toml`, monitored by
Dependabot's Rust-toolchain ecosystem. Both Cargo packages declare Rust 1.92 as
their minimum supported version. Both required smoke jobs compile the complete
workspace with Rust 1.92 on their supported desktop platform before running
ordinary verification with the exact pinned release. Both compilers are installed
before restoring the [native CI dependency cache](CI_CACHE.md), so its key includes
both compiler identities. Each CI, release and audit
Rust setup first runs `scripts/read-rust-toolchain.mjs` with Node 26. The reader
accepts one exact `x.y.z` release pin and rejects rolling channels, expressions,
missing or duplicate pins, and unsupported configuration syntax before writing
the validated value to GitHub Actions output. The SHA-pinned Rust setup action
uses that output explicitly while retaining its required components and targets.
Dependabot therefore updates only the version source; workflow and contract
tests do not keep another copy of the release number. Every new toolchain still
requires ordinary verification, including formatting, tests and Clippy; the
Rust 1.92 lower bound and formatting style remain separate, explicit contracts.

When updating Tauri, check the generated `acl-manifests.json` for changes to
`core:default` and the permission sets it includes. The
[main window](../../src-tauri/capabilities/default.json) explicitly denies the
external binary path lookup and four tray commands added to the defaults in
Tauri 2.13. The desktop UI does not use them.

Dependabot surfaces major npm and Cargo upgrades as focused pull requests
instead of suppressing them with wildcard rules. The UI has two temporary,
named compatibility holds: `@types/node` follows the application's Node 26
runtime contract, and ESLint and the localization checks use the TypeScript 6.0
API through the `typescript` alias. The UI build runs the TypeScript 7.1
compiler through the `typescript7` alias. This keeps the build compiler separate
from typescript-eslint's optional `@typescript/native` peer.
Run `npm --prefix ./ui ls --all` after updating
either tool to check peer compatibility. See the
[TypeScript side-by-side setup](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6.0).
Revisit the aliases when the [lint toolchain](https://typescript-eslint.io/users/dependency-versions/)
and localization checks can use a newer compiler API.

The weekly Cargo version-update group explicitly allows both direct and
transitive dependencies. Eligible patch and minor updates share the existing
`rust-patches` pull request, so reviewing transitive maintenance does not require
one full smoke run per package. Major versions remain outside that group and
dependency constraints still apply. Security-update grouping is a separate
Dependabot setting. [Dependabot allow policy](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference#allow).

The workflow has read-only repository permission, uses SHA-pinned GitHub
Actions, and installs the Rust audit tools from exact versions with their own
lockfiles:

- npm reports moderate, high, and critical vulnerabilities from both
  `package-lock.json` files;
- `cargo audit` rejects RustSec vulnerability advisories and still reports
  informational RustSec warnings;
- the npm lockfile policy rejects missing, malformed, or unapproved license
  expressions; and
- `cargo deny` checks normal, build, target-specific, and development
  dependencies against the Cargo license allowlist.

The cross-platform lockfile includes dependencies for targets beyond macOS and
Windows. Use the scheduled audit or a fresh local run to see current warnings,
and check which target enables each affected dependency. Keep informational
warnings visible. Resolve vulnerabilities and license violations through the
dependency graph or the documented policy.

## Policy Files

- npm licenses:
  [`config/dependency-license-policy.json`](../../config/dependency-license-policy.json)
- Cargo licenses: [`deny.toml`](../../deny.toml)
- scheduled checks:
  [`.github/workflows/supply-chain.yml`](../../.github/workflows/supply-chain.yml)

The npm policy evaluates SPDX `AND`, `OR`, parentheses, and `WITH` exceptions.
An `OR` expression passes when at least one selectable license is approved; an
`AND` expression requires every license. Package exceptions are fail-closed:
they must pin the exact package name, version, and reported license, include a
review reason, and remain in active use.

## Local Checks

Install the same Rust tools used in CI with the pinned project toolchain.
The license checker requires Rust 1.95 or later. The application build is
still checked against Rust 1.92.

```bash
cargo install --locked cargo-audit --version 0.23.0
cargo install --locked cargo-deny --version 0.22.3
```

Run all live dependency checks:

```bash
npm run audit:dependencies
```

Or run individual checks:

```bash
npm run check:npm-licenses
npm run audit:npm
npm run audit:cargo
npm run check:cargo-licenses
```

Reproduce the declared Rust lower-bound check for the current host when changing
Rust or Cargo dependencies:

```bash
rustup toolchain install 1.92.0 --profile minimal
cargo +1.92.0 check --workspace --all-targets --all-features --locked
```

The npm and RustSec audits contact their public advisory services. A registry,
advisory database, malformed response, or tool installation failure makes the
scheduled job fail rather than silently accepting an unknown result.

When a dependency introduces a new license, review its actual terms and how the
package is shipped before changing an allowlist. Do not add a broad exception
or suppress an advisory merely to make CI green.

## Open advisories

`cargo audit` reads the whole `Cargo.lock`, which also lists packages for
platforms the app is not shipped on. An advisory without a usable fix is
described here and stays visible in the audit until it is fixed.

- **RUSTSEC-2026-0724, `zbus` 5.19.0.** A message with an unknown header field
  can cut a program off from D-Bus. The package comes from
  `tauri-plugin-single-instance` 2.5.5 and is compiled for Linux only; it is not
  part of the macOS or Windows app. The fix is `zbus` 6.9.0 or later, which the
  plugin cannot use until
  [tauri-apps/plugins-workspace#3759](https://github.com/tauri-apps/plugins-workspace/pull/3759)
  is released. Update the plugin then and remove this entry. To confirm that a
  shipped platform is still unaffected:

  ```bash
  cargo tree --locked --workspace --target aarch64-apple-darwin --invert zbus
  cargo tree --locked --workspace --target x86_64-pc-windows-msvc --invert zbus
  ```

  Both must report that the package is not in the graph.
