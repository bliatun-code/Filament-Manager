# Filament Manager v0.62.0

## Try your colors on the model

Open an editable Bambu Studio 3MF in **Projects → Color Studio**, or bring a palette with you from **Color map → Palette → My model**. Rotate the model, zoom in and click a color to replace it with one from your inventory. Lock the colors you like and choose **Inspire me** to try new combinations. Save your favorite variants on this device and compare two versions side by side.

To check your stock before printing, add a matching sliced `.gcode.3mf` under **Add G-code estimates**. **Only colors with enough on one roll** checks the selected plate and accounts for filament reserved in AMS plans.

## From a color choice to a print

1. Choose **Save 3MF to Downloads** and **Plan project**. FM keeps your original file intact.
2. Open the copy in Bambu Studio, keep the `CS-` code in its filename and select the planned printer. Slice the plate and check the AMS slot for each color before printing.
3. Leave FM running with Bambu Live. When FM can verify the project, plate and G-code from the printer, it fills in the estimates and counts the finished copy automatically. Uncertain matches stay available for review.

## Follow prints you started outside FM

On the host or standalone computer, open **Projects → Library → Project settings** and turn on **Create projects automatically when unplanned prints start**. This option is off by default. Automatic linking of confirmed matches is on by default.

An unplanned print appears under **In progress** even if it starts while you open Projects. The same card moves to **Completed** or **Failed** when the printer confirms the outcome. With printer media enabled, FM shows the plate preview and looks locally in Downloads for a matching MakerWorld cover.

FM can group verified reprints of the same model even if you change colors or slice again. Each print keeps its own usage and cost. In **Plate history**, open **…** to undo a link or mark a misprint. Failed attempts count toward material usage and cost without increasing the finished copy count.

## Register a spool with RFID after printing

If a spool was missing from inventory, register it or link its RFID later. When the printer history identifies the spool and confirms its usage, FM assigns the recorded grams without deducting them again. FM can also recover older prints with matching RFID and usage records. Conflicting readings leave the usage unassigned.

For example, if the AMS reports 830 g left after a 2.51 g print, linking the print keeps the balance at 830 g. The print history counts the 2.51 g once. Add the purchase price and initial weight to see the material cost.

FM also warns when different colors point to the same AMS slot. If you stop a print and FM has followed a single confirmed spool from the start, it can assign the estimated usage to that spool even when several colors shared the slot.

## Before you upgrade

Export and validate a full backup in **Settings → Program maintenance**. For a shared library, update the host first, then each desktop client. This release uses the same database schema as v0.61.0.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.62.0/Filament-Manager_0.62.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.62.0/Filament-Manager_0.62.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.62.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.61.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.61.0...v0.62.0)
