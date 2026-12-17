-- Apply to a dedicated, empty PostgreSQL database as the migration owner.
BEGIN;
CREATE SCHEMA roam;
REVOKE ALL ON SCHEMA roam FROM PUBLIC;
CREATE TABLE roam.control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  phase text NOT NULL CHECK (phase IN ('staged', 'active')),
  manifest text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE roam.documents (
  path text PRIMARY KEY CHECK (path ~ '^dispatch/pk/((active|accounts)-v1|archive-v1/[0-9a-f]{64})[.]json$'),
  -- Keep the original JSON bytes, including key order, for the archive digests.
  body text NOT NULL CHECK (json_typeof(body::json) IN ('object', 'array')),
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMIT;
