-- Conservative Free-tier issuance ceiling. This migration is additive and preserves all existing records.
UPDATE zerynx_config_capacity
SET daily_limit=MIN(daily_limit,50),updated_at=unixepoch()
WHERE id=1;

INSERT INTO z36_settings(key,value)
VALUES('daily_request_limit','10000')
ON CONFLICT(key) DO UPDATE SET
  value=CAST(MIN(CAST(value AS INTEGER),10000) AS TEXT),
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now');

INSERT INTO z36_settings(key,value)
VALUES('runtime_user_per_minute','5')
ON CONFLICT(key) DO UPDATE SET
  value=CAST(MIN(CAST(value AS INTEGER),5) AS TEXT),
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now');

INSERT INTO z36_settings(key,value)
VALUES('runtime_global_per_minute','10')
ON CONFLICT(key) DO UPDATE SET
  value=CAST(MIN(CAST(value AS INTEGER),10) AS TEXT),
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now');
