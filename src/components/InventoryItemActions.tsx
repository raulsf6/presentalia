"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  assignActivityToTalkAction,
  deleteActivityAction,
  duplicateActivityAction,
} from "@/actions/inventory";
import { useT } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";

export type AssignableTalk = { id: string; name: string };

/**
 * Per-item inventory controls: assign to one of the talks the user manages
 * (an unplaced ready instance), duplicate into a fresh variant, or delete
 * while the definition has never run.
 */
export function InventoryItemActions({
  activityId,
  talks,
  preselectedTalkId,
}: {
  activityId: string;
  talks: AssignableTalk[];
  /** A talk picked via ?talk= from a talk's activities page. */
  preselectedTalkId?: string | null;
}) {
  const t = useT();
  const router = useRouter();
  const [talkId, setTalkId] = useState(
    preselectedTalkId && talks.some((talk) => talk.id === preselectedTalkId)
      ? preselectedTalkId
      : (talks[0]?.id ?? ""),
  );
  const [error, setError] = useState<ErrorState | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<{ ok: boolean }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-3">
      {deleting ? (
        <div
          role="alertdialog"
          aria-label={t("inventory.delete")}
          className="border-red bg-redsoft flex flex-col gap-3 rounded-lg border-[2.5px] p-4"
        >
          <p className="text-reddeep text-sm font-bold">
            {t("inventory.deleteConfirm")}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const result = await deleteActivityAction(activityId);
                  if (!result.ok) {
                    setError(toErrorState(result, "errors.generic.delete"));
                    return { ok: false };
                  }
                  return { ok: true };
                })
              }
              className="btn btn-red btn-small"
            >
              {pending ? (
                <>
                  {t("talk.deleting")} <LoadingDots />
                </>
              ) : (
                t("inventory.deleteYes")
              )}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setDeleting(false);
                setError(null);
              }}
              className="btn btn-ghost btn-small"
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {talks.length > 0 ? (
          <span className="flex items-center gap-2">
            <select
              aria-label={t("inventory.assign")}
              value={talkId}
              onChange={(event) => setTalkId(event.target.value)}
              disabled={pending}
              className="input w-auto py-1.5 text-sm"
            >
              {talks.map((talk) => (
                <option key={talk.id} value={talk.id}>
                  {talk.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={pending || !talkId}
              onClick={() =>
                run(async () => {
                  const result = await assignActivityToTalkAction(
                    activityId,
                    talkId,
                  );
                  if (!result.ok) {
                    setError(
                      toErrorState(result, "errors.activity.updateFailed"),
                    );
                    return { ok: false };
                  }
                  return { ok: true };
                })
              }
              className="btn btn-small"
            >
              {pending ? (
                <>
                  {t("inventory.assigning")} <LoadingDots />
                </>
              ) : (
                t("inventory.assign")
              )}
            </button>
          </span>
        ) : null}
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            run(async () => {
              const result = await duplicateActivityAction(activityId);
              if (!result.ok) {
                setError(toErrorState(result, "errors.activity.updateFailed"));
                return { ok: false };
              }
              return { ok: true };
            })
          }
          className="btn btn-ghost btn-small"
        >
          {t("inventory.duplicate")}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setDeleting(true)}
          className="btn btn-ghost btn-small text-red"
        >
          {t("inventory.delete")}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-red text-sm font-bold">
          {t(error.key, error.params)}
        </p>
      ) : null}
    </div>
  );
}
