"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";

import { assignActivityToTalkAction } from "@/actions/inventory";
import { ActivityTypeBadge } from "@/components/ActivityTypeBadge";
import { useT } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { Popup } from "@/components/Popup";
import { ArrowRightIcon } from "@/components/icons";
import type { MessageKey } from "@/lib/i18n/dictionaries/en";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";

export type LibraryCandidate = {
  id: string;
  type: string;
  question: string;
  alreadyInTalk: boolean;
};

type TypeFilter = "all" | "poll" | "quiz" | "text" | "cloud";

const TYPE_FILTERS: ReadonlyArray<{ value: TypeFilter; label: MessageKey }> = [
  { value: "all", label: "inventory.filterAll" },
  { value: "poll", label: "activity.type.poll" },
  { value: "quiz", label: "activity.type.quiz" },
  { value: "text", label: "activity.type.text" },
  { value: "cloud", label: "activity.type.cloud" },
];

/**
 * In-context library picker on a talk's Activities tab: presenters can add
 * existing reusable activities in one click without leaving the talk.
 */
export function AddFromLibraryDialog({
  talkId,
  candidates,
  triggerLabel,
  triggerClassName = "btn btn-ghost btn-small",
}: {
  talkId: string;
  candidates: LibraryCandidate[];
  triggerLabel?: string;
  triggerClassName?: string;
}) {
  const t = useT();
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [addedIds, setAddedIds] = useState<string[]>([]);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<ErrorState | null>(null);

  const available = useMemo(
    () => candidates.filter((item) => !item.alreadyInTalk),
    [candidates],
  );

  const visible = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    return available.filter((item) => {
      if (typeFilter !== "all" && item.type !== typeFilter) {
        return false;
      }
      if (trimmed && !item.question.toLowerCase().includes(trimmed)) {
        return false;
      }
      return true;
    });
  }, [available, query, typeFilter]);

  async function add(activityId: string) {
    setError(null);
    setPendingId(activityId);
    try {
      const result = await assignActivityToTalkAction(activityId, talkId);
      if (!result.ok) {
        setError(toErrorState(result, "errors.activity.updateFailed"));
        return;
      }
      setAddedIds((current) =>
        current.includes(activityId) ? current : [...current, activityId],
      );
      router.refresh();
    } finally {
      setPendingId(null);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          dialogRef.current?.showModal();
        }}
        className={triggerClassName}
      >
        {triggerLabel ?? t("activities.fromInventory")}
      </button>

      <Popup ref={dialogRef} title={t("activities.fromLibraryTitle")}>
        <div className="flex flex-col gap-4">
          <p className="text-muted text-sm font-semibold">
            {t("activities.fromLibraryIntro")}
          </p>

          {available.length === 0 ? (
            <p className="empty">{t("activities.fromLibraryEmpty")}</p>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <div className="relative">
                  <input
                    type="text"
                    inputMode="search"
                    autoComplete="off"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("inventory.searchPlaceholder")}
                    aria-label={t("inventory.searchPlaceholder")}
                    className="input pr-10"
                  />
                  {query ? (
                    <button
                      type="button"
                      aria-label={t("inventory.clearSearch")}
                      onClick={() => setQuery("")}
                      className="text-muted hover:text-ink focus-visible:outline-ink absolute top-1/2 right-2 -translate-y-1/2 rounded px-1.5 text-lg leading-none font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      ×
                    </button>
                  ) : null}
                </div>
                <div
                  role="group"
                  aria-label={t("inventory.filterType")}
                  className="flex flex-wrap gap-1.5"
                >
                  {TYPE_FILTERS.map((option) => {
                    const selected = typeFilter === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setTypeFilter(option.value)}
                        className={`chip focus-visible:outline-ink cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
                          selected
                            ? "bg-ink text-cream"
                            : "text-muted hover:bg-cream2 hover:text-ink bg-white"
                        }`}
                      >
                        {t(option.label)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {visible.length === 0 ? (
                <p className="empty">{t("inventory.noneMatch")}</p>
              ) : (
                <ul className="divide-ink/10 border-ink max-h-80 divide-y-2 divide-dashed overflow-y-auto rounded-[10px] border-[2.5px] bg-white">
                  {visible.map((item) => {
                    const isAdded = addedIds.includes(item.id);
                    const isPending = pendingId === item.id;
                    return (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-3"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <ActivityTypeBadge type={item.type} />
                          <span className="text-ink truncate text-sm font-bold">
                            {item.question}
                          </span>
                        </span>
                        {isAdded ? (
                          <span className="chip chip-slide shrink-0">
                            {t("activities.addedToTalk")}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={pendingId !== null}
                            onClick={() => add(item.id)}
                            className="btn btn-small shrink-0"
                          >
                            {isPending ? (
                              <LoadingDots />
                            ) : (
                              t("activities.addToTalk")
                            )}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          {error ? (
            <p role="alert" className="text-red text-sm font-bold">
              {t(error.key, error.params)}
            </p>
          ) : null}

          <div className="border-ink/15 flex flex-wrap items-center justify-between gap-2 border-t-2 border-dashed pt-3">
            <Link
              href={`/activities?talk=${talkId}`}
              className="linky inline-flex items-center gap-1 text-xs"
              onClick={() => dialogRef.current?.close()}
            >
              {t("activities.openFullLibrary")}
              <ArrowRightIcon className="size-3.5 shrink-0" />
            </Link>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="btn btn-ghost btn-small"
            >
              {t("common.close")}
            </button>
          </div>
        </div>
      </Popup>
    </>
  );
}
