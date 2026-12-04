# Filament Manager v0.38.0

- Bambu Live reads the selected plate’s planned grams from the sliced 3MF file and uses MQTT to identify the rolls that fed the print. When a multi-plate file has no reported plate number, a unique layer-count match can identify the plate.
- Completed prints deduct their planned usage once, including on rolls without RFID. A confirmed reprint counts as a new job. Fractional grams carry over on each roll, so ten 0.40 g prints from the same roll deduct 4 g in total. AMS weight corrections update the roll balance independently of print history.
- Interrupted prints use the latest reported progress to estimate consumption. If the app followed a two-color print from startup and only the first roll fed, it charges that roll up to its planned share. If both rolls fed, it divides the estimate according to their planned grams. Uncertain shares stay unallocated.
- AMS slots recognize registered RFID rolls automatically. For an unfamiliar tag, you can link an existing roll or add one from the Bambu catalog in the slot picker. For untagged filament, the app uses Bambu Studio profiles and the selected palette color to suggest inventory rolls or assign a clear match.
- Load, replace or clear a roll without weighing it. **Update weight** accepts a manual measurement when you have one. Dashboard and Printers now clear old job progress after a print ends while continuing to show fresh temperatures.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.38.0/Filament-Manager_0.38.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.38.0/Filament-Manager_0.38.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.38.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.37.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.37.0...v0.38.0)
