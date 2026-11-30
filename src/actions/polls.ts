"use server";

import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";

import { getDb } from "@/db";
import { activities, pollOptions, polls, talkActivities } from "@/db/schema";
import { validatePollInput } from "@/lib/activities/polls";
import type { ActionFailure } from "@/lib/i18n/errors";
import { requireTalkManager } from "@/lib/talks/membership";

export type PollActionResult = { ok: true } | ActionFailure;

/**
 * Create a ready poll and its options atomically: the definition joins the
 * creator's inventory and a ready instance joins the talk.
 */
export async function createPollAction(
  talkId: string,
  _previous: PollActionResult,
  formData: FormData,
): Promise<PollActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  const validation = validatePollInput({
    question: String(formData.get("question") ?? ""),
    options: formData.getAll("options").map(String),
    resultsIdentifiable: formData.get("resultsIdentifiable") !== null,
  });
  if (!validation.ok) {
    return validation;
  }

  let pollId = "";
  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "poll", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    pollId = activity.id;
    await tx.insert(polls).values({
      activityId: pollId,
      question: validation.question,
      resultsIdentifiable: validation.resultsIdentifiable,
    });
    await tx.insert(pollOptions).values(
      validation.options.map((label, position) => ({
        pollId,
        label,
        position,
      })),
    );
    await tx.insert(talkActivities).values({
      talkId,
      activityId: pollId,
      status: "ready",
    });
  });

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  redirect(`/talks/${talkId}/activities/${pollId}`);
}
