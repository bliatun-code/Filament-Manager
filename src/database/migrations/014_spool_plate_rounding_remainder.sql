ALTER TABLE filament_spools
    ADD COLUMN plate_rounding_remainder_mg INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(plate_rounding_remainder_mg) = 'integer' AND plate_rounding_remainder_mg BETWEEN -500 AND 499);
