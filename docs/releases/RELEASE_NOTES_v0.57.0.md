# Filament Manager v0.57.0

## Recover missing filament usage in Projects

Open a completed print in **Projects**. If the latest successful print on that printer is missing usage, Filament Manager can fill it in automatically. The G-code attached before printing must match a fresh copy from the printer. The app also checks the plate, layer count and rolls used. This requires a trusted Bambu Live connection with media access.

If the app needs your help, select **Update usage** on the project's usage card. Review the grams per filament and choose **Confirm usage**. If the files disagree or the app cannot verify them, select the original `.gcode.3mf` export. For an unlinked print, open **Projects → Calendar** and enable the recent printer log.

**Spool balances stay the same.** Recovery fills in the existing print and preserves previously recorded usage. If a shared library loses the connection during a save, use **Refresh** to check the result before trying again.

## Choose a printer for the next run

**Printer for next print** suggests a printer when only one matches the file's profile. You can preview a new run and change printers before saving. During a print, **Printing on** shows the active printer. Afterward, **Printed on** shows which printers completed the run.

If you choose a different model, the app hides the previous time and weight estimates for upcoming plates. Select the new printer in Bambu Studio, slice again and choose **Update G-code**. When the plates and materials match, you get new estimates and keep your print history.

## Before you upgrade

This release updates the library database. Export and validate a full backup in **Settings → Program maintenance**. For a shared library, update the host first, then each desktop client.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.57.0/Filament-Manager_0.57.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.57.0/Filament-Manager_0.57.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.57.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.56.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.56.0...v0.57.0)
