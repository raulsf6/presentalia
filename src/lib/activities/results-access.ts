import { getDb, type Db } from "@/db";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import { loadTalkAccess, type TalkAccess } from "@/lib/talks/membership";

/**
 * Resolves the request's access to a talk that has the activity assigned. The
 * talk must be named explicitly: a definition can be assigned to any number
 * of talks, so the activity id alone no longer identifies one.
 */
export async function getActivityTalkAccess(
  talkId: string,
  activityId: string,
  db: Db = getDb(),
): Promise<TalkAccess | null> {
  const access = await loadTalkAccess(talkId, db);
  if (!access || access.talk.id !== talkId) {
    return null;
  }
  const instance = await loadTalkActivity(talkId, activityId, db);
  return instance ? access : null;
}

/** Reads the explicit talk id from a request's query string, or null. */
export function requiredTalkIdParam(request: Request): string | null {
  const talkId = new URL(request.url).searchParams.get("talkId");
  return talkId && talkId.length > 0 ? talkId : null;
}
