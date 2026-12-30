CREATE TABLE schema_version (
  version INTEGER NOT NULL
);

INSERT INTO schema_version (version) VALUES (15);

CREATE TABLE postings_cache (
  id              TEXT PRIMARY KEY,
  data            TEXT NOT NULL,
  description     TEXT,
  first_seen_at   TEXT,
  closed_at       TEXT,
  category        TEXT,
  category_tags   TEXT,
  role_classification TEXT,
  classification_version INTEGER,
  term            TEXT,
  eligibility     TEXT,
  score           REAL,
  score_breakdown TEXT,
  description_attempted_at TEXT,
  description_error TEXT,
  synced_at       TEXT NOT NULL
);

CREATE TABLE job_details_cache (
  posting_id TEXT PRIMARY KEY REFERENCES postings_cache(id),
  context_key TEXT NOT NULL,
  details_json TEXT NOT NULL,
  assessment_json TEXT NOT NULL
);

CREATE TABLE applications (
  posting_id     TEXT PRIMARY KEY,
  status         TEXT NOT NULL DEFAULT 'new',
  applied_at     TEXT,
  deadline       TEXT,
  notes          TEXT,
  next_action    TEXT,
  next_action_at TEXT,
  outcome        TEXT,
  outcome_at     TEXT,
  interview_rounds INTEGER NOT NULL DEFAULT 0,
  outcome_notes  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE application_outcome_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  posting_id       TEXT NOT NULL,
  outcome          TEXT NOT NULL CHECK (
    outcome IN ('interview', 'offer', 'rejection', 'ghosted', 'withdrawn')
  ),
  occurred_at      TEXT NOT NULL,
  interview_rounds INTEGER NOT NULL DEFAULT 0,
  notes            TEXT,
  FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
);

CREATE TABLE application_stage_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  posting_id TEXT NOT NULL,
  status     TEXT NOT NULL,
  at         TEXT NOT NULL,
  FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
);

CREATE TABLE posting_changes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  posting_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  before     TEXT,
  after      TEXT,
  at         TEXT NOT NULL,
  FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
);

CREATE TABLE prep_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  posting_id TEXT NOT NULL,
  line       TEXT NOT NULL,
  note       TEXT NOT NULL,
  UNIQUE (posting_id, line),
  FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
);

CREATE TABLE recalibration_suggestion_actions (
  suggestion_id TEXT PRIMARY KEY,
  status        TEXT NOT NULL CHECK (status IN ('applied', 'dismissed')),
  acted_at      TEXT NOT NULL
);

CREATE INDEX idx_postings_score ON postings_cache(score DESC);
CREATE INDEX idx_postings_category ON postings_cache(category);
CREATE INDEX idx_applications_status ON applications(status);
CREATE INDEX idx_outcome_events_posting ON application_outcome_events(posting_id, occurred_at);
CREATE INDEX idx_stage_events_posting ON application_stage_events(posting_id, id);
CREATE INDEX idx_posting_changes_posting ON posting_changes(posting_id, id);

CREATE TABLE companies_meta (
  slug         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  typical_open TEXT
);

CREATE TABLE gmail_suggestions (
  id            TEXT PRIMARY KEY,
  email_id      TEXT NOT NULL,
  signal_type   TEXT NOT NULL CHECK (
    signal_type IN ('interview', 'offer', 'rejection', 'assessment')
  ),
  company_slug  TEXT NOT NULL,
  company_name  TEXT NOT NULL,
  posting_id    TEXT NOT NULL,
  sender_domain TEXT NOT NULL,
  subject       TEXT NOT NULL,
  received_at   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'accepted', 'dismissed')
  ),
  created_at    TEXT NOT NULL,
  FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
);

CREATE UNIQUE INDEX idx_gmail_suggestions_email ON gmail_suggestions(email_id);
CREATE INDEX idx_gmail_suggestions_status ON gmail_suggestions(status);
CREATE INDEX idx_gmail_suggestions_posting ON gmail_suggestions(posting_id);

CREATE TABLE studio_files (
  id      TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  part    INTEGER NOT NULL,
  data    TEXT NOT NULL
);
CREATE TABLE studio_resumes (
  id         TEXT PRIMARY KEY,
  file_name  TEXT NOT NULL,
  file_id    TEXT NOT NULL,
  setup      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE studio_facts (
  id         TEXT PRIMARY KEY,
  about      TEXT NOT NULL,
  topic      TEXT NOT NULL,
  question   TEXT NOT NULL,
  answer     TEXT NOT NULL,
  stance     TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE studio_versions (
  id         TEXT PRIMARY KEY,
  resume_id  TEXT NOT NULL,
  posting_id TEXT NOT NULL,
  label      TEXT NOT NULL,
  edits      TEXT NOT NULL,
  file_id    TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  letter     TEXT,
  parts      TEXT
);
CREATE INDEX idx_studio_files ON studio_files(file_id, part);
CREATE INDEX idx_studio_versions ON studio_versions(resume_id, posting_id);
CREATE TABLE match_asks (
  posting_id TEXT PRIMARY KEY,
  source     TEXT NOT NULL,
  asks       TEXT NOT NULL
);
CREATE TABLE match_vectors (
  key    TEXT PRIMARY KEY,
  vector TEXT NOT NULL
);
CREATE INDEX idx_postings_open_list ON postings_cache(id, first_seen_at, closed_at, category, category_tags,
  (CASE WHEN json_valid(role_classification) THEN json_object('domain_tags', json_extract(role_classification, '$.domain_tags')) END),
  term, eligibility, score, score_breakdown, (CASE WHEN description IS NOT NULL THEN 1 ELSE 0 END), data)
  WHERE closed_at IS NULL;
CREATE INDEX idx_job_details_pay ON job_details_cache(posting_id,
  (CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.compensation.status') END),
  (CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.compensation.ranges') END));
CREATE INDEX idx_postings_classification_version ON postings_cache(classification_version);
