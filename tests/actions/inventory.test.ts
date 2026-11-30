import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { Db } from "@/db";
import * as schema from "@/db/schema";
import type { SessionUser } from "@/lib/auth/auth";
import type { TalkRow } from "@/db/schema";

const mocks = vi.hoisted(() => ({
  db: undefined as unknown,
  pglite: undefined as unknown,
  requirePresenter: vi.fn(),
  requireTalkManager: vi.fn(),
  getLocale: vi.fn(),
  revalidatePath: vi.fn(),
  updateTag: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/db", () => ({ getDb: () => mocks.db }));
vi.mock("@/lib/auth/require-admin", () => ({
  requirePresenter: mocks.requirePresenter,
}));
vi.mock("@/lib/talks/membership", () => ({
  requireTalkManager: mocks.requireTalkManager,
}));
vi.mock("@/lib/i18n/server", () => ({ getLocale: mocks.getLocale }));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
  updateTag: mocks.updateTag,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import {
  assignActivityToTalkAction,
  createLibraryPollAction,
  deleteActivityAction,
  duplicateActivityAction,
  unassignActivityFromTalkAction,
} from "@/actions/inventory";
import {
  createDb,
  exec,
  makeUser,
  seedPoll,
  seedTalk,
  setStatus,
} from "../db/harness";

/** Marks a seeded definition as owned by `userId`. */
async function give(
  db: Awaited<ReturnType<typeof createDb>>,
  activityId: string,
  userId: string,
): Promise<void> {
  await exec(
    db,
    "update public.activities set owner_user_id = $2 where id = $1",
    [activityId, userId],
  );
}

async function setup() {
  const pglite = await createDb();
  const db = drizzle(pglite, { schema }) as unknown as Db;
  mocks.db = db;
  mocks.pglite = pglite;

  const owner = await makeUser(pglite, "owner@example.com");
  const other = await makeUser(pglite, "other@example.com");
  const talkId = await seedTalk(pglite, "Talk", [], owner.id);
  const secondTalk = await seedTalk(pglite, "Second talk", [], owner.id);

  const ownerViewer: SessionUser = {
    id: owner.id,
    email: owner.email,
    role: "presenter",
  };
  mocks.requirePresenter.mockResolvedValue({
    ok: true,
    user: ownerViewer,
  });
  mocks.requireTalkManager.mockResolvedValue({
    ok: true,
    user: ownerViewer,
    talk: { id: talkId } as TalkRow,
    access: "presenter",
  });
  mocks.getLocale.mockResolvedValue("en");
  mocks.redirect.mockReturnValue(undefined);

  return { pglite, db, owner, other, talkId, secondTalk };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redirect.mockReturnValue(undefined);
});

describe("createLibraryPollAction", () => {
  test("creates an owned definition without assigning any talk", async () => {
    const f = await setup();

    const form = new FormData();
    form.set("question", "Reusable question?");
    form.append("options", "Yes");
    form.append("options", "No");

    await createLibraryPollAction({ ok: true }, form);

    const rows = await exec(
      f.pglite,
      `select a.id, a.type, a.owner_user_id, p.question,
         (select count(*)::int from public.talk_activities ta
           where ta.activity_id = a.id) as instances,
         (select count(*)::int from public.poll_options o
           where o.poll_id = a.id) as options
       from public.activities a
       join public.polls p on p.activity_id = a.id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "poll",
      owner_user_id: f.owner.id,
      question: "Reusable question?",
      instances: 0,
      options: 2,
    });
    expect(mocks.redirect).toHaveBeenCalledWith("/activities");
  });
});

describe("assignActivityToTalkAction", () => {
  test("assigns an owned definition as a ready instance", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await give(f.pglite, pollId, f.owner.id);

    const result = await assignActivityToTalkAction(pollId, f.secondTalk);

    expect(result).toEqual({ ok: true, talkId: f.secondTalk });
    const instances = await exec(
      f.pglite,
      "select talk_id, status, after_slide from public.talk_activities where activity_id = $1",
      [pollId],
    );
    expect(instances).toHaveLength(2);
    expect(instances.find((row) => row.talk_id === f.secondTalk)).toMatchObject(
      {
        status: "ready",
        after_slide: null,
      },
    );
  });

  test("refuses to assign the same definition to a talk twice", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await give(f.pglite, pollId, f.owner.id);

    const result = await assignActivityToTalkAction(pollId, f.talkId);

    expect(result).toMatchObject({
      ok: false,
      errorKey: "errors.inventory.alreadyAssigned",
    });
  });

  test("refuses a definition owned by someone else", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    mocks.requirePresenter.mockResolvedValue({
      ok: true,
      user: { id: f.other.id, email: f.other.email, role: "presenter" },
    });

    const result = await assignActivityToTalkAction(pollId, f.secondTalk);

    expect(result).toMatchObject({
      ok: false,
      errorKey: "errors.inventory.notYours",
    });
    const instances = await exec(
      f.pglite,
      "select count(*)::int as count from public.talk_activities where activity_id = $1",
      [pollId],
    );
    expect(instances[0]?.count).toBe(1);
  });

  test("refuses a talk the caller cannot manage", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await give(f.pglite, pollId, f.owner.id);
    mocks.requireTalkManager.mockResolvedValue({
      ok: false,
      errorKey: "errors.talk.cannotManage",
    });

    const result = await assignActivityToTalkAction(pollId, f.secondTalk);

    expect(result).toMatchObject({
      ok: false,
      errorKey: "errors.talk.cannotManage",
    });
  });
});

describe("unassignActivityFromTalkAction", () => {
  test("removes a ready instance and clears the deck step when current", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await exec(
      f.pglite,
      `update public.talks
       set current_activity_id = $2, current_slide = 3, slide_count = 10
       where id = $1`,
      [f.talkId, pollId],
    );

    const result = await unassignActivityFromTalkAction(f.talkId, pollId);

    expect(result).toEqual({ ok: true });
    const instances = await exec(
      f.pglite,
      "select count(*)::int as count from public.talk_activities where activity_id = $1",
      [pollId],
    );
    const talk = await exec(
      f.pglite,
      "select current_activity_id, slide_revision from public.talks where id = $1",
      [f.talkId],
    );
    expect(instances[0]?.count).toBe(0);
    expect(talk[0]?.current_activity_id).toBeNull();
    expect(Number(talk[0]?.slide_revision)).toBe(1);
  });

  test("refuses once the instance has run", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await setStatus(f.pglite, pollId, "closed");

    const result = await unassignActivityFromTalkAction(f.talkId, pollId);

    expect(result).toMatchObject({
      ok: false,
      errorKey: "errors.inventory.hasRun",
    });
  });
});

describe("deleteActivityAction", () => {
  test("deletes a definition that never ran, with its ready instances", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await give(f.pglite, pollId, f.owner.id);

    const result = await deleteActivityAction(pollId);

    expect(result).toEqual({ ok: true });
    const remaining = await exec(
      f.pglite,
      "select count(*)::int as count from public.activities where id = $1",
      [pollId],
    );
    expect(remaining[0]?.count).toBe(0);
  });

  test("refuses a definition that has run in any talk", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await give(f.pglite, pollId, f.owner.id);
    await setStatus(f.pglite, pollId, "active");

    const result = await deleteActivityAction(pollId);

    expect(result).toMatchObject({
      ok: false,
      errorKey: "errors.inventory.hasRun",
    });
    const remaining = await exec(
      f.pglite,
      "select count(*)::int as count from public.activities where id = $1",
      [pollId],
    );
    expect(remaining[0]?.count).toBe(1);
  });

  test("refuses a definition owned by someone else", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    mocks.requirePresenter.mockResolvedValue({
      ok: true,
      user: { id: f.other.id, email: f.other.email, role: "presenter" },
    });

    const result = await deleteActivityAction(pollId);

    expect(result).toMatchObject({
      ok: false,
      errorKey: "errors.inventory.notYours",
    });
  });
});

describe("duplicateActivityAction", () => {
  test("copies the definition, options, and ownership with a copy suffix", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId, {
      identifiable: true,
      options: ["A", "B"],
    });
    await give(f.pglite, pollId, f.owner.id);

    const result = await duplicateActivityAction(pollId);

    expect(result).toEqual({ ok: true });
    const copies = await exec(
      f.pglite,
      `select a.id, a.type, a.owner_user_id, p.question,
         (select count(*)::int from public.talk_activities ta
           where ta.activity_id = a.id) as instances,
         (select count(*)::int from public.poll_options o
           where o.poll_id = a.id) as options
       from public.activities a
       join public.polls p on p.activity_id = a.id
       where a.id <> $1`,
      [pollId],
    );
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({
      type: "poll",
      owner_user_id: f.owner.id,
      question: "Which framework wins? (copy)",
      instances: 0,
      options: 2,
    });
  });

  test("copies a frozen definition so the wording can change", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await give(f.pglite, pollId, f.owner.id);
    await setStatus(f.pglite, pollId, "closed");

    const result = await duplicateActivityAction(pollId);

    expect(result).toEqual({ ok: true });
    const copies = await exec(
      f.pglite,
      `select count(*)::int as count from public.polls
       where question = 'Which framework wins? (copy)'`,
    );
    expect(copies[0]?.count).toBe(1);
  });

  test("refuses a definition owned by someone else", async () => {
    const f = await setup();
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    mocks.requirePresenter.mockResolvedValue({
      ok: true,
      user: { id: f.other.id, email: f.other.email, role: "presenter" },
    });

    const result = await duplicateActivityAction(pollId);

    expect(result).toMatchObject({
      ok: false,
      errorKey: "errors.inventory.notYours",
    });
  });
});
