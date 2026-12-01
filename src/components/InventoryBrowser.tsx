"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";

import {
  assignActivityToTalkAction,
  deleteActivityAction,
  duplicateActivityAction,
  unassignActivityFromTalkAction,
} from "@/actions/inventory";
import { ActivityTypeBadge } from "@/components/ActivityTypeBadge";
import { useI18n } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { Popup } from "@/components/Popup";
import { ArrowLeftIcon } from "@/components/icons";
import type { MessageKey } from "@/lib/i18n/dictionaries/en";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";
import { formatDate } from "@/lib/i18n/translate";

export type InventoryAssignmentData = {
  talkId: string;
  talkName: string;
  status: string;
};

export type InventoryItemData = {
  id: string;
  type: string;
  question: string;
  createdAt: string;
  assignments: InventoryAssignmentData[];
};

export type AssignableTalk = { id: string; name: string };

type TypeFilter = "all" | "poll" | "quiz" | "text" | "cloud";

const TYPE_FILTERS: ReadonlyArray<{ value: TypeFilter; label: MessageKey }> = [
  { value: "all", label: "inventory.filterAll" },
  { value: "poll", label: "activity.type.poll" },
  { value: "quiz", label: "activity.type.quiz" },
  { value: "text", label: "activity.type.text" },
  { value: "cloud", label: "activity.type.cloud" },
];

/**
 * Searchable, filterable activity library with clickable talk assignments,
 * one-click unassign for ready instances, and a clean "Add to talk" picker
 * popup instead of repeating select dropdowns on every card.
 */
export function InventoryBrowser({
  items,
  talks,
  preselectedTalk,
}: {
  items: InventoryItemData[];
  talks: AssignableTalk[];
  preselectedTalk: AssignableTalk | null;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<ErrorState | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [assigningItem, setAssigningItem] = useState<InventoryItemData | null>(
    null,
  );
  const [addedInDialog, setAddedInDialog] = useState<string[]>([]);
  const [, startTransition] = useTransition();
  const assignDialogRef = useRef<HTMLDialogElement>(null);

  const typeCounts = useMemo(() => {
    const counts: Record<TypeFilter, number> = {
      all: items.length,
      poll: 0,
      quiz: 0,
      text: 0,
      cloud: 0,
    };
    for (const item of items) {
      if (item.type in counts) {
        counts[item.type as TypeFilter] += 1;
      }
    }
    return counts;
  }, [items]);

  const visible = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== "all" && item.type !== typeFilter) {
        return false;
      }
      if (trimmed) {
        const hay = [item.question, ...item.assignments.map((a) => a.talkName)]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(trimmed)) {
          return false;
        }
      }
      return true;
    });
  }, [items, query, typeFilter]);

  const filtersActive = query.trim().length > 0 || typeFilter !== "all";

  function clearFilters() {
    setQuery("");
    setTypeFilter("all");
  }

  function openAssignDialog(item: InventoryItemData) {
    setError(null);
    setAssigningItem(item);
    setAddedInDialog([]);
    assignDialogRef.current?.showModal();
  }

  function assign(activityId: string, talk: AssignableTalk, inDialog = false) {
    setError(null);
    setNotice(null);
    const key = `assign:${activityId}:${talk.id}`;
    setBusyKey(key);
    startTransition(async () => {
      try {
        const result = await assignActivityToTalkAction(activityId, talk.id);
        if (!result.ok) {
          setError(toErrorState(result, "errors.activity.updateFailed"));
          return;
        }
        if (inDialog) {
          setAddedInDialog((prev) => [...prev, talk.id]);
        }
        setNotice(t("inventory.assigned", { talk: talk.name }));
        router.refresh();
      } finally {
        setBusyKey(null);
      }
    });
  }

  function unassign(activityId: string, talkId: string) {
    setError(null);
    setNotice(null);
    const key = `unassign:${activityId}:${talkId}`;
    setBusyKey(key);
    startTransition(async () => {
      try {
        const result = await unassignActivityFromTalkAction(talkId, activityId);
        if (!result.ok) {
          setError(toErrorState(result, "errors.activity.updateFailed"));
          return;
        }
        router.refresh();
      } finally {
        setBusyKey(null);
      }
    });
  }

  function duplicate(activityId: string) {
    setError(null);
    setNotice(null);
    const key = `duplicate:${activityId}`;
    setBusyKey(key);
    startTransition(async () => {
      try {
        const result = await duplicateActivityAction(activityId);
        if (!result.ok) {
          setError(toErrorState(result, "errors.activity.updateFailed"));
          return;
        }
        setNotice(t("inventory.duplicated"));
        router.refresh();
      } finally {
        setBusyKey(null);
      }
    });
  }

  function remove(activityId: string) {
    setError(null);
    setNotice(null);
    const key = `delete:${activityId}`;
    setBusyKey(key);
    startTransition(async () => {
      try {
        const result = await deleteActivityAction(activityId);
        if (!result.ok) {
          setError(toErrorState(result, "errors.generic.delete"));
          return;
        }
        setDeletingId(null);
        router.refresh();
      } finally {
        setBusyKey(null);
      }
    });
  }

  const dialogAvailableTalks = assigningItem
    ? talks.filter(
        (talk) =>
          !assigningItem.assignments.some((a) => a.talkId === talk.id) &&
          !addedInDialog.includes(talk.id),
      )
    : [];

  return (
    <div className="flex flex-col gap-5">
      {preselectedTalk ? (
        <div className="alert alert-ok flex flex-wrap items-center justify-between gap-3">
          <span>
            {t("inventory.pickingForTalk", { talk: preselectedTalk.name })}
          </span>
          <Link
            href={`/talks/${preselectedTalk.id}/activities`}
            className="btn btn-ghost btn-small"
          >
            <ArrowLeftIcon className="size-4 shrink-0" />
            {t("inventory.backToSelectedTalk", { talk: preselectedTalk.name })}
          </Link>
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="alert alert-ok">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="alert alert-err">
          {t(error.key, error.params)}
        </p>
      ) : null}

      {items.length === 0 ? (
        <div className="empty flex flex-col items-center gap-4">
          <p>{t("inventory.empty")}</p>
          <Link href="/activities/new" className="btn btn-small">
            {t("inventory.new")}
          </Link>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3">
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

            <div className="flex flex-wrap items-center justify-between gap-2">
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
                      <span
                        className={selected ? "text-cream/70" : "text-inkfaint"}
                      >
                        {typeCounts[option.value]}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-3">
                <p
                  aria-live="polite"
                  className="text-muted text-xs font-semibold"
                >
                  {t(
                    items.length === 1
                      ? "inventory.showing.one"
                      : "inventory.showing.other",
                    {
                      visible: visible.length,
                      total: items.length,
                    },
                  )}
                </p>
                {filtersActive ? (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="linky text-xs"
                  >
                    {t("inventory.clearFilters")}
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {visible.length === 0 ? (
            <div className="empty flex flex-col items-center gap-3">
              <p>{t("inventory.noneMatch")}</p>
              <button
                type="button"
                onClick={clearFilters}
                className="btn btn-ghost btn-small"
              >
                {t("inventory.clearFilters")}
              </button>
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {visible.map((item) => {
                const canDelete = item.assignments.every(
                  (assignment) => assignment.status === "ready",
                );
                const unassignedTalks = talks.filter(
                  (talk) => !item.assignments.some((a) => a.talkId === talk.id),
                );
                const inPreselected = preselectedTalk
                  ? item.assignments.some(
                      (a) => a.talkId === preselectedTalk.id,
                    )
                  : false;
                const isDeleting = deletingId === item.id;

                return (
                  <li key={item.id} className="card flex flex-col gap-3 p-4">
                    <div className="flex flex-wrap items-start gap-2">
                      <ActivityTypeBadge type={item.type} />
                      <span className="text-ink min-w-0 flex-1 font-bold">
                        {item.question}
                      </span>
                      <span className="text-muted shrink-0 text-xs font-bold">
                        {formatDate(locale, new Date(item.createdAt), {
                          year: "numeric",
                          month: "short",
                          day: "numeric",
                        })}
                      </span>
                    </div>

                    {item.assignments.length === 0 ? (
                      <p className="text-muted text-xs font-semibold">
                        {t("inventory.unassigned")}
                      </p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.assignments.map((assignment) => {
                          const isReady = assignment.status === "ready";
                          const href = isReady
                            ? `/talks/${assignment.talkId}/activities/${item.id}`
                            : `/talks/${assignment.talkId}/activities/${item.id}/results`;
                          const unassigning =
                            busyKey ===
                            `unassign:${item.id}:${assignment.talkId}`;
                          return (
                            <span
                              key={assignment.talkId}
                              className="border-ink/25 bg-cream2 inline-flex items-center gap-1 rounded-md border-[2px] px-2 py-0.5 text-xs font-bold"
                            >
                              <Link
                                href={href}
                                className="text-ink hover:underline"
                              >
                                {assignment.talkName}
                              </Link>
                              {assignment.status === "active" ? (
                                <span className="bg-green inline-block size-2 rounded-full" />
                              ) : assignment.status === "closed" ? (
                                <span className="text-muted text-[0.62rem] uppercase">
                                  · {t("status.closed")}
                                </span>
                              ) : null}
                              {isReady ? (
                                <button
                                  type="button"
                                  disabled={busyKey !== null}
                                  aria-label={t(
                                    "inventory.removeFromTalkAria",
                                    { talk: assignment.talkName },
                                  )}
                                  title={t("inventory.removeFromTalkAria", {
                                    talk: assignment.talkName,
                                  })}
                                  onClick={() =>
                                    unassign(item.id, assignment.talkId)
                                  }
                                  className="text-muted hover:text-red ml-0.5 cursor-pointer rounded px-0.5 leading-none font-bold disabled:opacity-40"
                                >
                                  {unassigning ? "…" : "×"}
                                </button>
                              ) : null}
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {isDeleting ? (
                      <div
                        role="alertdialog"
                        aria-label={t("inventory.delete")}
                        className="border-red bg-redsoft flex flex-col gap-3 rounded-lg border-[2.5px] p-3"
                      >
                        <p className="text-reddeep text-sm font-bold">
                          {t("inventory.deleteConfirm")}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => remove(item.id)}
                            className="btn btn-red btn-small"
                          >
                            {busyKey === `delete:${item.id}` ? (
                              <>
                                {t("talk.deleting")} <LoadingDots />
                              </>
                            ) : (
                              t("inventory.deleteYes")
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => setDeletingId(null)}
                            className="btn btn-ghost btn-small"
                          >
                            {t("common.cancel")}
                          </button>
                        </div>
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2">
                      {preselectedTalk ? (
                        inPreselected ? (
                          <span className="chip chip-slide">
                            {t("inventory.inSelectedTalk", {
                              talk: preselectedTalk.name,
                            })}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => assign(item.id, preselectedTalk)}
                            className="btn btn-small"
                          >
                            {busyKey ===
                            `assign:${item.id}:${preselectedTalk.id}` ? (
                              <>
                                {t("inventory.assigning")} <LoadingDots />
                              </>
                            ) : (
                              t("inventory.addToSelectedTalk", {
                                talk: preselectedTalk.name,
                              })
                            )}
                          </button>
                        )
                      ) : talks.length > 0 ? (
                        <button
                          type="button"
                          disabled={
                            busyKey !== null || unassignedTalks.length === 0
                          }
                          onClick={() => openAssignDialog(item)}
                          title={
                            unassignedTalks.length === 0
                              ? t("inventory.assignAllUsed")
                              : undefined
                          }
                          className="btn btn-small"
                        >
                          {t("inventory.assignToTalk")}
                        </button>
                      ) : null}

                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => duplicate(item.id)}
                        className="btn btn-ghost btn-small"
                      >
                        {busyKey === `duplicate:${item.id}` ? (
                          <>
                            {t("inventory.duplicating")} <LoadingDots />
                          </>
                        ) : (
                          t("inventory.duplicate")
                        )}
                      </button>

                      {canDelete ? (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => setDeletingId(item.id)}
                          className="btn btn-ghost btn-small text-red"
                        >
                          {t("inventory.delete")}
                        </button>
                      ) : (
                        <span className="text-muted text-xs font-semibold">
                          {t("inventory.cannotDeleteHint")}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      <Popup ref={assignDialogRef} title={t("inventory.assignDialogTitle")}>
        {assigningItem ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <ActivityTypeBadge type={assigningItem.type} />
              <p className="text-ink font-bold">{assigningItem.question}</p>
            </div>
            {dialogAvailableTalks.length === 0 ? (
              <p className="empty">{t("inventory.assignAllUsed")}</p>
            ) : (
              <ul className="divide-ink/10 border-ink max-h-72 divide-y-2 divide-dashed overflow-y-auto rounded-[10px] border-[2.5px] bg-white">
                {dialogAvailableTalks.map((talk) => {
                  const isBusy =
                    busyKey === `assign:${assigningItem.id}:${talk.id}`;
                  return (
                    <li
                      key={talk.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-3"
                    >
                      <span className="text-ink min-w-0 truncate text-sm font-bold">
                        {talk.name}
                      </span>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => assign(assigningItem.id, talk, true)}
                        className="btn btn-small shrink-0"
                      >
                        {isBusy ? <LoadingDots /> : t("activities.addToTalk")}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => assignDialogRef.current?.close()}
                className="btn btn-ghost btn-small"
              >
                {t("common.close")}
              </button>
            </div>
          </div>
        ) : null}
      </Popup>
    </div>
  );
}
