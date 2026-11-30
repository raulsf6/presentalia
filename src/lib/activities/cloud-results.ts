import { and, asc, eq } from "drizzle-orm";

import { getDb, type Db } from "@/db";
import { cloudActivities, cloudAnswers } from "@/db/schema";
import type { ActivityStatus } from "@/lib/activities/activities";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import {
  CLOUD_DISPLAY_LIMIT,
  buildCloudItems,
  type CloudIdeaEntry,
  type CloudItem,
} from "@/lib/activities/cloud-activity";
import {
  attendeeVoteKey,
  isManager,
  type TalkAccess,
} from "@/lib/talks/membership";
import { countTalkAttendees } from "@/lib/talks/talk-attendees";

export type CloudResultsMode = "waiting" | "live" | "final";

export type CloudResultsSource = {
  activity: {
    id: string;
    talkId: string;
    prompt: string;
    status: ActivityStatus;
    closedAt: Date | null;
  };
  entries: CloudIdeaEntry[];
  viewer: { isAttendee: boolean; hasAnswered: boolean };
  attendees: number;
};

export type CloudResultsPayload = {
  activity: {
    id: string;
    talkId: string;
    prompt: string;
    status: ActivityStatus;
    closedAt: string | null;
    totalIdeas: number;
    uniqueIdeas: number;
  };
  mode: CloudResultsMode;
  needsVote: boolean;
  items: CloudItem[];
  hiddenIdeas: number;
  viewer: { hasAnswered: boolean };
  attendees: number;
};

/**
 * Applies the visibility rule in one place so the page and API cannot disagree:
 * the live cloud is for managers and the projector only. Attendees see a
 * thank-you until the activity closes, then the final cloud.
 */
export function buildCloudResultsPayload(
  source: CloudResultsSource,
): CloudResultsPayload {
  const { activity, viewer } = source;
  const allItems = buildCloudItems(source.entries);
  const closed = activity.status === "closed";
  const canSeeCloud = !viewer.isAttendee || closed;
  const items = canSeeCloud ? allItems.slice(0, CLOUD_DISPLAY_LIMIT) : [];

  return {
    activity: {
      id: activity.id,
      talkId: activity.talkId,
      prompt: activity.prompt,
      status: activity.status,
      closedAt: activity.closedAt?.toISOString() ?? null,
      totalIdeas: source.entries.length,
      uniqueIdeas: allItems.length,
    },
    mode: closed ? "final" : canSeeCloud ? "live" : "waiting",
    needsVote:
      viewer.isAttendee && activity.status === "active" && !viewer.hasAnswered,
    items,
    hiddenIdeas: canSeeCloud ? allItems.length - items.length : 0,
    viewer: { hasAnswered: viewer.hasAnswered },
    attendees: source.attendees,
  };
}

export type LoadCloudResultsOptions = {
  db?: Db;
};

/** Loads results after the caller has authorized access to a talk the
 * activity is assigned to. Results are scoped to that talk's instance. */
export async function loadCloudResults(
  activityId: string,
  access: TalkAccess,
  { db = getDb() }: LoadCloudResultsOptions = {},
): Promise<CloudResultsPayload | null> {
  const instance = await loadTalkActivity(access.talk.id, activityId, db);
  if (!instance) {
    return null;
  }

  const [definition] = await db
    .select({ prompt: cloudActivities.prompt })
    .from(cloudActivities)
    .where(eq(cloudActivities.activityId, activityId))
    .limit(1);
  if (!definition) {
    return null;
  }
  const activity = {
    id: activityId,
    talkId: instance.talkId,
    status: instance.status as ActivityStatus,
    closedAt: instance.closedAt,
    prompt: definition.prompt,
  };

  const entries = await db
    .select({
      id: cloudAnswers.id,
      body: cloudAnswers.body,
      userId: cloudAnswers.userId,
      guestId: cloudAnswers.guestId,
      createdAt: cloudAnswers.createdAt,
    })
    .from(cloudAnswers)
    .where(
      and(
        eq(cloudAnswers.instanceId, instance.instanceId),
        eq(cloudAnswers.activityId, activityId),
      ),
    )
    .orderBy(asc(cloudAnswers.createdAt), asc(cloudAnswers.id));

  const attendee = !isManager(access);
  const viewerKey = attendee ? attendeeVoteKey(access) : null;
  const hasAnswered =
    viewerKey === null
      ? false
      : entries.some((entry) =>
          "userId" in viewerKey
            ? entry.userId === viewerKey.userId
            : entry.guestId === viewerKey.guestId,
        );

  return buildCloudResultsPayload({
    activity: {
      id: activity.id,
      talkId: activity.talkId,
      prompt: activity.prompt,
      status: activity.status as ActivityStatus,
      closedAt: activity.closedAt,
    },
    entries: entries.map((entry) => ({
      id: entry.id,
      body: entry.body,
      createdAt: entry.createdAt,
    })),
    viewer: { isAttendee: attendee, hasAnswered },
    attendees: await countTalkAttendees(activity.talkId, db),
  });
}
