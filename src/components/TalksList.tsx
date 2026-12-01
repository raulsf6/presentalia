"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { useI18n } from "@/components/I18nProvider";
import { ArrowRightIcon, UserIcon } from "@/components/icons";
import { formatDate } from "@/lib/i18n/translate";

export type TalkCardData = {
  id: string;
  name: string;
  description: string | null;
  heldAt: string | null;
  isPublic: boolean;
  slidesUpdatedAt: string | null;
  ownerEmail: string | null;
  showOwner: boolean;
};

/**
 * Filterable list of talks. Search activates once a user has 4 or more talks
 * so short lists stay completely uncluttered while growing lists stay easy to
 * scan.
 */
export function TalksList({ talks }: { talks: TalkCardData[] }) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const showSearch = talks.length >= 4;

  const visible = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return talks;
    }
    return talks.filter((talk) => {
      const hay = [talk.name, talk.description ?? "", talk.ownerEmail ?? ""]
        .join(" ")
        .toLowerCase();
      return hay.includes(trimmed);
    });
  }, [talks, query]);

  return (
    <div className="flex flex-col gap-4">
      {showSearch ? (
        <div className="flex flex-col gap-2">
          <div className="relative">
            <input
              type="text"
              inputMode="search"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("talks.searchPlaceholder")}
              aria-label={t("talks.searchPlaceholder")}
              className="input pr-10"
            />
            {query ? (
              <button
                type="button"
                aria-label={t("talks.clearSearch")}
                onClick={() => setQuery("")}
                className="text-muted hover:text-ink focus-visible:outline-ink absolute top-1/2 right-2 -translate-y-1/2 rounded px-1.5 text-lg leading-none font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                ×
              </button>
            ) : null}
          </div>
          {query.trim() ? (
            <p aria-live="polite" className="text-muted text-xs font-semibold">
              {t(
                talks.length === 1
                  ? "talks.showing.one"
                  : "talks.showing.other",
                {
                  visible: visible.length,
                  total: talks.length,
                },
              )}
            </p>
          ) : null}
        </div>
      ) : null}

      {visible.length === 0 ? (
        <div className="empty flex flex-col items-center gap-3">
          <p>{t("talks.noneMatch")}</p>
          <button
            type="button"
            onClick={() => setQuery("")}
            className="btn btn-ghost btn-small"
          >
            {t("talks.clearSearch")}
          </button>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {visible.map((talk) => {
            const hasChips = Boolean(talk.slidesUpdatedAt) || talk.isPublic;
            return (
              <li key={talk.id}>
                <Link
                  href={`/talks/${talk.id}`}
                  prefetch={true}
                  className="card card-hover flex items-center justify-between gap-4 p-4"
                >
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="text-ink font-bold">{talk.name}</span>
                    {talk.heldAt ? (
                      <span className="text-muted text-xs font-bold">
                        {formatDate(locale, new Date(talk.heldAt), {
                          year: "numeric",
                          month: "long",
                          day: "numeric",
                        })}
                      </span>
                    ) : null}
                    {talk.description ? (
                      <span className="text-ink/75 text-sm font-semibold">
                        {talk.description}
                      </span>
                    ) : null}
                    {talk.showOwner ? (
                      <span className="text-muted flex items-center gap-1.5 text-xs font-bold">
                        <UserIcon className="size-3.5 shrink-0" />
                        <span className="sr-only">{t("talks.owner")}</span>
                        <span className="truncate font-mono">
                          {talk.ownerEmail ?? t("common.noEmail")}
                        </span>
                      </span>
                    ) : null}
                    {hasChips ? (
                      <span className="mt-1 flex flex-wrap gap-2 text-xs">
                        {talk.isPublic ? (
                          <span className="chip chip-soft-amber">
                            {t("talks.publicBadge")}
                          </span>
                        ) : null}
                        {talk.slidesUpdatedAt ? (
                          <span className="chip chip-slide">
                            {t("talks.slidesAvailable")}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-muted inline-flex shrink-0 items-center gap-1 text-sm font-bold">
                    {t("talks.openTalk")}
                    <ArrowRightIcon className="size-4 shrink-0" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
