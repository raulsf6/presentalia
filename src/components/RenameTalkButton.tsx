"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { renameTalkAction } from "@/actions/talks";
import { useT } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";

/** Renames the talk: click to open a name form, save to apply. */
export function RenameTalkButton({
  talkId,
  talkName,
}: {
  talkId: string;
  talkName: string;
}) {
  const t = useT();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<ErrorState | null>(null);
  const [pending, startTransition] = useTransition();

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="btn btn-ghost btn-small"
      >
        {t("talk.renameButton")}
      </button>
    );
  }

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await renameTalkAction(talkId, { ok: true }, formData);
      if (!result.ok) {
        setError(toErrorState(result, "errors.generic.save"));
        return;
      }
      setEditing(false);
      router.refresh();
    });
  }

  return (
    <form
      onSubmit={save}
      aria-label={t("talk.renameAria")}
      className="border-ink bg-cream flex w-full max-w-md flex-col gap-3 rounded-xl border-2 p-4"
    >
      <label htmlFor="talk-rename-name" className="text-ink text-sm font-bold">
        {t("talk.renameLabel")}
      </label>
      <input
        id="talk-rename-name"
        name="name"
        type="text"
        required
        maxLength={200}
        defaultValue={talkName}
        className="input"
      />
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} className="btn btn-small">
          {pending ? (
            <>
              {t("talk.renaming")} <LoadingDots />
            </>
          ) : (
            t("talk.renameSave")
          )}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            setEditing(false);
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
    </form>
  );
}
