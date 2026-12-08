import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";

import { getDb, type Db, type DbTx } from "@/db";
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
  textRankingRuns,
  type TalkRow,
} from "@/db/schema";
import type { ActivityStatus, ActivityType } from "@/lib/activities/activities";

export type SlideDirection = "next" | "previous";

/** The latest ranking attempt of a text activity. */
export type RankingRunStatus = "running" | "succeeded" | "failed";

/** The activity on screen, with what the deck needs to label it. */
export type SlideActivity = {
  id: string;
  type: ActivityType;
  status: ActivityStatus;
  question: string;
  /** Null for activities that never rank, or before the first attempt. */
  ranking: RankingRunStatus | null;
};

/** The talk's live activity when the deck has moved past it. */
export type SlideLiveActivity = {
  id: string;
  type: ActivityType;
  status: ActivityStatus;
  question: string;
  ranking: RankingRunStatus | null;
};

/** What the forward button will land on, so the remote can show it first. */
export type NextStep =
  | {
      kind: "activity";
      id: string;
      type: ActivityType;
      question: string;
      optionCount: number | null;
    }
  | { kind: "slide"; slide: number }
  | null;

/** The position as clients see it: page, total, step, and a revision. */
export type SlidePosition = {
  slide: number;
  count: number | null;
  revision: number;
  activity: SlideActivity | null;
  live: SlideLiveActivity | null;
  next: NextStep;
};

/** Everything the present screen polls for. */
export type SlideState = SlidePosition & {
  slidesUpdatedAt: string | null;
};

type Placement = {
  activityId: string;
  afterSlide: number;
  position: number;
};

/** Keeps a page inside the deck we know about, and never below the first. */
export function clampSlide(slide: number, count: number | null): number {
  if (count === null) {
    return Math.max(1, slide);
  }
  return Math.min(Math.max(1, slide), count);
}

const activityQuestion = sql<string>`coalesce(${polls.question}, ${quizzes.question}, ${textActivities.prompt}, ${cloudActivities.prompt})`;

/** `locked` alone cannot tell a run in flight from one that failed. */
const latestRankingStatus = sql<RankingRunStatus | null>`(
  select ${textRankingRuns.status}
  from ${textRankingRuns}
  where ${textRankingRuns.instanceId} = ${talkActivities.id}
    and ${textRankingRuns.activityId} = ${talkActivities.activityId}
  order by ${textRankingRuns.startedAt} desc
  limit 1
)`;

/** Reads one activity with its status in this talk and its type-specific question. */
async function readActivity(
  db: Db | DbTx,
  talkId: string,
  activityId: string,
): Promise<SlideActivity | null> {
  const [row] = await db
    .select({
      id: activities.id,
      type: activities.type,
      status: talkActivities.status,
      question: activityQuestion,
      ranking: latestRankingStatus,
    })
    .from(talkActivities)
    .innerJoin(activities, eq(activities.id, talkActivities.activityId))
    .leftJoin(polls, eq(polls.activityId, activities.id))
    .leftJoin(quizzes, eq(quizzes.activityId, activities.id))
    .leftJoin(textActivities, eq(textActivities.activityId, activities.id))
    .leftJoin(cloudActivities, eq(cloudActivities.activityId, activities.id))
    .where(
      and(
        eq(talkActivities.talkId, talkId),
        eq(talkActivities.activityId, activityId),
      ),
    )
    .limit(1);
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    type: row.type as ActivityType,
    status: row.status as ActivityStatus,
    question: row.question,
    ranking: row.ranking,
  };
}

/** The talk's live activity, or null when it is the one on screen. */
async function readLiveActivity(
  db: Db | DbTx,
  talkId: string,
  onScreenId: string | null,
): Promise<SlideLiveActivity | null> {
  const [row] = await db
    .select({
      id: activities.id,
      type: activities.type,
      status: talkActivities.status,
      question: activityQuestion,
      ranking: latestRankingStatus,
    })
    .from(talkActivities)
    .innerJoin(activities, eq(activities.id, talkActivities.activityId))
    .leftJoin(polls, eq(polls.activityId, activities.id))
    .leftJoin(quizzes, eq(quizzes.activityId, activities.id))
    .leftJoin(textActivities, eq(textActivities.activityId, activities.id))
    .leftJoin(cloudActivities, eq(cloudActivities.activityId, activities.id))
    .where(
      and(
        eq(talkActivities.talkId, talkId),
        inArray(talkActivities.status, ["active", "locked"]),
      ),
    )
    .limit(1);
  if (!row || row.id === onScreenId) {
    return null;
  }
  return {
    id: row.id,
    type: row.type as ActivityType,
    status: row.status as ActivityStatus,
    question: row.question,
    ranking: row.ranking,
  };
}

/** Reads the talk's slide position, or null when the talk does not exist. */
export async function readSlideState(
  talkId: string,
  db: Db = getDb(),
): Promise<SlideState | null> {
  const [row] = await db
    .select({
      slide: talks.currentSlide,
      count: talks.slideCount,
      revision: talks.slideRevision,
      slidesUpdatedAt: talks.slidesUpdatedAt,
      currentActivityId: talks.currentActivityId,
    })
    .from(talks)
    .where(eq(talks.id, talkId))
    .limit(1);
  if (!row) {
    return null;
  }

  const slide = clampSlide(row.slide, row.count);
  const [activity, live, next] = await Promise.all([
    row.currentActivityId
      ? readActivity(db, talkId, row.currentActivityId)
      : Promise.resolve(null),
    readLiveActivity(db, talkId, row.currentActivityId),
    readPlacements(db, talkId).then((placements) =>
      readNextStep(
        db,
        talkId,
        {
          slide,
          count: row.count,
          activityId: row.currentActivityId,
        },
        placements,
      ),
    ),
  ]);

  return {
    slide,
    count: row.count,
    revision: row.revision,
    slidesUpdatedAt: row.slidesUpdatedAt?.toISOString() ?? null,
    activity,
    live,
    next,
  };
}

/** One step forward or backward through the pages and the activities. */
function nextStep(
  current: { slide: number; count: number | null; activityId: string | null },
  placements: Placement[],
): { slide: number; activityId: string | null } {
  const gap = (page: number) =>
    placements.filter((placement) => placement.afterSlide === page);

  if (current.activityId !== null) {
    const placement = placements.find(
      (candidate) => candidate.activityId === current.activityId,
    );
    if (placement) {
      const ordered = gap(placement.afterSlide);
      const index = ordered.findIndex(
        (candidate) => candidate.activityId === placement.activityId,
      );
      if (index >= 0 && index + 1 < ordered.length) {
        return {
          slide: placement.afterSlide,
          activityId: ordered[index + 1].activityId,
        };
      }
      return {
        slide: clampSlide(placement.afterSlide + 1, current.count),
        activityId: null,
      };
    }
  }

  if (current.count !== null && current.slide >= current.count) {
    return { slide: current.slide, activityId: null };
  }
  const ordered = gap(current.slide);
  if (ordered.length > 0) {
    return { slide: current.slide, activityId: ordered[0].activityId };
  }
  return {
    slide: clampSlide(current.slide + 1, current.count),
    activityId: null,
  };
}

function previousStep(
  current: { slide: number; count: number | null; activityId: string | null },
  placements: Placement[],
): { slide: number; activityId: string | null } {
  const gap = (page: number) =>
    placements.filter((placement) => placement.afterSlide === page);

  if (current.activityId !== null) {
    const placement = placements.find(
      (candidate) => candidate.activityId === current.activityId,
    );
    if (placement) {
      const ordered = gap(placement.afterSlide);
      const index = ordered.findIndex(
        (candidate) => candidate.activityId === placement.activityId,
      );
      if (index > 0) {
        return {
          slide: placement.afterSlide,
          activityId: ordered[index - 1].activityId,
        };
      }
      return {
        slide: clampSlide(placement.afterSlide, current.count),
        activityId: null,
      };
    }
    return { slide: current.slide, activityId: null };
  }

  if (current.slide <= 1) {
    return { slide: 1, activityId: null };
  }
  const page = clampSlide(current.slide - 1, current.count);
  const ordered = gap(page);
  if (ordered.length > 0) {
    return {
      slide: page,
      activityId: ordered[ordered.length - 1].activityId,
    };
  }
  return { slide: page, activityId: null };
}

/** Every placement in the deck, ordered so the gaps and their steps keep order. */
async function readPlacements(
  db: Db | DbTx,
  talkId: string,
): Promise<Placement[]> {
  const rows = await db
    .select({
      activityId: talkActivities.activityId,
      afterSlide: talkActivities.afterSlide,
      position: talkActivities.position,
    })
    .from(talkActivities)
    .where(
      and(
        eq(talkActivities.talkId, talkId),
        isNotNull(talkActivities.afterSlide),
      ),
    )
    .orderBy(talkActivities.afterSlide, talkActivities.position);

  return rows.flatMap((row) =>
    row.afterSlide !== null && row.position !== null
      ? [
          {
            activityId: row.activityId,
            afterSlide: row.afterSlide,
            position: row.position,
          },
        ]
      : [],
  );
}

/** Options to pick from, for polls and quizzes; null for walls and clouds. */
const activityOptionCount = sql<number | null>`case
  when ${activities.type} = 'poll' then (
    select count(*)::int from ${pollOptions} where ${pollOptions.pollId} = ${polls.activityId}
  )
  when ${activities.type} = 'quiz' then (
    select count(*)::int from ${quizOptions} where ${quizOptions.quizId} = ${quizzes.activityId}
  )
  else null
end`;

/** The activity the forward button will land on, with a hint of its size. */
async function readNextActivity(
  db: Db | DbTx,
  talkId: string,
  activityId: string,
): Promise<Extract<NextStep, { kind: "activity" }> | null> {
  const [row] = await db
    .select({
      id: activities.id,
      type: activities.type,
      question: activityQuestion,
      optionCount: activityOptionCount,
    })
    .from(talkActivities)
    .innerJoin(activities, eq(activities.id, talkActivities.activityId))
    .leftJoin(polls, eq(polls.activityId, activities.id))
    .leftJoin(quizzes, eq(quizzes.activityId, activities.id))
    .leftJoin(textActivities, eq(textActivities.activityId, activities.id))
    .leftJoin(cloudActivities, eq(cloudActivities.activityId, activities.id))
    .where(
      and(
        eq(talkActivities.talkId, talkId),
        eq(talkActivities.activityId, activityId),
      ),
    )
    .limit(1);
  if (!row) {
    return null;
  }
  return {
    kind: "activity",
    id: row.id,
    type: row.type as ActivityType,
    question: row.question,
    optionCount: row.optionCount,
  };
}

/**
 * The step after the current one, from the same logic the forward button runs
 * so the preview can never disagree with a tap. Null when the deck is over.
 */
async function readNextStep(
  db: Db | DbTx,
  talkId: string,
  current: { slide: number; count: number | null; activityId: string | null },
  placements: Placement[],
): Promise<NextStep> {
  const target = nextStep(
    {
      slide: current.slide,
      count: current.count,
      activityId: current.activityId,
    },
    placements,
  );

  if (target.activityId !== null) {
    const activity = await readNextActivity(db, talkId, target.activityId);
    if (activity !== null) {
      return activity;
    }
  }

  if (target.slide > current.slide) {
    return { kind: "slide", slide: target.slide };
  }
  return null;
}

/**
 * Moves one step in a single transaction, so two taps racing each other still
 * advance twice. The talk row lock serialises taps from the laptop and the
 * phone; the upper bound is the stored count when it is known.
 */
export async function moveSlide(
  talkId: string,
  direction: SlideDirection,
  db: Db = getDb(),
): Promise<SlidePosition | null> {
  return db.transaction(async (tx) => {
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
      return null;
    }

    const placements = await readPlacements(tx, talkId);

    const target = (direction === "next" ? nextStep : previousStep)(
      {
        slide: talk.slide,
        count: talk.count,
        activityId: talk.currentActivityId,
      },
      placements,
    );

    const [updated] = await tx
      .update(talks)
      .set({
        currentSlide: target.slide,
        currentActivityId: target.activityId,
        slideRevision: sql`${talks.slideRevision} + 1`,
      })
      .where(eq(talks.id, talkId))
      .returning({
        slide: talks.currentSlide,
        count: talks.slideCount,
        revision: talks.slideRevision,
        currentActivityId: talks.currentActivityId,
      });
    if (!updated) {
      return null;
    }

    const slide = clampSlide(updated.slide, updated.count);
    const [activity, live, next] = await Promise.all([
      updated.currentActivityId
        ? readActivity(tx, talkId, updated.currentActivityId)
        : Promise.resolve(null),
      readLiveActivity(tx, talkId, updated.currentActivityId),
      readNextStep(
        tx,
        talkId,
        {
          slide,
          count: updated.count,
          activityId: updated.currentActivityId,
        },
        placements,
      ),
    ]);

    return {
      slide,
      count: updated.count,
      revision: updated.revision,
      activity,
      live,
      next,
    };
  });
}

/**
 * Stores the deck's page count. Only bumps the revision when something actually
 * changed, so repeated reports from a reconnecting screen are free.
 */
export async function reportSlideCount(
  talkId: string,
  count: number,
  db: Db = getDb(),
): Promise<SlidePosition | null> {
  const clamped = sql`least(greatest(${talks.currentSlide}, 1), ${count})`;
  const [row] = await db
    .update(talks)
    .set({
      slideCount: count,
      currentSlide: clamped,
      slideRevision: sql`case
        when ${talks.slideCount} is distinct from ${count}
          or ${talks.currentSlide} <> ${clamped}
        then ${talks.slideRevision} + 1
        else ${talks.slideRevision}
      end`,
    })
    .where(eq(talks.id, talkId))
    .returning({
      slide: talks.currentSlide,
      count: talks.slideCount,
      revision: talks.slideRevision,
      currentActivityId: talks.currentActivityId,
    });
  if (!row) {
    return null;
  }

  const slide = clampSlide(row.slide, row.count);
  const [activity, live, next] = await Promise.all([
    row.currentActivityId
      ? readActivity(db, talkId, row.currentActivityId)
      : Promise.resolve(null),
    readLiveActivity(db, talkId, row.currentActivityId),
    readPlacements(db, talkId).then((placements) =>
      readNextStep(
        db,
        talkId,
        {
          slide,
          count: row.count,
          activityId: row.currentActivityId,
        },
        placements,
      ),
    ),
  ]);
  return {
    slide,
    count: row.count,
    revision: row.revision,
    activity,
    live,
    next,
  };
}

/** Deletes every placement in a talk's deck. */
async function deletePlacements(tx: DbTx, talkId: string): Promise<void> {
  await tx
    .update(talkActivities)
    .set({ afterSlide: null, position: null })
    .where(eq(talkActivities.talkId, talkId));
}

/**
 * Records a completed upload: a new deck starts from its first page, forgets the
 * old page count and every placement, and counts as a position change so open
 * screens reload.
 */
export async function markSlidesUploaded(
  talkId: string,
  db: Db = getDb(),
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(talks)
      .set({
        slidesUpdatedAt: new Date(),
        currentSlide: 1,
        currentActivityId: null,
        slideCount: null,
        slideRevision: sql`${talks.slideRevision} + 1`,
      })
      .where(eq(talks.id, talkId))
      .returning({ id: talks.id });
    if (!row) {
      return false;
    }

    await deletePlacements(tx, talkId);
    return true;
  });
}

/**
 * Removes the deck: the talk has no PDF, no page count, no plan, and sits on
 * its first page again. The caller deletes the stored object.
 */
export async function clearSlides(
  talkId: string,
  db: Db = getDb(),
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(talks)
      .set({
        slidesUpdatedAt: null,
        currentSlide: 1,
        currentActivityId: null,
        slideCount: null,
        slideRevision: sql`${talks.slideRevision} + 1`,
      })
      .where(eq(talks.id, talkId))
      .returning({ id: talks.id });
    if (!row) {
      return false;
    }

    await deletePlacements(tx, talkId);
    return true;
  });
}

/** Turns a loaded talk row into the payload both screens poll for. */
export function slideStateFromTalk(talk: TalkRow): SlideState {
  const slide = clampSlide(talk.currentSlide, talk.slideCount);
  return {
    slide,
    count: talk.slideCount,
    revision: talk.slideRevision,
    slidesUpdatedAt: talk.slidesUpdatedAt?.toISOString() ?? null,
    activity: null,
    live: null,
    next:
      talk.slideCount !== null && slide >= talk.slideCount
        ? null
        : { kind: "slide", slide: clampSlide(slide + 1, talk.slideCount) },
  };
}
