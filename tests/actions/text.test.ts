import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { Db } from "@/db";
import * as schema from "@/db/schema";
import type { TalkRow } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/auth";
import type { TalkAccess } from "@/lib/talks/membership";

const mocks = vi.hoisted(() => ({
  db: undefined as unknown,
  pglite: undefined as unknown,
  getSessionUser: vi.fn(),
  requireTalkManager: vi.fn(),
  resolveTalkAttendee: vi.fn(),
  generate: vi.fn(),
  updateTag: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
  logServerError: vi.fn(),
  publishActivityStatusChanged: vi.fn(),
  publishActivityResultsChanged: vi.fn(),
}));

vi.mock("@/db", () => ({ getDb: () => mocks.db }));
vi.mock("@/lib/auth/auth", () => ({ getSessionUser: mocks.getSessionUser }));
vi.mock("@/lib/talks/membership", () => ({
  requireTalkManager: mocks.requireTalkManager,
  resolveTalkAttendee: mocks.resolveTalkAttendee,
}));
vi.mock("@/lib/activities/text-ranking", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/activities/text-ranking")>();
  return { ...actual, generateRankingWithGateway: mocks.generate };
});
vi.mock("next/cache", () => ({
  updateTag: mocks.updateTag,
  revalidatePath: mocks.revalidatePath,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/platform/server-log", () => ({
  logServerError: mocks.logServerError,
  logServerWarning: vi.fn(),
}));
vi.mock("@/lib/platform/live-event-bus", () => ({
  publishActivityStatusChanged: mocks.publishActivityStatusChanged,
  publishActivityResultsChanged: mocks.publishActivityResultsChanged,
}));

import {
  createTextActivityAction,
  publishTextUnrankedAction,
  rankTextActivityAction,
  submitTextAnswerAction,
} from "@/actions/text";
import {
  createDb,
  exec,
  makeUser,
  seedTalk,
  seedTextActivity,
} from "../db/harness";

type Setup = {
  pglite: Awaited<ReturnType<typeof createDb>>;
  db: Db;
  talkId: string;
  activityId: string;
  member: { id: string; email: string };
  other: { id: string; email: string };
  memberAccess: TalkAccess;
};

async function setup(
  status: "ready" | "active" | "locked" | "closed" = "active",
) {
  const pglite = await createDb();
  const db = drizzle(pglite, { schema }) as unknown as Db;
  mocks.db = db;
  mocks.pglite = pglite;

  const owner = await makeUser(pglite, "owner@example.com");
  const member = await makeUser(pglite, "member@example.com");
  const other = await makeUser(pglite, "other@example.com");
  const talkId = await seedTalk(
    pglite,
    "Talk",
    [member.email, other.email],
    owner.id,
  );
  const activityId = await seedTextActivity(pglite, talkId, { status });

  const talk = { id: talkId } as TalkRow;
  const memberViewer: SessionUser = {
    id: member.id,
    email: member.email,
    role: "attendee",
  };
  const managerViewer: SessionUser = {
    id: owner.id,
    email: owner.email,
    role: "presenter",
  };

  mocks.getSessionUser.mockResolvedValue(memberViewer);
  mocks.resolveTalkAttendee.mockResolvedValue({
    kind: "member",
    user: memberViewer,
  });
  mocks.requireTalkManager.mockResolvedValue({
    ok: true,
    user: managerViewer,
    talk,
    access: "presenter",
  });

  return {
    pglite,
    db,
    talkId,
    activityId,
    member,
    other,
    memberAccess: { user: memberViewer, talk, access: "member" },
  } satisfies Setup;
}

async function addAnswer(
  f: Setup,
  user: { id: string; email: string },
  body: string,
): Promise<string> {
  const id = crypto.randomUUID();
  await f.pglite.query(
    `insert into public.text_answers (id, instance_id, activity_id, user_id, body)
     values ($1, (select id from public.talk_activities where activity_id = $2 limit 1), $2, $3, $4)`,
    [id, f.activityId, user.id, body],
  );
  return id;
}

/** Answers are numbered in submission order: `first` is answer 1, `second` is answer 2. */
function validOutput() {
  return {
    ranked: [
      { n: 1, score: 92, rationale: "Concrete and small." },
      { n: 2, score: 70 },
    ],
    dropped: [],
    summary: "Start small.",
  };
}

/** Structurally valid JSON that names an answer the model was never given. */
function invalidOutput() {
  return { ...validOutput(), ranked: [{ n: 9, score: 90 }] };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redirect.mockReturnValue(undefined);
  mocks.generate.mockReset();
});

describe("createTextActivityAction", () => {
  test("creates the activity and its text configuration", async () => {
    const pglite = await createDb();
    const db = drizzle(pglite, { schema }) as unknown as Db;
    mocks.db = db;
    const owner = await makeUser(pglite, "owner@example.com");
    const talkId = await seedTalk(pglite, "Talk", [], owner.id);
    mocks.requireTalkManager.mockResolvedValue({
      ok: true,
      user: { id: owner.id, email: owner.email, role: "presenter" },
      talk: { id: talkId },
      access: "presenter",
    });

    const form = new FormData();
    form.set("prompt", "  What should we ship next?  ");
    form.set("criteria", "  Most actionable  ");
    form.set("resultsIdentifiable", "on");

    await createTextActivityAction(talkId, { ok: true }, form);

    const rows = await pglite.query(
      `select a.id, a.type, ta.status, t.prompt, t.criteria, t.results_identifiable
       from public.activities a
       join public.talk_activities ta on ta.activity_id = a.id
       join public.text_activities t on t.activity_id = a.id
       where ta.talk_id = $1`,
      [talkId],
    );
    expect(rows.rows[0]).toMatchObject({
      type: "text",
      status: "ready",
      prompt: "What should we ship next?",
      criteria: "Most actionable",
      results_identifiable: true,
    });
    expect(mocks.redirect).toHaveBeenCalledWith(
      `/talks/${talkId}/activities/${(rows.rows[0] as { id: string }).id}`,
    );
  });
});

describe("submitTextAnswerAction", () => {
  test("stores one answer and returns the talk id", async () => {
    const f = await setup();

    const result = await submitTextAnswerAction(
      f.talkId,
      f.activityId,
      "  Ship the small thing.  ",
    );

    const rows = await f.pglite.query(
      "select user_id, body from public.text_answers where activity_id = $1",
      [f.activityId],
    );
    expect(result).toEqual({ ok: true, talkId: f.talkId });
    expect(rows.rows[0]).toEqual({
      user_id: f.member.id,
      body: "Ship the small thing.",
    });
    expect(mocks.publishActivityResultsChanged).toHaveBeenCalledWith(
      f.talkId,
      f.activityId,
    );
  });

  test("refuses an answer once the activity is locked", async () => {
    const f = await setup("locked");

    const result = await submitTextAnswerAction(
      f.talkId,
      f.activityId,
      "Too late",
    );

    expect(result).toEqual({
      ok: false,
      errorKey: "errors.text.notAccepting",
    });
  });

  test("refuses a second answer from the same attendee", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "First answer");

    const result = await submitTextAnswerAction(
      f.talkId,
      f.activityId,
      "Second answer",
    );

    expect(result).toEqual({
      ok: false,
      errorKey: "errors.text.alreadyAnswered",
    });
  });
});

describe("rankTextActivityAction", () => {
  test("locks, ranks, and closes atomically", async () => {
    const f = await setup();
    const first = await addAnswer(f, f.member, "Ship the small thing.");
    const second = await addAnswer(f, f.other, "Talk to users first.");
    mocks.generate.mockResolvedValue({
      output: validOutput(),
    });

    const result = await rankTextActivityAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );
    const runs = await exec(
      f.pglite,
      "select status, published_at, summary from public.text_ranking_runs where activity_id = $1",
      [f.activityId],
    );
    const rankings = await f.pglite.query(
      "select answer_id, rank, score from public.text_rankings order by rank",
      [],
    );

    expect(result).toEqual({ ok: true });
    expect(activity.rows[0]).toEqual({ status: "closed" });
    expect(runs[0]).toMatchObject({
      status: "succeeded",
      summary: "Start small.",
    });
    expect(runs[0]?.published_at).not.toBeNull();
    expect(rankings.rows).toEqual([
      { answer_id: first, rank: 1, score: 92 },
      { answer_id: second, rank: 2, score: 70 },
    ]);
    expect(mocks.publishActivityStatusChanged).toHaveBeenCalledWith(f.talkId, {
      activityId: f.activityId,
    });
  });

  test("asks the model for Spanish output when the locale is Spanish", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "Ship the small thing.");
    await addAnswer(f, f.other, "Talk to users first.");
    mocks.generate.mockResolvedValue({
      output: validOutput(),
    });

    const result = await rankTextActivityAction(f.talkId, f.activityId, "es");

    expect(result).toEqual({ ok: true });
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    const { system } = mocks.generate.mock.calls[0][0];
    expect(system).toContain("in Spanish");
  });

  test("ranks guest answers alongside member answers", async () => {
    const f = await setup();
    const first = await addAnswer(f, f.member, "Ship the small thing.");
    const guestId = crypto.randomUUID();
    await f.pglite.query(
      `insert into public.talk_guests
         (id, talk_id, username, username_normalized, token_hash)
       values ($1, $2, 'Sam', 'sam', 'hash')`,
      [guestId, f.talkId],
    );
    const second = crypto.randomUUID();
    await f.pglite.query(
      `insert into public.text_answers (id, instance_id, activity_id, guest_id, body)
       values ($1, (select id from public.talk_activities where activity_id = $2 limit 1), $2, $3, 'Guest idea')`,
      [second, f.activityId, guestId],
    );
    mocks.generate.mockResolvedValue({
      output: validOutput(),
    });

    const result = await rankTextActivityAction(f.talkId, f.activityId);

    const rankings = await f.pglite.query(
      "select answer_id from public.text_rankings order by rank",
      [],
    );

    expect(result).toEqual({ ok: true });
    expect(rankings.rows).toEqual([
      { answer_id: first },
      { answer_id: second },
    ]);
  });

  test("leaves the activity locked when the model fails", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "Ship the small thing.");
    mocks.generate.mockRejectedValue(new Error("gateway down"));

    const result = await rankTextActivityAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );
    const runs = await exec(
      f.pglite,
      "select status, error from public.text_ranking_runs where activity_id = $1",
      [f.activityId],
    );

    expect(result.ok).toBe(false);
    expect(activity.rows[0]).toEqual({ status: "locked" });
    expect(runs[0]).toMatchObject({ status: "failed" });
    expect(mocks.publishActivityStatusChanged).toHaveBeenCalledWith(f.talkId, {
      activityId: f.activityId,
    });
  });

  test("a run the model got wrong twice can be retried from the remote", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "Ship the small thing.");
    await addAnswer(f, f.other, "Talk to users first.");
    mocks.generate.mockResolvedValue({ output: invalidOutput() });

    const failed = await rankTextActivityAction(f.talkId, f.activityId);

    const runs = await exec(
      f.pglite,
      "select status, error from public.text_ranking_runs where activity_id = $1 order by started_at",
      [f.activityId],
    );
    expect(failed).toEqual({
      ok: false,
      errorKey: "errors.text.rankingFailed",
    });
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("does not exist"),
    });

    mocks.generate.mockResolvedValue({
      output: validOutput(),
    });
    const retried = await rankTextActivityAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );
    expect(retried).toEqual({ ok: true });
    expect(activity.rows[0]).toEqual({ status: "closed" });
  });

  test("numbers the answers in the prompt instead of sending their ids", async () => {
    const f = await setup();
    const first = await addAnswer(f, f.member, "Ship the small thing.");
    const second = await addAnswer(f, f.other, "Talk to users first.");
    mocks.generate.mockResolvedValue({ output: validOutput() });

    await rankTextActivityAction(f.talkId, f.activityId);

    const { user } = mocks.generate.mock.calls[0][0];
    expect(JSON.parse(user).answers).toEqual([
      { n: 1, text: "Ship the small thing." },
      { n: 2, text: "Talk to users first." },
    ]);
    expect(user).not.toContain(first);
    expect(user).not.toContain(second);
  });

  test("closes with only the picked answers ranked when the model skips the rest", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "Ship the small thing.");
    await addAnswer(f, f.other, "Talk to users first.");
    mocks.generate.mockResolvedValue({
      output: {
        ...validOutput(),
        ranked: [{ n: 1, score: 92, rationale: "Concrete and small." }],
      },
    });

    const result = await rankTextActivityAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );
    const rankings = await f.pglite.query(
      "select rank, score, drop_reason from public.text_rankings",
      [],
    );
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true });
    expect(activity.rows[0]).toEqual({ status: "closed" });
    expect(rankings.rows).toEqual([{ rank: 1, score: 92, drop_reason: null }]);
  });

  test("refuses above the answer cap without locking", async () => {
    const f = await setup();
    await f.pglite.query(
      `insert into auth.users (id, email)
       select gen_random_uuid(), 'cap' || n || '@example.com'
       from generate_series(1, 101) n`,
    );
    await f.pglite.query(
      `insert into public.text_answers (instance_id, activity_id, user_id, body)
       select (select id from public.talk_activities where activity_id = $1 limit 1),
              $1, u.id, 'answer ' || u.email
       from auth.users u where u.email like 'cap%@example.com'`,
      [f.activityId],
    );

    const result = await rankTextActivityAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );
    const runs = await exec(
      f.pglite,
      "select count(*)::int as count from public.text_ranking_runs where activity_id = $1",
      [f.activityId],
    );

    expect(result).toEqual({
      ok: false,
      errorKey: "errors.text.tooManyAnswers",
      errorParams: { count: 101, limit: 100 },
    });
    expect(activity.rows[0]).toEqual({ status: "active" });
    expect(runs[0]?.count).toBe(0);
    expect(mocks.publishActivityStatusChanged).not.toHaveBeenCalled();
  });

  test("sweeps a stale run and retries successfully", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "Ship the small thing.");
    await addAnswer(f, f.other, "Talk to users first.");
    await f.pglite.query(
      "update public.talk_activities set status = 'locked' where activity_id = $1",
      [f.activityId],
    );
    await f.pglite.query(
      `insert into public.text_ranking_runs
         (instance_id, activity_id, status, prompt_version, criteria_snapshot, answer_count, started_at)
       values ((select id from public.talk_activities where activity_id = $1 limit 1),
               $1, 'running', 'text-ranking-v1', 'Most actionable', 2, now() - interval '5 minutes')`,
      [f.activityId],
    );
    mocks.generate.mockResolvedValue({
      output: validOutput(),
    });

    const result = await rankTextActivityAction(f.talkId, f.activityId);

    const runs = await exec(
      f.pglite,
      "select status from public.text_ranking_runs where activity_id = $1 order by started_at",
      [f.activityId],
    );

    expect(result).toEqual({ ok: true });
    expect(runs.map((row) => row.status)).toEqual(["failed", "succeeded"]);
  });
});

describe("publishTextUnrankedAction", () => {
  test("closes an active activity without a run", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "Ship the small thing.");

    const result = await publishTextUnrankedAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );
    const runs = await exec(
      f.pglite,
      "select count(*)::int as count from public.text_ranking_runs where activity_id = $1",
      [f.activityId],
    );

    expect(result).toEqual({ ok: true });
    expect(activity.rows[0]).toEqual({ status: "closed" });
    expect(runs[0]?.count).toBe(0);
    expect(mocks.publishActivityStatusChanged).toHaveBeenCalledWith(f.talkId, {
      activityId: f.activityId,
    });
  });

  test("refuses while a live run is still running", async () => {
    const f = await setup("locked");
    await f.pglite.query(
      `insert into public.text_ranking_runs
         (instance_id, activity_id, prompt_version, criteria_snapshot, answer_count)
       values ((select id from public.talk_activities where activity_id = $1 limit 1),
               $1, 'text-ranking-v1', 'Most actionable', 0)`,
      [f.activityId],
    );

    const result = await publishTextUnrankedAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );

    expect(result).toEqual({
      ok: false,
      errorKey: "errors.text.rankingStillRunning",
    });
    expect(activity.rows[0]).toEqual({ status: "locked" });
  });

  test("closes without ranking after a run has failed", async () => {
    const f = await setup();
    await addAnswer(f, f.member, "Ship the small thing.");
    await addAnswer(f, f.other, "Talk to users first.");
    mocks.generate.mockResolvedValue({ output: invalidOutput() });
    const failed = await rankTextActivityAction(f.talkId, f.activityId);

    const result = await publishTextUnrankedAction(f.talkId, f.activityId);

    const activity = await f.pglite.query(
      "select status from public.talk_activities where activity_id = $1",
      [f.activityId],
    );
    expect(failed.ok).toBe(false);
    expect(result).toEqual({ ok: true });
    expect(activity.rows[0]).toEqual({ status: "closed" });
  });
});
