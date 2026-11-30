"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { getDb } from "@/db";
import { pollOptions, pollVotes } from "@/db/schema";
import { loadTalkActivity } from "@/lib/activities/talk-activities";
import { isUniqueViolation } from "@/lib/platform/db-errors";
import { publishActivityResultsChanged } from "@/lib/platform/live-event-bus";
import { resolveTalkAttendee } from "@/lib/talks/membership";
import { canVote } from "@/lib/activities/polls";
import type { ActionFailure } from "@/lib/i18n/errors";

export type VoteResult = { ok: true; talkId?: string } | ActionFailure;

/** Submit an attendee's one immutable choice for the talk's active instance. */
export async function submitVoteAction(
  talkId: string,
  pollId: string,
  optionId: string,
): Promise<VoteResult> {
  const attendee = await resolveTalkAttendee(talkId);
  if (!attendee) {
    return { ok: false, errorKey: "errors.poll.noAccess" };
  }

  const db = getDb();
  let outcome: { ok: true; talkId: string } | ActionFailure;
  try {
    outcome = await db.transaction(async (tx) => {
      const instance = await loadTalkActivity(talkId, pollId, tx, {
        lock: "share",
      });
      if (!instance) {
        return { ok: false, errorKey: "errors.poll.noAccess" };
      }
      if (!canVote(instance.status)) {
        return { ok: false, errorKey: "errors.poll.notOpen" };
      }

      const [option] = await tx
        .select({ id: pollOptions.id })
        .from(pollOptions)
        .where(
          and(eq(pollOptions.id, optionId), eq(pollOptions.pollId, pollId)),
        )
        .limit(1)
        .for("share");
      if (!option) {
        return { ok: false, errorKey: "errors.poll.voteRejected" };
      }

      await tx.insert(pollVotes).values({
        instanceId: instance.instanceId,
        pollId,
        userId: attendee.kind === "member" ? attendee.user.id : null,
        guestId: attendee.kind === "guest" ? attendee.guest.id : null,
        optionId,
      });
      return { ok: true, talkId };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, errorKey: "errors.poll.alreadyVoted" };
    }
    throw error;
  }
  if (!outcome.ok) {
    return outcome;
  }

  revalidatePath(`/talks/${talkId}/activities/${pollId}`);
  revalidatePath(`/talks/${talkId}/activities/${pollId}/results`);
  await publishActivityResultsChanged(talkId, pollId);
  // The client navigates to the results after playing the vote celebration,
  // so success returns the talk id instead of redirecting here.
  return { ok: true, talkId };
}
