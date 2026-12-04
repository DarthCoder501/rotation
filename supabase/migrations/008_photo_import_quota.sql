-- Photo import cost control: 8 imports per rolling hour per IP hash.
-- Service role only. No anon or authenticated policies (RLS denies them).

CREATE TABLE IF NOT EXISTS photo_import_quota (
  ip_hash TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_photo_import_quota_ip_requested
  ON photo_import_quota (ip_hash, requested_at);

ALTER TABLE photo_import_quota ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE photo_import_quota IS
  'One row per photo import attempt, keyed by sha256 of the client IP. Insert then count the last hour.';
