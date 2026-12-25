# Filament Manager v0.58.0

## Save G-code estimates on an existing project

You can now add print time and filament estimates to a saved project while keeping its original `.3mf` file. This fixes a save error that could leave a plate showing **No sliced estimates**.

If you saw an unconfirmed save, select **Refresh** and reopen the project. If the estimates are still missing, choose **Add G-code estimates** and select the matching `.gcode.3mf` export from Bambu Studio. You can reuse the same export without slicing again.

## See the last printed model on the Dashboard

Some printers clear job details while still reporting a finished print at 100%. When the printer is idle, **Model** can now show the saved preview from the last successful print if the job details match. A different task or conflicting plate information prevents reuse of that preview.

## Upgrading a shared library

Update the host first, then each desktop client. This release uses the same database schema as v0.57.0.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.58.0/Filament-Manager_0.58.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.58.0/Filament-Manager_0.58.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.58.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.57.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.57.0...v0.58.0)
