import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

export type TestUser = { id: string; email: string };

const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../supabase/migrations", import.meta.url),
);

const FAKE_SUPABASE_TABLES = `
create schema if not exists auth;
create table auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz
);

create schema if not exists storage;
create table storage.buckets (
  id text primary key,
  name text,
  public boolean,
  file_size_limit bigint,
  allowed_mime_types text[]
);
`;

// Roles are instance-level: created once per PGlite, never replayed on
// reset (a second `create role` would fail).
const FAKE_SUPABASE_ROLES = `
create role anon nologin;
create role authenticated nologin;
`;

/** Minimal stand-ins for the Supabase auth/storage schemas and API roles. */
export const FAKE_SUPABASE_SETUP = `${FAKE_SUPABASE_TABLES}
${FAKE_SUPABASE_ROLES}`;

export type Db = PGlite;

/** Numeric-aware sort applies zero-padded prefixes (0002 before 0010) and
 *  timestamp prefixes in application order. */
async function readMigrations(migrationsDir: string): Promise<string[]> {
  const files = (await readdir(migrationsDir))
    .filter((name) => name.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (files.length === 0) {
    throw new Error(`No migrations found in ${migrationsDir}`);
  }
  return Promise.all(
    files.map((file) => readFile(join(migrationsDir, file), "utf-8")),
  );
}

async function applyMigrations(db: Db, migrations: string[]): Promise<void> {
  for (const sql of migrations) {
    await db.exec(sql);
  }
}

async function bootFreshDb(migrationsDir: string): Promise<Db> {
  const db = new PGlite();
  await db.exec(FAKE_SUPABASE_SETUP);
  await applyMigrations(db, await readMigrations(migrationsDir));
  return db;
}

// One PGlite per worker process; createDb() resets it to a freshly-migrated
// empty database instead of paying a full WASM boot per call.
let shared: { db: Db; migrations: string[] } | null = null;

async function resetSharedDb(db: Db, migrations: string[]): Promise<void> {
  // A failed test can die inside an open transaction; no-op otherwise.
  await db.exec("rollback");
  await db.exec(`
    drop schema if exists public cascade;
    create schema public;
    drop schema if exists auth cascade;
    drop schema if exists storage cascade;
  `);
  await db.exec(FAKE_SUPABASE_TABLES);
  await applyMigrations(db, migrations);
}

export async function createDb({
  migrationsDir = MIGRATIONS_DIR,
}: { migrationsDir?: string } = {}): Promise<Db> {
  if (migrationsDir !== MIGRATIONS_DIR) {
    return bootFreshDb(migrationsDir);
  }
  if (!shared) {
    const db = new PGlite();
    await db.exec(FAKE_SUPABASE_SETUP);
    const migrations = await readMigrations(migrationsDir);
    await applyMigrations(db, migrations);
    shared = { db, migrations };
  } else {
    await resetSharedDb(shared.db, shared.migrations);
  }
  return shared.db;
}

/** Runs SQL as the database owner, primarily for seeding and app queries. */
export async function exec(
  db: Db,
  sql: string,
  params: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  const result = await db.query(sql, params);
  return result.rows as Record<string, unknown>[];
}

/** Runs one statement as the authenticated API role to check database grants. */
export async function execAs(
  db: Db,
  _user: TestUser,
  sql: string,
  params: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    const result = await db.query(sql, params);
    await db.query("commit");
    return result.rows as Record<string, unknown>[];
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** Like execAs, but returns the error instead of throwing, for assertions. */
export async function attemptAs(
  db: Db,
  user: TestUser,
  sql: string,
  params: unknown[] = [],
): Promise<{ message: string } | null> {
  try {
    await execAs(db, user, sql, params);
    return null;
  } catch (error) {
    return { message: String((error as Error).message) };
  }
}

/** Database-owner attempt that returns the error, for assertions. */
export async function attempt(
  db: Db,
  sql: string,
  params: unknown[] = [],
): Promise<{ message: string } | null> {
  try {
    await exec(db, sql, params);
    return null;
  } catch (error) {
    return { message: String((error as Error).message) };
  }
}

export async function makeUser(db: Db, email: string): Promise<TestUser> {
  const normalized = email.trim().toLowerCase();
  const id = crypto.randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [
    id,
    normalized,
  ]);
  return { id, email: normalized };
}

export async function seedTalk(
  db: Db,
  name: string,
  rosterEmails: string[],
  createdBy?: string,
): Promise<string> {
  const talkId = crypto.randomUUID();
  if (createdBy) {
    await db.query(
      "insert into public.talks (id, name, created_by) values ($1, $2, $3)",
      [talkId, name, createdBy],
    );
  } else {
    await db.query("insert into public.talks (id, name) values ($1, $2)", [
      talkId,
      name,
    ]);
  }
  for (const email of rosterEmails) {
    const normalized = email.trim().toLowerCase();
    const existingUsers = await exec(
      db,
      "select id from public.app_users where email = $1 limit 1",
      [normalized],
    );
    const userId = existingUsers[0]?.id ?? (await makeUser(db, normalized)).id;
    await db.query(
      "insert into public.talk_roster (talk_id, user_id) values ($1, $2)",
      [talkId, userId],
    );
  }
  return talkId;
}

export async function seedPoll(
  db: Db,
  talkId: string,
  opts: { identifiable?: boolean; options?: string[] } = {},
): Promise<{ pollId: string; optionIds: string[] }> {
  const pollId = crypto.randomUUID();
  await db.query(
    "insert into public.activities (id, type) values ($1, 'poll')",
    [pollId],
  );
  await db.query(
    "insert into public.talk_activities (talk_id, activity_id, status) values ($1, $2, 'ready')",
    [talkId, pollId],
  );
  await db.query(
    "insert into public.polls (activity_id, question, results_identifiable) values ($1, $2, $3)",
    [pollId, "Which framework wins?", opts.identifiable ?? false],
  );
  const optionIds: string[] = [];
  for (const [position, label] of (
    opts.options ?? ["LangGraph", "CrewAI"]
  ).entries()) {
    const optionId = crypto.randomUUID();
    await db.query(
      "insert into public.poll_options (id, poll_id, label, position) values ($1, $2, $3, $4)",
      [optionId, pollId, label, position],
    );
    optionIds.push(optionId);
  }
  return { pollId, optionIds };
}

export async function seedQuiz(
  db: Db,
  talkId: string,
  opts: {
    identifiable?: boolean;
    options?: string[];
    correctIndex?: number;
  } = {},
): Promise<{ quizId: string; optionIds: string[] }> {
  const quizId = crypto.randomUUID();
  await db.query(
    "insert into public.activities (id, type) values ($1, 'quiz')",
    [quizId],
  );
  await db.query(
    "insert into public.talk_activities (talk_id, activity_id, status) values ($1, $2, 'ready')",
    [talkId, quizId],
  );
  await db.query(
    "insert into public.quizzes (activity_id, question, results_identifiable) values ($1, $2, $3)",
    [quizId, "Which framework is correct?", opts.identifiable ?? false],
  );
  const optionIds: string[] = [];
  const correctIndex = opts.correctIndex ?? 0;
  for (const [position, label] of (
    opts.options ?? ["LangGraph", "CrewAI"]
  ).entries()) {
    const optionId = crypto.randomUUID();
    await db.query(
      "insert into public.quiz_options (id, quiz_id, label, position, is_correct) values ($1, $2, $3, $4, $5)",
      [optionId, quizId, label, position, position === correctIndex],
    );
    optionIds.push(optionId);
  }
  return { quizId, optionIds };
}

export async function seedTextActivity(
  db: Db,
  talkId: string,
  opts: {
    status?: "ready" | "active" | "locked" | "closed";
    identifiable?: boolean;
    prompt?: string;
    criteria?: string;
  } = {},
): Promise<string> {
  const activityId = crypto.randomUUID();
  await db.query(
    "insert into public.activities (id, type) values ($1, 'text')",
    [activityId],
  );
  await db.query(
    "insert into public.talk_activities (talk_id, activity_id, status) values ($1, $2, $3)",
    [talkId, activityId, opts.status ?? "ready"],
  );
  await db.query(
    "insert into public.text_activities (activity_id, prompt, criteria, results_identifiable) values ($1, $2, $3, $4)",
    [
      activityId,
      opts.prompt ?? "What is the best next step?",
      opts.criteria ?? "Most actionable",
      opts.identifiable ?? false,
    ],
  );
  return activityId;
}

export async function seedCloudActivity(
  db: Db,
  talkId: string,
  opts: {
    status?: "ready" | "active" | "closed";
    prompt?: string;
  } = {},
): Promise<string> {
  const activityId = crypto.randomUUID();
  await db.query(
    "insert into public.activities (id, type) values ($1, 'cloud')",
    [activityId],
  );
  await db.query(
    "insert into public.talk_activities (talk_id, activity_id, status) values ($1, $2, $3)",
    [talkId, activityId, opts.status ?? "ready"],
  );
  await db.query(
    "insert into public.cloud_activities (activity_id, prompt) values ($1, $2)",
    [activityId, opts.prompt ?? "What should we improve next?"],
  );
  return activityId;
}

/** Assigns a definition to another talk as a fresh ready instance. */
export async function assignActivity(
  db: Db,
  talkId: string,
  activityId: string,
): Promise<string> {
  const result = await exec(
    db,
    "insert into public.talk_activities (talk_id, activity_id, status) values ($1, $2, 'ready') returning id",
    [talkId, activityId],
  );
  return String(result[0].id);
}

/** The instance id of a definition's seeded assignment. */
export async function getInstanceId(
  db: Db,
  activityId: string,
): Promise<string> {
  const rows = await exec(
    db,
    "select id from public.talk_activities where activity_id = $1 limit 1",
    [activityId],
  );
  return String(rows[0]?.id);
}

/** Places an activity's instance in the gap after `afterSlide`. */
export async function placeActivity(
  db: Db,
  activityId: string,
  afterSlide: number,
  position = 0,
): Promise<void> {
  await db.query(
    `update public.talk_activities
     set after_slide = $2, position = $3
     where activity_id = $1`,
    [activityId, afterSlide, position],
  );
}

export async function setStatus(
  db: Db,
  activityId: string,
  status: "ready" | "active" | "locked" | "closed",
): Promise<void> {
  // The lifecycle trigger only allows ready -> active -> locked -> closed.
  // Tests routinely jump straight to a later state, so walk the path.
  if (status === "locked" || status === "closed") {
    await db.query(
      `update public.talk_activities
       set status = 'active', launched_at = coalesce(launched_at, now())
       where activity_id = $1 and status = 'ready'`,
      [activityId],
    );
  }
  const now = new Date().toISOString();
  await db.query(
    `update public.talk_activities
     set status = $1,
         launched_at = case when $1 = 'active' then $2 else launched_at end,
         closed_at = case when $1 = 'closed' then $2 else closed_at end
     where activity_id = $3`,
    [status, now, activityId],
  );
}
