"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";

import { getDb } from "@/db";
import { talkActivities } from "@/db/schema";
import {
  canClose,
  canLaunch,
  type ActivityStatus,
} from "@/lib/activities/activities";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import { requireTalkManager } from "@/lib/talks/membership";
import { isUniqueViolation } from "@/lib/platform/db-errors";
import { publishActivityStatusChanged } from "@/lib/platform/live-event-bus";
import type { ActionFailure } from "@/lib/i18n/errors";

export type ActivityActionResult = { ok: true } | ActionFailure;

/** Launch a ready instance. The partial unique index is the race backstop. */
export async function launchActivityAction(
  talkId: string,
  activityId: string,
): Promise<ActivityActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  const instance = await loadTalkActivity(talkId, activityId);
  if (!instance) {
    return {
      ok: false,
      errorKey: "errors.activity.notFound",
    };
  }
  if (!canLaunch(instance.status as ActivityStatus)) {
    return {
      ok: false,
      errorKey: "errors.activity.alreadyLaunched",
    };
  }

  const db = getDb();
  const [otherActive] = await db
    .select({ id: talkActivities.id })
    .from(talkActivities)
    .where(
      and(
        eq(talkActivities.talkId, talkId),
        inArray(talkActivities.status, ["active", "locked"]),
        ne(talkActivities.activityId, activityId),
      ),
    )
    .limit(1);
  if (otherActive) {
    return {
      ok: false,
      errorKey: "errors.activity.anotherLive",
    };
  }

  try {
    const updated = await db
      .update(talkActivities)
      .set({ status: "active", launchedAt: new Date() })
      .where(
        and(
          eq(talkActivities.talkId, talkId),
          eq(talkActivities.activityId, activityId),
          eq(talkActivities.status, "ready"),
        ),
      )
      .returning({ id: talkActivities.id });
    if (updated.length === 0) {
      return {
        ok: false,
        errorKey: "errors.activity.alreadyLaunched",
      };
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        errorKey: "errors.activity.anotherLive",
      };
    }
    throw error;
  }

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  revalidatePath(`/talks/${talkId}/activities/${activityId}`);
  await publishActivityStatusChanged(talkId, { activityId });
  return { ok: true };
}

/** Close a live instance. Closed activities stay read-only with results available. */
export async function closeActivityAction(
  talkId: string,
  activityId: string,
): Promise<ActivityActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  const instance = await loadTalkActivity(talkId, activityId);
  if (!instance) {
    return {
      ok: false,
      errorKey: "errors.activity.notFound",
    };
  }
  if (!canClose(instance.status as ActivityStatus)) {
    return { ok: false, errorKey: "errors.activity.notActive" };
  }

  const db = getDb();
  const [closedActivity] = await db
    .update(talkActivities)
    .set({ status: "closed", closedAt: new Date() })
    .where(
      and(
        eq(talkActivities.talkId, talkId),
        eq(talkActivities.activityId, activityId),
        eq(talkActivities.status, "active"),
      ),
    )
    .returning({ id: talkActivities.id });
  if (!closedActivity) {
    return { ok: false, errorKey: "errors.activity.notActive" };
  }

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  revalidatePath(`/talks/${talkId}/activities/${activityId}`);
  revalidatePath(`/talks/${talkId}/activities/${activityId}/results`);
  await publishActivityStatusChanged(talkId, { activityId });
  return { ok: true };
}
