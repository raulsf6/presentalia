"use client";

import { useState, useTransition } from "react";

import { cloneTalkAction } from "@/actions/talks";
import { useT } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";

/**
 * Clones the talk: same activity definitions and slides, fresh audience and
 * state. The action redirects to the new talk once it is ready.
 */
export function CloneTalkButton({ talkId }: { talkId: string }) {
  const t = useT();
  const [error, setError] = useState<ErrorState | null>(null);
  const [pending, startTransition] = useTransition();

  function clone() {
    setError(null);
    startTransition(async () => {
      const result = await cloneTalkAction(talkId);
      if (!result.ok) {
        setError(toErrorState(result, "errors.generic.retry"));
      }
    });
  }

  return (
    <span className="flex flex-col gap-1">
      <button
        type="button"
        onClick={clone}
        disabled={pending}
        aria-label={t("talk.cloneButton")}
        className="btn btn-ghost btn-small"
      >
        {pending ? (
          <>
            {t("talk.cloning")} <LoadingDots />
          </>
        ) : (
          t("talk.cloneButton")
        )}
      </button>
      {error ? (
        <p role="alert" className="text-red text-sm font-bold">
          {t(error.key, error.params)}
        </p>
      ) : null}
    </span>
  );
}
