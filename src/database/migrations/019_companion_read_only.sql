-- Devices that are already paired keep the access they have.
ALTER TABLE trusted_lan_paired_browsers ADD COLUMN read_only INTEGER NOT NULL
  DEFAULT 0 CHECK (read_only IN (0,1));
