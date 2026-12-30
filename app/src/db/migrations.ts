import type { Database } from './types';

export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS companies_meta (
        slug         TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        typical_open TEXT
      );
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE postings_cache ADD COLUMN category_tags TEXT;
      UPDATE postings_cache SET category = 'data-ml' WHERE category = 'ml';
    `,
  },
  {
    version: 4,
    sql: `
      ALTER TABLE applications ADD COLUMN outcome TEXT;
      ALTER TABLE applications ADD COLUMN outcome_at TEXT;
      ALTER TABLE applications ADD COLUMN interview_rounds INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE applications ADD COLUMN outcome_notes TEXT;

      CREATE TABLE IF NOT EXISTS application_outcome_events (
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

      CREATE TABLE IF NOT EXISTS recalibration_suggestion_actions (
        suggestion_id TEXT PRIMARY KEY,
        status        TEXT NOT NULL CHECK (status IN ('applied', 'dismissed')),
        acted_at      TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_outcome_events_posting
        ON application_outcome_events(posting_id, occurred_at);
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE IF NOT EXISTS gmail_suggestions (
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

      CREATE UNIQUE INDEX IF NOT EXISTS idx_gmail_suggestions_email
        ON gmail_suggestions(email_id);
      CREATE INDEX IF NOT EXISTS idx_gmail_suggestions_status
        ON gmail_suggestions(status);
      CREATE INDEX IF NOT EXISTS idx_gmail_suggestions_posting
        ON gmail_suggestions(posting_id);
    `,
  },
  {
    version: 6,
    sql: `
      ALTER TABLE postings_cache ADD COLUMN description_attempted_at TEXT;
      ALTER TABLE postings_cache ADD COLUMN description_error TEXT;
    `,
  },
  {
    version: 7,
    sql: `
      ALTER TABLE postings_cache ADD COLUMN role_classification TEXT;
      ALTER TABLE postings_cache ADD COLUMN classification_version INTEGER;
    `,
  },
  {
    version: 8,
    sql: `CREATE TABLE IF NOT EXISTS job_details_cache (
      posting_id TEXT PRIMARY KEY REFERENCES postings_cache(id),
      context_key TEXT NOT NULL,
      details_json TEXT NOT NULL,
      assessment_json TEXT NOT NULL
    );`,
  },
  {
    // Each stage an application really reached, and when. Older applications
    // start with the one date they already had: when they were sent.
    version: 9,
    sql: `
      CREATE TABLE IF NOT EXISTS application_stage_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        posting_id TEXT NOT NULL,
        status     TEXT NOT NULL,
        at         TEXT NOT NULL,
        FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
      );
      CREATE INDEX IF NOT EXISTS idx_stage_events_posting ON application_stage_events(posting_id, id);
      INSERT INTO application_stage_events (posting_id, status, at)
        SELECT posting_id, 'applied', applied_at FROM applications WHERE applied_at IS NOT NULL AND applied_at != '' AND status NOT IN ('new', 'saved', 'skipped');
    `,
  },
  {
    version: 10,
    sql: `
      CREATE TABLE IF NOT EXISTS posting_changes (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        posting_id TEXT NOT NULL,
        kind       TEXT NOT NULL,
        before     TEXT,
        after      TEXT,
        at         TEXT NOT NULL,
        FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
      );
      CREATE TABLE IF NOT EXISTS prep_notes (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        posting_id TEXT NOT NULL,
        line       TEXT NOT NULL,
        note       TEXT NOT NULL,
        UNIQUE (posting_id, line),
        FOREIGN KEY (posting_id) REFERENCES applications(posting_id)
      );
      CREATE INDEX IF NOT EXISTS idx_posting_changes_posting ON posting_changes(posting_id, id);
    `,
  },
  {
    // Apply Studio: the resume as it was added, what its owner said about it, and
    // every version made from it. Files are kept as text in pieces small enough to back up.
    version: 11,
    sql: `
      CREATE TABLE IF NOT EXISTS studio_files (
        id      TEXT PRIMARY KEY,
        file_id TEXT NOT NULL,
        part    INTEGER NOT NULL,
        data    TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS studio_resumes (
        id         TEXT PRIMARY KEY,
        file_name  TEXT NOT NULL,
        file_id    TEXT NOT NULL,
        setup      TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS studio_facts (
        id         TEXT PRIMARY KEY,
        about      TEXT NOT NULL,
        topic      TEXT NOT NULL,
        question   TEXT NOT NULL,
        answer     TEXT NOT NULL,
        stance     TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS studio_versions (
        id         TEXT PRIMARY KEY,
        resume_id  TEXT NOT NULL,
        posting_id TEXT NOT NULL,
        label      TEXT NOT NULL,
        edits      TEXT NOT NULL,
        file_id    TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_studio_files ON studio_files(file_id, part);
      CREATE INDEX IF NOT EXISTS idx_studio_versions ON studio_versions(resume_id, posting_id);
    `,
  },
  {
    // The cover letter written for a job, kept with the resume made for it.
    version: 12,
    sql: `ALTER TABLE studio_versions ADD COLUMN letter TEXT;`,
  },
  {
    // The order of sections and projects for this job, when it isn't the original's.
    version: 13,
    sql: `ALTER TABLE studio_versions ADD COLUMN parts TEXT;`,
  },
  {
    // The job match: what each posting asks, read once, and the text model's vector for
    // each short text, worked out once. Both can be rebuilt at any time, so backups skip them.
    version: 14,
    sql: `
      CREATE TABLE IF NOT EXISTS match_asks (
        posting_id TEXT PRIMARY KEY,
        source     TEXT NOT NULL,
        asks       TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS match_vectors (
        key    TEXT PRIMARY KEY,
        vector TEXT NOT NULL
      );
    `,
  },
  {
    // Indexes only, for speed: nothing stored changes. The job list reads every open job from
    // one compact index instead of walking past each long description; pay comes from a
    // small index instead of each job's whole details document; jobs still to be sorted
    // are found without reading the table.
    version: 15,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_postings_open_list ON postings_cache(id, first_seen_at, closed_at, category, category_tags,
        (CASE WHEN json_valid(role_classification) THEN json_object('domain_tags', json_extract(role_classification, '$.domain_tags')) END),
        term, eligibility, score, score_breakdown, (CASE WHEN description IS NOT NULL THEN 1 ELSE 0 END), data)
        WHERE closed_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_job_details_pay ON job_details_cache(posting_id,
        (CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.compensation.status') END),
        (CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.compensation.ranges') END));
      CREATE INDEX IF NOT EXISTS idx_postings_classification_version ON postings_cache(classification_version);
    `,
  },
];

export async function runMigrations(
  db: Database,
  migrations: Migration[] = MIGRATIONS,
): Promise<void> {
  const row = await db.queryOne<{ version: number }>('SELECT version FROM schema_version');
  const currentVersion = row?.version ?? 0;

  const pending = migrations
    .filter((m) => m.version > currentVersion)
    .sort((a, b) => a.version - b.version);

  for (const migration of pending) {
    await db.transaction(async (transaction) => {
      // Older desktop builds could commit ALTERs before recording the version.
      // Inspect existing columns before queueing any writes (native transactions
      // require reads first). Retain their data and apply only missing additions.
      let sql = migration.sql;
      const additions = migration.sql.matchAll(
        /\bALTER TABLE (\w+) ADD COLUMN (\w+) [^;]+;/gi,
      );
      for (const addition of additions) {
        const column = await transaction.queryOne<{ name: string }>(
          'SELECT name FROM pragma_table_info(?) WHERE name = ? COLLATE NOCASE',
          [addition[1]!, addition[2]!],
        );
        if (column) sql = sql.replace(addition[0], '');
      }
      await transaction.exec(sql);
      await transaction.run('UPDATE schema_version SET version = ?', [migration.version]);
    });
  }
}

export async function getSchemaVersion(db: Database): Promise<number> {
  const row = await db.queryOne<{ version: number }>('SELECT version FROM schema_version');
  return row?.version ?? 0;
}
