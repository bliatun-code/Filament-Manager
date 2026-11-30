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

![Overview](images/v0.35.0/overview.png)

Check available rolls, loaded printers and low-stock reminders. Purchase suggestions stay collapsed until you need them.

## Inventory

![Inventory](images/v0.35.0/inventory.png)

Search or filter by material and colour, then open a spool for its location and remaining weight. Loans, storage locations and orders have their own Inventory tabs.

Select the roll count beside a location to see which rolls are there or have it as their home location. Search includes all rolls linked to that location, including those on later pages.

## Printers

![Printers](images/v0.35.0/printers.png)

Assign, replace or remove spools in each printer slot. Link an observed roll to an inventory candidate, or add it from the catalog. Weigh outgoing rolls without registered Bambu RFID.

After an automatic refill, the AMS may still estimate that the spent roll has filament left, for example 10 g. When Bambu Live receives the printer’s automatic refill message for a known feeding slot, the roll stays assigned with its last recorded weight. If that message is missing, the app can also recognize the handover when the slot runs out and an RFID-identified roll of the same catalog variant takes over within three minutes of the slot emptying in the same print. The assignment survives a restart.

![Printer slots after an AMS refill. Slot 2 retains the registered roll at 0 g and shows the live reading as empty or unknown. Slot 3 shows the replacement roll at 930 g with live RFID.](images/ams-refill-slots.png)

If a slot reports no identity or filament details while the last AMS presence mask still shows filament there, the app keeps the assignment and shows the live reading as empty or unknown. An assigned roll at 0 g also stays in its slot when the AMS confirms it is empty, even if the handover went unobserved.

The roll appears under low stock when its weight meets your threshold. Once you remove it, you can clear the slot under **Printers** or choose **Mark as used up (empty)** in Inventory. If the AMS reads a different RFID there first, a registered roll takes the slot. An unregistered RFID releases the old assignment.

## Statistics

![Statistics](images/v0.35.0/statistics.png)

Follow consumption, inventory value and printer use. Select a period to see the figures behind your workshop activity.

## Settings

![Settings](images/v0.35.0/settings.png)

Choose language, theme, low-stock limits and filament defaults. Enable optional Bambu Live and library sharing when you need them.

## Companion in the browser

![Companion in the browser](images/v0.35.0/companion-desktop.png)

Enable Companion under Library & web app, then open a pairing link or scan its QR code. Approved browsers use the same library and can be revoked from the Host.

## Companion on a tablet

![Companion on a tablet](images/v0.35.0/companion-tablet.png)

Use the tablet layout to check printer slots and select filament beside the printer. The Host must stay running and reachable on your local network.

## Companion on a phone

![Companion on a phone](images/v0.35.0/companion-mobile.png)

Find a spool, update its weight or handle a loan from your phone. If access is lost, request it again and enter the six-digit code after approval in the Host app.

## Keep weights and data useful

Enter the **total measured roll weight** when a weighing form asks for it; the
app subtracts the selected empty-spool tare. Check that tare before saving.
Incoming untagged rolls can use their recorded weight; outgoing weighing keeps
remaining stock and printer consumption up to date.

## Renew access or make a backup

Approved browsers renew automatically, with a rolling one-year lifetime.
A recovery code is valid for five minutes and at most three attempts; approve
only devices you recognize. The original pairing link/QR route remains available.

Export a full backup under **Settings → Program maintenance** before moving or
restoring a library. Update the Host and Clients together when a new release arrives.
