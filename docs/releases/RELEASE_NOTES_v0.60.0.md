# Filament Manager v0.60.0

## Plan prints with Support for PLA

Projects now match `PLA-S` to **Support for PLA** even when the filament number in the file differs from the AMS slot. This fixes a false **Waiting for filament** warning when the correct roll is already loaded. The planner counts regular PLA and **Support for PLA/PETG** separately, even when all three rolls are white.

## Retry or reprint on another printer

If every attempt in the current run failed, you can retry on another printer in the same project. Choose the new printer in Bambu Studio and slice again. Use **Update 3MF** to confirm the new profile and part counts, then add the matching G-code. Failed attempts keep their recorded filament use.

For a completed project, choose **New run** and select the printer in the preview. If the layout is unchanged, you can also open the new `.gcode.3mf` directly. When Filament Manager detects a different printer model, it previews the new printer and estimates together. If you changed the layout or number of parts, update the 3MF first and keep the same plate numbers.

Each archived run keeps its print profile, jobs and material costs. Yearly statistics use the part counts from each run.

## Upgrading a shared library

Update the host first, then each desktop client. This release uses the same database schema as v0.59.0.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.60.0/Filament-Manager_0.60.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.60.0/Filament-Manager_0.60.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.60.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.59.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.59.0...v0.60.0)
