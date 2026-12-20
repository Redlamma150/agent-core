import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export type Db = Database.Database;

const schemaPath = fileURLToPath(new URL("./schema.sql", import.meta.url));

/** Opens the database, creating the file, its directory and all tables on first run. */
export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(readFileSync(schemaPath, "utf8"));
  ensureColumn(db, "tasks", "flagged", "INTEGER NOT NULL DEFAULT 0"); // added in M5; CREATE IF NOT EXISTS skips existing tables
  ensureColumn(db, "tasks", "base_branch", "TEXT");
  ensureColumn(db, "tasks", "title", "TEXT"); // added in M8
  ensureColumn(db, "tasks", "archived_at", "TEXT");
  ensureColumn(db, "tasks", "deleted_at", "TEXT");
  ensureColumn(db, "tasks", "token_extra", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "projects", "test_command", "TEXT");
  ensureColumn(db, "projects", "dev_command", "TEXT"); // M24: starts the project for a test environment, run in a shell; set from the computer only
  ensureColumn(db, "tasks", "reverted_at", "TEXT"); // M17
  ensureColumn(db, "tasks", "review_plan", "INTEGER NOT NULL DEFAULT 0"); // M26: ask the owner to approve the plan before building
  ensureColumn(db, "approvals", "kind", "TEXT NOT NULL DEFAULT 'work'"); // 'plan' or 'work'
  ensureColumn(db, "tasks", "parent_task_id", "INTEGER"); // M23: the merged task this one continues
  ensureColumn(db, "tasks", "pause_reason", "TEXT"); // M22: 'quota' while a task waits for the subscription to come back
  ensureColumn(db, "tasks", "scheduled_for", "TEXT"); // M20: UTC time a scheduled task should start
  ensureColumn(db, "tasks", "revert_commit", "TEXT");
  ensureColumn(db, "attachments", "kind", "TEXT NOT NULL DEFAULT 'upload'"); // M16: 'screenshot' for pictures the core took itself
  ensureColumn(db, "tasks", "goal_id", "INTEGER REFERENCES goals(id)"); // M29
  ensureColumn(db, "tasks", "split_parent_id", "INTEGER REFERENCES tasks(id)"); // M30: the task this one is a subtask of
  db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_goal ON tasks(goal_id)"); // here and not in schema.sql: the column must exist first
  return db;
}

function ensureColumn(db: Db, table: string, column: string, ddl: string): void {
  const cols = db.pragma(`table_info(${table})`) as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
