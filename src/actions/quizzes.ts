"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";

import { getDb } from "@/db";
import {
  activities,
  quizOptions,
  quizVotes,
  quizzes,
  talkActivities,
} from "@/db/schema";
import { canVote, type ActivityStatus } from "@/lib/activities/activities";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import { isUniqueViolation } from "@/lib/platform/db-errors";
import { publishActivityResultsChanged } from "@/lib/platform/live-event-bus";
import {
  requireTalkManager,
  resolveTalkAttendee,
} from "@/lib/talks/membership";
import { clearQuizResultsCache } from "@/lib/activities/quiz-results";
import { validateQuizInput } from "@/lib/activities/quizzes";
import type { ActionFailure } from "@/lib/i18n/errors";

export type QuizActionResult = { ok: true } | ActionFailure;
export type QuizVoteResult = { ok: true; talkId?: string } | ActionFailure;

/**
 * Create a ready quiz and its options atomically: the definition joins the
 * creator's inventory and a ready instance joins the talk.
 */
export async function createQuizAction(
  talkId: string,
  _previous: QuizActionResult,
  formData: FormData,
): Promise<QuizActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  const rawCorrect = formData.get("correctIndex");
  const correctIndex =
    typeof rawCorrect === "string" && rawCorrect.trim() !== ""
      ? Number(rawCorrect)
      : Number.NaN;
  const validation = validateQuizInput({
    question: String(formData.get("question") ?? ""),
    options: formData.getAll("options").map(String),
    correctIndex,
    resultsIdentifiable: formData.get("resultsIdentifiable") !== null,
  });
  if (!validation.ok) {
    return validation;
  }

  let quizId = "";
  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "quiz", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    quizId = activity.id;
    await tx.insert(quizzes).values({
      activityId: quizId,
      question: validation.question,
      resultsIdentifiable: validation.resultsIdentifiable,
    });
    await tx.insert(quizOptions).values(
      validation.options.map((label, position) => ({
        quizId,
        label,
        position,
        isCorrect: position === validation.correctIndex,
      })),
    );
    await tx.insert(talkActivities).values({
      talkId,
      activityId: quizId,
      status: "ready",
    });
  });

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  redirect(`/talks/${talkId}/activities/${quizId}`);
}

/** Submit an attendee's one immutable choice for the talk's active instance. */
export async function submitQuizVoteAction(
  talkId: string,
  quizId: string,
  optionId: string,
): Promise<QuizVoteResult> {
  const attendee = await resolveTalkAttendee(talkId);
  if (!attendee) {
    return { ok: false, errorKey: "errors.quiz.noAccess" };
  }

  const db = getDb();
  let outcome: { ok: true; talkId: string } | ActionFailure;
  try {
    outcome = await db.transaction(async (tx) => {
      const instance = await loadTalkActivity(talkId, quizId, tx, {
        lock: "share",
      });
      if (!instance) {
        return { ok: false, errorKey: "errors.quiz.noAccess" };
      }
      if (!canVote(instance.status as ActivityStatus)) {
        return { ok: false, errorKey: "errors.quiz.notOpen" };
      }

      const [option] = await tx
        .select({ id: quizOptions.id })
        .from(quizOptions)
        .where(
          and(eq(quizOptions.id, optionId), eq(quizOptions.quizId, quizId)),
        )
        .limit(1)
        .for("share");
      if (!option) {
        return { ok: false, errorKey: "errors.quiz.voteRejected" };
      }

      await tx.insert(quizVotes).values({
        instanceId: instance.instanceId,
        quizId,
        userId: attendee.kind === "member" ? attendee.user.id : null,
        guestId: attendee.kind === "guest" ? attendee.guest.id : null,
        optionId,
      });
      return { ok: true, talkId };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, errorKey: "errors.quiz.alreadyVoted" };
    }
    throw error;
  }
  if (!outcome.ok) {
    return outcome;
  }

  clearQuizResultsCache(`${talkId}:${quizId}`);
  revalidatePath(`/talks/${talkId}/activities/${quizId}`);
  revalidatePath(`/talks/${talkId}/activities/${quizId}/results`);
  await publishActivityResultsChanged(talkId, quizId);
  // The client navigates to the results after playing the vote celebration,
  // so success returns the talk id instead of redirecting here.
  return { ok: true, talkId };
}
