"use server";

import { eq } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";

import { getDb } from "@/db";
import { talkActivities, talks } from "@/db/schema";
import { requireTalkManager } from "@/lib/talks/membership";
import { createSupabaseServiceClient } from "@/lib/platform/supabase/service";
import { logServerError } from "@/lib/platform/server-log";
import { requirePresenter } from "@/lib/auth/require-admin";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";
import type { ActionFailure } from "@/lib/i18n/errors";

export type ActionResult = { ok: true } | ActionFailure;

/** Creates a presenter-owned talk. */
export async function createTalkAction(
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const presenter = await requirePresenter();
  if (!presenter.ok) {
    return presenter;
  }
  const name = String(formData.get("name") ?? "").trim();
  if (name.length < 1 || name.length > 200) {
    return { ok: false, errorKey: "errors.talk.nameLength" };
  }
  const descriptionRaw = formData.get("description");
  const description =
    typeof descriptionRaw === "string" && descriptionRaw.trim().length > 0
      ? descriptionRaw.trim()
      : null;
  const heldAtRaw = formData.get("heldAt");
  let heldAt: Date | null = null;
  if (typeof heldAtRaw === "string" && heldAtRaw.length > 0) {
    heldAt = new Date(heldAtRaw);
    if (Number.isNaN(heldAt.getTime())) {
      return { ok: false, errorKey: "errors.talk.invalidDate" };
    }
  }
  const isPublic = formData.get("isPublic") !== null;
  const [talk] = await getDb()
    .insert(talks)
    .values({
      name,
      description,
      heldAt,
      createdBy: presenter.user.id,
      isPublic,
      anonymousJoinOpen: true,
    })
    .returning();
  updateTag("talks");
  revalidatePath("/talks");
  redirect(`/talks/${talk.id}`);
}

/**
 * Renames a talk. Available to the talk's presenter or any admin. The name
 * appears on the talks list and the talk's own pages, so those revalidate.
 */
export async function renameTalkAction(
  talkId: string,
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }
  const name = String(formData.get("name") ?? "").trim();
  if (name.length < 1 || name.length > 200) {
    return { ok: false, errorKey: "errors.talk.nameLength" };
  }
  await getDb().update(talks).set({ name }).where(eq(talks.id, talkId));
  updateTag("talks");
  revalidatePath("/talks");
  revalidatePath(`/talks/${talkId}`);
  revalidatePath(`/talks/${talkId}/roster`);
  revalidatePath(`/talks/${talkId}/join-qr`);
  return { ok: true };
}

/**
 * Deletes a talk and everything it owns — roster, polls, votes, counts (DB
 * cascade) and the uploaded PDF (storage) — revoking attendee access.
 * Available to the talk's presenter or any admin.
 */
export async function deleteTalkAction(talkId: string): Promise<ActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }
  const service = createSupabaseServiceClient();
  const { data: files } = await service.storage
    .from("talk-slides")
    .list(talkId);
  if (files && files.length > 0) {
    await service.storage
      .from("talk-slides")
      .remove(files.map((file) => `${talkId}/${file.name}`));
  }
  await getDb().delete(talks).where(eq(talks.id, guard.talk.id));
  updateTag("talks");
  revalidatePath("/talks");
  redirect("/talks");
}

/**
 * Clones a talk: a fresh talk row, the same activity definitions re-assigned
 * as ready instances with their deck placements, and a copy of the slides
 * PDF. Roster, guests, and past results are never copied — the clone starts
 * with a fresh audience, and the source talk keeps its full history.
 */
export async function cloneTalkAction(talkId: string): Promise<ActionResult> {
  const guard = await requireTalkManager(talkId);
  if (!guard.ok) {
    return guard;
  }
  const { talk } = guard;

  const suffix = createTranslator(await getLocale())("talk.cloneSuffix");
  const name = `${talk.name}${suffix}`.slice(0, 200);

  const db = getDb();
  const instances = await db
    .select({
      activityId: talkActivities.activityId,
      afterSlide: talkActivities.afterSlide,
      position: talkActivities.position,
    })
    .from(talkActivities)
    .where(eq(talkActivities.talkId, talkId));

  const clone = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(talks)
      .values({
        name,
        description: talk.description,
        createdBy: guard.user.id,
        isPublic: false,
        anonymousJoinOpen: true,
      })
      .returning();
    if (instances.length > 0) {
      await tx.insert(talkActivities).values(
        instances.map((instance) => ({
          talkId: row.id,
          activityId: instance.activityId,
          status: "ready",
          afterSlide: instance.afterSlide,
          position: instance.position,
        })),
      );
    }
    return row;
  });

  // The PDF copy is best-effort: a failure leaves the clone without slides
  // (they can be re-uploaded) rather than failing the whole clone.
  if (talk.slidesUpdatedAt) {
    const service = createSupabaseServiceClient();
    const { error } = await service.storage
      .from("talk-slides")
      .copy(`${talkId}/slides.pdf`, `${clone.id}/slides.pdf`);
    if (error) {
      logServerError("talks.clone.slides", new Error(error.message), {
        talkId,
        cloneId: clone.id,
      });
    } else {
      await db
        .update(talks)
        .set({
          slidesUpdatedAt: talk.slidesUpdatedAt,
          slideCount: talk.slideCount,
        })
        .where(eq(talks.id, clone.id));
    }
  }

  updateTag("talks");
  updateTag(`activities:${clone.id}`);
  revalidatePath("/talks");
  redirect(`/talks/${clone.id}`);
}
