import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { createHash } from "node:crypto";
import { downloadReleaseArtifact } from "./download-release-artifact.mjs";

const releaseWorkflow = readFileSync(
  ".github/workflows/release-build.yml",
  "utf8",
);
const ciWorkflow = readFileSync(".github/workflows/ci.yml", "utf8");
const releaseFixtureAction = readFileSync(
  ".github/actions/prepare-release-fixtures/action.yml",
  "utf8",
);
const windowsWixTemplate = readFileSync("src-tauri/wix/per-user.wxs", "utf8");
const windowsMsiSmoke = readFileSync("scripts/smoke-windows-msi.ps1", "utf8");
const macosDmgSmoke = readFileSync("scripts/smoke-macos-dmg.mjs", "utf8");
const packagedDesktopE2eRunner = readFileSync(
  "scripts/run-packaged-desktop-e2e.mjs",
  "utf8",
);
const packagedHostClientE2eRunner = readFileSync(
  "scripts/run-packaged-host-client-e2e.mjs",
  "utf8",
);
const releaseDatabaseUpgradeSmoke = readFileSync(
  "scripts/smoke-release-database-upgrade.mjs",
  "utf8",
);
const previousReleaseFixturePreparer = readFileSync(
  "scripts/prepare-previous-release-upgrade-fixture.mjs",
  "utf8",
);
const databaseMigrationManifest = JSON.parse(
  readFileSync("src/database/migrations/manifest.json", "utf8"),
);
const macosWindowHelper = readFileSync(
  "scripts/macos-window-info.swift",
  "utf8",
);
const windowsAuthenticodeVerifier = readFileSync(
  "scripts/verify-windows-authenticode.ps1",
  "utf8",
);
const windowsDatabaseVerifier = readFileSync(
  "scripts/verify-windows-app-database.mjs",
  "utf8",
);
const packageManifest = JSON.parse(readFileSync("package.json", "utf8"));

function readSection(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing workflow section: ${startMarker.trim()}`);
  const end = endMarker
    ? source.indexOf(endMarker, start + startMarker.length)
    : -1;
  if (endMarker) {
    assert.notEqual(end, -1, `Missing workflow section: ${endMarker.trim()}`);
  }
  return source.slice(start, end === -1 ? undefined : end);
}

function assertStepOrder(source, stepNames) {
  const positions = stepNames.map((stepName) => {
    const position = source.indexOf(`- name: ${stepName}`);
    assert.notEqual(position, -1, `Missing workflow step: ${stepName}`);
    return position;
  });

  assert.deepEqual(
    positions,
    [...positions].sort((left, right) => left - right),
  );
}

function countOccurrences(source, value) {
  return source.split(value).length - 1;
}

test("artifact actions use consistent immutable revisions within reviewed major versions", () => {
  for (const [action, major] of [["download-artifact", 8], ["upload-artifact", 7]]) {
    const uses = [...`${releaseWorkflow}\n${ciWorkflow}`.matchAll(
      new RegExp(`uses: actions/${action}@([^\\s]+)([^\\n]*)`, "g"),
    )];
    assert.ok(uses.length > 0, `${action} must remain in the workflows`);
    const revisions = uses.map((match) => {
      assert.match(match[1], /^[a-f0-9]{40}$/, `${action} must use an immutable SHA`);
      assert.match(match[2], new RegExp(`^ # v${major}\\.\\d+\\.\\d+$`));
      return `${match[1]}${match[2]}`;
    });
    assert.equal(new Set(revisions).size, 1, `${action} revisions must stay in sync`);
  }
});

test("macOS and Windows inherit the same release run ID without job overrides", () => {
  const header = releaseWorkflow.split(/^jobs:/m)[0];
  assert.match(header, /^env:\r?\n(?:  #[^\n]*\n)*  FILAMENT_MANAGER_BUILD_NUMBER: \$\{\{ github\.run_id \}\}\s*$/m);
  assert.equal(countOccurrences(releaseWorkflow, "FILAMENT_MANAGER_BUILD_NUMBER"), 1);
  assert.ok(header.includes("  FILAMENT_MANAGER_DISTRIBUTION_CHANNEL: ${{ github.event_name == 'push' && github.ref_type == 'tag' && github.repository == 'bliatun-code/Filament-Manager' && 'github-release' || 'ci-artifact' }}"));
  assert.equal(countOccurrences(releaseWorkflow, "FILAMENT_MANAGER_DISTRIBUTION_CHANNEL"), 1);
  assert.ok(releaseWorkflow.includes('release_name="Filament Manager $GITHUB_REF_NAME · Build $GITHUB_RUN_ID"'));
  assert.ok(releaseWorkflow.includes('--arg name "$release_name"'));
});

test("release workflow gates tag and manual installer builds", () => {
  const validationJob = readSection(
    releaseWorkflow,
    "  validate-release:",
    "  prepare-previous-release-fixture:",
  );
  const fixtureJob = readSection(
    releaseWorkflow,
    "  prepare-previous-release-fixture:",
    "  build-macos-dmg:",
  );
  const macosJob = readSection(
    releaseWorkflow,
    "  build-macos-dmg:",
    "  smoke-macos-dmg-intel:",
  );
  const intelMacosSmokeJob = readSection(
    releaseWorkflow,
    "  smoke-macos-dmg-intel:",
    "  build-windows-nsis:",
  );
  const windowsJob = readSection(
    releaseWorkflow,
    "  build-windows-nsis:",
    "  smoke-windows-nsis-migration:",
  );
  const windowsMigrationJob = readSection(
    releaseWorkflow,
    "  smoke-windows-nsis-migration:",
    "  generate-release-sbom:",
  );
  const sbomJob = readSection(
    releaseWorkflow,
    "  generate-release-sbom:",
    "  attest-public-release:",
  );
  const attestationJob = readSection(
    releaseWorkflow,
    "  attest-public-release:",
    "  publish-github-release:",
  );
  const publishJob = readSection(releaseWorkflow, "  publish-github-release:");
  const requiredChecksStep = readSection(
    publishJob,
    "      - name: Require successful CI checks",
    "      - name: Download verified macOS artifact",
  );
  const updateMetadataGate = validationJob.match(
    /canonical_repository="bliatun-code\/Filament-Manager"[\s\S]*?Canonical tag releases require repository variable FILAMENT_MANAGER_UPDATE_METADATA_URL to equal \$expected_update_metadata_url\.[\s\S]*?\n\s+fi/,
  )?.[0];
  assert.ok(updateMetadataGate, "Missing canonical tag update metadata gate.");

  assert.match(releaseWorkflow, /tags:\s*\n\s*- "v\*"/);
  assert.match(releaseWorkflow, /confirm_macos_notarization:/);
  assert.match(
    validationJob,
    /outputs:\s*\n\s+package-version: \$\{\{ steps\['release-request'\]\.outputs\['package-version'\] \}\}\s*\n\s+release-tag: \$\{\{ steps\['release-request'\]\.outputs\['release-tag'\] \}\}/,
  );
  assert.match(validationJob, /npm run check:version/);
  assert.doesNotMatch(validationJob, /npm run check:msi-version/);
  assert.match(validationJob, /npm run check:path-portability/);
  assert.match(validationJob, /npm run check:command-portability/);
  assert.match(
    validationJob,
    /EXPECTED_APPLE_TEAM_ID: \$\{\{ vars\.EXPECTED_APPLE_TEAM_ID \}\}/,
  );
  assert.match(
    validationJob,
    /FILAMENT_MANAGER_UPDATE_METADATA_URL: \$\{\{ vars\.FILAMENT_MANAGER_UPDATE_METADATA_URL \}\}/,
  );
  assert.match(
    validationJob,
    /node --test \.\/scripts\/release-workflow-contract\.test\.mjs/,
  );
  assert.match(validationJob, /"\$SELECTED_PLATFORM" != "windows"/);
  assert.match(validationJob, /"\$GITHUB_EVENT_NAME" == "push"/);
  assert.match(validationJob, /"\$SELECTED_PLATFORM" == "both"/);
  assert.match(validationJob, /"\$CONFIRM_MACOS_NOTARIZATION" != "true"/);
  assert.match(
    validationJob,
    /Manual macOS release builds require notarization confirmation/,
  );
  assert.match(
    validationJob,
    /"\$GITHUB_EVENT_NAME" == "workflow_dispatch"[\s\S]*?"\$GITHUB_REF" != "refs\/heads\/main"/,
  );
  assert.match(
    validationJob,
    /Manual release builds must run from the main branch/,
  );
  assert.match(validationJob, /release_tag="v\$package_version"/);
  assert.match(validationJob, /\^\[A-Z0-9\]\{10\}\$/);
  assert.match(
    validationJob,
    /Repository variable EXPECTED_APPLE_TEAM_ID must contain the 10-character public Apple Team ID/,
  );
  assert.match(
    validationJob,
    /echo "package-version=\$package_version" >> "\$GITHUB_OUTPUT"/,
  );
  assert.match(
    validationJob,
    /echo "release-tag=\$release_tag" >> "\$GITHUB_OUTPUT"/,
  );
  assert.match(
    validationJob,
    /"\$GITHUB_EVENT_NAME" == "push"[\s\S]*?"\$GITHUB_REF_TYPE" != "tag"[\s\S]*?"\$GITHUB_REF_NAME" != "\$release_tag"[\s\S]*?"\$GITHUB_REF" != "refs\/tags\/\$release_tag"/,
  );
  assert.match(
    validationJob,
    /Release publishing is restricted to the exact version tag refs\/tags\/\$release_tag/,
  );
  assert.match(
    updateMetadataGate,
    /canonical_repository="bliatun-code\/Filament-Manager"/,
  );
  assert.match(
    updateMetadataGate,
    /expected_update_metadata_url="https:\/\/api\.github\.com\/repos\/\$GITHUB_REPOSITORY\/releases\/latest"/,
  );
  assert.match(
    updateMetadataGate,
    /"\$GITHUB_EVENT_NAME" == "push"[\\\s]+&& "\$GITHUB_REF_TYPE" == "tag"[\\\s]+&& "\$GITHUB_REPOSITORY" == "\$canonical_repository"[\\\s]+&& "\$FILAMENT_MANAGER_UPDATE_METADATA_URL" != "\$expected_update_metadata_url"/,
  );
  assert.match(
    updateMetadataGate,
    /Canonical tag releases require repository variable FILAMENT_MANAGER_UPDATE_METADATA_URL to equal \$expected_update_metadata_url\./,
  );
  assert.doesNotMatch(
    updateMetadataGate,
    /workflow_dispatch|SELECTED_PLATFORM/,
  );
  assert.match(
    validationJob,
    /git merge-base --is-ancestor HEAD refs\/remotes\/origin\/main/,
  );
  assert.match(
    macosJob,
    /needs:\s*\n\s+- validate-release\s*\n\s+- prepare-previous-release-fixture/,
  );
  assert.match(
    macosJob,
    /if: github\.event_name == 'push' \|\| github\.event\.inputs\.platform == 'both' \|\| github\.event\.inputs\.platform == 'macos'/,
  );
  assert.match(
    windowsJob,
    /needs:\s*\n\s+- validate-release\s*\n\s+- prepare-previous-release-fixture/,
  );
  assert.match(
    windowsJob,
    /if: github\.event_name == 'push' \|\| github\.event\.inputs\.platform == 'both' \|\| github\.event\.inputs\.platform == 'windows'/,
  );
  assert.match(windowsJob, /runs-on: windows-2025/);
  assert.match(
    macosJob,
    /- name: Build signed and notarized DMG[\s\S]*?FILAMENT_MANAGER_UPDATE_METADATA_URL: \$\{\{ vars\.FILAMENT_MANAGER_UPDATE_METADATA_URL \}\}[\s\S]*?npm run tauri --[\s\S]*?build[\s\S]*?--target universal-apple-darwin[\s\S]*?--bundles dmg/,
  );
  const updateMetadataVariableBinding =
    "FILAMENT_MANAGER_UPDATE_METADATA_URL: ${{ vars.FILAMENT_MANAGER_UPDATE_METADATA_URL }}";
  assert.equal(
    countOccurrences(validationJob, updateMetadataVariableBinding),
    1,
  );
  assert.equal(countOccurrences(macosJob, updateMetadataVariableBinding), 1);
  assert.equal(countOccurrences(windowsJob, updateMetadataVariableBinding), 1);
  assert.doesNotMatch(windowsJob, /shell:\s*bash|BASH_REMATCH|<<'NODE'/);
  assert.doesNotMatch(windowsJob, /--bundles msi|verify-windows-msi\.ps1|-MsiPath/);
  assert.match(windowsJob, /targets: x86_64-pc-windows-msvc/);
  assert.match(windowsJob, /RELEASE_VERSION: \$\{\{ needs\['validate-release'\]\.outputs\['package-version'\] \}\}/);
  assert.match(windowsJob, /node \.\/scripts\/prepare-windows-nsis-rehearsal\.mjs --output "\$env:NSIS_CONFIG_PATH"/);
  assert.match(windowsJob, /\$LASTEXITCODE -ne 0 -or \$version -cne \$env:RELEASE_VERSION/);
  assert.match(windowsJob, /run: node \.\/scripts\/run-tauri\.mjs build --bundles nsis --target x86_64-pc-windows-msvc --config "\$env:NSIS_CONFIG_PATH" -- --locked/);
  assert.match(windowsJob, /git diff --exit-code -- package\.json package-lock\.json Cargo\.toml Cargo\.lock src-tauri\/Cargo\.toml src-tauri\/tauri\.conf\.json src-tauri\/tauri\.windows\.conf\.json/);
  assert.match(windowsJob, /\.\/scripts\/verify-windows-nsis-rehearsal\.ps1/);
  assert.match(windowsJob, /-StageFrom "target\/x86_64-pc-windows-msvc\/release\/bundle\/nsis"/);
  assert.match(windowsJob, /-ExpectedProductName \$tauriConfig\.productName/);
  assert.match(windowsJob, /-ExpectedVersion "\$env:RELEASE_VERSION"/);
  assert.match(windowsJob, /installer-sha256: \$\{\{ steps\.verify\.outputs\.installer-sha256 \}\}/);
  assert.match(windowsJob, /payload-sha256: \$\{\{ steps\.verify\.outputs\.payload-sha256 \}\}/);
  assert.match(windowsJob, /-ExpectedInstallerSha256 "\$env:NSIS_INSTALLER_SHA256"/);
  assert.match(windowsJob, /\$checked\.PayloadSha256 -cne \$env:NSIS_PAYLOAD_SHA256/);
  assert.match(windowsJob, /name: filament-manager-windows-nsis-\$\{\{ github\.run_id \}\}/);
  assert.match(windowsJob, /- name: Upload verified NSIS artifact[\s\S]*?if-no-files-found: error\s+overwrite: true\s+retention-days: 14/);
  assert.match(windowsJob, /- name: Upload verified NSIS artifact\s+id: upload-nsis/);
  const download = readSection(windowsJob, "- name: Download release NSIS candidate", "- name: Verify downloaded NSIS candidate");
  assert.match(download, /ARTIFACT_ID: \$\{\{ steps\.upload-nsis\.outputs\.artifact-id \}\}/);
  assert.match(download, /ARTIFACT_SHA256: \$\{\{ steps\.upload-nsis\.outputs\.artifact-digest \}\}/);
  assert.match(download, /download-release-artifact\.mjs "\$archive"\s+if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}\s+Expand-Archive[^\n]+filament-manager-windows-release-candidate/);
  assert.match(windowsJob, /path: \|\s+\$\{\{ runner\.temp \}\}\/filament-manager-windows-release-staging\/\*\.exe\s+\$\{\{ runner\.temp \}\}\/filament-manager-windows-release-staging\/SHA256SUMS-windows\.txt/);
  assert.match(windowsJob, /NSIS_INSTALLER: \$\{\{ steps\.candidate\.outputs\.installer \}\}/);
  assert.match(windowsJob, /\.\/scripts\/smoke-windows-msi\.ps1/);
  assert.match(windowsJob, /-NsisPath "\$env:NSIS_INSTALLER"/);
  assert.match(windowsJob, /-ExpectedNsisVersion "\$env:RELEASE_VERSION"/);
  assert.match(windowsJob, /-ExpectedPayloadSha256 "\$env:NSIS_PAYLOAD_SHA256"/);
  assert.match(windowsJob, /-SignaturePolicy "UnsignedRequired"/);
  assert.match(windowsJob, /-LaunchTimeoutSeconds 120/);
  assert.match(windowsJob, /- name: Upload release NSIS smoke logs\s+if: always\(\)[\s\S]*?if-no-files-found: warn[\s\S]*?retention-days: 7/);
  assert.doesNotMatch(windowsJob, /name: filament-manager-windows-nsis-\$\{\{ github\.ref_name \}\}/);
  assert.match(windowsJob, /- name: Install root dependencies\s+run: npm ci/);
  assert.match(windowsJob, /- name: Install UI dependencies\s+run: npm --prefix \.\/ui ci/);

  assertStepOrder(windowsJob, [
    "Install root dependencies",
    "Install UI dependencies",
    "Prepare per-user NSIS release configuration",
    "Build x64 NSIS release bundle",
    "Verify, normalize and checksum the NSIS release bundle",
    "Upload verified NSIS artifact",
    "Download release NSIS candidate",
    "Verify downloaded NSIS candidate",
    "Exercise release NSIS installation from downloaded artifact",
    "Upload release NSIS smoke logs",
  ]);

  assert.match(windowsMigrationJob, /needs:\s*\n\s+- validate-release\s*\n\s+- prepare-previous-release-fixture\s*\n\s+- build-windows-nsis/);
  assert.match(windowsMigrationJob, /runs-on: windows-2025/);
  assert.match(windowsMigrationJob, /source: \[msi, nsis\]/);
  assert.match(windowsMigrationJob, /if: matrix\.source == 'msi'/);
  assert.match(windowsMigrationJob, /if: >-\s+matrix\.source == 'nsis' &&/);
  assert.match(windowsMigrationJob, /"installer=\$\(\$checked\.Installer\)" >> \$env:GITHUB_OUTPUT/);
  assert.doesNotMatch(windowsMigrationJob, /environment:|permissions:|--bundles/);
  assert.match(windowsMigrationJob, /name: filament-manager-nsis-migration-fixture-\$\{\{ github\.run_id \}\}/);
  assert.match(windowsMigrationJob, /NSIS_MIGRATION_FIXTURE_SHA256: \$\{\{ needs\['prepare-previous-release-fixture'\]\.outputs\['migration-sha256'\] \}\}/);
  assert.match(windowsMigrationJob, /NSIS_INSTALLER_SHA256: \$\{\{ needs\['build-windows-nsis'\]\.outputs\['installer-sha256'\] \}\}/);
  assert.match(windowsMigrationJob, /NSIS_PAYLOAD_SHA256: \$\{\{ needs\['build-windows-nsis'\]\.outputs\['payload-sha256'\] \}\}/);
  assert.match(windowsMigrationJob, /\.\/scripts\/verify-windows-nsis-rehearsal\.ps1[\s\S]*?-ExpectedInstallerSha256 "\$env:NSIS_INSTALLER_SHA256"[\s\S]*?\$checked\.PayloadSha256 -cne \$env:NSIS_PAYLOAD_SHA256[\s\S]*?\.\/scripts\/smoke-windows-nsis-pilot\.ps1/);
  assert.match(windowsMigrationJob, /-Installer "\$env:NSIS_INSTALLER"/);
  assert.match(windowsMigrationJob, /-SourceManifest "scripts\/windows-nsis-msi-sources\.json"/);
  assert.match(windowsMigrationJob, /-SourceVersion "v0\.35\.1"/);
  assert.match(windowsMigrationJob, /-FixtureSha256 "\$env:NSIS_MIGRATION_FIXTURE_SHA256"/);
  assert.match(fixtureJob, /migration-sha256: \$\{\{ steps\.migration-fixture\.outputs\.sha256 \}\}/);
  assert.match(fixtureJob, /npm run qa:release:upgrade-ci-fixture -- --output="\$fixture"\s+digest=\$\(sha256sum "\$fixture"\)\s+echo "sha256=\$\{digest%% \*\}"/);
  assert.match(fixtureJob, /Upload the synthetic MSI migration fixture[\s\S]*?name: filament-manager-nsis-migration-fixture-\$\{\{ github\.run_id \}\}[\s\S]*?if-no-files-found: error/);
   assert.match(windowsMigrationJob, /Exercise upgrade from the published NSIS[\s\S]*?-PublishedNsis[\s\S]*?-ExpectedInstallerSha256 "\$env:NSIS_INSTALLER_SHA256"[\s\S]*?-FixtureSha256 "\$env:NSIS_MIGRATION_FIXTURE_SHA256"/);
  assert.match(windowsMigrationJob, /github\.event_name != 'workflow_dispatch' \|\|\s+steps\.candidate\.outputs\['published-nsis-tag'\] != format\('v\{0\}', needs\['validate-release'\]\.outputs\['package-version'\]\)/);
  assertStepOrder(windowsMigrationJob, [
    "Set up npm 12",
    "Install test dependencies",
    "Download the synthetic installer upgrade fixture",
    "Download release NSIS candidate for migration",
    "Verify downloaded NSIS candidate for upgrade",
    "Exercise migration from the latest published MSI",
    "Exercise upgrade from the published NSIS",
    "Upload release NSIS migration logs",
  ]);

  assert.match(
    publishJob,
    /needs:\s*\n\s+- validate-release\s*\n\s+- build-macos-dmg\s*\n\s+- smoke-macos-dmg-intel\s*\n\s+- build-windows-nsis\s*\n\s+- smoke-windows-nsis-migration\s*\n\s+- generate-release-sbom\s*\n\s+- attest-public-release/,
  );
  assert.match(publishJob, /if: >-\s+!cancelled\(\) &&/);
  assert.doesNotMatch(publishJob, /always\(\)/);
  assert.match(
    publishJob,
    /github\.ref == format\('refs\/tags\/\{0\}', needs\['validate-release'\]\.outputs\['release-tag'\]\)/,
  );
  assert.match(publishJob, /needs\['validate-release'\]\.result == 'success'/);
  assert.match(publishJob, /needs\['build-macos-dmg'\]\.result == 'success'/);
  assert.match(
    publishJob,
    /needs\['smoke-macos-dmg-intel'\]\.result == 'success'/,
  );
  assert.match(publishJob, /needs\['build-windows-nsis'\]\.result == 'success'/);
  assert.match(publishJob, /needs\['smoke-windows-nsis-migration'\]\.result == 'success'/);
  assert.match(
    publishJob,
    /needs\['generate-release-sbom'\]\.result == 'success'/,
  );
  assert.match(
    publishJob,
    /github\.event\.repository\.private == false && needs\['attest-public-release'\]\.result == 'success'/,
  );
  assert.match(
    publishJob,
    /github\.event\.repository\.private == true && needs\['attest-public-release'\]\.result == 'skipped'/,
  );
  assert.match(
    publishJob,
    /permissions:\s*\n\s+actions: read\s*\n\s+contents: write/,
  );
  assert.match(publishJob, /environment: github-release/);
  assert.equal(
    countOccurrences(releaseWorkflow, "environment: github-release"),
    1,
  );
  assert.doesNotMatch(macosJob, /environment: github-release/);
  assert.doesNotMatch(intelMacosSmokeJob, /environment: github-release/);
  assert.doesNotMatch(windowsJob, /environment: github-release/);
  assert.match(macosJob, /environment: macos-release/);
  assert.doesNotMatch(intelMacosSmokeJob, /environment:/);
  assert.match(
    publishJob,
    /\/repos\/\$GITHUB_REPOSITORY\/commits\/\$GITHUB_REF_NAME/,
  );
  assert.match(publishJob, /--jq \.sha/);
  assert.match(
    publishJob,
    /if \[\[ "\$tag_commit" != "\$GITHUB_SHA" \]\]; then[\s\S]*?Release tag \$GITHUB_REF_NAME no longer points to workflow commit \$GITHUB_SHA/,
  );
  assert.match(
    publishJob,
    /tag_commit="\$\([\s\S]*?\)"[\s\S]*?draft_release_json="\$\(/,
  );
  assert.match(requiredChecksStep, /node \.\/scripts\/wait-for-release-ci\.mjs "\$\{required_checks\[@\]\}"/);
  assert.match(publishJob, /^    timeout-minutes: 100$/m);
  assert.equal(
    countOccurrences(requiredChecksStep, "GH_TOKEN: ${{ github.token }}"),
    1,
  );
  assert.match(
    publishJob,
    /actions\/download-artifact@[a-f0-9]{40} # v8\.\d+\.\d+/,
  );
  assert.match(
    publishJob,
    /- name: Download verified macOS artifact[\s\S]*?name: filament-manager-macos-dmg-\$\{\{ github\.run_id \}\}\s+path: release-assets\/macos/,
  );
  assert.match(
    publishJob,
    /- name: Download verified Windows artifact[\s\S]*?name: filament-manager-windows-nsis-\$\{\{ github\.run_id \}\}\s+path: release-assets\/windows/,
  );
  assert.match(
    publishJob,
    /- name: Download verified source dependency SBOM[\s\S]*?name: filament-manager-release-sbom-\$\{\{ github\.run_id \}\}\s+path: release-assets\/sbom/,
  );
  assert.match(
    publishJob,
    /- name: Download signed public provenance\s+if: github\.event\.repository\.private == false[\s\S]*?name: filament-manager-release-provenance-\$\{\{ github\.run_id \}\}\s+path: release-assets\/provenance/,
  );
  assert.match(publishJob, /SHA256SUMS\.txt/);
  assert.match(publishJob, /SHA256SUMS-windows\.txt/);
  assert.match(publishJob, /SHA256SUMS-sbom\.txt/);
  assert.match(publishJob, /sha256sum --check SHA256SUMS\.txt/);
  assert.match(publishJob, /tr -d '\\r' < SHA256SUMS-windows\.txt \| sha256sum --check -/);
  assert.match(publishJob, /sha256sum --check SHA256SUMS-sbom\.txt/);
  assert.match(publishJob, /nsis_path="release-assets\/windows\/Filament-Manager_\$\{package_version\}_x64-setup\.exe"/);
  assert.match(publishJob, /cp --[^\n]*\n\s+"\$\{dmgs\[0\]\}"[^\n]*\n\s+"\$nsis_path"/);
  for (const job of [attestationJob, publishJob]) {
    assert.match(job, /NSIS_INSTALLER_SHA256: \$\{\{ needs\['build-windows-nsis'\]\.outputs\['installer-sha256'\] \}\}/);
    assert.match(job, /-name '\*\.exe' -o -name '\*\.msi'/);
    assert.match(job, /\$\{#windows_installers\[@\]\} -ne 1 \|\| ! -s "\$nsis_path"/);
    assert.match(job, /"\$NSIS_INSTALLER_SHA256 \*\$\{nsis_path##\*\/\}"/);
  }
  assert.match(publishJob, /node \.\/scripts\/verify-release-sbom\.mjs/);
  assert.match(
    publishJob,
    /A public release requires exactly one non-empty signed provenance bundle/,
  );
  assert.match(
    publishJob,
    /draft_release_json="\$\([\s\S]*?tag_name: \$tag_name,[\s\S]*?target_commitish: \$target_commitish,[\s\S]*?draft: true,[\s\S]*?prerelease: false[\s\S]*?--method POST[\s\S]*?\/repos\/\$GITHUB_REPOSITORY\/releases"[\s\S]*?--input -/,
  );
  assert.match(
    publishJob,
    /--rawfile body "\$FILAMENT_MANAGER_RELEASE_NOTES_PATH"/,
  );
  assert.match(
    publishJob,
    /notes_path="docs\/releases\/RELEASE_NOTES_v\$\{package_version\}\.md"/,
  );
  assert.match(
    publishJob,
    /release_asset_paths=\("\$FILAMENT_MANAGER_RELEASE_ASSET_DIR"\/\*\)[\s\S]*?for asset_path in "\$\{release_asset_paths\[@\]\}"[\s\S]*?--fail-with-body[\s\S]*?--location[\s\S]*?--data-binary "@\$asset_path"[\s\S]*?https:\/\/uploads\.github\.com\/repos\/\$GITHUB_REPOSITORY\/releases\/\$draft_release_id\/assets\?name=\$encoded_asset_name/,
  );
  assert.match(
    publishJob,
    /jq -rn --arg value "\$asset_name" '\$value \| @uri'/,
  );
  assert.match(publishJob, /Authorization: Bearer \$GH_TOKEN/);
  assert.match(publishJob, /Content-Type: application\/octet-stream/);
  assert.doesNotMatch(publishJob, /--clobber/);
  assert.doesNotMatch(publishJob, /gh release (?:create|upload|edit)/);
  assert.match(
    publishJob,
    /releases_for_tag\(\) \{[\s\S]*?--paginate[\s\S]*?\/repos\/\$GITHUB_REPOSITORY\/releases\?per_page=100[\s\S]*?\[\.\[\]\[\] \| select\(\.tag_name == \$tag\)\]/,
  );
  assert.doesNotMatch(publishJob, /\/releases\/tags\//);
  assert.match(
    publishJob,
    /existing_releases="\$\(releases_for_tag\)"[\s\S]*?existing_release_count="\$\(jq -r 'length'[\s\S]*?Refusing to replace or delete a preexisting release/,
  );
  assert.match(
    publishJob,
    /draft_release_id="\$\([\s\S]*?select\(\.draft == true and \.tag_name == \$tag\) \| \.id \/\/ empty[\s\S]*?release API did not return the expected editable draft/,
  );
  assert.match(
    publishJob,
    /--method PATCH[\s\S]*?\/repos\/\$GITHUB_REPOSITORY\/releases\/\$draft_release_id"[\s\S]*?-F draft=false[\s\S]*?-F prerelease=false[\s\S]*?-f make_latest=true/,
  );
  assert.match(
    publishJob,
    /find "\$FILAMENT_MANAGER_RELEASE_ASSET_DIR"[\s\S]*?-printf '%f\\t%s\\n'/,
  );
  assert.match(
    publishJob,
    /Draft release assets do not exactly match the verified local files/,
  );
  assert.match(
    publishJob,
    /select\(\.draft == true and \.tag_name == \$tag\) \| \.id \/\/ empty/,
  );
  assert.doesNotMatch(publishJob, /cleanup_releases=/);
  assert.match(
    publishJob,
    /if \[\[ \$exit_code -ne 0 && "\$draft_created" == "true" \]\]; then[\s\S]*?\/repos\/\$GITHUB_REPOSITORY\/releases\/\$cleanup_release_id[\s\S]*?confirmed_draft_release_id/,
  );
  assert.match(
    publishJob,
    /--method DELETE[\s\S]*?\/repos\/\$GITHUB_REPOSITORY\/releases\/\$confirmed_draft_release_id/,
  );
  assert.match(publishJob, /--arg expected "\$release_name" '\.name == \$expected' <<< "\$draft_release_json"[\s\S]*?exit 1[\s\S]*?--method PATCH/);
  assert.match(publishJob, /published_state[\s\S]*?false:false:\$GITHUB_REF_NAME:\$release_name/);
  assert.ok(
    publishJob.indexOf('draft_release_json="$(') <
      publishJob.indexOf('for asset_path in "${release_asset_paths[@]}"'),
    "draft creation must precede asset upload",
  );
  assert.ok(
    publishJob.indexOf('existing_releases="$(releases_for_tag)"') <
      publishJob.indexOf('draft_release_json="$('),
    "preexisting draft and published releases must be rejected before creation",
  );
  assert.ok(
    publishJob.indexOf("draft_created=true") <
      publishJob.lastIndexOf('draft_release_id="$('),
    "cleanup ownership must be recorded before validating the new draft response",
  );
  assert.ok(
    publishJob.indexOf('for asset_path in "${release_asset_paths[@]}"') <
      publishJob.indexOf("--method PATCH"),
    "asset upload must precede publication",
  );

  assertStepOrder(publishJob, [
    "Checkout release notes",
    "Require successful CI checks",
    "Download verified macOS artifact",
    "Download verified Windows artifact",
    "Download verified source dependency SBOM",
    "Download signed public provenance",
    "Assemble and verify release assets",
    "Publish immutable-ready release",
  ]);

  assert.match(sbomJob, /needs: validate-release/);
  assert.match(
    attestationJob,
    /needs:[\s\S]*?- build-macos-dmg[\s\S]*?- smoke-macos-dmg-intel[\s\S]*?- build-windows-nsis[\s\S]*?- smoke-windows-nsis-migration[\s\S]*?- generate-release-sbom/,
  );
});

test("release SBOM generation is pinned, read-only and fail-closed", () => {
  const sbomJob = readSection(
    releaseWorkflow,
    "  generate-release-sbom:",
    "  attest-public-release:",
  );

  assert.match(sbomJob, /permissions:\s*\n\s+contents: read\s*\n\s+steps:/);
  assert.doesNotMatch(sbomJob, /permissions:[\s\S]*?\n\s+\w[\w-]*: write/);
  assert.match(
    sbomJob,
    /anchore\/sbom-action@[a-f0-9]{40} # v\d+\.\d+\.\d+/,
  );
  assert.match(sbomJob, /format: spdx-json/);
  assert.match(sbomJob, /syft-version: v1\.58\.0\s*$/m);
  assert.match(sbomJob, /dependency-snapshot: false/);
  assert.match(sbomJob, /upload-artifact: false/);
  assert.match(sbomJob, /upload-release-assets: false/);
  assert.match(sbomJob, /node \.\/scripts\/verify-release-sbom\.mjs/);
  assert.match(sbomJob, /--expected-package=bambu-filament-manager/);
  assert.match(sbomJob, /sha256sum "\$sbom_name" > SHA256SUMS-sbom\.txt/);
  assert.match(
    sbomJob,
    /name: filament-manager-release-sbom-\$\{\{ github\.run_id \}\}/,
  );
  assert.match(
    sbomJob,
    /- name: Upload verified source dependency SBOM[\s\S]*?if-no-files-found: error\s+overwrite: true\s+retention-days: 14/,
  );
  assert.doesNotMatch(sbomJob, /github\.run_attempt/);

  assertStepOrder(sbomJob, [
    "Checkout release source",
    "Setup Node",
    "Prepare SBOM output",
    "Generate pinned source dependency SBOM",
    "Validate source dependency SBOM",
    "Write SBOM checksum",
    "Upload verified source dependency SBOM",
  ]);
});

test("public provenance uses an isolated least-privilege fail-closed job", () => {
  const attestationJob = readSection(
    releaseWorkflow,
    "  attest-public-release:",
    "  publish-github-release:",
  );

  assert.match(
    attestationJob,
    /if: >-\s+github\.event_name == 'push' &&\s+github\.ref_type == 'tag' &&\s+github\.ref == format\('refs\/tags\/\{0\}', needs\['validate-release'\]\.outputs\['release-tag'\]\) &&\s+github\.event\.repository\.private == false/,
  );
  assert.match(
    attestationJob,
    /permissions:\s*\n\s+actions: read\s*\n\s+artifact-metadata: write\s*\n\s+attestations: write\s*\n\s+contents: read\s*\n\s+id-token: write/,
  );
  assert.doesNotMatch(attestationJob, /contents: write/);
  assert.doesNotMatch(attestationJob, /APPLE_[A-Z_]+|macos-release/);
  assert.match(attestationJob, /actions\/attest@[a-f0-9]{40} # v\d+\.\d+\.\d+/);
  assert.match(
    attestationJob,
    /subject-path:\s*\|\s+\$\{\{ steps\['installer-subjects'\]\.outputs\['dmg-path'\] \}\}\s+\$\{\{ steps\['installer-subjects'\]\.outputs\['nsis-path'\] \}\}/,
  );
  assert.match(attestationJob, /sha256sum --check SHA256SUMS\.txt/);
  assert.match(attestationJob, /tr -d '\\r' < SHA256SUMS-windows\.txt \| sha256sum --check -/);
  assert.match(attestationJob, /nsis_path="attestation-subjects\/windows\/Filament-Manager_\$\{RELEASE_VERSION\}_x64-setup\.exe"/);
  assert.match(attestationJob, /echo "nsis-path=\$nsis_path" >> "\$GITHUB_OUTPUT"/);
  assert.match(
    attestationJob,
    /steps\['installer-provenance'\]\.outputs\['bundle-path'\]/,
  );
  assert.match(
    attestationJob,
    /name: filament-manager-release-provenance-\$\{\{ github\.run_id \}\}/,
  );
  assert.match(
    attestationJob,
    /- name: Upload signed provenance bundle[\s\S]*?if-no-files-found: error\s+overwrite: true\s+retention-days: 14/,
  );

  assertStepOrder(attestationJob, [
    "Download verified macOS artifact for attestation",
    "Download verified Windows artifact for attestation",
    "Reverify installer subjects",
    "Generate signed build provenance",
    "Normalize signed provenance bundle",
    "Upload signed provenance bundle",
  ]);
});

test("release artifacts remain stable across partial workflow reruns", () => {
  const macosJob = readSection(
    releaseWorkflow,
    "  build-macos-dmg:",
    "  smoke-macos-dmg-intel:",
  );
  const intelMacosSmokeJob = readSection(
    releaseWorkflow,
    "  smoke-macos-dmg-intel:",
    "  build-windows-nsis:",
  );
  const windowsJob = readSection(
    releaseWorkflow,
    "  build-windows-nsis:",
    "  smoke-windows-nsis-migration:",
  );
  const sbomJob = readSection(
    releaseWorkflow,
    "  generate-release-sbom:",
    "  attest-public-release:",
  );
  const attestationJob = readSection(
    releaseWorkflow,
    "  attest-public-release:",
    "  publish-github-release:",
  );
  const macosArtifactName = "filament-manager-macos-dmg-${{ github.run_id }}";
  const windowsArtifactName =
    "filament-manager-windows-nsis-${{ github.run_id }}";
  const sbomArtifactName = "filament-manager-release-sbom-${{ github.run_id }}";
  const provenanceArtifactName =
    "filament-manager-release-provenance-${{ github.run_id }}";

  assert.equal(
    countOccurrences(releaseWorkflow, `name: ${macosArtifactName}`),
    4,
  );
  assert.equal(
    countOccurrences(releaseWorkflow, `name: ${windowsArtifactName}`),
    4,
  );
  assert.equal(
    countOccurrences(releaseWorkflow, `name: ${sbomArtifactName}`),
    2,
  );
  assert.equal(
    countOccurrences(releaseWorkflow, `name: ${provenanceArtifactName}`),
    2,
  );
  assert.doesNotMatch(releaseWorkflow, /github\.run_attempt/);
  assert.match(
    macosJob,
    /- name: Upload verified DMG artifact[\s\S]*?overwrite: true/,
  );
  assert.match(
    macosJob,
    /- name: Download release DMG candidate[\s\S]*?ARTIFACT_ID: \$\{\{ steps\.upload-dmg\.outputs\.artifact-id \}\}/,
  );
  assert.match(
    intelMacosSmokeJob,
    /- name: Download Universal 2 DMG candidate[\s\S]*?name: filament-manager-macos-dmg-\$\{\{ github\.run_id \}\}/,
  );
  assert.match(
    windowsJob,
    /- name: Upload verified NSIS artifact[\s\S]*?overwrite: true/,
  );
  assert.match(
    windowsJob,
    /- name: Download release NSIS candidate[\s\S]*?ARTIFACT_ID: \$\{\{ steps\.upload-nsis\.outputs\.artifact-id \}\}/,
  );
  assert.match(
    sbomJob,
    /- name: Upload verified source dependency SBOM[\s\S]*?overwrite: true/,
  );
  assert.match(
    attestationJob,
    /- name: Upload signed provenance bundle[\s\S]*?overwrite: true/,
  );
});

test("Windows Authenticode verifier requires publisher, code-signing EKU and timestamp", () => {
  assert.equal(existsSync("scripts/verify-windows-authenticode.ps1"), true);

  assert.match(windowsAuthenticodeVerifier, /\[string\[\]\]\$FilePath/);
  assert.match(
    windowsAuthenticodeVerifier,
    /\[string\]\$ExpectedPublisherSubject/,
  );
  assert.match(windowsAuthenticodeVerifier, /\("\.exe", "\.msi"\)/);
  assert.match(
    windowsAuthenticodeVerifier,
    /Get-AuthenticodeSignature -LiteralPath/,
  );
  assert.match(
    windowsAuthenticodeVerifier,
    /\[string\]\$signature\.Status, "Valid"/,
  );
  assert.match(
    windowsAuthenticodeVerifier,
    /\$signature\.SignerCertificate\.Subject\.Trim\(\)/,
  );
  assert.match(windowsAuthenticodeVerifier, /\[StringComparison\]::Ordinal/);
  assert.match(windowsAuthenticodeVerifier, /1\.3\.6\.1\.5\.5\.7\.3\.3/);
  assert.match(
    windowsAuthenticodeVerifier,
    /\$signature\.TimeStamperCertificate/,
  );
  assert.match(
    windowsAuthenticodeVerifier,
    /verify \/pa \/all \/v \/tw \$resolvedFilePath/,
  );
  assert.match(windowsAuthenticodeVerifier, /\$signToolExitCode -ne 0/);
  assert.match(windowsAuthenticodeVerifier, /SignTool Warning/);
  assert.match(windowsAuthenticodeVerifier, /\$signToolWarnings\.Count -ne 0/);
  assert.doesNotMatch(releaseWorkflow, /verify-windows-authenticode\.ps1/);
});

test("Windows MSI smoke exercises install, desktop lifecycle, data retention and uninstall", () => {
  assert.equal(existsSync("scripts/smoke-windows-msi.ps1"), true);
  assert.equal(existsSync("scripts/verify-windows-app-database.mjs"), true);

  assert.match(
    windowsMsiSmoke,
    /\[ValidateSet\("UnsignedRequired", "Required"\)\]/,
  );
  assert.match(
    windowsMsiSmoke,
    /\[string\]\$SignaturePolicy = "UnsignedRequired"/,
  );
  assert.match(
    windowsMsiSmoke,
    /Get-AuthenticodeSignature -LiteralPath \$Path/,
  );
  assert.match(
    windowsMsiSmoke,
    /\[string\]::Equals\([\s\S]*?"NotSigned"[\s\S]*?\[StringComparison\]::Ordinal/,
  );
  assert.match(
    windowsMsiSmoke,
    /Assert-UnsignedAuthenticode -Path \$resolvedMsiPath/,
  );
  assert.match(
    windowsMsiSmoke,
    /Assert-UnsignedAuthenticode -Path \$installedExecutablePath/,
  );
  assert.match(windowsMsiSmoke, /Get-MsiProperty[\s\S]*"ProductCode"/);
  assert.match(windowsMsiSmoke, /msiexec\.exe/);
  assert.match(windowsMsiSmoke, /"\/qn"/);
  assert.match(windowsMsiSmoke, /"\/norestart"/);
  assert.match(windowsMsiSmoke, /"\/L\*V"/);
  assert.match(windowsMsiSmoke, /Invoke-MsiExec -Action "\/i"/);
  assert.match(windowsMsiSmoke, /Get-MsiProductState/);
  assert.match(windowsMsiSmoke, /"ProductState"/);
  assert.match(windowsMsiSmoke, /\$initialProductState -ne -1/);
  assert.match(windowsMsiSmoke, /\$installedProductState -ne 5/);
  assert.match(windowsMsiSmoke, /\$uninstalledProductState -ne -1/);
  assert.match(windowsMsiSmoke, /\[EnvironmentVariableTarget\]::User/);
  assert.match(windowsMsiSmoke, /Desktop shortcut already exists/);
  assert.match(windowsMsiSmoke, /Start Menu product directory already exists/);
  assert.match(
    windowsMsiSmoke,
    /user PATH already contains the install directory/,
  );
  assert.match(
    windowsMsiSmoke,
    /Install did not register[\s\S]*for the current user/,
  );
  assert.match(
    windowsMsiSmoke,
    /Install did not create the expected Desktop shortcut/,
  );
  assert.match(
    windowsMsiSmoke,
    /Install did not create the expected Start Menu shortcut/,
  );
  assert.match(
    windowsMsiSmoke,
    /Install did not add the install directory to the user PATH/,
  );
  assert.match(
    windowsMsiSmoke,
    /Start-Process[\s\S]*-FilePath \$installedExecutablePath/,
  );
  assert.match(windowsMsiSmoke, /Add-Type -TypeDefinition/);
  assert.match(windowsMsiSmoke, /EnumWindows/);
  assert.match(windowsMsiSmoke, /GetWindowThreadProcessId/);
  assert.match(windowsMsiSmoke, /IsWindowVisible/);
  assert.match(windowsMsiSmoke, /GetWindowRect/);
  assert.match(windowsMsiSmoke, /DwmGetWindowAttribute/);
  assert.match(windowsMsiSmoke, /WsExToolWindow/);
  assert.match(windowsMsiSmoke, /-not \$_\.IsToolWindow/);
  assert.match(windowsMsiSmoke, /-not \$_\.IsCloaked/);
  assert.match(windowsMsiSmoke, /\$_\.Width -gt 0/);
  assert.match(windowsMsiSmoke, /\$ExpectedTitles -contains \$_\.Title/);
  assert.match(windowsMsiSmoke, /verify-windows-app-database\.mjs/);
  assert.match(windowsMsiSmoke, /PostMessageW/);
  assert.match(windowsMsiSmoke, /WmClose = 0x0010/);
  assert.match(windowsMsiSmoke, /function Request-AppWindowClose/);
  assert.match(windowsMsiSmoke, /\$appProcess\.WaitForExit\(15000\)/);
  assert.equal(
    countOccurrences(windowsMsiSmoke, "Request-AppWindowClose `"),
    2,
  );
  assert.doesNotMatch(windowsMsiSmoke, /\.MainWindowHandle/);
  assert.doesNotMatch(windowsMsiSmoke, /\.CloseMainWindow\(\)/);
  assert.match(windowsMsiSmoke, /desktop-lifecycle\.json/);
  assert.match(windowsMsiSmoke, /continue_in_background/);
  assert.match(
    windowsMsiSmoke,
    /\[IO\.File\]::WriteAllText\([\s\S]*?\[Text\.UTF8Encoding\]::new\(\$false\)/,
  );
  assert.match(
    windowsMsiSmoke,
    /Start-Process[\s\S]*?-ArgumentList "--background"[\s\S]*?-PassThru/,
  );
  assert.match(windowsMsiSmoke, /function Wait-ForHiddenRunningProcess/);
  assert.match(windowsMsiSmoke, /\$Process\.HasExited/);
  assert.match(windowsMsiSmoke, /Get-VisibleUserFacingWindows/);
  assert.match(windowsMsiSmoke, /Get-VisibleExpectedAppWindows/);
  assert.match(windowsMsiSmoke, /Format-ProcessWindowSnapshot/);
  assert.match(windowsMsiSmoke, /\$visibleAppWindows\.Count -eq 0/);
  const hiddenWindowWait = readSection(
    windowsMsiSmoke,
    "function Wait-ForHiddenRunningProcess",
    "$resolvedMsiPath =",
  );
  assert.match(hiddenWindowWait, /Get-VisibleUserFacingWindows/);
  assert.doesNotMatch(hiddenWindowWait, /ExpectedTitles/);
  assert.doesNotMatch(hiddenWindowWait, /Get-VisibleExpectedAppWindows/);
  assert.match(
    windowsMsiSmoke,
    /Get-CimInstance[\s\S]*?Win32_Process[\s\S]*?--background/,
  );
  assert.match(windowsMsiSmoke, /-StableCheckCount 6/);
  assert.match(windowsMsiSmoke, /Observed window title: \$observedWindowTitle/);
  assert.doesNotMatch(windowsMsiSmoke, /\$observedTitle/);
  assert.match(
    windowsMsiSmoke,
    /\$secondaryProcess = Start-Process[\s\S]*?\$secondaryProcess\.WaitForExit\(15000\)/,
  );
  assert.match(windowsMsiSmoke, /\$restoredWindowReady/);
  assert.match(windowsMsiSmoke, /\$matchingProcesses\.Count -ne 1/);
  assert.match(
    windowsMsiSmoke,
    /\$matchingProcesses\[0\]\.Id -ne \$backgroundPrimaryProcessId/,
  );
  assert.match(
    windowsMsiSmoke,
    /Stop-Process -Id \$backgroundPrimaryProcessId -Force/,
  );
  assert.match(windowsMsiSmoke, /function Test-RegistryValue/);
  assert.match(windowsMsiSmoke, /GetValueNames\(\)/);
  assert.match(
    windowsMsiSmoke,
    /HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run/,
  );
  assert.match(
    windowsMsiSmoke,
    /HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run/,
  );
  assert.match(windowsMsiSmoke, /no\.bliatun\.filamentmanager/);
  assert.match(windowsMsiSmoke, /Filament Manager/);
  assert.match(windowsMsiSmoke, /PropertyType = "String"/);
  assert.match(windowsMsiSmoke, /PropertyType = "Binary"/);
  assert.match(windowsMsiSmoke, /Autostart smoke precondition failed/);
  assert.match(windowsMsiSmoke, /New-ItemProperty/);
  assert.match(windowsMsiSmoke, /Remove-ItemProperty/);
  assert.match(
    windowsMsiSmoke,
    /Uninstall left app-owned autostart registry value/,
  );

  const autostartTargets = readSection(
    windowsMsiSmoke,
    "$autostartRegistryTargets = @(",
    "$transcriptStarted = $false",
  );
  assert.equal(countOccurrences(autostartTargets, "[PSCustomObject]@{"), 4);
  assert.equal(
    countOccurrences(autostartTargets, "Path = $runRegistryPath"),
    2,
  );
  assert.equal(
    countOccurrences(autostartTargets, "Path = $startupApprovedRegistryPath"),
    2,
  );
  assert.equal(
    countOccurrences(autostartTargets, "Name = $stableAutostartValueName"),
    2,
  );
  assert.equal(
    countOccurrences(autostartTargets, "Name = $legacyAutostartValueName"),
    2,
  );
  assert.equal(
    countOccurrences(autostartTargets, 'PropertyType = "String"'),
    2,
  );
  assert.equal(
    countOccurrences(autostartTargets, 'PropertyType = "Binary"'),
    2,
  );

  const defaultCloseIndex = windowsMsiSmoke.indexOf(
    '-Description "The app\'s normal main window"',
  );
  const preferencesWriteIndex = windowsMsiSmoke.indexOf(
    "[IO.File]::WriteAllText(",
    defaultCloseIndex,
  );
  const backgroundLaunchIndex = windowsMsiSmoke.indexOf(
    '-ArgumentList "--background"',
    preferencesWriteIndex,
  );
  const secondaryLaunchIndex = windowsMsiSmoke.indexOf(
    "$secondaryProcess = Start-Process",
    backgroundLaunchIndex,
  );
  const closeToTrayIndex = windowsMsiSmoke.indexOf(
    '-Description "The background-enabled app\'s restored main window"',
    secondaryLaunchIndex,
  );
  const registrySeedIndex = windowsMsiSmoke.indexOf(
    "New-ItemProperty",
    closeToTrayIndex,
  );
  const realUninstallIndex = windowsMsiSmoke.indexOf(
    'Invoke-MsiExec -Action "/x" -Target $productCode -LogPath $uninstallLogPath',
  );
  const registryRemovalAssertionIndex = windowsMsiSmoke.indexOf(
    "Uninstall left app-owned autostart registry value",
    realUninstallIndex,
  );
  const registrySeedSection = windowsMsiSmoke.slice(
    registrySeedIndex,
    realUninstallIndex,
  );
  assert.doesNotMatch(registrySeedSection, /-Force/);
  assert.match(
    windowsMsiSmoke,
    /foreach \(\$registryTarget in \$seededAutostartRegistryTargets\)[\s\S]*?Remove-ItemProperty/,
  );
  const lifecycleOrder = [
    defaultCloseIndex,
    preferencesWriteIndex,
    backgroundLaunchIndex,
    secondaryLaunchIndex,
    closeToTrayIndex,
    registrySeedIndex,
    realUninstallIndex,
    registryRemovalAssertionIndex,
  ];
  assert.equal(
    lifecycleOrder.every((position) => position >= 0),
    true,
  );
  assert.deepEqual(
    lifecycleOrder,
    [...lifecycleOrder].sort((left, right) => left - right),
  );
  assert.match(windowsMsiSmoke, /Get-FileHash[\s\S]*-Algorithm SHA256/);
  assert.match(windowsMsiSmoke, /Invoke-MsiExec -Action "\/x"/);
  assert.match(
    windowsMsiSmoke,
    /Uninstall left Windows Installer product state/,
  );
  assert.match(windowsMsiSmoke, /Uninstall left the Desktop shortcut behind/);
  assert.match(
    windowsMsiSmoke,
    /Uninstall left the Start Menu shortcut behind/,
  );
  assert.match(
    windowsMsiSmoke,
    /Uninstall left the Start Menu product directory behind/,
  );
  assert.match(
    windowsMsiSmoke,
    /Uninstall left the install directory in the user PATH/,
  );
  assert.match(
    windowsMsiSmoke,
    /Uninstall removed the user database instead of retaining it/,
  );
  assert.match(
    windowsMsiSmoke,
    /The retained database changed during uninstall/,
  );
  assert.match(
    windowsMsiSmoke,
    /\$applicationStoppedForCleanup -and[\s\S]*?\$canRemoveSmokeAppData -and[\s\S]*?Test-Path -LiteralPath \$resolvedAppDataDirectory/,
  );

  assert.match(
    windowsDatabaseVerifier,
    /prepare\("PRAGMA quick_check"\)/,
  );
  assert.match(
    windowsDatabaseVerifier,
    /prepare\("PRAGMA user_version"\)/,
  );
  assert.match(
    windowsDatabaseVerifier,
    /REQUIRED_WINDOWS_SMOKE_SCHEMA_VERSION/,
  );
  assert.match(windowsDatabaseVerifier, /prepare\("PRAGMA foreign_key_check"\)/);
  assert.match(windowsDatabaseVerifier, /filament_master_list/);
  assert.match(windowsDatabaseVerifier, /filament_spools/);
  assert.match(windowsDatabaseVerifier, /settings/);
  assert.match(windowsDatabaseVerifier, /readOnly: true/);
  assert.match(windowsDatabaseVerifier, /!databaseStat.isFile\(\) \|\| databaseStat.size <= 0/);
});

test("macOS DMG smoke installs and launches the verified application", () => {
  assert.equal(existsSync("scripts/smoke-macos-dmg.mjs"), true);
  assert.match(macosDmgSmoke, /hdiutil/);
  assert.match(macosDmgSmoke, /command: "ditto"/);
  assert.doesNotMatch(macosDmgSmoke, /--noextattr|--noqtn|\bxattr\b/);
  assert.match(macosDmgSmoke, /codesign/);
  assert.match(macosDmgSmoke, /spctl/);
  assert.match(macosDmgSmoke, /validateCodesignDetails/);
  assert.match(macosDmgSmoke, /expectedTeamId/);
  assert.match(macosDmgSmoke, /"\/usr\/bin\/open"/);
  assert.match(macosDmgSmoke, /macosLaunchServicesArguments/);
  assert.match(macosDmgSmoke, /resolveMacosDmgSmokeStagingPaths/);
  assert.match(macosDmgSmoke, /createMacosDmgSmokeStaging/);
  assert.match(macosDmgSmoke, /validateMacosDmgSmokeStaging/);
  assert.match(macosDmgSmoke, /cleanupMacosDmgSmokeStaging/);
  assert.match(macosDmgSmoke, /"Applications"/);
  assert.match(macosDmgSmoke, /chmodSync\(stagingDirectory, 0o700\)/);
  assert.match(macosDmgSmoke, /resolveMacosDmgSmokeLogPaths/);
  assert.match(macosDmgSmoke, /"runtime-logs"/);
  assert.match(macosDmgSmoke, /publishMacosDmgSmokeRuntimeLogs/);
  assert.match(macosDmgSmoke, /copyFileSync/);
  assert.match(macosDmgSmoke, /renameSync/);
  assert.match(macosDmgSmoke, /chmodSync\(temporaryPath, 0o600\)/);
  assert.doesNotMatch(
    macosDmgSmoke,
    /path\.join\(logDirectory, "app-(?:stdout|stderr)\.log"\)/,
  );
  assert.match(
    macosDmgSmoke,
    /appStdoutPath: stdoutPath,[\s\S]*?logPaths\.runtimePaths/,
  );
  assert.doesNotMatch(
    macosDmgSmoke,
    /path\.join\(temporaryDirectory, "Applications"\)/,
  );
  assert.match(macosDmgSmoke, /bundlePaths/);
  assert.match(macosDmgSmoke, /executablePaths/);
  assert.match(macosDmgSmoke, /FILAMENT_MANAGER_DB_PATH/);
  assert.match(macosDmgSmoke, /quick_check/);
  assert.match(macosDmgSmoke, /foreign_key_check/);
  assert.match(macosDmgSmoke, /macos-window-info\.swift/);
  assert.match(macosDmgSmoke, /SIGTERM/);
  assert.match(macosDmgSmoke, /listExactExecutableProcesses/);
  assert.match(
    macosDmgSmoke,
    /runCommand\("swift", \[WINDOW_HELPER_PATH, "running-processes"\]/,
  );
  assert.match(macosWindowHelper, /running-apps/);
  assert.match(macosWindowHelper, /running-processes/);
  assert.match(macosWindowHelper, /proc_listallpids/);
  assert.match(macosWindowHelper, /proc_pidpath/);
  assert.match(macosWindowHelper, /kCGWindowOwnerPID/);
  const detachIndex = macosDmgSmoke.lastIndexOf(
    'runCommand("hdiutil", ["detach"',
  );
  const publishLogsIndex = macosDmgSmoke.lastIndexOf(
    "publishMacosDmgSmokeRuntimeLogs(logPaths)",
  );
  const removeRuntimeIndex = macosDmgSmoke.lastIndexOf(
    "rmSync(temporaryDirectory",
  );
  assert.equal(detachIndex > 0, true);
  assert.equal(publishLogsIndex > detachIndex, true);
  assert.equal(removeRuntimeIndex > publishLogsIndex, true);
});

test("Windows MSI uninstall preserves the system Desktop directory", () => {
  assert.doesNotMatch(
    windowsWixTemplate,
    /<RemoveFolder\s+Id="DesktopFolder"\b/,
  );
});

test("Windows MSI remains a limited per-user package", () => {
  assert.match(
    windowsWixTemplate,
    /<Package[\s\S]*?\bInstallScope="perUser"[\s\S]*?\bInstallPrivileges="limited"[\s\S]*?\/>/,
  );
});

test("Windows MSI removes app-owned autostart values only on a real uninstall", () => {
  const uninstallOnlyCondition =
    '<![CDATA[REMOVE="ALL" AND NOT UPGRADINGPRODUCTCODE]]>';
  const runKey = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;
  const startupApprovedKey = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run`;
  const cleanupActions = [
    {
      before: "RemoveStableStartupApproved",
      id: "RemoveStableRunAutostart",
      key: runKey,
      valueName: "no.bliatun.filamentmanager",
    },
    {
      before: "RemoveLegacyRunAutostart",
      id: "RemoveStableStartupApproved",
      key: startupApprovedKey,
      valueName: "no.bliatun.filamentmanager",
    },
    {
      before: "RemoveLegacyStartupApproved",
      id: "RemoveLegacyRunAutostart",
      key: runKey,
      valueName: "Filament Manager",
    },
    {
      before: "InstallFinalize",
      id: "RemoveLegacyStartupApproved",
      key: startupApprovedKey,
      valueName: "Filament Manager",
    },
  ];

  for (const { before, id, key, valueName } of cleanupActions) {
    const definition = readSection(
      windowsWixTemplate,
      `<CustomAction Id="${id}"`,
      "/>",
    );
    const schedule = readSection(
      windowsWixTemplate,
      `<Custom Action="${id}"`,
      "</Custom>",
    );
    const expectedCommand =
      `ExeCommand='&quot;[SystemFolder]reg.exe&quot; DELETE ` +
      `&quot;${key}&quot; /v &quot;${valueName}&quot; /f'`;

    assert.match(definition, /\bDirectory="TARGETDIR"/);
    assert.equal(definition.includes(expectedCommand), true);
    assert.match(definition, /\bExecute="commit"/);
    assert.match(definition, /\bImpersonate="yes"/);
    assert.match(definition, /\bReturn="ignore"/);
    assert.match(schedule, new RegExp(`\\bBefore="${before}"`));
    assert.equal(schedule.includes(uninstallOnlyCondition), true);
  }

  assert.equal(
    countOccurrences(windowsWixTemplate, uninstallOnlyCondition),
    cleanupActions.length,
  );
});

test("Windows MSI keeps the main binary in the mandatory application feature", () => {
  const mainProgramStart = windowsWixTemplate.indexOf('Id="MainProgram"');
  const shortcutsFeatureStart = windowsWixTemplate.indexOf(
    'Id="ShortcutsFeature"',
    mainProgramStart,
  );
  const pathReferences = [
    ...windowsWixTemplate.matchAll(/<ComponentRef\s+Id="Path"\s*\/>/g),
  ];

  assert.notEqual(mainProgramStart, -1);
  assert.notEqual(shortcutsFeatureStart, -1);
  assert.equal(pathReferences.length, 1);
  assert.equal(
    pathReferences[0].index > mainProgramStart &&
      pathReferences[0].index < shortcutsFeatureStart,
    true,
  );
});

test("Windows MSI PATH feature is user-scoped and independently selectable", () => {
  const pathEnvironmentComponent = readSection(
    windowsWixTemplate,
    '<Component Id="PathEnvironment"',
    "            </Component>",
  );
  const environmentFeature = readSection(
    windowsWixTemplate,
    '                Id="Environment"',
    "            </Feature>",
  );

  assert.match(pathEnvironmentComponent, /<Environment\s/);
  assert.match(pathEnvironmentComponent, /\bName="PATH"/);
  assert.match(pathEnvironmentComponent, /\bValue="\[INSTALLDIR\]"/);
  assert.match(pathEnvironmentComponent, /\bPart="last"/);
  assert.match(pathEnvironmentComponent, /\bAction="set"/);
  assert.match(pathEnvironmentComponent, /\bSystem="no"/);
  assert.match(pathEnvironmentComponent, /\bPermanent="no"/);
  assert.match(pathEnvironmentComponent, /<RegistryValue\s+Root="HKCU"/);
  assert.match(pathEnvironmentComponent, /\bKeyPath="yes"\s*\/>/);
  assert.match(
    environmentFeature,
    /<ComponentRef\s+Id="PathEnvironment"\s*\/>/,
  );
  assert.doesNotMatch(environmentFeature, /<ComponentRef\s+Id="Path"\s*\/>/);
  assert.equal(
    [
      ...windowsWixTemplate.matchAll(
        /<ComponentRef\s+Id="PathEnvironment"\s*\/>/g,
      ),
    ].length,
    1,
  );
});

test("Windows Smoke always runs and rejects skipped migration or Windows jobs", () => {
  // A skipped required check passes on GitHub, so the required name must belong
  // to a job that always runs and accepts only successful results.
  const windowsResult = readSection(ciWorkflow, "  windows-smoke-result:", "  macos-smoke-result:");
  assert.match(windowsResult, /^    name: Windows Smoke$/m);
  assert.match(windowsResult, /^    needs: \[migration-integrity, windows-smoke\]$/m);
  assert.match(windowsResult, /^    if: \$\{\{ always\(\) \}\}$/m);
  assert.match(windowsResult, /MIGRATION_RESULT: \$\{\{ needs\.migration-integrity\.result \}\}/);
  assert.match(windowsResult, /WINDOWS_RESULT: \$\{\{ needs\.windows-smoke\.result \}\}/);
  assert.match(windowsResult, /if \[\[ "\$MIGRATION_RESULT" != "success" \|\| "\$WINDOWS_RESULT" != "success" \]\]; then[\s\S]*?exit 1/);
  assert.equal((ciWorkflow.match(/^    name: Windows Smoke$/gm) ?? []).length, 1);
});

test("Windows CI checks portability first and tests the verified NSIS installer", () => {
  const windowsJob = readSection(ciWorkflow, "  windows-smoke:");

  assert.match(
    windowsJob,
    /- name: Run static path portability contract\s+run: npm run check:path-portability/,
  );
  assert.match(
    windowsJob,
    /- name: Run static command portability contract\s+run: npm run check:command-portability/,
  );
  assertStepOrder(windowsJob, [
    "Setup Node",
    "Run static path portability contract",
    "Run static command portability contract",
    "Setup Rust",
    "Install root dependencies",
    "Run portability checks",
    "Run full verification",
    "Prepare per-user NSIS smoke configuration",
    "Build NSIS smoke bundle",
    "Verify NSIS smoke bundle",
    "Exercise clean NSIS installation",
    "Upload NSIS smoke logs",
  ]);
  assert.match(windowsJob, /name: Windows tests and packaging/);
  assert.match(windowsJob, /timeout-minutes: 60/);
  assert.match(windowsJob, /node \.\/scripts\/prepare-windows-nsis-rehearsal\.mjs --output "\$env:NSIS_CONFIG_PATH"/);
  assert.match(windowsJob, /\$LASTEXITCODE -ne 0 -or \$version -cne \$config\.version/);
  assert.match(
    windowsJob,
    /node \.\/scripts\/run-tauri\.mjs build --debug --bundles nsis --config "\$env:NSIS_CONFIG_PATH" -- --locked/,
  );
  const verifyStep = readSection(windowsJob, "      - name: Verify NSIS smoke bundle", "      - name: Exercise clean NSIS installation");
  assert.match(verifyStep, /git diff --exit-code -- Cargo\.lock src-tauri\/tauri\.conf\.json src-tauri\/tauri\.windows\.conf\.json/);
  assert.match(verifyStep, /\.\/scripts\/verify-windows-nsis-rehearsal\.ps1/);
  assert.match(verifyStep, /-StageFrom "target\/debug\/bundle\/nsis"/);
  assert.match(verifyStep, /-ExpectedVersion "\$env:NSIS_VERSION"/);
  for (const [output, property] of [["installer", "Installer"], ["installer-sha256", "InstallerSha256"], ["payload-sha256", "PayloadSha256"]]) {
    assert.ok(verifyStep.includes(`"${output}=$($checked.${property})" >> $env:GITHUB_OUTPUT`));
  }
  const installationStep = readSection(windowsJob, "      - name: Exercise clean NSIS installation", "      - name: Upload NSIS smoke logs");
  for (const [environment, output] of [["NSIS_INSTALLER", "installer"], ["NSIS_INSTALLER_SHA256", "installer-sha256"], ["NSIS_PAYLOAD_SHA256", "payload-sha256"]]) {
    assert.ok(installationStep.includes(`${environment}: \${{ steps.nsis-verify.outputs.${output} }}`));
  }
  assert.match(installationStep, /Get-FileHash -LiteralPath \$env:NSIS_INSTALLER -Algorithm SHA256/);
  assert.match(installationStep, /\$installerHash -cne \$env:NSIS_INSTALLER_SHA256/);
  assert.match(installationStep, /\.\/scripts\/smoke-windows-msi\.ps1/);
  assert.match(installationStep, /-NsisPath "\$env:NSIS_INSTALLER"/);
  assert.match(installationStep, /-ExpectedNsisVersion "\$env:NSIS_VERSION"/);
  assert.match(installationStep, /-ExpectedPayloadSha256 "\$env:NSIS_PAYLOAD_SHA256"/);
  assert.doesNotMatch(windowsJob, /--bundles msi|verify-windows-msi\.ps1|-MsiPath\b/);
  assert.match(
    installationStep,
    /-ExpectedExecutableName "bambu-filament-manager\.exe"/,
  );
  assert.match(
    installationStep,
    /-ExpectedWindowTitles @\(\$tauriConfig\.productName, "Dashboard"\)/,
  );
  assert.match(installationStep, /-ExpectedDatabaseName "filament-manager\.db"/);
  assert.match(installationStep, /-SignaturePolicy "UnsignedRequired"/);
  assert.match(
    windowsJob,
    /- name: Upload NSIS smoke logs\s+if: always\(\)[\s\S]*?if-no-files-found: warn[\s\S]*?retention-days: 7/,
  );
});

test("CI rejects published migration rewrites and exercises both database paths", () => {
  const migrationJob = readSection(
    ciWorkflow,
    "  migration-integrity:",
    "  macos-smoke:",
  );
  const publishJob = readSection(releaseWorkflow, "  publish-github-release:");
  const requiredChecksStep = readSection(
    publishJob,
    "      - name: Require successful CI checks",
    "      - name: Download verified macOS artifact",
  );

  assert.equal(
    packageManifest.scripts["check:database-migrations"],
    "node ./scripts/check-database-migrations.mjs",
  );
  assert.match(migrationJob, /name: Database Migration Integrity/);
  assert.match(migrationJob, /runs-on: ubuntu-26\.04/);
  assert.match(migrationJob, /fetch-depth: 0/);
  assert.match(migrationJob, /persist-credentials: false/);
  assert.match(
    migrationJob,
    /npm run check:database-migrations -- --verify-published-reference/,
  );
  assert.match(
    migrationJob,
    /node --test \.\/scripts\/check-database-migrations\.test\.mjs/,
  );
  assert.match(
    migrationJob,
    /cargo test --locked --lib database_schema_setup::tests/,
  );
  assertStepOrder(migrationJob, [
    "Checkout full migration history",
    "Setup Node",
    "Reject changes to published migrations",
    "Test migration manifest behavior",
    "Setup Rust",
    "Test clean install and historical upgrades",
  ]);
  assert.match(
    requiredChecksStep,
    /required_checks=\("Database Migration Integrity" "macOS Smoke" "Windows Smoke"\)/,
  );
});

test("CI executes real browser accessibility and sanitized Companion workflows", () => {
  const macosUiJob = readSection(ciWorkflow, "  macos-ui:", "  shared-contracts:");
  const sharedContractsJob = readSection(
    ciWorkflow,
    "  shared-contracts:",
    "  migration-integrity:",
  );
  const migrationJob = readSection(
    ciWorkflow,
    "  migration-integrity:",
    "  macos-smoke:",
  );
  const macosJob = readSection(
    ciWorkflow,
    "  macos-smoke:",
    "  windows-smoke:",
  );
  const windowsJobStart = ciWorkflow.indexOf("  windows-smoke:");
  assert.notEqual(
    windowsJobStart,
    -1,
    "Missing workflow section: windows-smoke:",
  );
  const windowsJob = ciWorkflow.slice(windowsJobStart);

  assert.equal(
    (ciWorkflow.match(/uses: actions\/checkout@/g) ?? []).length,
    5,
    "CI must check out the repository once in every verification job",
  );
  for (const job of [macosUiJob, sharedContractsJob, migrationJob, macosJob, windowsJob]) {
    assert.match(
      job,
      /uses: actions\/checkout@[^\r\n]+\s+with:\s+(?:[^\r\n]*\r?\n)*?\s+persist-credentials: false/,
      "every CI checkout must discard its GitHub credential",
    );
  }

  assert.match(packageManifest.scripts.smoke, /npm run test:a11y:app-modal/);
  assert.match(packageManifest.scripts.smoke, /npm run test:a11y:data-backed/);
  assertStepOrder(macosUiJob, [
    "Install root dependencies",
    "Install Playwright Chromium",
    "Install Playwright WebKit",
    "Run Companion mobile WebKit smoke",
    "Run UI verification",
  ]);
  assertStepOrder(macosJob, [
    "Install root dependencies",
    "Install Playwright Chromium",
    "Build production UI for native tests",
    "Run Rust verification",
    "Run data-backed Companion E2E",
  ]);
  assertStepOrder(windowsJob, [
    "Install root dependencies",
    "Install Playwright Chromium",
    "Run full verification",
  ]);
  assert.match(
    macosUiJob,
    /- name: Install Playwright Chromium\s+run: node \.\/node_modules\/playwright\/cli\.js install chromium/,
  );
  assert.match(
    windowsJob,
    /- name: Install Playwright Chromium\s+run: node \.\/node_modules\/playwright\/cli\.js install chromium/,
  );
  assert.match(
    macosUiJob,
    /- name: Install Playwright WebKit\s+timeout-minutes: 5\s+run: node \.\/node_modules\/playwright\/cli\.js install webkit/,
  );
  assert.match(
    macosUiJob,
    /- name: Run Companion mobile WebKit smoke\s+timeout-minutes: 5\s+env:\s+COMPANION_QA_BROWSER: webkit\s+run: npm run qa:visual:companion:balanced -- --smoke/,
  );
  assert.match(macosJob, /- name: Build isolated Companion test app\s+env:\s+TAURI_CONFIG: '\{"identifier":"no\.bliatun\.filamentmanager\.visualqa"\}'\s+run: cargo build --locked --package bambu-filament-manager --features tauri\/custom-protocol/);
  assert.match(
    macosJob,
    /- name: Run data-backed Companion E2E\s+timeout-minutes: 10\s+run: npm run qa:visual:companion:data-e2e -- --executable=target\/debug\/bambu-filament-manager --startup-timeout-ms 120000[ \t]*(?:\r?\n|$)/,
  );
});

test("macOS CI makes the sanitized database upgrade smoke a release gate", () => {
  const macosJob = readSection(
    ciWorkflow,
    "  macos-smoke:",
    "  windows-smoke:",
  );
  const publishJob = readSection(releaseWorkflow, "  publish-github-release:");
  const requiredChecksStep = readSection(
    publishJob,
    "      - name: Require successful CI checks",
    "      - name: Download verified macOS artifact",
  );

  assert.equal(
    packageManifest.scripts["qa:release:upgrade-ci-fixture"],
    "node ./scripts/prepare-ci-release-upgrade-fixture.mjs",
  );
  assert.equal(
    packageManifest.scripts["smoke:release:database-upgrade"],
    "node ./scripts/smoke-release-database-upgrade.mjs",
  );
  assert.match(macosJob, /^    timeout-minutes: 75$/m);
  assert.match(
    macosJob,
    /- name: Build database upgrade candidate\s+run: cargo build --locked --package bambu-filament-manager/,
  );
  assert.match(
    macosJob,
    /npm run qa:release:upgrade-ci-fixture --[\s\S]*?--output="\$FILAMENT_MANAGER_UPGRADE_FIXTURE_PATH"/,
  );
  assert.match(
    macosJob,
    /npm run smoke:release:database-upgrade --[\s\S]*?--database="\$FILAMENT_MANAGER_UPGRADE_FIXTURE_PATH"[\s\S]*?--executable=target\/debug\/bambu-filament-manager[\s\S]*?--launch-timeout-ms=120000[\s\S]*?--database-readiness-only/,
  );
  assert.match(
    macosJob,
    /- name: Upload database upgrade smoke logs\s+if: always\(\)[\s\S]*?if-no-files-found: warn[\s\S]*?retention-days: 7/,
  );
  assert.match(
    requiredChecksStep,
    /required_checks=\("Database Migration Integrity" "macOS Smoke" "Windows Smoke"\)/,
  );
  assertStepOrder(macosJob, [
    "Run Rust verification",
    "Build isolated Companion test app",
    "Run data-backed Companion E2E",
    "Build database upgrade candidate",
    "Prepare sanitized historical database fixture",
    "Exercise database upgrade and restart",
    "Upload database upgrade smoke logs",
  ]);
});

test("packaged releases preserve pinned v0.28 data on DMG and NSIS", () => {
  const fixtureJob = readSection(
    releaseWorkflow,
    "  prepare-previous-release-fixture:",
    "  build-macos-dmg:",
  );
  const macosJob = readSection(
    releaseWorkflow,
    "  build-macos-dmg:",
    "  smoke-macos-dmg-intel:",
  );
  const windowsJob = readSection(
    releaseWorkflow,
    "  build-windows-nsis:",
    "  smoke-windows-nsis-migration:",
  );

  assert.equal(
    packageManifest.scripts["qa:release:previous-fixture"],
    "node ./scripts/prepare-previous-release-upgrade-fixture.mjs",
  );
  assert.match(
    previousReleaseFixturePreparer,
    /PREVIOUS_RELEASE_VERSION = "0\.28\.0"/,
  );
  assert.match(
    previousReleaseFixturePreparer,
    /PREVIOUS_RELEASE_SCHEMA_VERSION = 5/,
  );
  assert.match(
    previousReleaseFixturePreparer,
    /PREVIOUS_RELEASE_COMMIT =\s*\n\s*"76cba513eadd5137d6703f9abd1c0452531ef788"/,
  );
  // The published SQL boundary advances independently of the historical fixture.
  assert.equal(databaseMigrationManifest.publishedThroughSequence, 17);
  assert.deepEqual(databaseMigrationManifest.publishedReference, {
    ref: "v0.57.0",
    commit: "657ab1531dfe25ed310b753d430a7ee73fd1ba68",
  });
  assert.match(
    previousReleaseFixturePreparer,
    /requiresSchemaMigration:[\s\S]*?source\.schemaVersion < expectedCurrentSchemaVersion/,
  );
  assert.match(
    previousReleaseFixturePreparer,
    /source\.schemaVersion < expectedCurrentSchemaVersion[\s\S]*?"schema-migration"/,
  );

  assert.match(fixtureJob, /name: Prepare historical release database fixtures/);
  assert.match(fixtureJob, /needs: validate-release/);
  assert.match(fixtureJob, /ref: 76cba513eadd5137d6703f9abd1c0452531ef788/);
  assert.match(fixtureJob, /path: previous-release-v0\.28\.0/);
  assert.match(fixtureJob, /uses: \.\/\.github\/actions\/prepare-release-fixtures/);
  assert.match(releaseFixtureAction, /npm --prefix \.\/previous-release-v0\.28\.0 ci/);
  assert.match(
    releaseFixtureAction,
    /npm run qa:release:previous-fixture --[\s\S]*?--source=previous-release-v0\.28\.0[\s\S]*?--database="\$database_path"[\s\S]*?--manifest="\$manifest_path"/,
  );
  assert.match(
    releaseFixtureAction,
    /npm run qa:release:previous-fixture --[\s\S]*?--verify/,
  );
  assert.match(
    fixtureJob,
    /name: filament-manager-v0\.28\.0-database-fixture-\$\{\{ github\.run_id \}\}[\s\S]*?if-no-files-found: error[\s\S]*?retention-days: 1/,
  );

  for (const job of [macosJob, windowsJob]) {
    assert.match(
      job,
      /needs:\s*\n\s+- validate-release\s*\n\s+- prepare-previous-release-fixture/,
    );
    assert.match(job, /- name: Download sanitized v0\.28 fixture/);
    assert.match(job, /- name: Verify downloaded v0\.28 fixture/);
  }
  assert.match(macosJob, /npm run qa:release:previous-fixture --[\s\S]*?--verify/);

  assert.match(
    macosJob,
    /- name: Exercise installed signed application on Apple Silicon[\s\S]*?--upgrade-fixture="\$PREVIOUS_RELEASE_FIXTURE_DIR\/filament-manager-v0\.28\.0\.db"[\s\S]*?--upgrade-source-release=v0\.28\.0/,
  );
  assert.match(macosDmgSmoke, /smokeReleaseDatabaseUpgrade/);
  assert.match(macosDmgSmoke, /allowCurrentSchema: true/);
  assert.match(macosDmgSmoke, /requireVisibleWindow: false/);

  assert.match(
    windowsJob,
    /-UpgradeFixturePath \(Join-Path \$env:PREVIOUS_RELEASE_FIXTURE_DIR "filament-manager-v0\.28\.0\.db"\)/,
  );
  assert.match(windowsJob, /-UpgradeSourceRelease "v0\.28\.0"/);
  assert.match(windowsMsiSmoke, /\[string\]\$UpgradeFixturePath = ""/);
  assert.match(windowsMsiSmoke, /\[string\]\$UpgradeSourceRelease = ""/);
  assert.match(
    windowsMsiSmoke,
    /smoke-release-database-upgrade\.mjs[\s\S]*?--database-readiness-only[\s\S]*?--allow-current-schema[\s\S]*?--source-release=\$UpgradeSourceRelease/,
  );
  assert.match(
    releaseDatabaseUpgradeSmoke,
    /if \(before\.schemaVersion === expectedSchemaVersion && !allowCurrentSchema\)/,
  );
  assert.match(
    releaseDatabaseUpgradeSmoke,
    /same-schema compatibility from \$\{sourceRelease\}/,
  );

  assertStepOrder(macosJob, [
    "Download sanitized v0.28 fixture",
    "Verify downloaded v0.28 fixture",
    "Build signed and notarized DMG",
    "Exercise installed signed application on Apple Silicon",
  ]);
  assertStepOrder(windowsJob, [
    "Download sanitized v0.28 fixture",
    "Verify downloaded v0.28 fixture",
    "Build x64 NSIS release bundle",
    "Exercise release NSIS installation from downloaded artifact",
  ]);
});

test("release and CI use the npm 12 setup before preparing or verifying historical fixtures", () => {
  const releaseJobs = [
    ["validate-release", "prepare-previous-release-fixture", "Validate version and release source"],
    ["prepare-previous-release-fixture", "build-macos-dmg", "Prepare historical release databases"],
    ["build-macos-dmg", "smoke-macos-dmg-intel", "Install dependencies"],
    ["smoke-macos-dmg-intel", "build-windows-nsis", "Install smoke dependencies"],
    ["build-windows-nsis", "smoke-windows-nsis-migration", "Install root dependencies"],
    ["smoke-windows-nsis-migration", "generate-release-sbom", "Install test dependencies"],
  ];
  const migrationJob = readSection(ciWorkflow, "  migration-integrity:", "  macos-smoke:");
  for (const [jobName, nextJob, npmStep] of releaseJobs) {
    const job = readSection(releaseWorkflow, `  ${jobName}:`, `  ${nextJob}:`);
    assert.match(job, /- name: Set up npm 12\s+uses: \.\/\.github\/actions\/setup-npm/);
    assertStepOrder(job, ["Setup Node", "Set up npm 12", npmStep]);
  }
  assert.match(migrationJob, /runs-on: ubuntu-26\.04/);
  assert.match(migrationJob, /git worktree add --detach previous-release-v0\.28\.0 76cba513eadd5137d6703f9abd1c0452531ef788/);
  assert.match(migrationJob, /- name: Set up npm 12\s+uses: \.\/\.github\/actions\/setup-npm/);
  assert.match(migrationJob, /- name: Prepare historical release databases\s+uses: \.\/\.github\/actions\/prepare-release-fixtures/);
  assertStepOrder(migrationJob, [
    "Check out pinned v0.28.0 source for the release fixtures",
    "Set up npm 12",
    "Prepare historical release databases",
    "Upload sanitized v0.28 fixture for Windows",
  ]);

  const ciWindowsJob = readSection(ciWorkflow, "  windows-smoke:");
  const releaseWindowsJob = readSection(releaseWorkflow, "  build-windows-nsis:", "  smoke-windows-nsis-migration:");
  assert.match(ciWindowsJob, /needs: migration-integrity/);
  for (const job of [ciWindowsJob, releaseWindowsJob]) {
    assert.match(
      job,
      /- name: Verify downloaded v0\.28 fixture\s+env:\s+PREVIOUS_RELEASE_FIXTURE_DIR: \$\{\{ runner\.temp \}\}\/filament-manager-v0\.28\.0-fixture\s+run: >-\s+node \.\/scripts\/prepare-previous-release-upgrade-fixture\.mjs\s+--verify\s+--database="\$env:PREVIOUS_RELEASE_FIXTURE_DIR\/filament-manager-v0\.28\.0\.db"\s+--manifest="\$env:PREVIOUS_RELEASE_FIXTURE_DIR\/filament-manager-v0\.28\.0\.json"/,
    );
    assertStepOrder(job, ["Set up npm 12", "Install root dependencies", "Verify downloaded v0.28 fixture"]);
  }
});

test("installed platform wrappers require batch replay evidence and the actual journal schema", () => {
  for (const source of [macosDmgSmoke, windowsDatabaseVerifier]) {
    assert.match(source, /assertCatalogSpoolBatchSchema\(database\)/);
    assert.match(source, /catalog-spool-batch-schema\.mjs/);
  }
  for (const field of ["spools", "loans"]) {
    assert.ok(windowsMsiSmoke.includes(`$packagedDesktopE2eResult.catalog_batch.${field} -ne 2`));
    assert.ok(windowsMsiSmoke.includes(`$packagedHostClientE2eResult.catalog_batch.${field} -ne 2`));
  }
  assert.match(windowsMsiSmoke, /\$packagedDesktopE2eResult\.catalog_batch\.replayed -ne \$true/);
  assert.match(windowsMsiSmoke, /\$packagedDesktopE2eResult\.catalog_batch\.state_snapshot_sha256 -cnotmatch/);
  assert.match(windowsMsiSmoke, /\$packagedHostClientE2eResult\.catalog_batch\.history_events -ne 4/);
  assert.match(windowsMsiSmoke, /\$packagedHostClientE2eResult\.catalog_batch\.receipts -ne 1/);
  assert.match(windowsMsiSmoke, /\$packagedHostClientE2eResult\.catalog_batch\.replayed -ne \$true/);
  assert.match(windowsMsiSmoke, /\$packagedHostClientE2eResult\.catalog_batch\.replay_revisions_unchanged -ne \$true/);
  for (const field of ["client_spools", "client_loans", "client_receipts"]) {
    assert.ok(windowsMsiSmoke.includes(`$packagedHostClientE2eResult.catalog_batch.${field} -ne 0`));
  }
});

test("release workflow keeps the protected macOS signing sequence fail-closed", () => {
  const macosJob = readSection(
    releaseWorkflow,
    "  build-macos-dmg:",
    "  smoke-macos-dmg-intel:",
  );
  const intelMacosSmokeJob = readSection(
    releaseWorkflow,
    "  smoke-macos-dmg-intel:",
    "  build-windows-nsis:",
  );

  assert.equal(existsSync(".github/workflows/macos-signed-release.yml"), false);
  assert.doesNotMatch(releaseWorkflow, /macos-signed-release\.yml/);
  assert.match(releaseWorkflow, /permissions:\s*\n\s*contents: read/);
  assert.match(macosJob, /environment: macos-release/);
  assert.match(macosJob, /runs-on: macos-15/);
  assert.match(macosJob, /targets: aarch64-apple-darwin,x86_64-apple-darwin/);
  assert.match(macosJob, /runner_architecture="\$\(uname -m\)"/);
  assert.match(macosJob, /"\$runner_architecture" != "arm64"/);
  assert.match(macosJob, /- name: Prepare Apple credentials/);
  assert.match(
    macosJob,
    /APPLE_API_ISSUER: \$\{\{ secrets\.APPLE_API_ISSUER \}\}/,
  );
  assert.match(
    macosJob,
    /APPLE_API_PRIVATE_KEY: \$\{\{ secrets\.APPLE_API_PRIVATE_KEY \}\}/,
  );
  assert.match(
    macosJob,
    /APPLE_CERTIFICATE: \$\{\{ secrets\.APPLE_CERTIFICATE \}\}/,
  );
  assert.match(macosJob, /APPLE_TEAM_ID: \$\{\{ secrets\.APPLE_TEAM_ID \}\}/);
  assert.match(
    macosJob,
    /EXPECTED_APPLE_TEAM_ID: \$\{\{ vars\.EXPECTED_APPLE_TEAM_ID \}\}/,
  );
  assert.match(macosJob, /"\$APPLE_TEAM_ID" != "\$EXPECTED_APPLE_TEAM_ID"/);
  assert.match(macosJob, /FILAMENT_MANAGER_REQUIRE_MACOS_SIGNING: "1"/);
  assert.match(
    macosJob,
    /npm run tauri --[\s\S]*?build[\s\S]*?--target universal-apple-darwin[\s\S]*?--bundles dmg/,
  );
  assert.match(
    macosJob,
    /"\$CARGO_TARGET_DIR"\/universal-apple-darwin\/release\/bundle\/dmg\/\*\.dmg/,
  );
  assert.match(
    macosJob,
    /xcrun notarytool submit "\$FILAMENT_MANAGER_DMG_PATH"/,
  );
  assert.match(macosJob, /--wait/);
  assert.match(macosJob, /xcrun stapler staple "\$FILAMENT_MANAGER_DMG_PATH"/);
  assert.match(
    macosJob,
    /xcrun stapler validate "\$FILAMENT_MANAGER_DMG_PATH"/,
  );
  assert.match(
    macosJob,
    /npm run verify:macos-release --[\s\S]*?"\$FILAMENT_MANAGER_DMG_PATH"[\s\S]*?--architectures=arm64,x86_64/,
  );
  assert.match(macosJob, /npm run smoke:macos-dmg --/);
  assert.match(
    macosJob,
    /- name: Exercise installed signed application on Apple Silicon[\s\S]*?EXPECTED_APPLE_TEAM_ID: \$\{\{ vars\.EXPECTED_APPLE_TEAM_ID \}\}[\s\S]*?"\$FILAMENT_MANAGER_DMG_SMOKE_PATH"[\s\S]*?--expected-team-id="\$EXPECTED_APPLE_TEAM_ID"/,
  );
  assert.match(macosJob, /--launch-timeout-ms=120000/);
  assert.match(macosJob, /--signature-policy=release/);
  assert.match(
    macosJob,
    /- name: Upload installed macOS smoke logs\s+if: always\(\)[\s\S]*?if-no-files-found: warn[\s\S]*?retention-days: 7/,
  );
  assert.doesNotMatch(macosJob, /verify:macos-local/);
  assert.match(macosJob, /shasum -a 256 "\$dmg_name" > SHA256SUMS\.txt/);
  assert.match(
    macosJob,
    /name: filament-manager-macos-dmg-\$\{\{ github\.run_id \}\}/,
  );
  assert.match(
    macosJob,
    /- name: Upload verified DMG artifact[\s\S]*?if-no-files-found: error\s+overwrite: true\s+retention-days: 14/,
  );
  assert.match(macosJob, /permissions:\s+actions: read\s+contents: read\s+steps:/);
  assert.match(macosJob, /- name: Upload verified DMG artifact\s+id: upload-dmg/);
  const download = readSection(
    macosJob,
    "- name: Download release DMG candidate",
    "- name: Verify downloaded DMG candidate",
  );
  assert.match(download, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(download, /ARTIFACT_ID: \$\{\{ steps\.upload-dmg\.outputs\.artifact-id \}\}/);
  assert.match(download, /ARTIFACT_SHA256: \$\{\{ steps\.upload-dmg\.outputs\.artifact-digest \}\}/);
  assert.match(
    download,
    /set -euo pipefail[\s\S]*?node \.\/scripts\/download-release-artifact\.mjs "\$archive"\s+ditto -x -k "\$archive" "\$RUNNER_TEMP\/filament-manager-macos-release-candidate"/,
  );
  assert.match(macosJob, /shasum -a 256 --check SHA256SUMS\.txt/);
  assert.match(
    macosJob,
    /FILAMENT_MANAGER_DMG_SMOKE_PATH=\$\{candidate_dmgs\[0\]\}/,
  );
  assert.doesNotMatch(
    macosJob,
    /name: filament-manager-macos-dmg-\$\{\{ github\.ref_name \}\}/,
  );
  assert.match(
    macosJob,
    /universal-apple-darwin\/release\/bundle\/dmg\/\*\.dmg/,
  );
  assert.match(
    macosJob,
    /universal-apple-darwin\/release\/bundle\/dmg\/SHA256SUMS\.txt/,
  );
  assert.match(macosJob, /if-no-files-found: error/);
  assert.match(macosJob, /retention-days: 14/);
  assert.match(macosJob, /normalized_name="\$\{original_name\/\/ \/-\}"/);
  assert.match(
    macosJob,
    /- name: Remove Apple credentials\s*\n\s*if: always\(\)/,
  );

  assertStepOrder(macosJob, [
    "Build signed and notarized DMG",
    "Normalize DMG filename",
    "Notarize and staple final DMG",
    "Verify signed release",
    "Write DMG checksum",
    "Upload verified DMG artifact",
    "Download release DMG candidate",
    "Verify downloaded DMG candidate",
    "Exercise installed signed application on Apple Silicon",
    "Upload installed macOS smoke logs",
    "Remove Apple credentials",
  ]);

  assert.match(
    intelMacosSmokeJob,
    /needs:\s*\n\s+- validate-release\s*\n\s+- build-macos-dmg/,
  );
  assert.match(
    intelMacosSmokeJob,
    /if: >-\s+needs\['build-macos-dmg'\]\.result == 'success' &&\s+\(\s+github\.event_name == 'push' \|\|\s+github\.event\.inputs\.platform == 'both' \|\|\s+github\.event\.inputs\.platform == 'macos'\s+\)/,
  );
  assert.doesNotMatch(intelMacosSmokeJob, /environment:/);
  assert.match(intelMacosSmokeJob, /runs-on: macos-15-intel/);
  assert.match(intelMacosSmokeJob, /timeout-minutes: 30/);
  assert.match(
    intelMacosSmokeJob,
    /permissions:\s*\n\s+contents: read\s*\n\s+steps:/,
  );
  assert.match(intelMacosSmokeJob, /"\$runner_architecture" != "x86_64"/);
  assert.match(
    intelMacosSmokeJob,
    /- name: Install smoke dependencies\s+run: npm ci/,
  );
  assert.match(
    intelMacosSmokeJob,
    /- name: Download Universal 2 DMG candidate[\s\S]*?actions\/download-artifact@[a-f0-9]{40} # v8\.\d+\.\d+[\s\S]*?name: filament-manager-macos-dmg-\$\{\{ github\.run_id \}\}/,
  );
  assert.match(
    intelMacosSmokeJob,
    /- name: Verify downloaded Universal 2 DMG candidate[\s\S]*?shasum -a 256 --check SHA256SUMS\.txt[\s\S]*?npm run verify:macos-release --[\s\S]*?--architectures=arm64,x86_64/,
  );
  assert.match(
    intelMacosSmokeJob,
    /- name: Exercise installed signed application on Intel[\s\S]*?EXPECTED_APPLE_TEAM_ID: \$\{\{ vars\.EXPECTED_APPLE_TEAM_ID \}\}[\s\S]*?"\$FILAMENT_MANAGER_INTEL_DMG_SMOKE_PATH"[\s\S]*?--expected-team-id="\$EXPECTED_APPLE_TEAM_ID"/,
  );
  assert.match(intelMacosSmokeJob, /--launch-timeout-ms=120000/);
  assert.match(intelMacosSmokeJob, /--signature-policy=release/);
  assert.match(
    intelMacosSmokeJob,
    /- name: Upload Intel macOS smoke logs\s+if: always\(\)[\s\S]*?if-no-files-found: warn[\s\S]*?retention-days: 7/,
  );
  assert.doesNotMatch(
    intelMacosSmokeJob,
    /secrets\.|APPLE_API_(?:ISSUER|KEY|PRIVATE_KEY)|APPLE_CERTIFICATE|APPLE_SIGNING_IDENTITY|notarytool|stapler/,
  );
  assertStepOrder(intelMacosSmokeJob, [
    "Checkout release source",
    "Setup Node",
    "Require native Intel runner",
    "Install smoke dependencies",
    "Download Universal 2 DMG candidate",
    "Verify downloaded Universal 2 DMG candidate",
    "Exercise installed signed application on Intel",
    "Upload Intel macOS smoke logs",
  ]);
});

test("CI and release workflows block on packaged desktop and Host-Client mutation gates", () => {
  const ciMacosJob = readSection(
    ciWorkflow,
    "  macos-smoke:",
    "  windows-smoke:",
  );
  const ciWindowsJob = readSection(ciWorkflow, "  windows-smoke:");
  const releaseMacosJob = readSection(
    releaseWorkflow,
    "  build-macos-dmg:",
    "  smoke-macos-dmg-intel:",
  );
  const releaseIntelMacosJob = readSection(
    releaseWorkflow,
    "  smoke-macos-dmg-intel:",
    "  build-windows-nsis:",
  );
  const releaseWindowsJob = readSection(
    releaseWorkflow,
    "  build-windows-nsis:",
    "  smoke-windows-nsis-migration:",
  );

  assert.equal(
    packageManifest.scripts["smoke:release:packaged-desktop-e2e"],
    "node ./scripts/run-packaged-desktop-e2e.mjs",
  );
  assert.equal(
    packageManifest.scripts["smoke:release:packaged-host-client-e2e"],
    "node ./scripts/run-packaged-host-client-e2e.mjs",
  );
  assert.match(ciMacosJob, /- name: Build packaged macOS smoke bundle/);
  assert.match(ciMacosJob, /npm run tauri -- build --debug --bundles dmg/);
  assert.match(ciMacosJob, /- name: Exercise packaged macOS mutating E2E/);
  assert.match(ciMacosJob, /--signature-policy=local-adhoc/);
  assert.match(ciMacosJob, /--packaged-desktop-e2e/);
  assert.match(ciMacosJob, /--packaged-host-client-e2e/);
  assert.match(
    ciMacosJob,
    /- name: Upload packaged macOS smoke logs\s+if: always\(\)[\s\S]*?if-no-files-found: warn/,
  );
  assert.match(ciWindowsJob, /-RunPackagedDesktopE2E/);
  assert.match(ciWindowsJob, /-RunPackagedHostClientE2E/);
  assert.match(releaseMacosJob, /--packaged-desktop-e2e/);
  assert.match(releaseMacosJob, /--packaged-host-client-e2e/);
  assert.match(releaseIntelMacosJob, /--packaged-desktop-e2e/);
  assert.match(releaseIntelMacosJob, /--packaged-host-client-e2e/);
  assert.match(releaseWindowsJob, /-RunPackagedDesktopE2E/);
  assert.match(releaseWindowsJob, /-RunPackagedHostClientE2E/);
  assert.equal(countOccurrences(releaseWorkflow, "--packaged-desktop-e2e"), 2);
  assert.equal(countOccurrences(releaseWorkflow, "-RunPackagedDesktopE2E"), 1);
  assert.equal(
    countOccurrences(releaseWorkflow, "--packaged-host-client-e2e"),
    2,
  );
  assert.equal(
    countOccurrences(releaseWorkflow, "-RunPackagedHostClientE2E"),
    1,
  );

  assert.match(macosDmgSmoke, /runPackagedDesktopE2e\(\{/);
  assert.match(macosDmgSmoke, /runPackagedHostClientE2e\(\{/);
  assert.match(windowsMsiSmoke, /function New-PrivateQaDirectory/);
  assert.match(windowsMsiSmoke, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(windowsMsiSmoke, /run-packaged-desktop-e2e\.mjs/);
  assert.match(windowsMsiSmoke, /run-packaged-host-client-e2e\.mjs/);
  assert.match(
    packagedDesktopE2eRunner,
    /spawn\(context\.executablePath, \[\], \{/,
  );
  assert.match(
    packagedDesktopE2eRunner,
    /FILAMENT_MANAGER_PACKAGED_DESKTOP_E2E: "1"/,
  );
  assert.match(packagedDesktopE2eRunner, /phase,\s*\n\s*runId: context\.runId/);
  assert.match(packagedDesktopE2eRunner, /inspectPackagedDesktopE2eDatabase/);
  assert.match(packagedDesktopE2eRunner, /backup_total_rows/);
  assert.match(packagedDesktopE2eRunner, /backup_restore/);
  assert.match(macosDmgSmoke, /backup restore verified after restart/);
  assert.match(windowsMsiSmoke, /backup restore verified after restart/);
  assert.ok(windowsMsiSmoke.includes('($packagedDesktopE2eResult.phases -join ",") -cne "mutate,verify,restore,verify-restored"'));
  assert.ok(windowsMsiSmoke.includes('$packagedDesktopE2eResult.backup_restore.status -ne "pass"'));
  for (const field of ["post_restart_verified", "batch_journal_preserved", "credential_migration_reinitialized"]) {
    assert.ok(windowsMsiSmoke.includes(`$packagedDesktopE2eResult.backup_restore.${field} -ne $true`));
  }
  assert.ok(windowsMsiSmoke.includes("$packagedDesktopE2eResult.backup_restore.catalog_jobs_cleared -ne 1"));
  for (const field of ["portable_state_sha256", "backup_tables_sha256"]) {
    assert.ok(windowsMsiSmoke.includes(`$packagedDesktopE2eResult.backup_restore.${field} -cnotmatch`));
  }
  assert.match(
    packagedHostClientE2eRunner,
    /FILAMENT_MANAGER_PACKAGED_HOST_CLIENT_E2E: "1"/,
  );
  assert.match(
    packagedHostClientE2eRunner,
    /const LIBRARY_ID = "packaged_host_client_e2e_library"/,
  );
  assert.match(
    packagedHostClientE2eRunner,
    /const SPOOL_ID = "packaged_host_client_e2e_spool"/,
  );
  assert.match(packagedHostClientE2eRunner, /client_local_weight_g/);
  assert.match(packagedHostClientE2eRunner, /auth_cleanup/);
  assert.match(packagedHostClientE2eRunner, /credential-cleanup-pending\.json/);
  assert.match(packagedHostClientE2eRunner, /run-identity\.json/);
  assert.match(packagedHostClientE2eRunner, /--resume-credential-cleanup/);
  assert.match(packagedHostClientE2eRunner, /cleanupStatus === "pass"/);
  assert.match(packagedHostClientE2eRunner, /WEIGHT_UPDATED/);
  assert.match(
    packagedHostClientE2eRunner,
    /const canLaunchCredentialCleanup = !hasUnconfirmedClientProcess/,
  );
  assert.match(
    packagedHostClientE2eRunner,
    /windowsTaskkillPath\(environment\)/,
  );
  assert.match(packagedHostClientE2eRunner, /timeout: timeoutMs/);
  assert.doesNotMatch(
    packagedHostClientE2eRunner,
    /spawnSync\("taskkill\.exe"/,
  );
  assert.match(macosDmgSmoke, /packagedHostClientHarnessCleanupSafe/);
  const macosCredentialResume = macosDmgSmoke.indexOf(
    "await resumePackagedHostClientCredentialCleanup",
  );
  assert.notEqual(macosCredentialResume, -1);
  assert.notEqual(
    macosDmgSmoke.lastIndexOf(
      "await stopLaunchedApplicationProcesses",
      macosCredentialResume,
    ),
    -1,
  );
  assert.ok(
    macosDmgSmoke.indexOf(
      "await stopLaunchedApplicationProcesses",
      macosCredentialResume + 1,
    ) > macosCredentialResume,
  );
  assert.match(
    macosDmgSmoke,
    /packagedHostClientHarnessCleanupSafe =\s+exactApplicationProcessesStopped &&/,
  );
  assert.match(windowsMsiSmoke, /function Get-ProcessesForExactExecutable/);
  assert.match(
    windowsMsiSmoke,
    /Get-CimInstance\s+`\s+-ClassName Win32_Process[\s\S]*?\$_\.ExecutablePath/,
  );
  assert.match(
    windowsMsiSmoke,
    /Stop-ProcessesForExactExecutable\s+`\s+-ExecutablePath \$installedExecutablePath\s+`\s+-TimeoutSeconds 5/,
  );
  assert.match(
    windowsMsiSmoke,
    /\[string\]::Equals\([\s\S]*?\$liveProcessPath,[\s\S]*?\$expectedPath,[\s\S]*?OrdinalIgnoreCase/,
  );
  assert.match(
    windowsMsiSmoke,
    /Stop-Process -InputObject \$process -Force -ErrorAction Stop/,
  );
  assert.doesNotMatch(windowsMsiSmoke, /Stop-Process -Id \$processId/);
  const windowsCredentialResume = windowsMsiSmoke.indexOf(
    '"--resume-credential-cleanup"',
  );
  assert.notEqual(windowsCredentialResume, -1);
  assert.notEqual(
    windowsMsiSmoke.lastIndexOf(
      "Stop-ProcessesForExactExecutable",
      windowsCredentialResume,
    ),
    -1,
  );
  assert.ok(
    windowsMsiSmoke.indexOf(
      "Stop-ProcessesForExactExecutable",
      windowsCredentialResume + 1,
    ) > windowsCredentialResume,
  );
  assert.match(
    windowsMsiSmoke,
    /filament-manager-packaged-host-client-e2e-credential-cleanup-summary-v1/,
  );
  assert.match(windowsMsiSmoke, /auth_setting_count/);
  assert.match(windowsMsiSmoke, /client_schema_version/);
  assert.match(windowsMsiSmoke, /cleanup_launch/);
  assert.match(
    windowsMsiSmoke,
    /\$packagedHostClientE2eRunId = \[string\]\$runIdentity\.run_id/,
  );
  assert.match(
    packagedHostClientE2eRunner,
    /closeRawLogsPreservingFailure\([\s\S]*?terminationFailure \?\? failure/,
  );
  assert.match(
    windowsMsiSmoke,
    /\$packagedHostClientHarnessCleanupSafe -and\s+\$installationAttempted/,
  );
  assert.match(
    windowsMsiSmoke,
    /\$packagedHostClientHarnessCleanupSafe =\s+`\s+\$applicationStoppedForCleanup -and/,
  );
  assert.match(
    windowsMsiSmoke,
    /if \(\$packagedHostClientHarnessCleanupSafe\) \{\s+try \{\s+Remove-Item[\s\S]*?\$packagedHostClientE2eWorkParent/,
  );
});


test("schema-7 fixture supplements both installed release gates with verified provenance", () => {
  const fixtureJob = readSection(releaseWorkflow, "  prepare-previous-release-fixture:", "  build-macos-dmg:");
  const macosJob = readSection(releaseWorkflow, "  build-macos-dmg:", "  smoke-macos-dmg-intel:");
  const windowsJob = readSection(releaseWorkflow, "  build-windows-nsis:", "  smoke-windows-nsis-migration:");
  assert.match(releaseFixtureAction, /prepare-compatibility-release-upgrade-fixture\.mjs --output=.*v0\.30\.0\.db/);
  assert.match(releaseFixtureAction, /prepare-compatibility-release-upgrade-fixture\.mjs --output=.* --verify/);
  assert.match(fixtureJob, /Upload sanitized v0\.30 compatibility fixture[\s\S]*?if-no-files-found: error/);
  for (const job of [macosJob, windowsJob]) {
    assert.match(job, /Download sanitized v0\.30 compatibility fixture/);
    assert.match(job, /name: filament-manager-v0\.30\.0-database-fixture-\$\{\{ github.run_id \}\}/);
    assert.match(job, /prepare-previous-release-fixture/);
    assert.match(job, /Upload .*smoke logs[\s\S]*?if: always\(\)/);
  }
  assert.match(macosJob, /--compatibility-fixture=.*v0\.30\.0\.db/);
  assert.match(windowsJob, /-CompatibilityFixturePath .*v0\.30\.0\.db/);
  const macosGate = readSection(macosDmgSmoke, "    if (compatibilityFixturePath) {", "    let packagedDesktopE2eResult");
  assert.ok(macosGate.indexOf("verifyCompatibilityReleaseUpgradeFixture") < macosGate.indexOf("await smokeReleaseDatabaseUpgrade"));
  assert.match(macosGate, /databasePath: compatibilityFixturePath/);
  assert.match(macosGate, /executablePath,/);
  assert.match(macosGate, /allowCurrentSchema: true/);
  assert.match(macosGate, /database-compatibility-v0\.30\.0/);
  assert.match(macosGate, /sourceRelease: COMPATIBILITY_RELEASE/);
  const windowsGate = readSection(windowsMsiSmoke, "    if (-not [string]::IsNullOrWhiteSpace($CompatibilityFixturePath)) {", "    if ($RunPackagedDesktopE2E)");
  assert.match(windowsGate, /compatibilityVerifier .*--output=\$CompatibilityFixturePath.*--verify/);
  assert.match(windowsGate, /if \(\$LASTEXITCODE -ne 0\) \{\s+throw/);
  assert.match(windowsGate, /--executable=\$installedExecutablePath/);
  assert.match(windowsGate, /--allow-current-schema/);
  assert.match(windowsGate, /--source-release=v0\.30\.0/);
  assert.match(windowsGate, /database-compatibility-v0\.30\.0/);
  assert.match(windowsGate, /@compatibilitySmokeArguments\s+if \(\$LASTEXITCODE -ne 0\) \{\s+throw/);
});

test("partial Host-Client work deletion resumes only through an authorized cleanup path", () => {
  assert.match(packagedHostClientE2eRunner, /work-cleanup-authorized\.json/);
  assert.match(packagedHostClientE2eRunner, /resumePackagedHostClientWorkCleanup/);
  assert.match(macosDmgSmoke, /if \(existsSync\(path\.join\(packagedHostClientE2eLogDirectory, "work-cleanup-authorized\.json"\)\)\) \{\s+await resumePackagedHostClientWorkCleanup\(cleanupOptions\);\s+\} else \{\s+await resumePackagedHostClientCredentialCleanup\(cleanupOptions\)/);
  assert.match(macosDmgSmoke, /processTerminationConfirmed: true/);
  assert.match(windowsMsiSmoke, /\$cleanupMode = if \(\$resumeWorkCleanup\) \{ "--resume-work-cleanup" \} else \{ "--resume-credential-cleanup" \}/);
  assert.match(windowsMsiSmoke, /work-cleanup-summary\.json/);
  assert.match(windowsMsiSmoke, /work_directory_removed -ne \$true/);
  assert.match(windowsMsiSmoke, /credentialCleanupFieldDifference\.Count -ne 0/);
  assert.match(windowsMsiSmoke, /credentialCleanupResult\.process_termination_confirmed -ne \$true/);
  assert.match(windowsMsiSmoke, /if \(\$packagedHostClientE2eExitCode -ne 0\) \{\s+throw/);
});

test("release download retries only missing artifacts and checks the upload digest", async () => {
  const archive = Buffer.from("release archive");
  const env = {
    GITHUB_API_URL: "https://api.github.test", GITHUB_REPOSITORY: "owner/repo",
    ARTIFACT_ID: "123", GH_TOKEN: "test-token",
    ARTIFACT_SHA256: createHash("sha256").update(archive).digest("hex"),
  };
  async function run(statuses, settings = env) {
    const waits = [];
    const download = downloadReleaseArtifact(settings, async (url, options) => {
      assert.equal(url, "https://api.github.test/repos/owner/repo/actions/artifacts/123/zip");
      assert.equal(options.headers.Authorization, "Bearer test-token");
      assert.ok(statuses.length, "unexpected extra download");
      return new Response(archive, { status: statuses.shift() });
    }, async ms => { waits.push(ms); });
    return { download, waits };
  }
  for (const [statuses, delays] of [
    [[200], []],
    [[404, 404, 200], [2000, 4000]],
    [[404, 404, 404, 404, 200], [2000, 4000, 8000, 16000]],
  ]) {
    const { download, waits } = await run(statuses);
    assert.deepEqual(await download, archive);
    assert.deepEqual(waits, delays);
  }
  for (const [statuses, digest, error, delays] of [
    [[404, 404, 404, 404, 404], env.ARTIFACT_SHA256, /HTTP 404/, [2000, 4000, 8000, 16000]],
    [[403], env.ARTIFACT_SHA256, /HTTP 403/, []],
    [[404, 403], env.ARTIFACT_SHA256, /HTTP 403/, [2000]],
    [[200], "0".repeat(64), /SHA-256/, []],
    [[404, 200], "0".repeat(64), /SHA-256/, [2000]],
  ]) {
    const { download, waits } = await run(statuses, { ...env, ARTIFACT_SHA256: digest });
    await assert.rejects(download, error);
    assert.deepEqual(waits, delays);
  }
});
