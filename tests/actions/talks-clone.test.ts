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
  updateTag: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn(),
  logServerError: vi.fn(),
  storage: {
    copy: vi.fn(),
  },
  createSupabaseServiceClient: vi.fn(),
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
  updateTag: mocks.updateTag,
  revalidatePath: mocks.revalidatePath,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/platform/server-log", () => ({
  logServerError: mocks.logServerError,
  logServerWarning: vi.fn(),
}));
vi.mock("@/lib/platform/supabase/service", () => ({
  createSupabaseServiceClient: () => ({
    storage: { from: () => mocks.storage },
  }),
}));

import { cloneTalkAction } from "@/actions/talks";
import {
  assignActivity,
  createDb,
  exec,
  makeUser,
  placeActivity,
  seedPoll,
  seedTalk,
  setStatus,
} from "../db/harness";

async function setup() {
  const pglite = await createDb();
  const db = drizzle(pglite, { schema }) as unknown as Db;
  mocks.db = db;
  mocks.pglite = pglite;

  const owner = await makeUser(pglite, "owner@example.com");
  const talkId = await seedTalk(pglite, "Source talk", [], owner.id);
  const managerViewer: SessionUser = {
    id: owner.id,
    email: owner.email,
    role: "presenter",
  };

  mocks.requireTalkManager.mockResolvedValue({
    ok: true,
    user: managerViewer,
    talk: { id: talkId, name: "Source talk" } as TalkRow,
    access: "presenter",
  });
  mocks.getLocale.mockResolvedValue("en");
  mocks.storage.copy.mockResolvedValue({ data: { path: "x" }, error: null });

  return { pglite, db, owner, talkId };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redirect.mockReturnValue(undefined);
});

describe("cloneTalkAction", () => {
  test("re-assigns the same definitions as ready instances and redirects", async () => {
    const f = await setup();
    const first = await seedPoll(f.pglite, f.talkId, {
      options: ["A", "B"],
    });
    const second = await seedPoll(f.pglite, f.talkId);
    await placeActivity(f.pglite, second.pollId, 2);
    await setStatus(f.pglite, second.pollId, "closed");

    const result = await cloneTalkAction(f.talkId);

    // redirect() is mocked without throwing, so reaching it returns
    // undefined; the call itself is the proof of success.
    expect(result).toBeUndefined();
    expect(mocks.redirect).toHaveBeenCalledWith(
      expect.stringMatching(/^\/talks\//),
    );
    const cloneId = mocks.redirect.mock.calls[0]?.[0]?.split("/")[2];
    expect(cloneId).toBeDefined();

    const clones = await exec(
      f.pglite,
      `select t.name, t.created_by, ta.activity_id, ta.status,
              ta.after_slide, ta.position
       from public.talks t
       join public.talk_activities ta on ta.talk_id = t.id
       where t.id = $1
       order by ta.created_at`,
      [cloneId],
    );
    expect(clones).toHaveLength(2);
    expect(clones.every((row) => row.status === "ready")).toBe(true);
    expect(clones[0]).toMatchObject({
      name: "Source talk (copy)",
      created_by: f.owner.id,
      activity_id: first.pollId,
      after_slide: null,
    });
    expect(clones[1]).toMatchObject({
      activity_id: second.pollId,
      after_slide: 2,
      position: 0,
    });
    // The source talk keeps its history untouched.
    const sourceStatus = await exec(
      f.pglite,
      "select status from public.talk_activities where talk_id = $1 and activity_id = $2",
      [f.talkId, second.pollId],
    );
    expect(sourceStatus[0]?.status).toBe("closed");
  });

  test("does not copy roster, guests, or results", async () => {
    const f = await setup();
    const member = await makeUser(f.pglite, "member@example.com");
    await exec(
      f.pglite,
      "insert into public.talk_roster (talk_id, user_id) values ($1, $2)",
      [f.talkId, member.id],
    );
    const { pollId, optionIds } = await seedPoll(f.pglite, f.talkId);
    await setStatus(f.pglite, pollId, "active");
    await exec(
      f.pglite,
      `insert into public.poll_votes (instance_id, poll_id, user_id, option_id)
       values ((select id from public.talk_activities where activity_id = $1 limit 1), $1, $2, $3)`,
      [pollId, member.id, optionIds[0]],
    );

    await cloneTalkAction(f.talkId);
    const cloneId = mocks.redirect.mock.calls[0]?.[0]?.split("/")[2];

    const copied = await exec(
      f.pglite,
      `select
         (select count(*)::int from public.talk_roster where talk_id = $1) as roster,
         (select count(*)::int from public.poll_votes pv
            join public.talk_activities ta on ta.id = pv.instance_id
            where ta.talk_id = $1) as votes`,
      [cloneId],
    );
    expect(copied[0]).toEqual({ roster: 0, votes: 0 });
  });

  test("copies the slides object and its metadata", async () => {
    const f = await setup();
    const uploadedAt = new Date();
    await exec(
      f.pglite,
      `update public.talks
       set slides_updated_at = $2, slide_count = 12
       where id = $1`,
      [f.talkId, uploadedAt.toISOString()],
    );
    mocks.requireTalkManager.mockResolvedValue({
      ok: true,
      user: { id: f.owner.id, email: f.owner.email, role: "presenter" },
      talk: {
        id: f.talkId,
        slidesUpdatedAt: uploadedAt,
        slideCount: 12,
      } as TalkRow,
      access: "presenter",
    });

    const result = await cloneTalkAction(f.talkId);
    expect(result).toBeUndefined();
    const cloneId = mocks.redirect.mock.calls[0]?.[0]?.split("/")[2];

    expect(mocks.storage.copy).toHaveBeenCalledWith(
      `${f.talkId}/slides.pdf`,
      `${cloneId}/slides.pdf`,
    );
    const clone = await exec(
      f.pglite,
      "select slide_count, slides_updated_at from public.talks where id = $1",
      [cloneId],
    );
    expect(clone[0]?.slide_count).toBe(12);
    expect(clone[0]?.slides_updated_at).not.toBeNull();
  });

  test("still creates the clone when the slides copy fails", async () => {
    const f = await setup();
    const uploadedAt = new Date();
    await exec(
      f.pglite,
      `update public.talks
       set slides_updated_at = $2, slide_count = 12
       where id = $1`,
      [f.talkId, uploadedAt.toISOString()],
    );
    mocks.requireTalkManager.mockResolvedValue({
      ok: true,
      user: { id: f.owner.id, email: f.owner.email, role: "presenter" },
      talk: {
        id: f.talkId,
        slidesUpdatedAt: uploadedAt,
        slideCount: 12,
      } as TalkRow,
      access: "presenter",
    });
    mocks.storage.copy.mockResolvedValue({
      data: null,
      error: { message: "bucket unavailable" },
    });

    const result = await cloneTalkAction(f.talkId);

    expect(result).toBeUndefined();
    expect(mocks.logServerError).toHaveBeenCalled();
    const cloneId = mocks.redirect.mock.calls[0]?.[0]?.split("/")[2];
    const clone = await exec(
      f.pglite,
      "select slide_count, slides_updated_at from public.talks where id = $1",
      [cloneId],
    );
    expect(clone[0]?.slide_count).toBeNull();
    expect(clone[0]?.slides_updated_at).toBeNull();
  });

  test("a definition can be cloned into two talks independently", async () => {
    const f = await setup();
    const otherTalk = await seedTalk(f.pglite, "Other talk", [], f.owner.id);
    const { pollId } = await seedPoll(f.pglite, f.talkId);
    await assignActivity(f.pglite, otherTalk, pollId);

    const instances = await exec(
      f.pglite,
      "select talk_id, status from public.talk_activities where activity_id = $1",
      [pollId],
    );

    expect(instances).toHaveLength(2);
    expect(instances.every((row) => row.status === "ready")).toBe(true);
  });
});
