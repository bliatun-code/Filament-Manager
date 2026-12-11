# Filament Manager — User Guide

[Download the latest release](https://github.com/bliatun-code/Filament-Manager/releases/latest) · [Norsk veiledning](BRUKERVEILEDNING.md)

Keep track of your filament, remaining weight, loans and loaded printer slots.

## Get started

1. Install the macOS DMG or Windows setup EXE from the latest release.
2. Add the filament you own under **Inventory → Add filament**.
3. Add your printers and assign spools to their slots.
4. Choose your language and theme under **Settings → General**.

## One library, several ways to use it

**Standalone** keeps the library on this computer. **Host** shares its library
with other devices. **Client** connects another desktop to that Host.
Choose the role under **Settings → Library & web app**; keep the Host running
while other devices use its library.

## Overview

Check available rolls, loaded printers and low-stock reminders. Purchase suggestions stay collapsed until you need them.

### Control room

Choose a printer in the Dashboard sidebar to see its assigned rolls and print history. The Dashboard shows one printer at a time and remembers your choice for this library when you reopen the app. A printer connected to Bambu Live also shows job progress and temperatures.

[![Benchy printing on Brutus, with the filament consumption chart below](images/v0.39.0/overview.png)](images/v0.39.0/overview.png?raw=true)

**Model and camera** is off by default for each printer. You can change it on the Host or a standalone computer. On a paired desktop Client, the checkbox is read-only.

1. Open **Settings → 3D printers** and choose **Reconfigure** next to the printer.
2. Under **Live Bambu status**, make sure **Enable live status** is checked. The **Model and camera** checkbox then appears.
3. Check **Model and camera** and choose **Save changes**.

- **Model** shows a preview of the active plate from the print file. When the printer is idle, it shows the last successfully printed plate if a preview is available. **Print history** shows when the last job finished.
- **Camera** shows a still image and the time it was captured. You can also click the model preview to open the camera. Use **Refresh** for a new image, select an interval of 10, 30 or 60 seconds, or choose **Live** for consecutive images. Automatic refresh pauses when you leave the camera view or hide the window.

[![Camera view of Benchy on the build plate](images/v0.39.0/overview-camera.png)](images/v0.39.0/overview-camera.png?raw=true)

A paired desktop Client gets images from the Host. If the Host goes offline, new images become available when it reconnects. In the same Client window, the Dashboard resumes the view and refresh interval you chose for that printer, including after a Host restart.

#### Live temperatures but no images?

- **Both tabs are missing.** Check that **Model and camera** is enabled for the selected printer. If you use a Client, check its connection to the Host and verify the setting on the Host.
- **No model preview.** On newer printers, enable **Print Options → Store Sent Files on External Storage** on the printer and insert a supported SD card or USB drive so Filament Manager can read the print file.
- **No camera image.** Open **Camera** and choose **Refresh**. Camera images are supported on the P1P, P1S, A1 and A1 mini. On printers with an RTSPS camera, such as the X1 Carbon, only the model preview is available.

## Inventory

[![Spool cards with colours, locations and remaining weights](images/v0.40.0/inventory.png)](images/v0.40.0/inventory.png?raw=true)

Search or filter by material and colour, then open a spool for its location and remaining weight. Loans, storage locations and orders have their own Inventory tabs.

Select the roll count beside a location to see which rolls are there or have it as their home location. Search includes all rolls linked to that location, including those on later pages.

### Use inventory colours in Bambu Studio on Mac

1. In Inventory, select **Export color palette to Bambu Studio**. Each brand gets its own `.clr` file in a new **Downloads** folder. The export includes all on-hand rolls, including loaded rolls, regardless of search or filters. Identical rolls share a colour entry.
2. Open the AMS slot in Bambu Studio, choose the material profile and click **+** in the colour picker. Select **Color Palettes → … → Open…** and open the brand's file, such as `Filament Manager - eSUN.clr`.
3. Select the filament by name and confirm. For a two-colour roll such as **PLA-Silk Magic · Gold Silver**, either stored colour is available. Live MQTT uses the colour and material profile to match the roll to inventory.

You can also export on Windows and transfer the files to a Mac. The named palette import is part of the [macOS colour picker](https://developer.apple.com/library/archive/documentation/Cocoa/Conceptual/DrawColor/Concepts/AboutColorLists.html).

## Printers

[![Brutus printing Benchy with copper PLA from AMS slot 3](images/v0.40.0/printers.png)](images/v0.40.0/printers.png?raw=true)

### Load or identify a roll

Open the slot under **Printers**. Choose **Select roll** for an empty slot, **Replace roll** to change its assignment, or **Empty slot** in the picker to return the roll to inventory. All three actions preserve the recorded weights. For an untagged roll you explicitly chose, the app remembers your choice for the current AMS palette. After you manually clear the slot, it waits for evidence of a physical change before assigning an untagged roll again.

A fresh reading of a registered RFID identifies the roll automatically. If the AMS reads a new, unregistered RFID, the old assignment is released. Choose **Link observed roll** to register the tag.

- **Already in inventory.** Check the colour and spool reference among the suggested Bambu rolls, then choose **Save RFID**. The app links the tag to that existing roll and assigns it to the slot.
- **New roll.** Select the product from the Bambu catalog in the same picker. If the suggested product differs from yours, search by material, colour or filament code. Confirming creates one roll and assigns it with the observed RFID. A fresh AMS estimate sets its remaining grams.

### Identify an untagged roll

Even without RFID, the AMS can report the filament ID of the preset selected for a slot. Filament Manager recognizes 103 Bambu Studio system materials, including on a host without Studio installed. Each material uses the same ID across the printers and nozzle sizes that support it. For a custom ID, the app can look up the profile if it is saved in Bambu Studio on the host receiving MQTT. Studio can be closed.

For example, `GFL03` identifies eSUN PLA+. If Beige is the only available roll in that product line within range of the selected palette color, the app can assign Beige automatically.

#### Generic presets and roll selection

With a built-in Generic preset and a fresh AMS report without RFID, Filament Manager compares the reported material, variant and colour with available non-Bambu rolls in inventory. For the presets below, a roll must have a single inventory swatch within 13 colour-distance points of the AMS colour. The app can fill an empty slot when only one roll matches. See the [full list of 30 built-in Generic filament IDs](development/ARCHITECTURE.md#built-in-generic-filament-ids).

If several rolls match, the app can choose a partly used roll when all candidates are the same product and colour and inventory shows that every other roll is full and unused. For example, if one of two identical 1,000 g rolls has 200 g left and the other is unused at 1,000 g, the app selects the 200 g roll. If different products match, several rolls are partly used, or the records leave their use uncertain, choose the physical roll by its reference in the slot picker.

| Bambu Studio preset | Example |
| --- | --- |
| Generic PLA (`GFL99`) | eSUN PLA-Marble Grey can be selected automatically. If Metal Silver also matches the reported grey, both rolls are offered. |
| Generic PETG (`GFG99`) | A blue eSUN PETG+HS roll is eligible alongside ordinary PETG in the selected colour. |
| Generic PETG HF (`GFG96`) | A red eSUN PETG+HS roll matches this preset. Eligible PETG grades include HF, High Flow, PETG+HS and High Speed. A PETG-CF roll of the same colour belongs to the Generic PETG-CF (`GFG98`) preset. |
| Generic ABS (`GFB99`) | For Print With Smile ABS Matte Black stored as `#232323`, an AMS report of `#000000` is outside the colour limit. A report of `#1A1A1A` falls within it. Check the colour received in Live diagnostics if a roll is missing from the suggestions. |
| Generic PLA High Speed (`GFL95`) | Three partly used black eSUN PLA+HS rolls with the same swatch produce three candidates. The slot waits for your choice even if one roll has fewer grams left than the others. |

**Generic PLA Silk** (`GFL96`) also compares each component colour of a Silk roll across manufacturers. For eSUN PLA-Silk Magic Gold Silver, either the gold or silver swatch can identify the roll. For different Silk products, automatic selection requires a colour match within 13 points and a lead of at least four points over the next candidate. Selecting **eSUN PLA Silk** in Studio, if you have added that preset, narrows the search to eSUN.

#### When a slot assignment is out of date

While the printer is idle, a fresh AMS preset can show that a roll has been replaced. For example, if the AMS reports eSUN PLA Matte and the previous roll was eSUN PLA+, the old roll returns to stock even when the colors look similar. A clear candidate can take its place automatically. When several different colors fit and the best two candidates are less than four points apart, the slot stays unassigned. Open the roll picker to see the ranked suggestions. Use **Replace roll** to correct an automatic assignment that picked the wrong roll.

During a print, the app can replace an older assignment when the reported material or colour contradicts it and the active plate profile and feeding slot identify one candidate. When idle, it can also use a matching preset, material and palette from an earlier plate on that printer. For a named product or Silk match, a roll with recorded use can take priority over an unused roll of the same product and colour. If the physical reading conflicts with the inventory assignment, the printer card shows the observed material and any AMS estimate, with the saved assignment listed separately. Open the picker to identify the roll.

### Check which plate and roll supplied a print

During a print, Bambu Live shows the job name, printer-reported G-code filename, plate and layers when available. A filename can still say “PETG” after you switch materials in Bambu Studio. The sliced 3MF file, when available over the printer’s local FTPS connection, gives the planned grams and filament profiles for each plate. The feeding AMS slot lets you check which physical roll supplied the print.

When the file has a generic or unrecognized filament profile, a more specific profile from the feeding AMS slot can help identify the roll. If both sources give only Generic PLA and two different rolls have the same grey swatch, choose the loaded roll in the slot picker.

For a multi-plate file, the printer’s plate number takes priority. If it reports only the total layer count, the app can select the plate when exactly one plate matches. With several possible matches, the plate and its planned grams remain unknown.

During warm-up, the printer may still show the previous roll. For example, if it switches from A2 to A3 before the first layer and then prints with the registered roll in A3, the app charges only A3 for the plate. A roll that stays in the feeder as printing starts can count even when the printer reports the first layer and the slot in separate messages.

On completion, the job records the selected plate’s full planned weight. If the file is unavailable or its plate remains ambiguous, the gram estimate stays unknown. On a confirmed stop or failure, the app uses the latest progress reported within three minutes of the stop. For example, 50% of an 11.39 g plate gives a 5.695 g estimate. A confirmed stop at 0% can give 0 g. With no usable plate or progress for an interrupted print, usage stays unknown. Reconnecting or reopening the app preserves a recorded settlement. A confirmed reprint is a separate job.

For a completed multi-filament plate, the file gives each filament’s share and the printer maps the filaments to AMS slots. The app deducts the shares it can tie to the rolls that fed the print. An unresolved share stays in the job total.

On an interrupted print, the app uses reported progress to estimate consumption. If it followed the print from startup and saw only one identified roll feed, it assigns the estimate to that roll, up to its planned share for the whole plate. For example, stopping at 55% of an 8.83 g plate gives a 4.857 g estimate. If only A2 fed and the file planned 5.34 g from A2, the app records 4.857 g against A2 and 0 g against A3.

When all planned slots have fed, the app divides the estimated consumption in proportion to each filament’s planned weight. For example, stopping at 10% of a 50.11 g plate gives a job estimate of 5.011 g. If both rolls start with zero rounding remainder and have no AMS weight corrections, the app records the following amounts.

| Roll | Planned for the plate | Estimated at 10% | Stock deduction | Remainder carried forward |
| --- | ---: | ---: | ---: | ---: |
| A2 | 22.48 g | 2.248 g | 2 g | +0.248 g |
| A3 | 27.63 g | 2.763 g | 3 g | −0.237 g |

The next time each roll feeds a print, the app adds its signed remainder before rounding that roll’s stock deduction. If the app connects halfway through a multi-color print and sees only one slot feed, the estimated job consumption stays unallocated.

### Check remaining weight

Plausible AMS readings can correct a roll’s remaining weight independently of print history. At the end of a print the app records the plate estimate once and deducts only the part still due on each identified roll. For example, a 7.68 g plate counts as 7.68 g for the job. If the roll starts without a rounding remainder and an AMS correction has already deducted 5 g during this print, the remaining stock deduction is 3 g.

Inventory shows whole grams. The app carries the rounding remainder forward on the same physical roll. Ten new prints that use 0.40 g each from one identified roll reduce its remaining weight by 4 g in total. Each job keeps its own 0.40 g estimate in history. Statistics add the file estimates before rounding the displayed total to whole grams. The stock remainder starts with prints settled after the update. Earlier prints and stock deductions stay as recorded.

Printing while Filament Manager is closed can leave a gap between stock and the next AMS estimate. The app waits for confirmation of a large change on the same RFID roll. A completed reread, use in a later print, or three consistent reports at least five minutes apart can confirm the change. On a 1 kg roll, readings can vary by up to 20 g. This corrects the inventory balance. A print that ran entirely while the app was offline cannot be reconstructed from the weight difference. To accept a fresh estimate yourself, open **Update weight → Use AMS estimate** on the RFID-matched roll.

### When a roll runs out

After an automatic refill, the AMS may still estimate that the spent roll has filament left, for example 10 g. When Bambu Live receives the printer’s automatic refill message for a known feeding slot, the roll stays assigned with its last recorded weight. If that message is missing, the app can also recognize the handover when the slot runs out and an RFID-identified roll of the same catalog variant takes over within three minutes of the slot emptying in the same print. The assignment survives a restart.

![Printer slots after an AMS refill. Slot 2 retains the registered roll at 0 g and shows the live reading as empty or unknown. Slot 3 shows the replacement roll at 930 g with live RFID.](images/ams-refill-slots.png)

When you clear the material profile for an untagged roll in Bambu Studio while the printer is idle, the roll returns to stock at its recorded weight as soon as the AMS confirms the blank profile. This also applies to a roll you chose from the candidate list. You can assign another roll even while filament is physically present in the slot.

If a partial report omits the roll identity or material details while the last AMS presence mask still shows filament there, the app keeps the assignment until it receives stronger evidence. An assigned roll at 0 g also stays in its slot when the AMS confirms it is empty, even if the handover went unobserved.

The roll appears under low stock when its weight meets your threshold. Once you remove it, you can clear the slot under **Printers** or choose **Mark as used up (empty)** in Inventory. If the AMS reads a different RFID there first, a registered roll takes the slot. An unregistered RFID releases the old assignment.

### Save MQTT diagnostics

**Start capture** in MQTT diagnostics records the status snapshots received by the app. The CSV can miss short-lived fields, intermediate values and repeated reports between updates. On a paired Client, each snapshot contains only the information shared by its Host. A field missing from the export may still have been sent by the printer. A snapshot can also include values carried forward from earlier reports. Choose **Export CSV** before leaving Settings or closing the app to keep the capture.

## Statistics

[![Filament use by material and colour over 12 months](images/v0.40.0/statistics.png)](images/v0.40.0/statistics.png?raw=true)

Follow consumption, inventory value and printer use. Select a period to see the figures behind your workshop activity.

## Settings

[![General settings with theme previews and language selection](images/v0.40.0/settings.png)](images/v0.40.0/settings.png?raw=true)

Choose language, theme, low-stock limits and filament defaults. Enable optional Bambu Live and library sharing when you need them.

## Companion in the browser

[![Spool inventory in a desktop browser](images/v0.39.0/companion-desktop.png)](images/v0.39.0/companion-desktop.png?raw=true)

Enable Companion under Library & web app, then open a pairing link or scan its QR code. Approved browsers use the same library and can be revoked from the Host.

## Companion on a tablet

[![Benchy print progress and loaded spools on a tablet](images/v0.39.0/companion-tablet.png)](images/v0.39.0/companion-tablet.png?raw=true)

Use the tablet layout to check printer slots and select filament beside the printer. The Host must stay running and reachable on your local network.

## Companion on a phone

[![Spool inventory on a phone](images/v0.39.0/companion-mobile.png)](images/v0.39.0/companion-mobile.png?raw=true)

Find a spool, update its weight or handle a loan from your phone. If access is lost, request it again and enter the six-digit code after approval in the Host app.

## Keep weights and data useful

Weighing is optional when you swap rolls, including Generic and eSUN rolls. To record a scale reading, choose **Update weight** on the loaded roll or open the roll in Inventory after unloading it. Enter the total weight including the spool, and check the empty spool’s tare. The app subtracts the tare and saves the remaining filament weight. This corrects the roll’s inventory balance.

## Renew access or make a backup

Approved browsers renew automatically, with a rolling one-year lifetime.
A recovery code is valid for five minutes and at most three attempts; approve
only devices you recognize. The original pairing link/QR route remains available.

Export a full backup under **Settings → Program maintenance** before moving or
restoring a library. Update the Host and Clients together when a new release arrives.
