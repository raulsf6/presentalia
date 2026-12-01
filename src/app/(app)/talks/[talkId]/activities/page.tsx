import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ActivityAdminControls } from "@/components/ActivityAdminControls";
import { ActivityTypeBadge } from "@/components/ActivityTypeBadge";
import { AddFromLibraryDialog } from "@/components/AddFromLibraryDialog";
import { I18nProvider } from "@/components/I18nProvider";
import { PageSkeleton } from "@/components/PageSkeleton";
import { UnassignActivityButton } from "@/components/UnassignActivityButton";
import { ArrowRightIcon } from "@/components/icons";
import { loadInventory } from "@/lib/activities/activity-inventory";
import { loadTalkActivities } from "@/lib/activities/talk-activities";
import type { MessageKey } from "@/lib/i18n/dictionaries/en";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";
import { isManager, loadTalkAccess } from "@/lib/talks/membership";

const sections = [
  { status: "active", title: "activities.section.active" },
  { status: "locked", title: "activities.section.ranking" },
  { status: "ready", title: "activities.section.ready" },
  { status: "closed", title: "activities.section.closed" },
] as const satisfies ReadonlyArray<{ status: string; title: MessageKey }>;

function activityKind(type: string): "poll" | "quiz" | "text" | "cloud" {
  if (type === "quiz") return "quiz";
  if (type === "text") return "text";
  if (type === "cloud") return "cloud";
  return "poll";
}

export default function ActivitiesPage({
  params,
}: PageProps<"/talks/[talkId]/activities">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ActivitiesContent params={params} />
    </Suspense>
  );
}

async function ActivitiesContent({
  params,
}: {
  params: PageProps<"/talks/[talkId]/activities">["params"];
}) {
  const { talkId } = await params;
  const access = await loadTalkAccess(talkId);
  if (!access) {
    notFound();
  }
  if (!isManager(access)) {
    notFound();
  }

  const [activityRows, inventoryItems] = await Promise.all([
    loadTalkActivities(talkId),
    loadInventory(access.user.id),
  ]);
  const locale = await getLocale();
  const t = createTranslator(locale);

  const talkActivityIds = new Set(activityRows.map((a) => a.id));
  const libraryCandidates = inventoryItems.map((item) => ({
    id: item.id,
    type: item.type,
    question: item.question,
    alreadyInTalk: talkActivityIds.has(item.id),
  }));

  const currentActivity = activityRows.find(
    (activity) => activity.status === "active" || activity.status === "locked",
  );
  const rankingInProgress = currentActivity?.status === "locked";
  const launchBlockedReason = currentActivity
    ? rankingInProgress
      ? t("talk.launchBlockedRanking")
      : t("talk.launchBlockedLive")
    : null;

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-2xl px-6 py-12">
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-ink text-2xl">
              {t("activities.title")}
            </h1>
            <p className="text-muted mt-1 text-sm font-semibold">
              {access.talk.name}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <AddFromLibraryDialog
              talkId={talkId}
              candidates={libraryCandidates}
            />
            <Link
              href={`/talks/${talkId}/activities/new`}
              className="btn btn-small"
            >
              {t("activities.new")}
            </Link>
          </div>
        </div>

        <div className="flex flex-col gap-8">
          {sections.map((section) => {
            const items = activityRows.filter(
              (activity) => activity.status === section.status,
            );
            if (items.length === 0) return null;
            return (
              <section key={section.status} className="flex flex-col gap-3">
                <h2 className="section-label">{t(section.title)}</h2>
                <ul className="flex flex-col gap-3">
                  {items.map((activity) => {
                    const isReady = section.status === "ready";
                    if (isReady) {
                      return (
                        <li
                          key={activity.id}
                          className="card flex flex-col gap-4 p-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <Link
                              href={`/talks/${talkId}/activities/${activity.id}`}
                              className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
                            >
                              <ActivityTypeBadge type={activity.type} />
                              <span className="text-ink font-bold">
                                {activity.question}
                              </span>
                            </Link>
                            <Link
                              href={`/talks/${talkId}/activities/${activity.id}`}
                              className="text-muted hover:text-ink inline-flex shrink-0 items-center gap-1 text-xs font-bold"
                            >
                              {t("activities.manage")}
                              <ArrowRightIcon className="size-3.5 shrink-0" />
                            </Link>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <ActivityAdminControls
                              talkId={talkId}
                              activityId={activity.id}
                              kind={activityKind(activity.type)}
                              status="ready"
                              launchBlockedReason={launchBlockedReason}
                            />
                            <UnassignActivityButton
                              talkId={talkId}
                              activityId={activity.id}
                            />
                          </div>
                        </li>
                      );
                    }

                    return (
                      <li key={activity.id}>
                        <Link
                          href={`/talks/${talkId}/activities/${activity.id}/results`}
                          className={`card card-hover flex items-center justify-between gap-4 p-4 ${
                            section.status === "active"
                              ? "border-l-green border-l-[9px]"
                              : ""
                          }`}
                        >
                          <span className="flex flex-wrap items-center gap-2">
                            {section.status === "active" ? (
                              <span className="chip chip-live">
                                <span className="pulse-dot" />
                                {t("status.live")}
                              </span>
                            ) : section.status === "locked" ? (
                              <span className="chip chip-draft">
                                {t("status.ranking")}
                              </span>
                            ) : null}
                            <ActivityTypeBadge type={activity.type} />
                            <span className="text-ink font-bold">
                              {activity.question}
                            </span>
                          </span>
                          <span className="text-muted inline-flex shrink-0 items-center gap-1 text-sm font-bold">
                            {t("activities.results")}
                            <ArrowRightIcon className="size-4 shrink-0" />
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          {activityRows.length === 0 ? (
            <div className="empty flex flex-col items-center gap-4">
              <p>{t("activities.empty")}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Link
                  href={`/talks/${talkId}/activities/new`}
                  className="btn btn-small"
                >
                  {t("activities.new")}
                </Link>
                {libraryCandidates.some((c) => !c.alreadyInTalk) ? (
                  <AddFromLibraryDialog
                    talkId={talkId}
                    candidates={libraryCandidates}
                  />
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </main>
    </I18nProvider>
  );
}
