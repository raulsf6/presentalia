import { and, desc, eq, sql } from "drizzle-orm";

import { getDb, type Db, type DbTx } from "@/db";
import {
  activities,
  cloudActivities,
  polls,
  quizzes,
  talkActivities,
  textActivities,
} from "@/db/schema";
import type { ActivityStatus } from "@/lib/activities/activities";

export type TalkActivitySummary = {
  /** The definition id; URLs and events key on it. */
  id: string;
  instanceId: string;
  type: string;
  status: string;
  question: string;
  createdAt: Date;
};

/**
 * Activity summaries for a talk: every definition assigned to it, joined
 * with its per-talk instance. Read fresh: this powers the live overview,
 * where a push-triggered refresh must never be served a stale in-memory cache
 * from a different server instance.
 */
export async function loadTalkActivities(
  talkId: string,
  db: Db = getDb(),
): Promise<TalkActivitySummary[]> {
  return db
    .select({
      id: activities.id,
      instanceId: talkActivities.id,
      type: activities.type,
      status: talkActivities.status,
      question: sql<string>`coalesce(${polls.question}, ${quizzes.question}, ${textActivities.prompt}, ${cloudActivities.prompt})`,
      createdAt: talkActivities.createdAt,
    })
    .from(talkActivities)
    .innerJoin(activities, eq(activities.id, talkActivities.activityId))
    .leftJoin(polls, eq(polls.activityId, activities.id))
    .leftJoin(quizzes, eq(quizzes.activityId, activities.id))
    .leftJoin(textActivities, eq(textActivities.activityId, activities.id))
    .leftJoin(cloudActivities, eq(cloudActivities.activityId, activities.id))
    .where(eq(talkActivities.talkId, talkId))
    .orderBy(desc(talkActivities.createdAt));
}

/** One assignment of a definition to a talk, with its lifecycle state. */
export type TalkActivityInstance = {
  /** The definition id. */
  id: string;
  instanceId: string;
  talkId: string;
  type: string;
  status: ActivityStatus;
  launchedAt: Date | null;
  closedAt: Date | null;
  afterSlide: number | null;
  position: number | null;
};

/**
 * Resolves a definition inside one talk. This is the seam every talk-scoped
 * action and page goes through: a definition shared across talks is only
 * visible through the instance the caller's talk owns.
 *
 * `lock` takes a row lock on the instance (inside a transaction), so a vote
 * or answer serializes against a concurrent status change.
 */
export async function loadTalkActivity(
  talkId: string,
  activityId: string,
  db: Db | DbTx = getDb(),
  { lock }: { lock?: "share" | "update" } = {},
): Promise<TalkActivityInstance | null> {
  const query = db
    .select({
      id: activities.id,
      instanceId: talkActivities.id,
      talkId: talkActivities.talkId,
      type: activities.type,
      status: talkActivities.status,
      launchedAt: talkActivities.launchedAt,
      closedAt: talkActivities.closedAt,
      afterSlide: talkActivities.afterSlide,
      position: talkActivities.position,
    })
    .from(talkActivities)
    .innerJoin(activities, eq(activities.id, talkActivities.activityId))
    .where(
      and(
        eq(talkActivities.talkId, talkId),
        eq(talkActivities.activityId, activityId),
      ),
    )
    .limit(1);
  const [row] = lock
    ? await query.for(lock, { of: talkActivities })
    : await query;
  if (!row) {
    return null;
  }
  return { ...row, status: row.status as ActivityStatus };
}
