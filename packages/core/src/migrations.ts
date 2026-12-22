/**
 * Each entry upgrades the database by one version (`PRAGMA user_version`).
 * Never edit an entry that has shipped: append a new one.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE prompts (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    text TEXT NOT NULL,
    session_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('app', 'terminal')),
    status TEXT NOT NULL,
    answer TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  ) STRICT;
  CREATE INDEX prompts_by_session ON prompts (session_id, number);

  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    prompt_id TEXT NOT NULL REFERENCES prompts (id),
    revision INTEGER NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL,
    feedback TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    UNIQUE (prompt_id, revision)
  ) STRICT;

  CREATE TABLE steps (
    id TEXT PRIMARY KEY,
    prompt_id TEXT NOT NULL REFERENCES prompts (id),
    plan_id TEXT NOT NULL REFERENCES plans (id),
    ordinal INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('asked', 'inferred', 'constraint')),
    reason TEXT,
    quote_start INTEGER,
    quote_end INTEGER,
    scope TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    UNIQUE (prompt_id, ordinal)
  ) STRICT;

  CREATE TABLE step_deps (
    step_id TEXT NOT NULL REFERENCES steps (id),
    depends_on_id TEXT NOT NULL REFERENCES steps (id),
    PRIMARY KEY (step_id, depends_on_id)
  ) STRICT;

  CREATE TABLE criteria (
    id TEXT PRIMARY KEY,
    step_id TEXT NOT NULL REFERENCES steps (id),
    text TEXT NOT NULL,
    met INTEGER NOT NULL DEFAULT 0,
    evidence TEXT
  ) STRICT;

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    run_id TEXT,
    active_step_id TEXT REFERENCES steps (id),
    hooks_seen_at INTEGER,
    last_seen_at INTEGER NOT NULL,
    ended_at INTEGER
  ) STRICT;

  CREATE TABLE changes (
    id TEXT PRIMARY KEY,
    prompt_id TEXT REFERENCES prompts (id),
    step_id TEXT REFERENCES steps (id),
    session_id TEXT NOT NULL,
    tool_use_id TEXT NOT NULL,
    file TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('created', 'modified')),
    out_of_scope INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE permission_requests (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    input TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  ) STRICT;

  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    prompt_id TEXT,
    step_id TEXT,
    kind TEXT NOT NULL,
    detail TEXT,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE engine_heartbeat (
    pid INTEGER PRIMARY KEY,
    updated_at INTEGER NOT NULL
  ) STRICT;
  `,
];
