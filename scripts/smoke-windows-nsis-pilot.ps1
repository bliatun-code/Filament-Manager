[CmdletBinding(DefaultParameterSetName = "Msi")]
param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][string]$Logs,
    [Parameter(Mandatory = $true)][string]$Fixture,
    [Parameter(Mandatory = $true)][ValidatePattern("^[0-9a-fA-F]{64}$")][string]$FixtureSha256,
    [Parameter(Mandatory = $true, ParameterSetName = "Msi")][string]$SourceManifest,
    [Parameter(Mandatory = $true, ParameterSetName = "Msi")]
    [ValidatePattern('^v[0-9]+\.[0-9]+\.[0-9]+$')][string]$SourceVersion,
    [Parameter(Mandatory = $true, ParameterSetName = "Nsis")][switch]$PublishedNsis,
    [Parameter(Mandatory = $true, ParameterSetName = "Nsis")]
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedInstallerSha256,
    [Parameter(Mandatory = $true)][string]$ExpectedNsisVersion,
    [Parameter(ParameterSetName = "Msi")]
    [ValidateSet("standard", "custom-directory", "running-app", "interactive")][string]$Scenario = "standard",
    [Parameter(ParameterSetName = "Msi")][string]$NextInstaller,
    [Parameter(ParameterSetName = "Msi")][string]$NextVersion
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# The smoke runs against normal per-user app paths in a disposable CI profile.
if ($env:GITHUB_ACTIONS -cne "true" -or $env:RUNNER_ENVIRONMENT -cne "github-hosted") {
    throw "The NSIS pilot requires a GitHub-hosted Windows runner."
}
foreach ($name in @("FILAMENT_MANAGER_DB_PATH", "BAMBU_DB_PATH")) {
    if ([Environment]::GetEnvironmentVariable($name)) {
        throw "The smoke requires the default database location. Unset $name."
    }
}

$config = Get-Content (Join-Path $PSScriptRoot "../src-tauri/tauri.conf.json") -Raw | ConvertFrom-Json
if ($PublishedNsis) {
    $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot "windows-nsis-upgrade-source.json") -Raw |
        ConvertFrom-Json -AsHashtable
    if ($source.tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+$' -or
        $source.commit -cnotmatch '^[0-9a-f]{40}$' -or $source.sha256 -cnotmatch '^[0-9a-f]{64}$') {
        throw "Published NSIS metadata requires a stable tag, commit and installer SHA-256."
    }
    $SourceVersion = $source.tag
    $baselineVersion = $SourceVersion.Substring(1)
    if ([semver]$ExpectedNsisVersion -le [semver]$baselineVersion) {
        throw "The NSIS candidate must be newer than the published $SourceVersion NSIS."
    }
    $assetName = "Filament-Manager_${baselineVersion}_x64-setup.exe"
    $productCode = $null
}
else {
    $manifest = Get-Content -LiteralPath $SourceManifest -Raw | ConvertFrom-Json -AsHashtable
    $archiveTag = $manifest.archiveTag
    if ($archiveTag -cnotmatch '^windows-msi-migration-fixtures-v[1-9][0-9]*$') {
        throw "Invalid MSI migration archive tag in $SourceManifest."
    }
    $source = $manifest.sources[$SourceVersion]
    $assetName = "Filament-Manager_$($SourceVersion.Substring(1))_x64_en-US.msi"
    if ($null -eq $source -or $source.asset -cne $assetName -or
        $source.sha256 -cnotmatch '^[0-9a-f]{64}$' -or
        $source.productCode -notmatch '^\{[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}\}$') {
        throw "No valid published MSI metadata for $SourceVersion."
    }
    if ($Scenario -eq "interactive" -and (-not $NextInstaller -or -not $NextVersion)) {
        throw "The interactive scenario needs two successive NSIS installers."
    }
    $productCode = $source.productCode
}

$product = $config.productName
$defaultInstallDirectory = Join-Path $env:LOCALAPPDATA $product
$installDirectory = $defaultInstallDirectory
if ($Scenario -eq "custom-directory") {
    $installDirectory = Join-Path $env:LOCALAPPDATA "Filament Manager - custom installation"
}
$dataDirectory = Join-Path $env:LOCALAPPDATA $config.identifier
$roamingDirectory = Join-Path $env:APPDATA $config.identifier
$installedApp = Join-Path $installDirectory "bambu-filament-manager.exe"
$uninstaller = Join-Path $installDirectory "uninstall.exe"
$database = Join-Path $dataDirectory "filament-manager.db"
$uninstallRoot = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall"
$nsisEntry = Join-Path $uninstallRoot $product
$startMenuShortcut = Join-Path ([Environment]::GetFolderPath("Programs")) "$product\$product.lnk"
$desktopShortcut = Join-Path ([Environment]::GetFolderPath("DesktopDirectory")) "$product.lnk"
$runRegistry = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$approvalRegistry = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
$autostartId = $config.identifier
$autostartCommand = '"{0}" --background' -f $installedApp

# Cover an absent registration, Windows-approved startup and Windows-disabled startup.
$approval = switch ($SourceVersion) {
    "v0.33.0" { $null }
    "v0.35.0" { [byte[]](3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8) }
    default { [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) }
}
if ($PublishedNsis -or $Scenario -eq "interactive") {
    $approval = [byte[]](3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8)
}

function Invoke-PilotInstaller {
    param([string]$FilePath, [string[]]$InstallerArguments, [int]$ExpectedExitCode = 0)

    $process = Start-Process -FilePath $FilePath -ArgumentList $InstallerArguments -NoNewWindow -Wait -PassThru
    try {
        if ($process.ExitCode -ne $ExpectedExitCode) {
            throw "Unexpected exit code $($process.ExitCode) for $FilePath. Expected $ExpectedExitCode."
        }
    }
    finally {
        $process.Dispose()
    }
}

function Get-PublishedNsis {
    $downloadDirectory = Join-Path $env:RUNNER_TEMP "filament-manager-published-nsis"
    New-Item -ItemType Directory -Path $downloadDirectory | Out-Null
    $repository = "bliatun-code/Filament-Manager"
    $manifestName = "SHA256SUMS-windows.txt"
    $provenanceName = "Filament-Manager_${baselineVersion}_provenance.sigstore.json"
    $baseUri = "https://github.com/$repository/releases/download/$SourceVersion"
    foreach ($file in @($assetName, $manifestName, $provenanceName)) {
        & curl.exe --fail --location --silent --show-error --retry 3 --max-time 90 `
            --output (Join-Path $downloadDirectory $file) "$baseUri/$file"
        if ($LASTEXITCODE -ne 0) { throw "Could not download $file from the published $SourceVersion release." }
    }

    $verified = & (Join-Path $PSScriptRoot "verify-windows-nsis-rehearsal.ps1") `
        -Directory $downloadDirectory `
        -ExpectedProductName $product `
        -ExpectedVersion $baselineVersion `
        -ExpectedInstallerSha256 $source.sha256
    & gh attestation verify $verified.Installer --repo $repository `
        --signer-workflow "$repository/.github/workflows/release-build.yml" `
        --source-ref "refs/tags/$SourceVersion" --source-digest $source.commit `
        --bundle (Join-Path $downloadDirectory $provenanceName) | Write-Host
    if ($LASTEXITCODE -ne 0) { throw "Build provenance verification failed for $SourceVersion." }
    return $verified
}

function Invoke-InteractiveInstaller {
    param([string]$FilePath)

    if (-not ("FilamentManagerInstallerDialog" -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class FilamentManagerInstallerDialog {
    private delegate bool WindowCallback(IntPtr hwnd, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hwnd, WindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(
        IntPtr hwnd, uint message, IntPtr wParam, StringBuilder lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(
        IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);

    public static int ProcessId(IntPtr hwnd) {
        GetWindowThreadProcessId(hwnd, out int pid);
        return pid;
    }

    public static IntPtr Owner(IntPtr hwnd) {
        const uint GW_OWNER = 4;
        return GetWindow(hwnd, GW_OWNER);
    }

    public static string Label(IntPtr hwnd) {
        var text = new StringBuilder(512);
        SendMessageTimeout(hwnd, 0x0D, new IntPtr(text.Capacity), text, 2, 500, out _);
        return text.ToString().Replace("&", "").Trim();
    }

    public static IntPtr[] Visible(IntPtr parent, string className) {
        var matches = new List<IntPtr>();
        WindowCallback visit = (hwnd, _) => {
            var name = new StringBuilder(64);
            GetClassName(hwnd, name, name.Capacity);
            if (IsWindowVisible(hwnd) && name.ToString() == className)
                matches.Add(hwnd);
            return true;
        };
        if (parent == IntPtr.Zero) EnumWindows(visit, IntPtr.Zero);
        else EnumChildWindows(parent, visit, IntPtr.Zero);
        return matches.ToArray();
    }

    public static void SetChecked(IntPtr hwnd, bool check) {
        SendMessageTimeout(hwnd, 0xF1, check ? new IntPtr(1) : IntPtr.Zero, IntPtr.Zero, 2, 500, out _);
    }

    public static bool Click(IntPtr hwnd) {
        // Send BN_CLICKED to the dialog even when it does not have foreground focus.
        const uint WM_COMMAND = 0x0111;
        return PostMessage(GetParent(hwnd), WM_COMMAND, new IntPtr(GetDlgCtrlID(hwnd) & 0xffff), hwnd);
    }
}
'@
    }

    $process = Start-Process -FilePath $FilePath -PassThru
    $uninstalling = (Split-Path -Leaf $FilePath) -eq "uninstall.exe"
    $action = if ($uninstalling) { "Uninstall" } else { "Install" }
    $actionLabels = '^(Next\s*>?|Install|Uninstall|Finish|Close)$'
    $seen = [Collections.Generic.List[string]]::new()
    $wizard = [IntPtr]::Zero
    $wizardProcessId = $process.Id
    $lastPage = ""
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        do {
            $dialogs = @(
                foreach ($window in [FilamentManagerInstallerDialog]::Visible([IntPtr]::Zero, "#32770")) {
                    $windowProcessId = [FilamentManagerInstallerDialog]::ProcessId($window)
                    $isOwned = $wizard -ne [IntPtr]::Zero -and [FilamentManagerInstallerDialog]::Owner($window) -eq $wizard
                    $isWizardProcess = $windowProcessId -eq $wizardProcessId
                    # The temporary uninstaller executable may have a different process ID.
                    $findUninstaller = $uninstalling -and $wizard -eq [IntPtr]::Zero
                    if (-not ($isWizardProcess -or $isOwned -or $findUninstaller)) { continue }
                    $title = [FilamentManagerInstallerDialog]::Label($window)
                    if (-not ($isWizardProcess -or $isOwned) -and $title -notlike "$product*") { continue }
                    $buttons = @(
                        foreach ($control in [FilamentManagerInstallerDialog]::Visible($window, "Button")) {
                            [pscustomobject]@{
                                Handle = $control
                                Label = [FilamentManagerInstallerDialog]::Label($control)
                                Enabled = [FilamentManagerInstallerDialog]::IsWindowEnabled($control)
                            }
                        }
                    )
                    $wizardButtons = $buttons | Where-Object Label -match $actionLabels
                    if ($wizard -eq [IntPtr]::Zero -and $title -like "$product*" -and $wizardButtons) {
                        $wizard = $window
                        $wizardProcessId = $windowProcessId
                        $isWizardProcess = $true
                    }
                    if ($isWizardProcess -or $isOwned) {
                        $staticText = [FilamentManagerInstallerDialog]::Visible($window, "Static") | ForEach-Object {
                            [FilamentManagerInstallerDialog]::Label($_)
                        } | Where-Object { $_ }
                        [pscustomobject]@{
                            Handle = $window
                            Title = $title
                            Text = $staticText -join ' | '
                            Buttons = $buttons
                            Enabled = [FilamentManagerInstallerDialog]::IsWindowEnabled($window)
                        }
                    }
                }
            )
            foreach ($dialog in $dialogs) {
                if ($dialog.Handle -ne $wizard -and $dialog.Enabled) {
                    $labels = ($dialog.Buttons | ForEach-Object { $_.Label }) -join ', '
                    throw "Unexpected installer dialog '$($dialog.Title)' ($labels): $($dialog.Text)"
                }
            }

            $page = $dialogs | Where-Object Handle -eq $wizard | Select-Object -First 1
            if ($null -ne $page -and $page.Enabled) {
                foreach ($button in $page.Buttons) {
                    if ($button.Label -match '(?i)delete app data') {
                        throw "Interactive uninstall exposes deletion of the library."
                    }
                    if ($button.Label -match '(?i)^(run|launch) .*Filament Manager') {
                        [FilamentManagerInstallerDialog]::SetChecked($button.Handle, $false)
                    }
                    if ($button.Label -match '(?i)create .*desktop') {
                        [FilamentManagerInstallerDialog]::SetChecked($button.Handle, $true)
                    }
                }
                $button = $page.Buttons | Where-Object { $_.Enabled -and $_.Label -match $actionLabels } | Select-Object -First 1
                $pageDescription = "$($page.Title): $($page.Text)"
                if ($null -ne $button -and "$($button.Label) | $pageDescription" -cne $lastPage) {
                    if (-not [FilamentManagerInstallerDialog]::Click($button.Handle)) {
                        throw "Could not click '$($button.Label)' in $pageDescription"
                    }
                    $seen.Add($button.Label)
                    $lastPage = "$($button.Label) | $pageDescription"
                    Write-Host "Clicked installer button '$($button.Label)' in $pageDescription"
                }
            }

            # NSIS can fork the uninstaller into a temporary executable, so require
            # the actual confirmation control and wait until its dialog closes.
            $terminal = $seen.Contains("Finish") -or $seen.Contains("Close")
            if (-not $uninstalling -and $dialogs.Count -eq 0 -and $process.HasExited -and $process.ExitCode -ne 0) {
                throw "Interactive installer exited with code $($process.ExitCode). Buttons used: $($seen -join ', ')"
            }
            if ($dialogs.Count -eq 0 -and $seen.Contains($action) -and
                ($terminal -or ($uninstalling -and -not (Test-Path -LiteralPath $nsisEntry))) -and
                $process.WaitForExit(1000)) {
                if ($process.ExitCode -ne 0) { throw "Interactive installer exited with code $($process.ExitCode)." }
                Write-Host "Verified interactive pages: $($seen -join ', ')"
                return
            }
            Start-Sleep -Milliseconds 350
        } while ([DateTime]::UtcNow -lt $deadline)
        $remaining = $dialogs | ForEach-Object {
            $labels = ($_.Buttons | ForEach-Object { "'$($_.Label)' enabled=$($_.Enabled)" }) -join ', '
            "'$($_.Title)' enabled=$($_.Enabled) ($labels): $($_.Text)"
        }
        throw "Interactive installer did not finish within 90 seconds. Buttons used: $($seen -join ', '). Remaining dialogs: $($remaining -join '; ')"
    }
    finally {
        $process.Dispose()
    }
}

function Get-AutostartValue {
    param([string]$RegistryPath, [string]$Name = $autostartId)

    if (Test-Path -LiteralPath $RegistryPath) {
        $key = Get-Item -LiteralPath $RegistryPath
        try {
            $value = $key.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($null -ne $value) { return ,$value }
        }
        finally {
            $key.Dispose()
        }
    }
}

function Assert-Autostart {
    param([bool]$Preserved)

    $actualRun = Get-AutostartValue $runRegistry
    $actualApproval = Get-AutostartValue $approvalRegistry
    if ($Preserved -and $null -ne $approval) {
        if ($actualRun -cne $autostartCommand) {
            $runState = if ($null -eq $actualRun) { "missing" } else { "different from the installed app command" }
            throw "Windows launch-at-login Run value is $runState."
        }
        $expectedApproval = [Convert]::ToHexString([byte[]]$approval)
        $approvalState = if ($actualApproval -is [byte[]]) {
            [Convert]::ToHexString($actualApproval)
        }
        elseif ($null -eq $actualApproval) { "missing" }
        else { $actualApproval.GetType().Name }
        if ($approvalState -cne $expectedApproval) {
            throw "Windows launch-at-login StartupApproved value is $approvalState, expected $expectedApproval."
        }
    }
    elseif ($null -ne $actualRun -or $null -ne $actualApproval) {
        throw "Windows launch at login was registered without a previous choice."
    }
    if ($null -ne (Get-AutostartValue $runRegistry $product) -or
        $null -ne (Get-AutostartValue $approvalRegistry $product)) {
        throw "The installer left an unexpected legacy startup value."
    }
}

function Set-TestAutostart {
    if ($null -eq $approval) { return }
    foreach ($registryPath in @($runRegistry, $approvalRegistry)) {
        if (-not (Test-Path -LiteralPath $registryPath)) {
            New-Item -Path $registryPath -Force | Out-Null
        }
    }
    New-ItemProperty -LiteralPath $runRegistry -Name $autostartId -PropertyType String -Value $autostartCommand | Out-Null
    New-ItemProperty -LiteralPath $approvalRegistry -Name $autostartId -PropertyType Binary -Value ([byte[]]$approval) | Out-Null
}

function Assert-InstallerPath {
    param([bool]$Expected)

    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $entries = @($userPath -split ";" | ForEach-Object { $_.Trim().Trim('"').TrimEnd('\') })
    if (($entries -contains $installDirectory) -ne $Expected) {
        throw "Unexpected Windows user PATH entry for the application directory (expected present: $Expected)."
    }
}

function Get-MsiState {
    param([string]$ProductCode)

    $installerApi = New-Object -ComObject WindowsInstaller.Installer
    try {
        return [int]$installerApi.GetType().InvokeMember(
            "ProductState", [Reflection.BindingFlags]::GetProperty, $null, $installerApi, @($ProductCode)
        )
    }
    finally {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($installerApi)
    }
}

function Assert-Absent {
    param([string[]]$Paths)

    foreach ($path in $Paths) {
        if (Test-Path -LiteralPath $path) { throw "Unexpected existing path: $path" }
    }
}

function Wait-PilotUninstall {
    param([string[]]$Paths, [int]$TimeoutMilliseconds = 10000)

    # The NSIS uninstaller can finish in a temporary child process.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $remaining = @($Paths | Where-Object { Test-Path -LiteralPath $_ })
        if ($remaining.Count -eq 0) { return }
        Start-Sleep -Milliseconds 100
    } while ($clock.ElapsedMilliseconds -lt $TimeoutMilliseconds)

    $remaining = @($Paths | Where-Object { Test-Path -LiteralPath $_ })
    if ($remaining.Count -gt 0) {
        throw "Uninstall did not finish within ${TimeoutMilliseconds}ms. Remaining paths: $($remaining -join '; ')"
    }
}

function Test-RetryableUninstall {
    # NSIS normally forwards uninstall to a temporary child. Running a copy with
    # _?= makes its exit code observable and lets the installed copy be removed.
    $worker = Join-Path $env:RUNNER_TEMP "filament-manager-uninstall-worker.exe"
    Copy-Item -LiteralPath $uninstaller -Destination $worker -ErrorAction Stop
    $arguments = @("/S", "_?=$installDirectory")
    try {
        Write-Host "Checking that an undeletable application preserves the uninstall entry and library."
        $attributes = [IO.File]::GetAttributes($installedApp)
        try {
            [IO.File]::SetAttributes($installedApp, ($attributes -bor [IO.FileAttributes]::ReadOnly))
            Invoke-PilotInstaller $worker $arguments -ExpectedExitCode 1
        }
        finally {
            [IO.File]::SetAttributes($installedApp, $attributes)
        }
        Assert-CandidateInstalled $ExpectedNsisVersion $candidateHash
        Assert-Autostart $false
        & node $databaseCheck verify $database $snapshot
        if ($LASTEXITCODE -ne 0) { throw "Refused uninstall changed the library." }

        # Hold the installed uninstaller open without delete sharing. The
        # removal of the main binary signals that the retry reached the file phase.
        Write-Host "Retrying uninstall with a temporary sharing violation on the installed uninstaller."
        $lock = [IO.File]::Open($uninstaller, 'Open', 'Read', 'Read')
        $process = $null
        try {
            $process = Start-Process -FilePath $worker -ArgumentList $arguments -PassThru -NoNewWindow
            $deadline = [Diagnostics.Stopwatch]::StartNew()
            while (Test-Path -LiteralPath $installedApp) {
                if ($process.HasExited -or $deadline.Elapsed.TotalSeconds -ge 30) {
                    throw "Retry did not remove the application before releasing the file lock."
                }
                Start-Sleep -Milliseconds 50
            }
            Start-Sleep -Milliseconds 350
        }
        finally {
            $lock.Dispose()
            if ($null -ne $process) {
                try {
                    if (-not $process.WaitForExit(30000)) { throw "Uninstall worker timed out." }
                    if ($process.ExitCode -ne 0) { throw "Uninstall retry exited with code $($process.ExitCode)." }
                }
                finally { $process.Dispose() }
            }
        }
    }
    finally {
        Remove-Item -LiteralPath $worker
    }
}

function Test-InstalledApp {
    param([string]$Label, [switch]$Legacy)

    $verificationCommand = if ($Legacy) { "verify-legacy-launch" } else { "verify-launch" }
    & node $databaseCheck prepare-launch $database $snapshot
    if ($LASTEXITCODE -ne 0) { throw "Could not prepare the default database for $Label startup." }

    $launch = @{
        FilePath = $installedApp
        WorkingDirectory = $installDirectory
        RedirectStandardOutput = (Join-Path $Logs "$Label-app-stdout.log")
        RedirectStandardError = (Join-Path $Logs "$Label-app-stderr.log")
        PassThru = $true
    }
    $app = Start-Process @launch
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        $verificationLog = Join-Path $Logs "$Label-database.log"
        do {
            $app.Refresh()
            if ($app.HasExited) { throw "$Label exited before the database was ready (code $($app.ExitCode))." }
            $result = & node $databaseCheck $verificationCommand $database $snapshot 2>&1
            $verificationExit = $LASTEXITCODE
            $result | Set-Content -LiteralPath $verificationLog
            if ($verificationExit -eq 0) {
                if ($app.WaitForExit(1000)) {
                    throw "$Label exited immediately after opening the database (code $($app.ExitCode))."
                }
                $result | Write-Host
                return
            }
            Start-Sleep -Seconds 1
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "$Label did not open and verify the default database. See $verificationLog."
    }
    finally {
        $app.Refresh()
        if (-not $app.HasExited) {
            $app.Kill()
            if (-not $app.WaitForExit(15000)) { throw "$Label did not exit." }
        }
        $app.Dispose()
    }
}

function Assert-CandidateInstalled {
    param([string]$Version, [string]$PayloadHash)

    $entry = Get-ItemProperty -LiteralPath $nsisEntry
    if ($entry.DisplayName -cne $product -or $entry.DisplayVersion -cne $Version -or
        $entry.InstallLocation.Trim('"') -ne $installDirectory -or
        $entry.UninstallString.Trim('"') -ne $uninstaller) {
        throw "The NSIS entry does not match the expected per-user product identity."
    }
    if ((Get-FileHash -LiteralPath $installedApp).Hash -ne $PayloadHash) {
        throw "The installed executable does not match the verified NSIS payload."
    }
    $shell = New-Object -ComObject WScript.Shell
    try {
        foreach ($shortcutPath in @($startMenuShortcut, $desktopShortcut)) {
            if (-not (Test-Path -LiteralPath $shortcutPath -PathType Leaf)) {
                throw "The NSIS installer did not recreate the shortcut: $shortcutPath"
            }
            $shortcut = $shell.CreateShortcut($shortcutPath)
            try {
                if ($shortcut.TargetPath -ne $installedApp) {
                    throw "The NSIS shortcut does not point to the installed app: $shortcutPath"
                }
            }
            finally {
                [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut)
            }
        }
    }
    finally {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
    }
}

function Get-PilotPayloadHash {
    param([string]$InstallerPath, [string]$Label)

    $extractDirectory = Join-Path $env:RUNNER_TEMP "filament-manager-nsis-payload-$Label"
    New-Item -ItemType Directory -Path $extractDirectory | Out-Null
    $sevenZip = (Get-Command "7z.exe" -CommandType Application).Source
    & $sevenZip x "-o$extractDirectory" -y $InstallerPath "-ir!bambu-filament-manager.exe" | Write-Host
    if ($LASTEXITCODE -ne 0) { throw "Could not extract the app payload from the NSIS installer." }
    $payloads = @(Get-ChildItem -LiteralPath $extractDirectory -Recurse -Filter "bambu-filament-manager.exe" -File)
    if ($payloads.Count -ne 1) { throw "Expected exactly one application executable in the NSIS payload." }
    return (Get-FileHash -LiteralPath $payloads[0].FullName).Hash
}

New-Item -ItemType Directory -Path $Logs | Out-Null
Start-Transcript -Path (Join-Path $Logs "pilot-transcript.log")
try {
    Write-Host "Checking the clean per-user installation and library paths for $Scenario."
    Assert-Absent @($defaultInstallDirectory, $installDirectory, $dataDirectory, $roamingDirectory, $nsisEntry, $startMenuShortcut, $desktopShortcut)
    Assert-Autostart $false
    Assert-InstallerPath $false
    $Installer = (Resolve-Path -LiteralPath $Installer).Path
    $candidateHash = Get-PilotPayloadHash $Installer "initial"
    if ($PublishedNsis) {
        $published = Get-PublishedNsis
        Write-Host "Installing the verified public Filament Manager $SourceVersion NSIS."
        Invoke-PilotInstaller $published.Installer @("/S")
        Assert-CandidateInstalled $baselineVersion $published.PayloadSha256
        Assert-InstallerPath $false
    }
    else {
        if ((Get-MsiState $productCode) -ne -1) { throw "The baseline MSI is already registered." }
        $sourceMsi = Join-Path $env:RUNNER_TEMP $assetName
        $sourceUri = "https://github.com/bliatun-code/Filament-Manager/releases/download/$archiveTag/$assetName"
        Write-Host "Downloading $assetName from $archiveTag."
        & curl.exe --fail --location --silent --show-error --retry 3 --max-time 90 --output $sourceMsi $sourceUri
        if ($LASTEXITCODE -ne 0) { throw "Could not download $assetName from the MSI migration archive." }
        if ((Get-FileHash -LiteralPath $sourceMsi -Algorithm SHA256).Hash -ne $source.sha256) {
            throw "The published $SourceVersion MSI did not match its pinned SHA-256."
        }

        $msiLog = Join-Path $Logs "baseline-msi-install.log"
        $msiexec = Join-Path $env:SystemRoot "System32\msiexec.exe"
        Write-Host "Installing the published Filament Manager $SourceVersion MSI."
        $msiArguments = @("/i", ('"{0}"' -f $sourceMsi), "/qn", "/norestart", "/L*V", ('"{0}"' -f $msiLog))
        if ($Scenario -eq "custom-directory") {
            $msiArguments += 'INSTALLDIR="{0}"' -f $installDirectory
        }
        Invoke-PilotInstaller $msiexec $msiArguments
        if ((Get-MsiState $productCode) -ne 5) { throw "Windows Installer did not report the MSI as installed." }
        Assert-InstallerPath $true
    }
    $baselineHash = (Get-FileHash -LiteralPath $installedApp).Hash
    if ($baselineHash -ceq $candidateHash) { throw "The published package and candidate must install different binaries." }

    $databaseCheck = Join-Path $PSScriptRoot "windows-nsis-pilot-database.mjs"
    $snapshot = Join-Path $env:RUNNER_TEMP "filament-manager-nsis-library.json"
    if ((Get-FileHash -LiteralPath $Fixture).Hash -ne $FixtureSha256) {
        throw "The fixture does not match the same-run Linux job's SHA-256."
    }
    New-Item -ItemType Directory -Path $dataDirectory | Out-Null
    Copy-Item -LiteralPath $Fixture -Destination $database
    & node $databaseCheck capture $database $snapshot
    if ($LASTEXITCODE -ne 0) { throw "Could not capture the expected library state." }
    Test-InstalledApp "published-$SourceVersion" -Legacy
    Set-TestAutostart
    Assert-Autostart $true

    if ($Scenario -eq "custom-directory" -or $Scenario -eq "running-app") {
        $backgroundApp = $null
        try {
            if ($Scenario -eq "running-app") {
                $backgroundApp = Start-Process -FilePath $installedApp -ArgumentList "--background" -WorkingDirectory $installDirectory -PassThru
                if ($backgroundApp.WaitForExit(3000)) { throw "The background app exited before the migration test." }
            }
            Invoke-PilotInstaller $Installer @("/S") -ExpectedExitCode 1
            if ((Get-MsiState $productCode) -ne 5 -or (Get-FileHash -LiteralPath $installedApp).Hash -cne $baselineHash) {
                throw "Refusing migration changed the installed MSI."
            }
            if ($null -ne $backgroundApp -and $backgroundApp.HasExited) {
                throw "Refusing migration stopped the running app."
            }
            Assert-Absent @($nsisEntry, $uninstaller)
            Assert-InstallerPath $true
            Assert-Autostart $true
            & node $databaseCheck verify-legacy $database $snapshot
            if ($LASTEXITCODE -ne 0) { throw "Refusing migration changed the library." }
        }
        finally {
            if ($null -ne $backgroundApp) {
                if (-not $backgroundApp.HasExited) {
                    $backgroundApp.Kill()
                    if (-not $backgroundApp.WaitForExit(15000)) { throw "Could not stop the CI background app before retry." }
                }
                $backgroundApp.Dispose()
            }
        }
    }

    Write-Host "Upgrading the installed $SourceVersion package to NSIS $ExpectedNsisVersion in place."
    if ($PublishedNsis -and (Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash -ne $ExpectedInstallerSha256) {
        throw "The candidate installer changed after download verification."
    }
    if ($PublishedNsis -or $Scenario -eq "interactive") {
        Invoke-InteractiveInstaller $Installer
    }
    elseif ($Scenario -eq "custom-directory") {
        # NSIS requires /D=... as the final argument and consumes the remainder.
        Invoke-PilotInstaller $Installer @("/S", "/D=$installDirectory")
    }
    else {
        Invoke-PilotInstaller $Installer @("/S")
    }
    if (-not $PublishedNsis -and (Get-MsiState $productCode) -ne -1) {
        throw "Windows Installer still reports the previous MSI as installed."
    }
    Assert-CandidateInstalled $ExpectedNsisVersion $candidateHash
    Assert-InstallerPath $false
    Assert-Autostart $true
    Test-InstalledApp "NSIS"

    if ($PublishedNsis) {
        Invoke-PilotInstaller $published.Installer @("/S") -ExpectedExitCode 1
        Assert-CandidateInstalled $ExpectedNsisVersion $candidateHash
        Assert-Autostart $true
        Invoke-PilotInstaller $uninstaller @("/S")
    }
    elseif ($Scenario -eq "interactive") {
        Write-Host "Updating the existing NSIS installation to $NextVersion through the normal dialog."
        $NextInstaller = (Resolve-Path -LiteralPath $NextInstaller).Path
        $nextHash = Get-PilotPayloadHash $NextInstaller "next"
        if ($nextHash -ceq $candidateHash) { throw "The two NSIS versions must contain distinct executables." }
        Invoke-InteractiveInstaller $NextInstaller
        Assert-CandidateInstalled $NextVersion $nextHash
        Assert-Autostart $true
        Test-InstalledApp "NSIS-update"
        Invoke-PilotInstaller $Installer @("/S") -ExpectedExitCode 1
        Assert-CandidateInstalled $NextVersion $nextHash
        Assert-Autostart $true
        Invoke-InteractiveInstaller $uninstaller
    }
    else {
        Invoke-PilotInstaller $uninstaller @("/S")
    }
    Wait-PilotUninstall @($installedApp, $uninstaller, $nsisEntry, $startMenuShortcut, $desktopShortcut, $roamingDirectory)
    Assert-Autostart $false
    & node $databaseCheck verify $database $snapshot
    if ($LASTEXITCODE -ne 0) { throw "NSIS uninstall did not preserve the library." }

    if ($Scenario -eq "interactive") {
        Write-Host "Exercising a clean NSIS installation with the retained library."
        Invoke-PilotInstaller $Installer @("/S")
        Assert-CandidateInstalled $ExpectedNsisVersion $candidateHash
        Assert-Autostart $false
        Test-InstalledApp "NSIS-clean-install"
        Test-RetryableUninstall
        Wait-PilotUninstall @($installedApp, $uninstaller, $nsisEntry, $startMenuShortcut, $desktopShortcut, $roamingDirectory)
        & node $databaseCheck verify $database $snapshot
        if ($LASTEXITCODE -ne 0) { throw "Clean NSIS install and uninstall changed the library." }
    }
    $sourceType = if ($PublishedNsis) { "NSIS" } else { "MSI" }
    Write-Host "Passed the published $SourceVersion $sourceType to NSIS $ExpectedNsisVersion upgrade ($Scenario)."
}
finally {
    Stop-Transcript
}
