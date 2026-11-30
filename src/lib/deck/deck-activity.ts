import { eq } from "drizzle-orm";

import { getDb, type Db } from "@/db";
import { activities } from "@/db/schema";
import type { TalkAccess } from "@/lib/talks/membership";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import { loadPollResults } from "@/lib/activities/poll-results";
import type { PollResultsPayload } from "@/lib/activities/poll-results";
import {
  loadQuizResults,
  type QuizResultsPayload,
} from "@/lib/activities/quiz-results";
import {
  loadTextResults,
  type TextResultsPayload,
} from "@/lib/activities/text-results";
import {
  loadCloudResults,
  type CloudResultsPayload,
} from "@/lib/activities/cloud-results";

/** The activity payload the projected deck renders, selected by type. */
export type DeckActivityPayload =
  | { type: "poll"; payload: PollResultsPayload }
  | { type: "quiz"; payload: QuizResultsPayload }
  | { type: "text"; payload: TextResultsPayload }
  | { type: "cloud"; payload: CloudResultsPayload };

export type LoadDeckActivityOptions = {
  db?: Db;
  fresh?: boolean;
};

/**
 * Loads an activity for the projector, whatever its status. The attendee
 * routes hide a ready activity; the deck must show it before the launch.
 *
 * Returns null when the activity does not exist, is not assigned to this
 * talk, or has no type-specific row.
 */
export async function loadDeckActivity(
  talkId: string,
  activityId: string,
  access: TalkAccess,
  { db = getDb(), fresh = false }: LoadDeckActivityOptions = {},
): Promise<DeckActivityPayload | null> {
  const instance = await loadTalkActivity(talkId, activityId, db);
  if (!instance) {
    return null;
  }
  const [definition] = await db
    .select({ type: activities.type })
    .from(activities)
    .where(eq(activities.id, activityId))
    .limit(1);
  if (!definition) {
    return null;
  }

  if (definition.type === "poll") {
    const payload = await loadPollResults(activityId, access, { db, fresh });
    return payload ? { type: "poll", payload } : null;
  }
  if (definition.type === "quiz") {
    const payload = await loadQuizResults(activityId, access, {
      db,
      projector: true,
      fresh,
    });
    return payload ? { type: "quiz", payload } : null;
  }
  if (definition.type === "text") {
    const payload = await loadTextResults(activityId, access, {
      db,
      projector: true,
    });
    return payload ? { type: "text", payload } : null;
  }
  if (definition.type === "cloud") {
    const payload = await loadCloudResults(activityId, access, { db });
    return payload ? { type: "cloud", payload } : null;
  }
  return null;
}
