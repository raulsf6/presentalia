import { beforeAll, describe, expect, test } from "vitest";

import {
  attempt,
  createDb,
  exec,
  makeUser,
  seedPoll,
  seedTalk,
  type Db,
} from "./harness";

let db: Db;
let ownerId: string;

beforeAll(async () => {
  db = await createDb();
  const owner = await makeUser(db, "owner@example.com");
  ownerId = owner.id;
});

async function newTalk(): Promise<string> {
  return seedTalk(db, "Deck talk", [], ownerId);
}

async function place(
  activityId: string,
  afterSlide: number,
  position = 0,
): Promise<{ message: string } | null> {
  return attempt(
    db,
    `update public.talk_activities set after_slide = $2, position = $3
     where activity_id = $1`,
    [activityId, afterSlide, position],
  );
}

describe("instance status: ready replaces draft", () => {
  test("a new assignment is created ready", async () => {
    const talkId = await newTalk();
    const id = crypto.randomUUID();
    await exec(
      db,
      `insert into public.activities (id, type) values ($1, 'poll')`,
      [id],
    );
    await exec(
      db,
      `insert into public.talk_activities (talk_id, activity_id) values ($1, $2)`,
      [talkId, id],
    );
    const [row] = await exec(
      db,
      "select status from public.talk_activities where activity_id = $1",
      [id],
    );
    expect(row).toEqual({ status: "ready" });
  });

  test("draft is no longer a valid status", async () => {
    const talkId = await newTalk();
    const id = crypto.randomUUID();
    await exec(
      db,
      `insert into public.activities (id, type) values ($1, 'poll')`,
      [id],
    );
    const failure = await attempt(
      db,
      `insert into public.talk_activities (talk_id, activity_id, status)
       values ($1, $2, 'draft')`,
      [talkId, id],
    );
    expect(failure?.message).toMatch(/talk_activities_status_check/);
  });

  test("ready -> active is allowed and active -> ready is not", async () => {
    const talkId = await newTalk();
    const { pollId } = await seedPoll(db, talkId);
    await exec(
      db,
      "update public.talk_activities set status = 'active' where activity_id = $1",
      [pollId],
    );
    const backwards = await attempt(
      db,
      "update public.talk_activities set status = 'ready' where activity_id = $1",
      [pollId],
    );
    expect(backwards?.message).toMatch(/invalid activity status transition/);
  });
});

describe("placements on the instance", () => {
  test("stores a placement after a slide", async () => {
    const talkId = await newTalk();
    const { pollId } = await seedPoll(db, talkId);
    expect(await place(pollId, 7)).toBeNull();

    const [row] = await exec(
      db,
      `select after_slide, position from public.talk_activities where activity_id = $1`,
      [pollId],
    );
    expect(row).toEqual({ after_slide: 7, position: 0 });
  });

  test("a placement cannot sit before the first slide", async () => {
    const talkId = await newTalk();
    const { pollId } = await seedPoll(db, talkId);
    const failure = await place(pollId, 0);
    expect(failure?.message).toMatch(/talk_activities_after_slide_check/);
  });

  test("a placement cannot set a slide without a position", async () => {
    const talkId = await newTalk();
    const { pollId } = await seedPoll(db, talkId);
    const failure = await attempt(
      db,
      "update public.talk_activities set after_slide = 2 where activity_id = $1",
      [pollId],
    );
    expect(failure?.message).toMatch(/talk_activities.*_check/);
  });

  test("deleting the definition removes its assignment and placement", async () => {
    const talkId = await newTalk();
    const { pollId } = await seedPoll(db, talkId);
    await place(pollId, 2);

    await exec(db, "delete from public.activities where id = $1", [pollId]);

    const rows = await exec(
      db,
      "select 1 from public.talk_activities where activity_id = $1",
      [pollId],
    );
    expect(rows).toEqual([]);
  });
});

describe("talks.current_activity_id", () => {
  test("points at the step on screen and clears when the activity goes", async () => {
    const talkId = await newTalk();
    const { pollId } = await seedPoll(db, talkId);

    await exec(
      db,
      "update public.talks set current_activity_id = $2 where id = $1",
      [talkId, pollId],
    );
    const [current] = await exec(
      db,
      "select current_activity_id from public.talks where id = $1",
      [talkId],
    );
    expect(current).toEqual({ current_activity_id: pollId });

    await exec(db, "delete from public.activities where id = $1", [pollId]);
    const [cleared] = await exec(
      db,
      "select current_activity_id from public.talks where id = $1",
      [talkId],
    );
    expect(cleared).toEqual({ current_activity_id: null });
  });
});
