# Filament Manager v0.53.0

## Count completed prints automatically

- **Follow a planned print.** Keep Filament Manager running on the host. When a successful job matches one outstanding plate by name, plate number and sliced filament estimate, the app counts one copy. Recorded colours must also match. Older jobs, uncertain matches and extra copies still go to **Review print**.
- **Correct a result in Plate history.** Choose **Undo** to unlink a job or **Misprint** to keep its material use and cost while putting the copy back on the to-do list.
- **Choose how to confirm prints.** Automatic linking is on by default. Turn off **Automatically link confirmed print matches** in **Project settings** on the host or standalone desktop to review every match yourself.

## Compare filament finishes

In **Inventory → Color map**, turn on **Print texture** to preview matte, silk and metallic finishes. Select a colour with a layers icon to see its finishes side by side. The flat and textured views use the same large preview, so you can switch between them without losing your place. The texture is a simulation. Use a physical sample to check the sheen.

## Before you upgrade

Export and validate a full backup in **Settings → Program maintenance**. Update the host first, then each desktop client.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.53.0/Filament-Manager_0.53.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.53.0/Filament-Manager_0.53.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.53.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.52.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.52.0...v0.53.0)
