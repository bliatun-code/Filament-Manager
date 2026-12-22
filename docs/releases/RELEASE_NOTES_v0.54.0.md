# Filament Manager v0.54.0

## See which plate is printing

The Dashboard, Projects and Companion show which plate is active and whether the printer is preparing, printing or paused. The percentage tracks the current print. In a three-plate project, you can see **Printing plate 1** alongside **Completed 0/3** until the first print finishes and the app records it.

## Know when to check the next plate

- **Waiting for current print** means the next plates share filament with the active print and the loaded rolls have enough for all planned copies. No action is needed.
- **Check upcoming plates** means you can let the current print finish. Before starting the next plate, open **Upcoming needs** and **Suggested order** in Projects to check the estimates, stock and loaded rolls.

## Desktop updates

This release updates the Tauri desktop runtime to 2.13.1 and the libraries used for reading 3MF archives and finding printers on the local network. Building from source now requires Rust 1.92 or later.

## Before you upgrade

Export and validate a full backup in **Settings → Program maintenance**. Update the host first, then each desktop client.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.54.0/Filament-Manager_0.54.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.54.0/Filament-Manager_0.54.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.54.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.53.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.53.0...v0.54.0)
