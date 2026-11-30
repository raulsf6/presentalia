"use server";

import { and, asc, eq, isNotNull, lt, or } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";

import { getDb, type Db, type DbTx } from "@/db";
import {
  activities,
  talkActivities,
  textActivities,
  textAnswers,
  textRankingRuns,
  textRankings,
} from "@/db/schema";
import {
  canAcceptAnswers,
  canPublishUnranked,
  canRank,
} from "@/lib/activities/activities";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import { isUniqueViolation } from "@/lib/platform/db-errors";
import {
  requireTalkManager,
  resolveTalkAttendee,
} from "@/lib/talks/membership";
import { logServerError } from "@/lib/platform/server-log";
import {
  publishActivityResultsChanged,
  publishActivityStatusChanged,
} from "@/lib/platform/live-event-bus";
import {
  RANKED_ANSWER_LIMIT,
  validateTextActivityInput,
  validateTextAnswer,
} from "@/lib/activities/text-activity";
import {
  RANKING_PROMPT_VERSION,
  RANKING_STALE_MS,
  generateRankingWithGateway,
  rankTextAnswers,
  type RankingAnswer,
} from "@/lib/activities/text-ranking";
import type { ActionFailure } from "@/lib/i18n/errors";
import { isLocale, type Locale } from "@/lib/i18n/config";

export type TextActionResult = { ok: true } | ActionFailure;
export type TextAnswerResult = { ok: true; talkId?: string } | ActionFailure;

type PreparedRanking =
  | {
      ok: true;
      runId: string;
      answers: { id: string; body: string; createdAt: Date }[];
    }
  | ActionFailure;

/**
 * Create a ready text activity atomically: the definition joins the creator's
 * inventory and a ready instance joins the talk.
 */
export async function createTextActivityAction(
  talkId: string,
  _previous: TextActionResult,
  formData: FormData,
): Promise<TextActionResult> {
  const guard = await requireTalkManager(talkId);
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

  let activityId = "";
  await getDb().transaction(async (tx) => {
    const [activity] = await tx
      .insert(activities)
      .values({ type: "text", ownerUserId: guard.user.id })
      .returning({ id: activities.id });
    activityId = activity.id;
    await tx.insert(textActivities).values({
      activityId,
      prompt: validation.prompt,
      criteria: validation.criteria,
      resultsIdentifiable: validation.resultsIdentifiable,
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

/** Submit an attendee's one immutable answer while the instance is active. */
export async function submitTextAnswerAction(
  talkId: string,
  activityId: string,
  rawBody: string,
): Promise<TextAnswerResult> {
  const validation = validateTextAnswer(rawBody);
  if (!validation.ok) {
    return validation;
  }

  const attendee = await resolveTalkAttendee(talkId);
  if (!attendee) {
    return { ok: false, errorKey: "errors.text.noAccess" };
  }

  let outcome: { ok: true; talkId: string } | ActionFailure;
  try {
    outcome = await getDb().transaction(async (tx) => {
      const instance = await loadTalkActivity(talkId, activityId, tx, {
        lock: "share",
      });
      if (!instance) {
        return { ok: false, errorKey: "errors.text.noAccess" };
      }
      if (!canAcceptAnswers(instance.status)) {
        return {
          ok: false,
          errorKey: "errors.text.notAccepting",
        };
      }

      await tx.insert(textAnswers).values({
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
      return { ok: false, errorKey: "errors.text.alreadyAnswered" };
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

/**
 * Rank the answers and close the instance. Locks first, calls the model
 * outside any transaction, then stores the run and closes in one transaction.
 * A failure leaves the instance locked so the presenter can retry or publish
 * every answer.
 */
export async function rankTextActivityAction(
  talkId: string,
  activityId: string,
  locale?: Locale,
): Promise<TextActionResult> {
  const db = getDb();
  const instance = await loadTalkActivity(talkId, activityId);
  if (!instance) {
    return {
      ok: false,
      errorKey: "errors.text.notFound",
    };
  }

  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }
  if (!canRank(instance.status)) {
    return { ok: false, errorKey: "errors.text.cannotRank" };
  }

  const [definition] = await db
    .select({
      prompt: textActivities.prompt,
      criteria: textActivities.criteria,
    })
    .from(textActivities)
    .where(eq(textActivities.activityId, activityId))
    .limit(1);
  if (!definition) {
    return {
      ok: false,
      errorKey: "errors.text.notFound",
    };
  }

  await sweepStaleRuns(db, instance.instanceId, activityId);

  // Lock the instance and take the answer snapshot in one short transaction.
  // `FOR UPDATE` conflicts with the FOR SHARE lock in submitTextAnswerAction,
  // so an in-flight answer either lands before the lock and is ranked, or sees
  // `locked` and is rejected. The model call happens after this commits.
  let prepared: PreparedRanking;
  try {
    prepared = await db.transaction(async (tx): Promise<PreparedRanking> => {
      const current = await loadTalkActivity(talkId, activityId, tx, {
        lock: "update",
      });
      if (!current) {
        return {
          ok: false,
          errorKey: "errors.text.notFound",
        };
      }
      if (!canRank(current.status)) {
        return { ok: false, errorKey: "errors.text.cannotRank" };
      }

      const answers = await tx
        .select({
          id: textAnswers.id,
          body: textAnswers.body,
          createdAt: textAnswers.createdAt,
        })
        .from(textAnswers)
        .where(
          and(
            eq(textAnswers.instanceId, current.instanceId),
            eq(textAnswers.activityId, activityId),
            or(isNotNull(textAnswers.userId), isNotNull(textAnswers.guestId)),
          ),
        )
        .orderBy(asc(textAnswers.createdAt), asc(textAnswers.id));

      if (answers.length === 0) {
        return { ok: false, errorKey: "errors.text.noAnswers" };
      }
      if (answers.length > RANKED_ANSWER_LIMIT) {
        return {
          ok: false,
          errorKey: "errors.text.tooManyAnswers",
          errorParams: {
            count: answers.length,
            limit: RANKED_ANSWER_LIMIT,
          },
        };
      }

      if (current.status === "active") {
        await tx
          .update(talkActivities)
          .set({ status: "locked", launchedAt: new Date() })
          .where(
            and(
              eq(talkActivities.talkId, talkId),
              eq(talkActivities.activityId, activityId),
              eq(talkActivities.status, "active"),
            ),
          );
      }

      const [run] = await tx
        .insert(textRankingRuns)
        .values({
          instanceId: current.instanceId,
          activityId,
          status: "running",
          model: process.env.RANKING_MODEL ?? null,
          promptVersion: RANKING_PROMPT_VERSION,
          criteriaSnapshot: definition.criteria,
          answerCount: answers.length,
        })
        .returning({ id: textRankingRuns.id });

      return { ok: true, runId: run.id, answers };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, errorKey: "errors.text.rankingRunning" };
    }
    throw error;
  }
  if (!prepared.ok) {
    return prepared;
  }

  const { runId, answers } = prepared;

  // The overview changes from LIVE to RANKING as soon as this commits, while
  // the model call may take a while. Invalidate and signal before waiting.
  revalidateText(talkId, activityId);
  await publishActivityStatusChanged(talkId, { activityId });

  const rankingAnswers: RankingAnswer[] = answers.map((answer) => ({
    id: answer.id,
    text: answer.body,
    createdAt: answer.createdAt,
  }));

  let result;
  try {
    result = await rankTextAnswers(
      {
        prompt: definition.prompt,
        criteria: definition.criteria,
        answers: rankingAnswers,
        locale: isLocale(locale) ? locale : "en",
      },
      generateRankingWithGateway,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ranking failed.";
    await db
      .update(textRankingRuns)
      .set({ status: "failed", finishedAt: new Date(), error: message })
      .where(eq(textRankingRuns.id, runId));
    logServerError("text.rank", error, { activityId, runId });
    revalidateText(talkId, activityId);
    return {
      ok: false,
      errorKey: "errors.text.rankingFailed",
    };
  }

  const now = new Date();
  try {
    await db.transaction(async (tx) => {
      const rows = [
        ...result.ranked.map((row) => ({
          runId,
          answerId: row.answerId,
          rank: row.rank,
          score: row.score,
          rationale: row.rationale,
          dropReason: null,
        })),
        ...result.dropped.map((row) => ({
          runId,
          answerId: row.answerId,
          rank: null,
          score: null,
          rationale: null,
          dropReason: row.reason,
        })),
      ];
      await tx.insert(textRankings).values(rows);
      await tx
        .update(textRankingRuns)
        .set({
          status: "succeeded",
          summary: result.summary,
          generationId: result.generationId,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          finishedAt: now,
          publishedAt: now,
        })
        .where(eq(textRankingRuns.id, runId));
      const closed = await tx
        .update(talkActivities)
        .set({ status: "closed", closedAt: now })
        .where(
          and(
            eq(talkActivities.talkId, talkId),
            eq(talkActivities.activityId, activityId),
            eq(talkActivities.status, "locked"),
          ),
        )
        .returning({ id: talkActivities.id });
      if (closed.length === 0) {
        throw new Error("Activity was not in a rankable state.");
      }
    });
  } catch (error) {
    await db
      .update(textRankingRuns)
      .set({
        status: "failed",
        finishedAt: new Date(),
        error: "Ranking could not be stored.",
      })
      .where(
        and(
          eq(textRankingRuns.id, runId),
          eq(textRankingRuns.status, "running"),
        ),
      );
    logServerError("text.rank.write", error, { activityId, runId });
    revalidateText(talkId, activityId);
    return {
      ok: false,
      errorKey: "errors.text.rankingNotSaved",
    };
  }

  revalidateText(talkId, activityId);
  await publishActivityStatusChanged(talkId, { activityId });
  return { ok: true };
}

/** Close without ranking. Also the escape hatch after a failed run. */
export async function publishTextUnrankedAction(
  talkId: string,
  activityId: string,
): Promise<TextActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }

  // Serialize against the rank transaction so a run cannot start between the
  // check and the close. Stale runs are swept first, so a dead invocation does
  // not block the escape hatch.
  const db = getDb();
  const outcome = await db.transaction(
    async (tx): Promise<{ ok: true; talkId: string } | ActionFailure> => {
      const current = await loadTalkActivity(talkId, activityId, tx, {
        lock: "update",
      });
      if (!current) {
        return {
          ok: false,
          errorKey: "errors.text.notFound",
        };
      }
      if (!canPublishUnranked(current.status)) {
        return { ok: false, errorKey: "errors.text.cannotClose" };
      }

      await sweepStaleRuns(tx, current.instanceId, activityId);

      const [running] = await tx
        .select({ id: textRankingRuns.id })
        .from(textRankingRuns)
        .where(
          and(
            eq(textRankingRuns.instanceId, current.instanceId),
            eq(textRankingRuns.activityId, activityId),
            eq(textRankingRuns.status, "running"),
          ),
        )
        .limit(1);
      if (running) {
        return {
          ok: false,
          errorKey: "errors.text.rankingStillRunning",
        };
      }

      await tx
        .update(talkActivities)
        .set({ status: "closed", closedAt: new Date() })
        .where(
          and(
            eq(talkActivities.talkId, talkId),
            eq(talkActivities.activityId, activityId),
          ),
        );
      return { ok: true, talkId };
    },
  );
  if (!outcome.ok) {
    return outcome;
  }

  revalidateText(talkId, activityId);
  await publishActivityStatusChanged(talkId, { activityId });
  return { ok: true };
}

/** A killed invocation must not block retries forever. */
async function sweepStaleRuns(
  db: Db | DbTx,
  instanceId: string,
  activityId: string,
): Promise<void> {
  const cutoff = new Date(Date.now() - RANKING_STALE_MS);
  await db
    .update(textRankingRuns)
    .set({
      status: "failed",
      finishedAt: new Date(),
      error: "Ranking timed out.",
    })
    .where(
      and(
        eq(textRankingRuns.instanceId, instanceId),
        eq(textRankingRuns.activityId, activityId),
        eq(textRankingRuns.status, "running"),
        lt(textRankingRuns.startedAt, cutoff),
      ),
    );
}

function revalidateText(talkId: string, activityId: string): void {
  updateTag(`activities:${talkId}`);
  revalidatePath(`/talks/${talkId}`);
  revalidatePath(`/talks/${talkId}/activities`);
  revalidatePath(`/talks/${talkId}/activities/${activityId}`);
  revalidatePath(`/talks/${talkId}/activities/${activityId}/results`);
}
