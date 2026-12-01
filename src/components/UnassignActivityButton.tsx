"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { unassignActivityFromTalkAction } from "@/actions/inventory";
import { useT } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";

/**
 * Removes a ready activity instance from a talk while keeping its definition
 * safely in the presenter's activity library.
 */
export function UnassignActivityButton({
  talkId,
  activityId,
  redirectTo,
}: {
  talkId: string;
  activityId: string;
  /** Optional path to navigate to after removing (used on the activity detail page). */
  redirectTo?: string;
}) {
  const t = useT();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<ErrorState | null>(null);
  const [pending, startTransition] = useTransition();

  function onConfirm() {
    setError(null);
    startTransition(async () => {
      const result = await unassignActivityFromTalkAction(talkId, activityId);
      if (!result.ok) {
        setError(toErrorState(result, "errors.activity.updateFailed"));
        return;
      }
      setConfirming(false);
      if (redirectTo) {
        router.push(redirectTo);
      } else {
        router.refresh();
      }
    });
  }

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
        className="btn btn-ghost btn-small text-red"
      >
        {t("activities.unassign")}
      </button>
    );
  }

  return (
    <div
      role="alertdialog"
      aria-label={t("activities.unassign")}
      className="border-amber bg-ambersoft flex w-full flex-col gap-3 rounded-lg border-[2.5px] p-3"
    >
      <p className="text-amberdeep text-sm font-bold">
        {t("activities.unassignConfirm")}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={onConfirm}
          className="btn btn-red btn-small"
        >
          {pending ? (
            <>
              {t("activities.unassigning")} <LoadingDots />
            </>
          ) : (
            t("activities.unassignYes")
          )}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            setConfirming(false);
            setError(null);
          }}
          className="btn btn-ghost btn-small"
        >
          {t("common.cancel")}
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
