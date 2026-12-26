# Filament Manager v0.59.0

## Keep live video open during a print

Watching a printer on a paired desktop could make the Dashboard lose contact with the host, especially during prints with frequent color or tool changes. Camera requests, library updates and host checks now have separate limits.

When the host is busy, live video slows down to give library updates priority. It returns to its normal pace automatically. The time below the picture tells you when the frame was captured.

## Clearer connection status

If the host briefly asks the client to wait, the Dashboard keeps the last verified connection green for up to 15 seconds. If the delay continues, the Dashboard shows that live data is unavailable. Pairing problems still appear immediately.

The host and client now record when a request limit is reached and which type of request was affected. These local log entries omit network addresses, device identifiers and request contents.

## Upgrading a shared library

Update the host first, then each desktop client to get the full video and connection improvements. This release uses the same database schema as v0.58.0.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.59.0/Filament-Manager_0.59.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.59.0/Filament-Manager_0.59.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.59.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.58.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.58.0...v0.59.0)
