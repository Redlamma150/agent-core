CREATE TABLE IF NOT EXISTS projects (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,
  repo_path    TEXT NOT NULL,
  context_file TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agent_templates (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  role          TEXT NOT NULL UNIQUE,
  prompt_path   TEXT NOT NULL,
  default_model TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tasks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id    INTEGER NOT NULL REFERENCES projects(id),
  description   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'received'
                CHECK (status IN ('received','planning','in_progress','awaiting_approval','merged','blocked','stopped')),
  branch        TEXT,
  base_branch   TEXT,
  failures      INTEGER NOT NULL DEFAULT 0,
  escalations   INTEGER NOT NULL DEFAULT 0,
  tokens_used   INTEGER NOT NULL DEFAULT 0,
  flagged       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS steps (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL REFERENCES tasks(id),
  agent       TEXT NOT NULL,
  status      TEXT NOT NULL,
  from_status TEXT,
  to_status   TEXT,
  summary     TEXT,
  handoff     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS approvals (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id       INTEGER NOT NULL REFERENCES tasks(id),
  request_text  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reminders_sent INTEGER NOT NULL DEFAULT 0,
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at   TEXT
);

CREATE TABLE IF NOT EXISTS llm_calls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id       INTEGER REFERENCES tasks(id),
  step_id       INTEGER REFERENCES steps(id),
  agent         TEXT NOT NULL,
  model         TEXT NOT NULL,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  valid_output  INTEGER NOT NULL DEFAULT 1,
  escalated     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_steps_task ON steps(task_id);
CREATE INDEX IF NOT EXISTS idx_approvals_task ON approvals(task_id, status);
CREATE INDEX IF NOT EXISTS idx_llm_calls_task ON llm_calls(task_id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id),
  agent      TEXT NOT NULL,
  tool       TEXT NOT NULL,
  target     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_task ON activity(task_id, id);

CREATE TABLE IF NOT EXISTS attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id),
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  path       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quota_windows (
  kind       TEXT PRIMARY KEY CHECK (kind IN ('five_hour','seven_day')),
  percent    REAL NOT NULL,
  resets_at  TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chat_media (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  path       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- M28: the team. Each agent is a member with a title and a place in the org chart (Paperclip-style).
CREATE TABLE IF NOT EXISTS agents (
  role        TEXT PRIMARY KEY CHECK (role IN ('planner','builder','tester','red_team','operator')),
  name        TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  reports_to  TEXT REFERENCES agents(role),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','planned')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- M29: goals. A goal holds tasks from any project (tasks.goal_id, added in db/index.ts) and is closed only by the owner.
CREATE TABLE IF NOT EXISTS goals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  success    TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','achieved','archived')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- M30: a conversation on each task (owner and agents), Paperclip-style. Subtasks link to their parent
-- through tasks.split_parent_id (added in db/index.ts).
CREATE TABLE IF NOT EXISTS task_comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id),
  author     TEXT NOT NULL CHECK (author IN ('owner','operator','planner','builder','tester','red_team','system')),
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_comments_task ON task_comments(task_id, id);

-- M32: routines, Paperclip-style recurring work. Each run creates an ordinary task.
CREATE TABLE IF NOT EXISTS routines (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL REFERENCES projects(id),
  description  TEXT NOT NULL,
  cadence      TEXT NOT NULL CHECK (cadence IN ('hourly','daily','weekly')),
  at_time      TEXT,
  weekday      INTEGER CHECK (weekday BETWEEN 0 AND 6),
  every_hours  INTEGER CHECK (every_hours BETWEEN 1 AND 24),
  goal_id      INTEGER REFERENCES goals(id),
  flagged      INTEGER NOT NULL DEFAULT 0,
  enabled      INTEGER NOT NULL DEFAULT 1,
  next_run_at  TEXT NOT NULL,
  last_run_at  TEXT,
  last_task_id INTEGER REFERENCES tasks(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- M35: push tokens of the store app (iPhone and Android), sent through Firebase Cloud Messaging.
CREATE TABLE IF NOT EXISTS native_push_tokens (
  token      TEXT PRIMARY KEY,
  platform   TEXT NOT NULL CHECK (platform IN ('ios','android')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
