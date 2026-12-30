-- Apply separately before enabling TUTOR_PORTAL_ENABLED. No legacy data is migrated.
BEGIN;

CREATE TABLE IF NOT EXISTS tutor_portal_reviews (
  report_id UUID PRIMARY KEY,
  reservation_id UUID NOT NULL UNIQUE,
  student_id VARCHAR(50) NOT NULL REFERENCES student_extensions (student_id),
  cycle SMALLINT NOT NULL CHECK (cycle BETWEEN 1 AND 10),
  plan TEXT NOT NULL,
  submitted JSONB NOT NULL,
  current_report JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, cycle)
);

CREATE TABLE IF NOT EXISTS tutor_portal_review_corrections (
  request_id UUID PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES tutor_portal_reviews(report_id),
  request_body JSONB NOT NULL,
  before_report JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  decided_by TEXT,
  decision_reason TEXT,
  after_report JSONB,
  CHECK ((status = 'pending' AND decided_by IS NULL AND decided_at IS NULL AND after_report IS NULL)
    OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
        AND decision_reason IS NOT NULL AND after_report IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS tutor_portal_review_one_pending
  ON tutor_portal_review_corrections (report_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS tutor_portal_review_request_history
  ON tutor_portal_review_corrections (report_id, requested_at DESC);

COMMIT;
