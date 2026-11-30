import { and, eq, sql } from "drizzle-orm";

import { getDb, type Db } from "@/db";
import type { ErrorKey } from "@/lib/i18n/dictionaries/en";
import {
  activities,
  cloudActivities,
  polls,
  quizzes,
  talkActivities,
  talks,
  textActivities,
} from "@/db/schema";
import type { ActivityStatus, ActivityType } from "@/lib/activities/activities";
import { clampSlide } from "@/lib/deck/slide-state";

export type DeckPlanEntry = {
  id: string;
  type: ActivityType;
  status: ActivityStatus;
  question: string;
};

export type DeckPlacement = {
  activityId: string;
  afterSlide: number;
  position: number;
};

export type DeckPlan = {
  activities: DeckPlanEntry[];
  placements: DeckPlacement[];
};

export type DeckPlanInput = {
  pageCount: number;
  placements: { activityId: string; afterSlide: number }[];
};

export type DeckPlanResult = { ok: true } | { ok: false; errorKey: ErrorKey };

const MAX_PAGES = 2_000;

const activityQuestion = sql<string>`coalesce(${polls.question}, ${quizzes.question}, ${textActivities.prompt}, ${cloudActivities.prompt})`;

/** Every activity assigned to a talk and every placement, for the plan editor. */
export async function loadDeckPlan(
  talkId: string,
  db: Db = getDb(),
): Promise<DeckPlan> {
  const rows = await db
    .select({
      id: activities.id,
      type: activities.type,
      status: talkActivities.status,
      afterSlide: talkActivities.afterSlide,
      position: talkActivities.position,
      question: activityQuestion,
    })
    .from(talkActivities)
    .innerJoin(activities, eq(activities.id, talkActivities.activityId))
    .leftJoin(polls, eq(polls.activityId, activities.id))
    .leftJoin(quizzes, eq(quizzes.activityId, activities.id))
    .leftJoin(textActivities, eq(textActivities.activityId, activities.id))
    .leftJoin(cloudActivities, eq(cloudActivities.activityId, activities.id))
    .where(eq(talkActivities.talkId, talkId))
    .orderBy(talkActivities.createdAt);

  return {
    activities: rows.map((row) => ({
      id: row.id,
      type: row.type as ActivityType,
      status: row.status as ActivityStatus,
      question: row.question,
    })),
    placements: rows.flatMap((row) =>
      row.afterSlide === null || row.position === null
        ? []
        : [
            {
              activityId: row.id,
              afterSlide: row.afterSlide,
              position: row.position,
            },
          ],
    ),
  };
}

/**
 * Replaces a talk's whole plan. A newly placed activity must be ready; one
 * that is already in the deck keeps its place when it goes live or closes.
 */
export async function saveDeckPlan(
  talkId: string,
  input: DeckPlanInput,
  db: Db = getDb(),
): Promise<DeckPlanResult> {
  const { pageCount, placements } = input;
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_PAGES) {
    return { ok: false, errorKey: "errors.deck.pageCountInvalid" };
  }

  const seen = new Set<string>();
  for (const placement of placements) {
    if (seen.has(placement.activityId)) {
      return {
        ok: false,
        errorKey: "errors.deck.duplicateActivity",
      };
    }
    seen.add(placement.activityId);
    if (
      !Number.isInteger(placement.afterSlide) ||
      placement.afterSlide < 1 ||
      placement.afterSlide > pageCount - 1
    ) {
      return {
        ok: false,
        errorKey: "errors.deck.betweenPages",
      };
    }
  }

  return db.transaction(async (tx): Promise<DeckPlanResult> => {
    const [talk] = await tx
      .select({
        slide: talks.currentSlide,
        count: talks.slideCount,
        currentActivityId: talks.currentActivityId,
      })
      .from(talks)
      .where(eq(talks.id, talkId))
      .limit(1)
      .for("update");
    if (!talk) {
      return { ok: false, errorKey: "errors.talk.notFound" };
    }

    const instances = await tx
      .select({
        activityId: talkActivities.activityId,
        status: talkActivities.status,
        afterSlide: talkActivities.afterSlide,
      })
      .from(talkActivities)
      .where(eq(talkActivities.talkId, talkId));
    const statusById = new Map(
      instances.map((instance) => [instance.activityId, instance.status]),
    );
    const alreadyPlaced = new Set(
      instances
        .filter((instance) => instance.afterSlide !== null)
        .map((instance) => instance.activityId),
    );

    for (const placement of placements) {
      const status = statusById.get(placement.activityId);
      if (status === undefined) {
        return {
          ok: false,
          errorKey: "errors.deck.activityNotInTalk",
        };
      }
      if (status !== "ready" && !alreadyPlaced.has(placement.activityId)) {
        return {
          ok: false,
          errorKey: "errors.deck.notReady",
        };
      }
    }

    // Unplace everything first, then write the new plan. Placement lives on
    // the instance row, so the whole plan is a small set of column updates.
    await tx
      .update(talkActivities)
      .set({ afterSlide: null, position: null })
      .where(eq(talkActivities.talkId, talkId));

    const nextPosition = new Map<number, number>();
    for (const placement of placements) {
      const position = nextPosition.get(placement.afterSlide) ?? 0;
      nextPosition.set(placement.afterSlide, position + 1);
      await tx
        .update(talkActivities)
        .set({ afterSlide: placement.afterSlide, position })
        .where(
          and(
            eq(talkActivities.talkId, talkId),
            eq(talkActivities.activityId, placement.activityId),
          ),
        );
    }

    const currentPlacement =
      talk.currentActivityId === null
        ? null
        : (placements.find(
            (placement) => placement.activityId === talk.currentActivityId,
          ) ?? null);
    const stepGone =
      talk.currentActivityId !== null &&
      (currentPlacement === null || currentPlacement.afterSlide !== talk.slide);

    const countChanged = talk.count !== pageCount;
    if (countChanged || stepGone) {
      await tx
        .update(talks)
        .set({
          slideCount: pageCount,
          currentSlide: clampSlide(talk.slide, pageCount),
          ...(stepGone ? { currentActivityId: null } : {}),
          slideRevision: sql`${talks.slideRevision} + 1`,
        })
        .where(eq(talks.id, talkId));
    }

    return { ok: true };
  });
}
