/**
 * Each entry upgrades the database by one version (`PRAGMA user_version`).
 * Never edit an entry that has been released: append a new one.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE prompts (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    text TEXT NOT NULL,
    session_id TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('app', 'terminal')),
    status TEXT NOT NULL,
    answer TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    -- Grows with every change to the prompt or to anything that belongs to it.
    touched INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX prompts_by_session ON prompts (session_id, number);
  CREATE INDEX prompts_by_touched ON prompts (touched);

  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    prompt_id TEXT NOT NULL REFERENCES prompts (id),
    revision INTEGER NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL,
    feedback TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    -- When Claude learned about the decision.
    delivered_at INTEGER,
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
    UNIQUE (plan_id, ordinal)
  ) STRICT;
  CREATE INDEX steps_by_prompt ON steps (prompt_id);

  CREATE TABLE step_deps (
    step_id TEXT NOT NULL REFERENCES steps (id),
    depends_on_id TEXT NOT NULL REFERENCES steps (id),
    PRIMARY KEY (step_id, depends_on_id)
  ) STRICT;

  CREATE TABLE criteria (
    id TEXT PRIMARY KEY,
    step_id TEXT NOT NULL REFERENCES steps (id),
    text TEXT NOT NULL,
    -- NULL until Claude reports on it.
    met INTEGER,
    evidence TEXT
  ) STRICT;
  CREATE INDEX criteria_by_step ON criteria (step_id);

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
    tool_use_id TEXT,
    file TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('created', 'modified', 'deleted')),
    patch TEXT,
    added INTEGER,
    removed INTEGER,
    out_of_scope INTEGER NOT NULL,
    reviewed_at INTEGER,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX changes_by_prompt ON changes (prompt_id);
  CREATE INDEX changes_by_file ON changes (file);

  CREATE TABLE change_contents (
    change_id TEXT PRIMARY KEY REFERENCES changes (id),
    before BLOB,
    after BLOB,
    skipped_reason TEXT
  ) STRICT;

  -- State of the files before a tool runs. Deleted when the tool's changes are recorded.
  CREATE TABLE snapshots (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    step_id TEXT REFERENCES steps (id),
    last_change INTEGER NOT NULL,
    state BLOB NOT NULL
  ) STRICT;
  CREATE INDEX snapshots_by_session ON snapshots (session_id);

  CREATE TABLE permission_requests (
    id TEXT PRIMARY KEY,
    prompt_id TEXT REFERENCES prompts (id),
    session_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    input TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  ) STRICT;
  CREATE INDEX permission_requests_by_prompt ON permission_requests (prompt_id);

  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    prompt_id TEXT,
    step_id TEXT,
    kind TEXT NOT NULL,
    detail TEXT,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX events_by_prompt ON events (prompt_id, kind);

  CREATE TABLE engine_heartbeat (
    pid INTEGER PRIMARY KEY,
    updated_at INTEGER NOT NULL
  ) STRICT;
  ${touchTriggers()}
  `,
  `
  -- 1 when the prompt came from the history of the repository: nobody approved it here.
  ALTER TABLE prompts ADD COLUMN imported INTEGER NOT NULL DEFAULT 0;
  -- \`touched\` when the prompt was last written to the history. 0 keeps it out, NULL is undecided.
  ALTER TABLE prompts ADD COLUMN exported INTEGER;
  `,
  `
  -- When the user put the file back as it was before the change.
  ALTER TABLE changes ADD COLUMN undone_at INTEGER;
  -- When Claude learned about it.
  ALTER TABLE changes ADD COLUMN undo_delivered_at INTEGER;
  -- Type and permissions of the file, as in \`stat\`. NULL when they are not known.
  ALTER TABLE change_contents ADD COLUMN before_mode INTEGER;
  ALTER TABLE change_contents ADD COLUMN after_mode INTEGER;
  `,
];

/** Any process may write; the triggers let the engine find out which prompts changed. */
function touchTriggers(): string {
  const touch = (promptId: string) =>
    `UPDATE prompts SET touched = (SELECT max(touched) + 1 FROM prompts) WHERE id = ${promptId};`;
  const triggers = [
    `CREATE TRIGGER prompts_added AFTER INSERT ON prompts BEGIN ${touch("NEW.id")} END;`,
    `CREATE TRIGGER prompts_changed AFTER UPDATE OF status, answer, session_id, finished_at ON prompts
     BEGIN ${touch("NEW.id")} END;`,
    `CREATE TRIGGER criteria_changed AFTER UPDATE ON criteria
     BEGIN ${touch("(SELECT prompt_id FROM steps WHERE id = NEW.step_id)")} END;`,
  ];
  for (const table of ["plans", "steps", "changes", "permission_requests"]) {
    for (const action of ["INSERT", "UPDATE"]) {
      triggers.push(
        `CREATE TRIGGER ${table}_${action.toLowerCase()} AFTER ${action} ON ${table}
         BEGIN ${touch("NEW.prompt_id")} END;`,
      );
    }
  }
  return triggers.join("\n");
}
