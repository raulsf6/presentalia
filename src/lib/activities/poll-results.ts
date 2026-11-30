import { and, asc, eq, sql } from "drizzle-orm";

import { getDb, type Db } from "@/db";
import {
  appUsers,
  pollOptions,
  pollVoteCounts,
  pollVotes,
  polls,
  talkGuests,
} from "@/db/schema";
import { countTalkAttendees } from "@/lib/talks/talk-attendees";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import type { TalkAccess } from "@/lib/talks/membership";
import type { ChoiceResultsRow } from "@/lib/activities/activities";
import { computeResults, type ActivityStatus } from "@/lib/activities/polls";

export type PollResultsRow = ChoiceResultsRow;

export type PollResultsPayload = {
  poll: {
    id: string;
    talkId: string;
    question: string;
    status: ActivityStatus;
    resultsIdentifiable: boolean;
    closedAt: string | null;
  };
  rows: PollResultsRow[];
  total: number;
  voters: { optionId: string; name: string }[] | null;
  attendees: number;
};

type PollSource = {
  id: string;
  talkId: string;
  question: string;
  status: string;
  resultsIdentifiable: boolean;
  closedAt: Date | null;
};

export type PollResultsSource = {
  poll: PollSource | null;
  options: { id: string; label: string }[];
  counts: { optionId: string; votes: number }[];
  votes?: { optionId: string; name: string }[];
  attendees: number;
};

const POLL_RESULTS_CACHE_TTL_MS = 2_000;
const POLL_RESULTS_CACHE_LIMIT = 200;

type CachedPollData = {
  data: Pick<PollResultsSource, "options" | "counts" | "votes">;
  expiresAt: number;
};

declare global {
  var __presentaliaPollResults: Map<string, CachedPollData> | undefined;
}

/**
 * Live results are polled by every viewer every five seconds. A very short
 * in-instance cache absorbs concurrent reads of the option/count/vote data.
 * The poll row itself is always read fresh so launching or closing a poll is
 * reflected immediately; only vote totals may trail by up to two seconds.
 */
function pollResultsCache(): Map<string, CachedPollData> {
  if (!globalThis.__presentaliaPollResults) {
    globalThis.__presentaliaPollResults = new Map();
  }
  return globalThis.__presentaliaPollResults;
}

function readCachedPollData(pollId: string): CachedPollData | null {
  const cache = pollResultsCache();
  const entry = cache.get(pollId);
  if (!entry) {
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    cache.delete(pollId);
    return null;
  }
  return entry;
}

function writeCachedPollData(
  pollId: string,
  data: Pick<PollResultsSource, "options" | "counts" | "votes">,
): void {
  const cache = pollResultsCache();
  cache.set(pollId, {
    data,
    expiresAt: Date.now() + POLL_RESULTS_CACHE_TTL_MS,
  });
  if (cache.size > POLL_RESULTS_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
}

/** Test seam: drops every cached result so the next read reaches Postgres. */
export function clearPollResultsCache(): void {
  pollResultsCache().clear();
}

/**
 * Converts query results into the public results shape. Anonymous mode
 * always drops voter identities, even if a caller accidentally supplies
 * vote rows — a second guard against email leakage.
 */
export function buildPollResultsPayload(
  source: PollResultsSource,
): PollResultsPayload | null {
  if (!source.poll) {
    return null;
  }
  const counts = Object.fromEntries(
    source.counts.map((row) => [row.optionId, row.votes]),
  );
  const { rows, total } = computeResults(source.options, counts);
  return {
    poll: {
      id: source.poll.id,
      talkId: source.poll.talkId,
      question: source.poll.question,
      status: source.poll.status as ActivityStatus,
      resultsIdentifiable: source.poll.resultsIdentifiable,
      closedAt: source.poll.closedAt?.toISOString() ?? null,
    },
    rows,
    total,
    voters: source.poll.resultsIdentifiable ? (source.votes ?? []) : null,
    attendees: source.attendees,
  };
}

export type LoadPollResultsOptions = {
  db?: Db;
  /** Skip the per-instance count cache for a push-triggered refresh. */
  fresh?: boolean;
};

/**
 * Loads results after the caller has authorized access to a talk the poll is
 * assigned to. Results are scoped to that talk's instance, so two deliveries
 * of the same definition never share a tally.
 */
export async function loadPollResults(
  pollId: string,
  access: TalkAccess,
  { db = getDb(), fresh = false }: LoadPollResultsOptions = {},
): Promise<PollResultsPayload | null> {
  const instance = await loadTalkActivity(access.talk.id, pollId, db);
  if (!instance) {
    return null;
  }

  // Always read the poll definition. Status changes (launch/close) must be
  // immediate even if the option/count data is still cached.
  const [definition] = await db
    .select({
      question: polls.question,
      resultsIdentifiable: polls.resultsIdentifiable,
    })
    .from(polls)
    .where(eq(polls.activityId, pollId))
    .limit(1);
  if (!definition) {
    return null;
  }
  const poll: PollSource = {
    id: pollId,
    talkId: instance.talkId,
    question: definition.question,
    status: instance.status,
    resultsIdentifiable: definition.resultsIdentifiable,
    closedAt: instance.closedAt,
  };

  const cacheKey = `${instance.talkId}:${pollId}`;
  const cached = fresh ? null : readCachedPollData(cacheKey);
  if (cached) {
    return buildPollResultsPayload({
      poll,
      ...cached.data,
      attendees: await countTalkAttendees(instance.talkId, db),
    });
  }

  const optionRows = await db
    .select({
      id: pollOptions.id,
      label: pollOptions.label,
      votes: pollVoteCounts.votes,
    })
    .from(pollOptions)
    .leftJoin(
      pollVoteCounts,
      and(
        eq(pollVoteCounts.instanceId, instance.instanceId),
        eq(pollVoteCounts.pollId, pollOptions.pollId),
        eq(pollVoteCounts.optionId, pollOptions.id),
      ),
    )
    .where(eq(pollOptions.pollId, pollId))
    .orderBy(asc(pollOptions.position));

  const options = optionRows.map(({ id, label }) => ({ id, label }));
  const counts = optionRows.flatMap((row) =>
    row.votes === null ? [] : [{ optionId: row.id, votes: row.votes }],
  );

  // Never load voter identities in anonymous mode; the result display would
  // omit them anyway. Names come from the app-owned user mirror or the guest
  // row that owns the vote.
  const votes = poll.resultsIdentifiable
    ? (
        await db
          .select({
            optionId: pollVotes.optionId,
            name: sql<
              string | null
            >`coalesce(${appUsers.email}, ${talkGuests.username})`,
          })
          .from(pollVotes)
          .leftJoin(appUsers, eq(appUsers.id, pollVotes.userId))
          .leftJoin(talkGuests, eq(talkGuests.id, pollVotes.guestId))
          .where(
            and(
              eq(pollVotes.instanceId, instance.instanceId),
              eq(pollVotes.pollId, pollId),
            ),
          )
      ).flatMap((row) =>
        row.name === null ? [] : [{ optionId: row.optionId, name: row.name }],
      )
    : undefined;

  const data = { options, counts, votes };
  writeCachedPollData(cacheKey, data);
  return buildPollResultsPayload({
    poll,
    ...data,
    attendees: await countTalkAttendees(instance.talkId, db),
  });
}
