import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, test } from "vitest";

import { exec, FAKE_SUPABASE_SETUP, type Db } from "./harness";

const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../supabase/migrations", import.meta.url),
);

async function migrationFiles(): Promise<string[]> {
  return (await readdir(MIGRATIONS_DIR))
    .filter((name) => name.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/**
 * Boots a database with a chosen prefix of the migrations applied — the
 * harness's createDb always applies everything, but upgrades must be tested
 * against the *previous* schema with real data in it.
 */
async function createDbWithMigrations(
  shouldApply: (name: string) => boolean,
): Promise<Db> {
  const db = new PGlite();
  await db.exec(FAKE_SUPABASE_SETUP);
  for (const name of await migrationFiles()) {
    if (shouldApply(name)) {
      await db.exec(await readFile(join(MIGRATIONS_DIR, name), "utf-8"));
    }
  }
  return db;
}

describe("0010 upgrade on existing data", () => {
  test("backfills owners, instances, placements, and results without tripping the old guards", async () => {
    const db = await createDbWithMigrations((name) => !name.startsWith("0010"));

    // Pre-upgrade data: a talk with activities in every status, deck
    // placements, votes, answers, and a published ranking. The closed rows
    // are the point — at HEAD their triggers freeze updates, and the
    // migration's backfills must not trip them.
    const ownerId = crypto.randomUUID();
    const memberId = crypto.randomUUID();
    await db.query(
      "insert into auth.users (id, email) values ($1, 'owner@example.com')",
      [ownerId],
    );
    await db.query(
      "insert into auth.users (id, email) values ($1, 'member@example.com')",
      [memberId],
    );
    await db.query(
      "update public.app_users set role = 'presenter' where id = $1",
      [ownerId],
    );
    const talkId = crypto.randomUUID();
    await db.query(
      "insert into public.talks (id, name, created_by) values ($1, 'Talk', $2)",
      [talkId, ownerId],
    );

    const readyPoll = crypto.randomUUID();
    const closedPoll = crypto.randomUUID();
    const activeQuiz = crypto.randomUUID();
    const closedText = crypto.randomUUID();
    await db.query(
      "insert into public.activities (id, talk_id, type, status) values ($1, $2, 'poll', 'ready')",
      [readyPoll, talkId],
    );
    await db.query(
      `insert into public.activities (id, talk_id, type, status, closed_at)
       values ($1, $2, 'poll', 'closed', now())`,
      [closedPoll, talkId],
    );
    await db.query(
      "insert into public.activities (id, talk_id, type, status) values ($1, $2, 'text', 'active')",
      [closedText, talkId],
    );
    await db.query(
      "insert into public.text_activities (activity_id, prompt, criteria) values ($1, 'P?', 'C?')",
      [closedText],
    );
    // The pre-upgrade guard only accepts answers while active, so seed the
    // answer and run first, then close the activity.
    const answerId = crypto.randomUUID();
    await db.query(
      "insert into public.text_answers (id, activity_id, user_id, body) values ($1, $2, $3, 'A')",
      [answerId, closedText, memberId],
    );
    await db.query(
      `insert into public.text_ranking_runs
         (activity_id, status, prompt_version, criteria_snapshot, answer_count,
          finished_at, published_at)
       values ($1, 'succeeded', 'v1', 'C?', 1, now(), now())`,
      [closedText],
    );
    await db.query(
      `update public.activities set status = 'closed', closed_at = now()
       where id = $1`,
      [closedText],
    );
    // The one-live rule at HEAD forbids two active activities, so the quiz
    // only goes live once the text activity has closed.
    await db.query(
      "insert into public.activities (id, talk_id, type, status) values ($1, $2, 'quiz', 'active')",
      [activeQuiz, talkId],
    );

    await db.query(
      "insert into public.polls (activity_id, question, results_identifiable) values ($1, 'Q?', true), ($2, 'Closed?', false)",
      [readyPoll, closedPoll],
    );
    for (const [pollId, label, position] of [
      [readyPoll, "A", 0],
      [readyPoll, "B", 1],
      [closedPoll, "A", 0],
      [closedPoll, "B", 1],
    ] as const) {
      await db.query(
        "insert into public.poll_options (poll_id, label, position) values ($1, $2, $3)",
        [pollId, label, position],
      );
    }
    const closedOptionRows = await exec(
      db,
      "select id from public.poll_options where poll_id = $1 order by position",
      [closedPoll],
    );
    const closedOptionId = String(closedOptionRows[0]?.id);
    await db.query(
      "insert into public.poll_votes (poll_id, user_id, option_id) values ($1, $2, $3)",
      [closedPoll, memberId, closedOptionId],
    );

    await db.query(
      `insert into public.talk_deck_activities (activity_id, after_slide, position)
       values ($1, 3, 0)`,
      [readyPoll],
    );

    // The upgrade itself. Before the fix this raised
    // "closed activities are immutable" on the owner backfill.
    const upgrade = await readFile(
      join(MIGRATIONS_DIR, "0010_activity_instances.sql"),
      "utf-8",
    );
    await expect(db.exec(upgrade)).resolves.toBeDefined();

    // Ownership followed the talk creator.
    const owners = await exec(
      db,
      "select owner_user_id from public.activities",
    );
    expect(owners).toHaveLength(4);
    expect(owners.every((row) => row.owner_user_id === ownerId)).toBe(true);

    // One instance per activity, statuses and placements carried over.
    const instances = await exec(
      db,
      `select id, activity_id, status, after_slide, position
       from public.talk_activities order by activity_id`,
    );
    expect(instances).toHaveLength(4);
    expect(
      instances.find((row) => row.activity_id === closedPoll),
    ).toMatchObject({ status: "closed", after_slide: null });
    expect(
      instances.find((row) => row.activity_id === activeQuiz),
    ).toMatchObject({ status: "active" });
    expect(
      instances.find((row) => row.activity_id === readyPoll),
    ).toMatchObject({ status: "ready", after_slide: 3, position: 0 });

    // Votes and counts now hang off the closed poll's instance, and the old
    // definition-side columns are gone.
    const voteRows = await exec(
      db,
      `select pv.instance_id, pvc.votes
       from public.poll_votes pv
       join public.talk_activities ta on ta.id = pv.instance_id
       left join public.poll_vote_counts pvc
         on pvc.instance_id = pv.instance_id and pvc.option_id = pv.option_id
       where pv.poll_id = $1`,
      [closedPoll],
    );
    expect(voteRows).toHaveLength(1);
    expect(Number(voteRows[0]?.votes)).toBe(1);
    expect(voteRows[0]?.instance_id).toBe(
      instances.find((row) => row.activity_id === closedPoll)?.id,
    );

    const answers = await exec(
      db,
      "select instance_id from public.text_answers where id = $1",
      [answerId],
    );
    expect(answers[0]?.instance_id).toBe(
      instances.find((row) => row.activity_id === closedText)?.id,
    );

    const legacyColumns = await exec(
      db,
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'activities'
         and column_name in ('talk_id', 'status', 'launched_at', 'closed_at')`,
    );
    expect(legacyColumns).toEqual([]);

    // The upgraded database still enforces its rules.
    await expect(
      db.query("delete from public.talk_activities where activity_id = $1", [
        closedPoll,
      ]),
    ).rejects.toThrow(/started activities cannot be removed/);

    await expect(
      db.query("delete from public.activities where id = $1", [closedPoll]),
    ).rejects.toThrow(/cannot be deleted/);
  });
});
