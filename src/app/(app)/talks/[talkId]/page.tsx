import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ActivityAdminControls } from "@/components/ActivityAdminControls";
import { ActivityTypeBadge } from "@/components/ActivityTypeBadge";
import { CloneTalkButton } from "@/components/CloneTalkButton";
import { DeleteTalkButton } from "@/components/DeleteTalkButton";
import { I18nProvider } from "@/components/I18nProvider";
import { LiveActivityRefresh } from "@/components/LiveActivityRefresh";
import { PageSkeleton } from "@/components/PageSkeleton";
import { RenameTalkButton } from "@/components/RenameTalkButton";
import {
  ArrowRightIcon,
  ExternalLinkIcon,
  PresentationIcon,
  QrIcon,
  RemoteIcon,
} from "@/components/icons";
import type { MessageKey } from "@/lib/i18n/dictionaries/en";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator, formatDate } from "@/lib/i18n/translate";
import { isAttendee, isManager, loadTalkAccess } from "@/lib/talks/membership";
import {
  loadTalkActivities,
  type TalkActivitySummary,
} from "@/lib/activities/talk-activities";

const ACTIVITY_TYPE_KEYS = {
  poll: "activity.type.poll",
  quiz: "activity.type.quiz",
  text: "activity.type.text",
  cloud: "activity.type.cloud",
} as const satisfies Record<string, MessageKey>;

function activityKind(type: string): "poll" | "quiz" | "text" | "cloud" {
  if (type === "quiz") return "quiz";
  if (type === "text") return "text";
  if (type === "cloud") return "cloud";
  return "poll";
}

function activityLabel(type: string): MessageKey {
  return (
    ACTIVITY_TYPE_KEYS[type as keyof typeof ACTIVITY_TYPE_KEYS] ??
    ACTIVITY_TYPE_KEYS.poll
  );
}

export default function TalkPage({ params }: PageProps<"/talks/[talkId]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <TalkContent params={params} />
    </Suspense>
  );
}

async function TalkContent({
  params,
}: {
  params: PageProps<"/talks/[talkId]">["params"];
}) {
  const { talkId } = await params;
  const access = await loadTalkAccess(talkId);
  if (!access) {
    notFound();
  }
  const { talk } = access;
  const manager = isManager(access);
  const attendee = isAttendee(access);

  const activityRows: TalkActivitySummary[] = await loadTalkActivities(talkId);
  const locale = await getLocale();
  const t = createTranslator(locale);

  const currentActivity = activityRows.find(
    (activity) => activity.status === "active" || activity.status === "locked",
  );
  const rankingInProgress = currentActivity?.status === "locked";
  const readyActivities = activityRows.filter(
    (activity) => activity.status === "ready",
  );
  const closedActivities = activityRows.filter(
    (activity) => activity.status === "closed",
  );
  const hasStageControls = Boolean(talk.slidesUpdatedAt) || talk.isPublic;

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-2xl px-6 py-12">
        <LiveActivityRefresh talkId={talkId} />
        <div className="mb-6 flex flex-col gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-ink text-2xl">{talk.name}</h1>
            {talk.heldAt ? (
              <p className="text-muted mt-1 text-sm font-semibold">
                {formatDate(locale, talk.heldAt, {
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                })}
              </p>
            ) : null}
            {access.access === "guest" ? (
              <p className="text-muted mt-1 text-xs font-semibold">
                {t("talk.joinedAs", { name: access.guest.username })}
              </p>
            ) : null}
            {talk.description ? (
              <p className="text-ink/75 mt-2 text-sm font-semibold">
                {talk.description}
              </p>
            ) : null}
          </div>
          {manager && hasStageControls ? (
            <div className="flex flex-wrap items-center gap-2">
              {talk.slidesUpdatedAt ? (
                <>
                  <a
                    href={`/talks/${talkId}/present`}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-small"
                  >
                    <PresentationIcon className="size-4 shrink-0" />
                    {t("talk.present")}
                    <ExternalLinkIcon className="size-3.5 shrink-0" />
                  </a>
                  <Link
                    href={`/talks/${talkId}/remote`}
                    className="btn btn-ghost btn-small"
                  >
                    <RemoteIcon className="size-4 shrink-0" />
                    {t("talk.remote")}
                  </Link>
                </>
              ) : null}
              {talk.isPublic ? (
                <Link
                  href={`/talks/${talkId}/join-qr`}
                  className="btn btn-ghost btn-small"
                >
                  <QrIcon className="size-4 shrink-0" />
                  {t("talk.joinQr")}
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>

        <section className="mb-8 flex flex-col gap-3">
          <h2 className="section-label">{t("talk.liveNow")}</h2>
          {currentActivity ? (
            <Link
              href={
                attendee && !rankingInProgress
                  ? `/talks/${talkId}/activities/${currentActivity.id}`
                  : `/talks/${talkId}/activities/${currentActivity.id}/results`
              }
              prefetch={true}
              className="card card-hover border-l-green flex flex-col gap-1 border-l-[9px] p-4"
            >
              <span className="flex flex-wrap items-center gap-2">
                {rankingInProgress ? (
                  <span className="chip chip-draft">{t("status.ranking")}</span>
                ) : (
                  <span className="chip chip-live">
                    <span className="pulse-dot" />
                    {t("status.live")}
                  </span>
                )}
                <ActivityTypeBadge type={currentActivity.type} />
                <span className="text-ink font-bold">
                  {rankingInProgress
                    ? t("talk.activityRanking", {
                        type: t(activityLabel(currentActivity.type)),
                        question: currentActivity.question,
                      })
                    : t("talk.activityOpen", {
                        type: t(activityLabel(currentActivity.type)),
                        question: currentActivity.question,
                      })}
                </span>
              </span>
              <span className="text-green inline-flex items-center gap-1 text-sm font-bold">
                {rankingInProgress
                  ? t("talk.resultsPreparing")
                  : attendee
                    ? currentActivity.type === "text"
                      ? t("talk.tapAnswer")
                      : currentActivity.type === "cloud"
                        ? t("talk.tapIdea")
                        : t("talk.tapVote")
                    : t("talk.tapOpen")}
                <ArrowRightIcon className="size-4 shrink-0" />
              </span>
            </Link>
          ) : (
            <div className="empty flex flex-col items-center gap-3">
              <p>{t("talk.noActive")}</p>
              {manager && readyActivities.length === 0 ? (
                <Link
                  href={`/talks/${talkId}/activities/new`}
                  className="btn btn-small"
                >
                  {t("talk.addActivity")}
                </Link>
              ) : null}
            </div>
          )}
        </section>

        {manager && readyActivities.length > 0 ? (
          <section className="mb-8 flex flex-col gap-3">
            <h2 className="section-label">{t("talk.readyActivities")}</h2>
            <ul className="flex flex-col gap-3">
              {readyActivities.map((activity) => (
                <li key={activity.id}>
                  <div className="card flex flex-col gap-4 p-4">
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
                        {t("talk.inspect")}
                        <ArrowRightIcon className="size-3.5 shrink-0" />
                      </Link>
                    </div>
                    <ActivityAdminControls
                      talkId={talkId}
                      activityId={activity.id}
                      kind={activityKind(activity.type)}
                      status="ready"
                      launchBlockedReason={
                        currentActivity
                          ? rankingInProgress
                            ? t("talk.launchBlockedRanking")
                            : t("talk.launchBlockedLive")
                          : null
                      }
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="mb-8 flex flex-col gap-3">
          <h2 className="section-label">{t("talk.materials")}</h2>
          {talk.slidesUpdatedAt ? (
            <a
              href={`/talks/${talkId}/slides/download`}
              className="card card-hover flex flex-col gap-0.5 p-4"
            >
              <span className="text-ink font-bold">
                {t("talk.downloadSlides")}
              </span>
              <span className="text-muted text-xs font-semibold">
                {t("talk.slidesUploaded", {
                  date: formatDate(locale, talk.slidesUpdatedAt, {
                    year: "numeric",
                    month: "long",
                    day: "numeric",
                  }),
                })}
              </span>
            </a>
          ) : (
            <div className="empty flex flex-col items-center gap-3">
              <p>{t("talk.noSlides")}</p>
              {manager ? (
                <Link
                  href={`/talks/${talkId}/slides`}
                  className="btn btn-ghost btn-small"
                >
                  {t("talk.uploadSlidesLink")}
                  <ArrowRightIcon className="size-4 shrink-0" />
                </Link>
              ) : null}
            </div>
          )}
        </section>

        {closedActivities.length > 0 ? (
          <details className="group mb-8">
            <summary className="section-label flex cursor-pointer list-none items-center gap-2 select-none [&::-webkit-details-marker]:hidden">
              <span
                aria-hidden
                className="text-[0.7rem] transition group-open:rotate-90"
              >
                ▶
              </span>
              {t("talk.pastActivities", { count: closedActivities.length })}
            </summary>
            <ul className="mt-3 flex flex-col gap-2">
              {closedActivities.map((activity) => (
                <li key={activity.id}>
                  <Link
                    href={`/talks/${talkId}/activities/${activity.id}/results`}
                    prefetch={true}
                    className="card card-hover flex items-center justify-between gap-4 p-4"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <ActivityTypeBadge type={activity.type} />
                      <span className="text-ink font-bold">
                        {activity.question}
                      </span>
                    </span>
                    <span className="text-muted inline-flex shrink-0 items-center gap-1 text-sm font-bold">
                      {t("talk.results")}
                      <ArrowRightIcon className="size-4 shrink-0" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {manager ? (
          <section className="border-ink/25 flex flex-col gap-3 border-t-[3px] border-dashed pt-8">
            <h2 className="section-label">{t("talk.management")}</h2>
            <div className="flex flex-wrap items-start gap-2">
              <RenameTalkButton talkId={talkId} talkName={talk.name} />
              <CloneTalkButton talkId={talkId} />
              <DeleteTalkButton talkId={talkId} talkName={talk.name} />
            </div>
          </section>
        ) : null}
      </main>
    </I18nProvider>
  );
}
