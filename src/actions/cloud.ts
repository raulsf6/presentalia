"use server";

import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";

import { getDb } from "@/db";
import {
  activities,
  cloudActivities,
  cloudAnswers,
  talkActivities,
} from "@/db/schema";
import { canAcceptAnswers } from "@/lib/activities/activities";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import {
  validateCloudActivityInput,
  validateCloudIdea,
} from "@/lib/activities/cloud-activity";
import { publishActivityResultsChanged } from "@/lib/platform/live-event-bus";
import { isUniqueViolation } from "@/lib/platform/db-errors";
import type { ActionFailure } from "@/lib/i18n/errors";
import {
  requireTalkManager,
  resolveTalkAttendee,
} from "@/lib/talks/membership";

export type CloudActionResult = { ok: true } | ActionFailure;
export type CloudAnswerResult = { ok: true; talkId?: string } | ActionFailure;

/**
 * Create a ready idea cloud atomically: the definition joins the creator's
 * inventory and a ready instance joins the talk.
 */
export async function createCloudActivityAction(
  talkId: string,
  _previous: CloudActionResult,
  formData: FormData,
): Promise<CloudActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  const validation = validateCloudActivityInput({
    prompt: String(formData.get("prompt") ?? ""),
  });
  if (!validation.ok) {
    return validation;
  }

  let activityId = "";
  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "cloud", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    activityId = activity.id;
    await tx.insert(cloudActivities).values({
      activityId,
      prompt: validation.prompt,
    });
    await tx.insert(talkActivities).values({
      talkId,
      activityId,
      status: "ready",
    });
  });

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  redirect(`/talks/${talkId}/activities/${activityId}`);
}

/** Submit an attendee's one immutable idea while the instance is active. */
export async function submitCloudAnswerAction(
  talkId: string,
  activityId: string,
  rawBody: string,
): Promise<CloudAnswerResult> {
  const validation = validateCloudIdea(rawBody);
  if (!validation.ok) {
    return validation;
  }

  const attendee = await resolveTalkAttendee(talkId);
  if (!attendee) {
    return { ok: false, errorKey: "errors.cloud.noAccess" };
  }

  let outcome: { ok: true; talkId: string } | ActionFailure;
  try {
    outcome = await getDb().transaction(async (tx) => {
      const instance = await loadTalkActivity(talkId, activityId, tx, {
        lock: "share",
      });
      if (!instance) {
        return { ok: false, errorKey: "errors.cloud.noAccess" };
      }
      if (!canAcceptAnswers(instance.status)) {
        return {
          ok: false,
          errorKey: "errors.cloud.notAccepting",
        };
      }

      await tx.insert(cloudAnswers).values({
        instanceId: instance.instanceId,
        activityId,
        userId: attendee.kind === "member" ? attendee.user.id : null,
        guestId: attendee.kind === "guest" ? attendee.guest.id : null,
        body: validation.body,
      });
      return { ok: true, talkId };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, errorKey: "errors.cloud.alreadySubmitted" };
    }
    throw error;
  }
  if (!outcome.ok) {
    return outcome;
  }

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}/activities/${activityId}`);
  revalidatePath(`/talks/${talkId}/activities/${activityId}/results`);
  await publishActivityResultsChanged(talkId, activityId);
  return { ok: true, talkId };
}
