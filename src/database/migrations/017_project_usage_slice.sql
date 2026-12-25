-- Authority-parsed metadata only. Neither toolpaths nor a second model copy
-- are retained. Existing projects have no verified slice until a new import.
ALTER TABLE project_library ADD COLUMN usage_slice TEXT
  CHECK (usage_slice IS NULL OR (model IS NOT NULL AND json_valid(usage_slice)
    AND length(CAST(usage_slice AS BLOB)) <= 262144));
