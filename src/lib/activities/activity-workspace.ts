import { and, asc, eq } from "drizzle-orm";

import { getDb, type Db } from "@/db";
import {
  activities,
  cloudActivities,
  cloudAnswers,
  pollOptions,
  pollVotes,
  polls,
  quizOptions,
  quizVotes,
  quizzes,
  talkActivities,
  textActivities,
  textAnswers,
} from "@/db/schema";
import {
  attendeeVoteKey,
  loadTalkAccess,
  type TalkAccess,
} from "@/lib/talks/membership";
import {
  loadTalkActivity,
  type TalkActivityInstance,
} from "@/lib/activities/talk-activities";

export type ActivityDetail = {
  id: string;
  talkId: string;
  type: string;
  status: string;
};

export type ActivityPageContext = {
  access: TalkAccess;
  activity: ActivityDetail;
};

export type PollWorkspace = {
  question: string;
  resultsIdentifiable: boolean;
  options: { id: string; label: string }[];
};

export type QuizWorkspace = {
  question: string;
  resultsIdentifiable: boolean;
  options: { id: string; label: string; isCorrect: boolean }[];
};

export type TextWorkspace = {
  prompt: string;
  criteria: string;
  resultsIdentifiable: boolean;
};

export type CloudWorkspace = {
  prompt: string;
};

/**
 * Loads a definition only when the caller's talk has it assigned. The talk
 * check lives here so every page, route, and deck path shares one ownership
 * rule instead of repeating it.
 */
export async function loadActivityForTalk(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<ActivityDetail | null> {
  const instance = await loadTalkActivity(access.talk.id, activityId, db);
  if (!instance) {
    return null;
  }
  return {
    id: instance.id,
    talkId: instance.talkId,
    type: instance.type,
    status: instance.status,
  };
}

/** Resolves request access and loads an activity assigned to the requested talk. */
export async function loadActivityPageContext(
  talkId: string,
  activityId: string,
  db: Db = getDb(),
): Promise<ActivityPageContext | null> {
  const access = await loadTalkAccess(talkId, db);
  if (!access || access.talk.id !== talkId) {
    return null;
  }

  const activity = await loadActivityForTalk(access, activityId, db);
  return activity ? { access, activity } : null;
}

/** Loads the poll editor and vote page data for an authorized manager or attendee. */
export async function loadPollWorkspace(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<PollWorkspace | null> {
  const rows = await db
    .select({
      question: polls.question,
      resultsIdentifiable: polls.resultsIdentifiable,
      optionId: pollOptions.id,
      optionLabel: pollOptions.label,
    })
    .from(polls)
    .innerJoin(
      talkActivities,
      and(
        eq(talkActivities.activityId, polls.activityId),
        eq(talkActivities.talkId, access.talk.id),
      ),
    )
    .innerJoin(activities, eq(activities.id, polls.activityId))
    .leftJoin(pollOptions, eq(pollOptions.pollId, polls.activityId))
    .where(and(eq(polls.activityId, activityId), eq(activities.type, "poll")))
    .orderBy(asc(pollOptions.position));

  const poll = rows[0];
  if (!poll) {
    return null;
  }

  return {
    question: poll.question,
    resultsIdentifiable: poll.resultsIdentifiable,
    options: rows.flatMap((row) =>
      row.optionId && row.optionLabel
        ? [{ id: row.optionId, label: row.optionLabel }]
        : [],
    ),
  };
}

/** Loads the quiz editor and vote page data for an authorized manager or attendee. */
export async function loadQuizWorkspace(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<QuizWorkspace | null> {
  const rows = await db
    .select({
      question: quizzes.question,
      resultsIdentifiable: quizzes.resultsIdentifiable,
      optionId: quizOptions.id,
      optionLabel: quizOptions.label,
      isCorrect: quizOptions.isCorrect,
    })
    .from(quizzes)
    .innerJoin(
      talkActivities,
      and(
        eq(talkActivities.activityId, quizzes.activityId),
        eq(talkActivities.talkId, access.talk.id),
      ),
    )
    .innerJoin(activities, eq(activities.id, quizzes.activityId))
    .leftJoin(quizOptions, eq(quizOptions.quizId, quizzes.activityId))
    .where(and(eq(quizzes.activityId, activityId), eq(activities.type, "quiz")))
    .orderBy(asc(quizOptions.position));

  const quiz = rows[0];
  if (!quiz) {
    return null;
  }

  return {
    question: quiz.question,
    resultsIdentifiable: quiz.resultsIdentifiable,
    options: rows.flatMap((row) =>
      row.optionId && row.optionLabel
        ? [
            {
              id: row.optionId,
              label: row.optionLabel,
              isCorrect: row.isCorrect ?? false,
            },
          ]
        : [],
    ),
  };
}

/** Loads the free-text editor and answer page data for an authorized viewer. */
export async function loadTextWorkspace(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<TextWorkspace | null> {
  const [text] = await db
    .select({
      prompt: textActivities.prompt,
      criteria: textActivities.criteria,
      resultsIdentifiable: textActivities.resultsIdentifiable,
    })
    .from(textActivities)
    .innerJoin(
      talkActivities,
      and(
        eq(talkActivities.activityId, textActivities.activityId),
        eq(talkActivities.talkId, access.talk.id),
      ),
    )
    .innerJoin(activities, eq(activities.id, textActivities.activityId))
    .where(
      and(
        eq(textActivities.activityId, activityId),
        eq(activities.type, "text"),
      ),
    )
    .limit(1);

  return text ?? null;
}

/** Loads the idea cloud editor and answer page data for an authorized viewer. */
export async function loadCloudWorkspace(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<CloudWorkspace | null> {
  const [cloud] = await db
    .select({ prompt: cloudActivities.prompt })
    .from(cloudActivities)
    .innerJoin(
      talkActivities,
      and(
        eq(talkActivities.activityId, cloudActivities.activityId),
        eq(talkActivities.talkId, access.talk.id),
      ),
    )
    .innerJoin(activities, eq(activities.id, cloudActivities.activityId))
    .where(
      and(
        eq(cloudActivities.activityId, activityId),
        eq(activities.type, "cloud"),
      ),
    )
    .limit(1);

  return cloud ?? null;
}

/** Resolves the instance for a talk-scoped attendee check. */
async function requireInstance(
  access: TalkAccess,
  activityId: string,
  db: Db,
): Promise<TalkActivityInstance | null> {
  return loadTalkActivity(access.talk.id, activityId, db);
}

/** True when this attendee already has a poll vote on the talk's instance. */
export async function hasPollVote(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<boolean> {
  const instance = await requireInstance(access, activityId, db);
  if (!instance) {
    return false;
  }
  const key = attendeeVoteKey(access);
  const [vote] = await db
    .select({ pollId: pollVotes.pollId })
    .from(pollVotes)
    .where(
      and(
        eq(pollVotes.instanceId, instance.instanceId),
        eq(pollVotes.pollId, activityId),
        "userId" in key
          ? eq(pollVotes.userId, key.userId)
          : eq(pollVotes.guestId, key.guestId),
      ),
    )
    .limit(1);

  return vote !== undefined;
}

/** True when this attendee already has a quiz vote on the talk's instance. */
export async function hasQuizVote(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<boolean> {
  const instance = await requireInstance(access, activityId, db);
  if (!instance) {
    return false;
  }
  const key = attendeeVoteKey(access);
  const [vote] = await db
    .select({ quizId: quizVotes.quizId })
    .from(quizVotes)
    .where(
      and(
        eq(quizVotes.instanceId, instance.instanceId),
        eq(quizVotes.quizId, activityId),
        "userId" in key
          ? eq(quizVotes.userId, key.userId)
          : eq(quizVotes.guestId, key.guestId),
      ),
    )
    .limit(1);

  return vote !== undefined;
}

/** True when this attendee already submitted an answer to the text activity. */
export async function hasTextAnswer(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<boolean> {
  const instance = await requireInstance(access, activityId, db);
  if (!instance) {
    return false;
  }
  const key = attendeeVoteKey(access);
  const [answer] = await db
    .select({ id: textAnswers.id })
    .from(textAnswers)
    .where(
      and(
        eq(textAnswers.instanceId, instance.instanceId),
        eq(textAnswers.activityId, activityId),
        "userId" in key
          ? eq(textAnswers.userId, key.userId)
          : eq(textAnswers.guestId, key.guestId),
      ),
    )
    .limit(1);

  return answer !== undefined;
}

/** True when this attendee already submitted an idea to the idea cloud. */
export async function hasCloudAnswer(
  access: TalkAccess,
  activityId: string,
  db: Db = getDb(),
): Promise<boolean> {
  const instance = await requireInstance(access, activityId, db);
  if (!instance) {
    return false;
  }
  const key = attendeeVoteKey(access);
  const [answer] = await db
    .select({ id: cloudAnswers.id })
    .from(cloudAnswers)
    .where(
      and(
        eq(cloudAnswers.instanceId, instance.instanceId),
        eq(cloudAnswers.activityId, activityId),
        "userId" in key
          ? eq(cloudAnswers.userId, key.userId)
          : eq(cloudAnswers.guestId, key.guestId),
      ),
    )
    .limit(1);

  return answer !== undefined;
}
