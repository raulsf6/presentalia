import { desc, eq, inArray, sql } from "drizzle-orm";

import { getDb, type Db } from "@/db";
import {
  activities,
  cloudActivities,
  polls,
  quizzes,
  talkActivities,
  talks,
  textActivities,
} from "@/db/schema";

export type InventoryAssignment = {
  talkId: string;
  talkName: string;
  status: string;
};

export type InventoryItem = {
  id: string;
  type: string;
  question: string;
  createdAt: Date;
  /** The talks this definition is currently assigned to. */
  assignments: InventoryAssignment[];
};

/**
 * The user's activity inventory: every definition they own, with the talks
 * each one is currently assigned to. Creating an activity in any talk adds it
 * here automatically, so reuse never needs a separate "save" step.
 */
export async function loadInventory(
  ownerId: string,
  db: Db = getDb(),
): Promise<InventoryItem[]> {
  const rows = await db
    .select({
      id: activities.id,
      type: activities.type,
      question: sql<string>`coalesce(${polls.question}, ${quizzes.question}, ${textActivities.prompt}, ${cloudActivities.prompt})`,
      createdAt: activities.createdAt,
    })
    .from(activities)
    .leftJoin(polls, eq(polls.activityId, activities.id))
    .leftJoin(quizzes, eq(quizzes.activityId, activities.id))
    .leftJoin(textActivities, eq(textActivities.activityId, activities.id))
    .leftJoin(cloudActivities, eq(cloudActivities.activityId, activities.id))
    .where(eq(activities.ownerUserId, ownerId))
    .orderBy(desc(activities.createdAt));
  if (rows.length === 0) {
    return [];
  }

  const assignmentRows = await db
    .select({
      activityId: talkActivities.activityId,
      talkId: talks.id,
      talkName: talks.name,
      status: talkActivities.status,
    })
    .from(talkActivities)
    .innerJoin(talks, eq(talks.id, talkActivities.talkId))
    .where(
      inArray(
        talkActivities.activityId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(desc(talkActivities.createdAt));

  const assignmentsByActivity = new Map<string, InventoryAssignment[]>();
  for (const row of assignmentRows) {
    const list = assignmentsByActivity.get(row.activityId) ?? [];
    list.push({
      talkId: row.talkId,
      talkName: row.talkName,
      status: row.status,
    });
    assignmentsByActivity.set(row.activityId, list);
  }

  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    question: row.question,
    createdAt: row.createdAt,
    assignments: assignmentsByActivity.get(row.id) ?? [],
  }));
}
