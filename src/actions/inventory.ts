"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";

import { getDb } from "@/db";
import {
  activities,
  cloudActivities,
  pollOptions,
  polls,
  quizOptions,
  quizzes,
  talkActivities,
  talks,
  textActivities,
} from "@/db/schema";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import { requirePresenter } from "@/lib/auth/require-admin";
import { requireTalkManager } from "@/lib/talks/membership";
import { isUniqueViolation } from "@/lib/platform/db-errors";
import { validateCloudActivityInput } from "@/lib/activities/cloud-activity";
import { validatePollInput } from "@/lib/activities/polls";
import { validateQuizInput } from "@/lib/activities/quizzes";
import { validateTextActivityInput } from "@/lib/activities/text-activity";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";
import type { ActionFailure } from "@/lib/i18n/errors";

export type InventoryActionResult = { ok: true } | ActionFailure;
export type AssignActionResult = { ok: true; talkId?: string } | ActionFailure;

type OwnerGuard = { ok: true; userId: string } | ActionFailure;

/**
 * The definition's owner may assign, duplicate, or delete it from their
 * inventory; platform admins may act on any definition.
 */
async function requireActivityOwner(activityId: string): Promise<OwnerGuard> {
  const guard = await requirePresenter();
  if (!guard.ok) {
    return guard;
  }
  const [definition] = await getDb()
    .select({ ownerUserId: activities.ownerUserId })
    .from(activities)
    .where(eq(activities.id, activityId))
    .limit(1);
  if (!definition) {
    return { ok: false, errorKey: "errors.activity.notFound" };
  }
  if (definition.ownerUserId !== guard.user.id && guard.user.role !== "admin") {
    return { ok: false, errorKey: "errors.inventory.notYours" };
  }
  return { ok: true, userId: guard.user.id };
}

/** Create a poll definition directly in the inventory, unassigned. */
export async function createLibraryPollAction(
  _previous: InventoryActionResult,
  formData: FormData,
): Promise<InventoryActionResult> {
  const guard = await requirePresenter();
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

  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "poll", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    await tx.insert(polls).values({
      activityId: activity.id,
      question: validation.question,
      resultsIdentifiable: validation.resultsIdentifiable,
    });
    await tx.insert(pollOptions).values(
      validation.options.map((label, position) => ({
        pollId: activity.id,
        label,
        position,
      })),
    );
  });

  revalidatePath("/activities");
  redirect("/activities");
}

/** Create a quiz definition directly in the inventory, unassigned. */
export async function createLibraryQuizAction(
  _previous: InventoryActionResult,
  formData: FormData,
): Promise<InventoryActionResult> {
  const guard = await requirePresenter();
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

  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "quiz", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    await tx.insert(quizzes).values({
      activityId: activity.id,
      question: validation.question,
      resultsIdentifiable: validation.resultsIdentifiable,
    });
    await tx.insert(quizOptions).values(
      validation.options.map((label, position) => ({
        quizId: activity.id,
        label,
        position,
        isCorrect: position === validation.correctIndex,
      })),
    );
  });

  revalidatePath("/activities");
  redirect("/activities");
}

/** Create a text activity definition directly in the inventory, unassigned. */
export async function createLibraryTextAction(
  _previous: InventoryActionResult,
  formData: FormData,
): Promise<InventoryActionResult> {
  const guard = await requirePresenter();
  if (!guard.ok) {
    return guard;
  }

  const validation = validateTextActivityInput({
    prompt: String(formData.get("prompt") ?? ""),
    criteria: String(formData.get("criteria") ?? ""),
    resultsIdentifiable: formData.get("resultsIdentifiable") !== null,
  });
  if (!validation.ok) {
    return validation;
  }

  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "text", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    await tx.insert(textActivities).values({
      activityId: activity.id,
      prompt: validation.prompt,
      criteria: validation.criteria,
      resultsIdentifiable: validation.resultsIdentifiable,
    });
  });

  revalidatePath("/activities");
  redirect("/activities");
}

/** Create an idea cloud definition directly in the inventory, unassigned. */
export async function createLibraryCloudAction(
  _previous: InventoryActionResult,
  formData: FormData,
): Promise<InventoryActionResult> {
  const guard = await requirePresenter();
  if (!guard.ok) {
    return guard;
  }

  const validation = validateCloudActivityInput({
    prompt: String(formData.get("prompt") ?? ""),
  });
  if (!validation.ok) {
    return validation;
  }

  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "cloud", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    await tx.insert(cloudActivities).values({
      activityId: activity.id,
      prompt: validation.prompt,
    });
  });

  revalidatePath("/activities");
  redirect("/activities");
}

/**
 * Assigns a definition from the inventory to a talk: a new ready instance.
 * The talk manager must accept it and the definition must be the caller's
 * own (or the caller an admin).
 */
export async function assignActivityToTalkAction(
  activityId: string,
  talkId: string,
): Promise<AssignActionResult> {
  const owner = await requireActivityOwner(activityId);
  if (!owner.ok) {
    return owner;
  }

  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  try {
    await getDb().insert(talkActivities).values({
      talkId,
      activityId,
      status: "ready",
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, errorKey: "errors.inventory.alreadyAssigned" };
    }
    throw error;
  }

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  revalidatePath("/activities");
  return { ok: true, talkId };
}

/**
 * Removes a definition from a talk while its instance is still ready. Once
 * it has run, its results stay with the talk (the database enforces this).
 */
export async function unassignActivityFromTalkAction(
  talkId: string,
  activityId: string,
): Promise<InventoryActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  const db = getDb();
  const instance = await loadTalkActivity(talkId, activityId);
  if (!instance) {
    return { ok: false, errorKey: "errors.activity.notFound" };
  }
  if (instance.status !== "ready") {
    return { ok: false, errorKey: "errors.inventory.hasRun" };
  }

  await db.transaction(async (tx) => {
    // If the removed activity is the one on screen, the deck falls back to
    // its page position and every open screen reloads.
    await tx
      .update(talks)
      .set({
        currentActivityId: null,
        slideRevision: sql`${talks.slideRevision} + 1`,
      })
      .where(
        and(eq(talks.id, talkId), eq(talks.currentActivityId, activityId)),
      );
    await tx
      .delete(talkActivities)
      .where(
        and(
          eq(talkActivities.talkId, talkId),
          eq(talkActivities.activityId, activityId),
          eq(talkActivities.status, "ready"),
        ),
      );
  });

  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  revalidatePath("/activities");
  return { ok: true };
}

/**
 * Deletes a definition from the inventory. The database refuses once any
 * instance has run in any talk; ready instances (and their placements) are
 * removed with it.
 */
export async function deleteActivityAction(
  activityId: string,
): Promise<InventoryActionResult> {
  const owner = await requireActivityOwner(activityId);
  if (!owner.ok) {
    return owner;
  }

  const db = getDb();
  const assignedTalkIds = (
    await db
      .select({ talkId: talkActivities.talkId })
      .from(talkActivities)
      .where(eq(talkActivities.activityId, activityId))
  ).map((row) => row.talkId);

  await db
    .update(talks)
    .set({
      currentActivityId: null,
      slideRevision: sql`${talks.slideRevision} + 1`,
    })
    .where(eq(talks.currentActivityId, activityId));

  try {
    await db.delete(activities).where(eq(activities.id, activityId));
  } catch {
    return { ok: false, errorKey: "errors.inventory.hasRun" };
  }

  for (const talkId of new Set(assignedTalkIds)) {
    updateTag(`activities:${talkId}`);
    revalidatePath(`/talks/${talkId}`);
    revalidatePath(`/talks/${talkId}/activities`);
  }
  revalidatePath("/activities");
  return { ok: true };
}

/**
 * Duplicates a definition into a fresh, unassigned copy owned by the caller:
 * the escape hatch when a definition is frozen (it has run somewhere) and
 * the wording needs to change.
 */
export async function duplicateActivityAction(
  activityId: string,
): Promise<AssignActionResult> {
  const owner = await requireActivityOwner(activityId);
  if (!owner.ok) {
    return owner;
  }

  const db = getDb();
  const [definition] = await db
    .select({ type: activities.type })
    .from(activities)
    .where(eq(activities.id, activityId))
    .limit(1);
  if (!definition) {
    return { ok: false, errorKey: "errors.activity.notFound" };
  }

  // The copy's title marks it as a variant in the inventory.
  const suffix = createTranslator(await getLocale())("inventory.copySuffix");

  const newId = await db.transaction(async (tx): Promise<string | null> => {
    const [copy] = await tx
      .insert(activities)
      .values({ type: definition.type, ownerUserId: owner.userId })
      .returning({ id: activities.id });

    if (definition.type === "poll") {
      const [poll] = await tx
        .select({
          question: polls.question,
          resultsIdentifiable: polls.resultsIdentifiable,
        })
        .from(polls)
        .where(eq(polls.activityId, activityId))
        .limit(1);
      if (!poll) {
        return null;
      }
      await tx.insert(polls).values({
        activityId: copy.id,
        question: poll.question + suffix,
        resultsIdentifiable: poll.resultsIdentifiable,
      });
      const options = await tx
        .select({ label: pollOptions.label, position: pollOptions.position })
        .from(pollOptions)
        .where(eq(pollOptions.pollId, activityId))
        .orderBy(pollOptions.position);
      if (options.length > 0) {
        await tx.insert(pollOptions).values(
          options.map((option) => ({
            pollId: copy.id,
            label: option.label,
            position: option.position,
          })),
        );
      }
      return copy.id;
    }

    if (definition.type === "quiz") {
      const [quiz] = await tx
        .select({
          question: quizzes.question,
          resultsIdentifiable: quizzes.resultsIdentifiable,
        })
        .from(quizzes)
        .where(eq(quizzes.activityId, activityId))
        .limit(1);
      if (!quiz) {
        return null;
      }
      await tx.insert(quizzes).values({
        activityId: copy.id,
        question: quiz.question + suffix,
        resultsIdentifiable: quiz.resultsIdentifiable,
      });
      const options = await tx
        .select({
          label: quizOptions.label,
          position: quizOptions.position,
          isCorrect: quizOptions.isCorrect,
        })
        .from(quizOptions)
        .where(eq(quizOptions.quizId, activityId))
        .orderBy(quizOptions.position);
      if (options.length > 0) {
        await tx.insert(quizOptions).values(
          options.map((option) => ({
            quizId: copy.id,
            label: option.label,
            position: option.position,
            isCorrect: option.isCorrect,
          })),
        );
      }
      return copy.id;
    }

    if (definition.type === "text") {
      const [text] = await tx
        .select({
          prompt: textActivities.prompt,
          criteria: textActivities.criteria,
          resultsIdentifiable: textActivities.resultsIdentifiable,
        })
        .from(textActivities)
        .where(eq(textActivities.activityId, activityId))
        .limit(1);
      if (!text) {
        return null;
      }
      await tx.insert(textActivities).values({
        activityId: copy.id,
        prompt: text.prompt + suffix,
        criteria: text.criteria,
        resultsIdentifiable: text.resultsIdentifiable,
      });
      return copy.id;
    }

    if (definition.type === "cloud") {
      const [cloud] = await tx
        .select({ prompt: cloudActivities.prompt })
        .from(cloudActivities)
        .where(eq(cloudActivities.activityId, activityId))
        .limit(1);
      if (!cloud) {
        return null;
      }
      await tx.insert(cloudActivities).values({
        activityId: copy.id,
        prompt: cloud.prompt + suffix,
      });
      return copy.id;
    }

    return null;
  });

  if (!newId) {
    return { ok: false, errorKey: "errors.activity.notFound" };
  }

  revalidatePath("/activities");
  return { ok: true };
}
