-- Remix lineage: a shared samppl can name the share it was made from
-- (payload.rf). Index it so a share page can count its remixes.
CREATE INDEX shares_rf_idx ON shares (json_extract(payload, '$.rf'));
