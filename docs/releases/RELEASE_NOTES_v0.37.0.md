# Filament Manager v0.37.0

- Inventory opens large libraries a page at a time in both card and list views. Search and filters cover the full stock list, including rolls beyond the first page. Statistics also opens without loading every spool and fetches just the new report when you switch periods on an unchanged library.
- A Dashboard purchase suggestion opens the order directly in Purchases. Duplicate checks cover older orders and orders placed from another client. Offline clients retain the last known purchase total even when only part of the queue is saved.
- Loans and returns load without fetching all stock. Paired clients keep newer loan details when refreshes overlap and can export the complete history from a compatible Host. Offline and older-Host exports use the available snapshot.
- Creating a spool from AMS or registering an RFID tag on an existing spool now saves the spool and slot assignment together on compatible Hosts. After AMS auto-refill, the depleted roll remains assigned to its original slot and appears in low-stock reporting.
- Switching libraries during a purchase, loan, printer edit or export discards stale work. Portable backups are checked before download and validated before a restore replaces the current library.
- PNG labels and PDF label sheets save without overwriting earlier downloads. On Windows, uninstall remains recoverable if application files are locked.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.37.0/Filament-Manager_0.37.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.37.0/Filament-Manager_0.37.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.37.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.36.5](https://github.com/bliatun-code/Filament-Manager/compare/v0.36.5...v0.37.0)
