"use client";

import { useState, useTransition } from "react";

import {
  closeActivityAction,
  launchActivityAction,
} from "@/actions/activities";
import {
  publishTextUnrankedAction,
  rankTextActivityAction,
} from "@/actions/text";
import { ActivityTypeBadge } from "@/components/ActivityTypeBadge";
import { BackLink } from "@/components/BackLink";
import { useT, useLocale } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { ArrowLeftIcon, ArrowRightIcon } from "@/components/icons";
import type { PDFDocumentProxy } from "@/lib/deck/pdf";
import type {
  NextStep,
  SlideActivity,
  SlideDirection,
  SlideLiveActivity,
  SlideState,
} from "@/lib/deck/slide-state";
import type { MessageKey } from "@/lib/i18n/dictionaries/en";
import type { ActionFailure } from "@/lib/i18n/errors";
import { requestSlideMove } from "./slide-api";
import { SlideCanvas } from "./slide-canvas";
import { usePdfDocument } from "./use-pdf-document";
import { useSlideState } from "./use-slide-state";
import { useWakeLock } from "./use-wake-lock";

const POLL_MS = 1_000;

const TYPE_KEYS = {
  poll: "activity.type.poll",
  quiz: "activity.type.quiz",
  text: "activity.type.text",
  cloud: "activity.type.cloud",
} as const satisfies Record<string, MessageKey>;

const CLOSE_KEYS = {
  poll: "remote.close.poll",
  quiz: "remote.close.quiz",
  text: "remote.close.text",
  cloud: "remote.close.cloud",
} as const satisfies Record<string, MessageKey>;

function typeLabel(type: SlideLiveActivity["type"]): MessageKey {
  return TYPE_KEYS[type];
}

function closeLabel(type: SlideLiveActivity["type"]): MessageKey {
  return CLOSE_KEYS[type];
}

/** Which action is in flight, so the strip can label the button that started it. */
type Pending = "launch" | "rank" | "close" | "unranked" | null;

/** A failed ranking leaves the activity locked and the presenter to recover. */
function rankingFailed(
  activity: Pick<SlideActivity, "status" | "ranking">,
): boolean {
  return activity.status === "locked" && activity.ranking === "failed";
}

/**
 * The phone clicker. Two halves, one job each, a peek at the step the forward
 * button will land on, and a strip for the activity the deck is sitting on. It
 * polls slowly so it knows which step the room is on and what can be launched
 * or closed from here.
 */
export function RemoteDeck({
  talkId,
  talkName,
  slidesUpdatedAt,
  initial,
}: {
  talkId: string;
  talkName: string;
  slidesUpdatedAt: string | null;
  initial: SlideState;
}) {
  const t = useT();
  const locale = useLocale();
  const hasSlides = slidesUpdatedAt !== null;
  const { state, status, terminal, applyPosition, refresh } = useSlideState({
    talkId,
    initial,
    intervalMs: POLL_MS,
    enabled: hasSlides,
  });
  const { pdf, error: pdfError } = usePdfDocument(talkId, slidesUpdatedAt);
  const [, startTransition] = useTransition();
  const [pending, setPending] = useState<Pending>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useWakeLock(hasSlides);

  const onActivity = state.activity !== null;
  const atStart = !onActivity && state.slide <= 1;
  const atEnd =
    !onActivity && state.count !== null && state.slide >= state.count;

  const position = state.activity
    ? t("remote.position", { slide: state.slide })
    : state.count === null
      ? `${state.slide}`
      : `${state.slide} / ${state.count}`;

  function go(direction: SlideDirection) {
    if (!hasSlides || terminal !== null) {
      return;
    }
    if (direction === "next" && atEnd) {
      return;
    }
    if (direction === "previous" && atStart) {
      return;
    }

    if ("vibrate" in navigator) {
      navigator.vibrate(10);
    }
    void requestSlideMove(talkId, direction).then((result) => {
      if (result.ok) {
        applyPosition(result.state);
      }
    });
  }

  function run(
    mode: Exclude<Pending, null>,
    action: () => Promise<{ ok: true } | ActionFailure>,
  ) {
    setActionError(null);
    setPending(mode);
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.ok) {
          setActionError(t("errors.generic.retry"));
        }
      } catch {
        setActionError(t("errors.generic.retry"));
      } finally {
        setPending(null);
        refresh();
      }
    });
  }

  return (
    <main className="bg-cream fixed inset-0 flex flex-col select-none">
      <header className="flex items-center justify-between gap-3 px-4 pt-4">
        <p className="text-ink truncate text-sm font-bold tracking-[0.02em]">
          {talkName}
        </p>
        <span className="text-muted font-mono text-sm font-bold tabular-nums">
          {position}
        </span>
      </header>

      {terminal !== null ? (
        <p className="text-red px-4 pt-3 text-xs font-bold">
          {terminal === "sign-in"
            ? t("remote.sessionEnded")
            : terminal === "no-access"
              ? t("remote.noAccess")
              : t("remote.missing")}
        </p>
      ) : status === "reconnecting" ? (
        <p className="text-amber px-4 pt-3 text-xs font-bold tracking-[0.08em] uppercase">
          {t("remote.reconnecting")}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 gap-3 p-4">
        <button
          type="button"
          onClick={() => go("previous")}
          disabled={atStart || !hasSlides || terminal !== null}
          aria-label={t("remote.previousSlide")}
          className="border-ink shadow-hard-md enabled:hover:shadow-hard-lg flex min-h-24 flex-1 touch-manipulation flex-col items-center justify-center gap-2 rounded-[16px] border-[3px] bg-white text-base font-bold tracking-[0.08em] uppercase transition duration-150 ease-out enabled:active:scale-[0.985] enabled:active:shadow-[1px_1px_0_var(--color-ink)] disabled:opacity-40 disabled:shadow-none"
        >
          <ArrowLeftIcon className="size-10" />
          {t("remote.back")}
        </button>
        <button
          type="button"
          onClick={() => go("next")}
          disabled={atEnd || !hasSlides || terminal !== null}
          aria-label={t("remote.nextSlide")}
          className="border-ink bg-coral shadow-hard-md enabled:hover:shadow-hard-lg flex min-h-24 flex-1 touch-manipulation flex-col items-center justify-center gap-2 rounded-[16px] border-[3px] text-base font-bold tracking-[0.08em] uppercase transition duration-150 ease-out enabled:active:scale-[0.985] enabled:active:shadow-[1px_1px_0_var(--color-ink)] disabled:opacity-40 disabled:shadow-none"
        >
          <ArrowRightIcon className="size-10" />
          {t("remote.forward")}
        </button>
      </div>

      {hasSlides ? (
        <NextUpCard
          next={state.next}
          count={state.count}
          pdf={pdf}
          pdfError={pdfError}
        />
      ) : null}

      {state.activity ? (
        <ActivityStrip
          activity={state.activity}
          pending={pending}
          error={actionError}
          onLaunch={() =>
            run("launch", () =>
              launchActivityAction(talkId, state.activity!.id),
            )
          }
          onClose={() =>
            run("close", () => closeActivityAction(talkId, state.activity!.id))
          }
          onRank={() =>
            run("rank", () =>
              rankTextActivityAction(talkId, state.activity!.id, locale),
            )
          }
          onPublishUnranked={() =>
            run("unranked", () =>
              publishTextUnrankedAction(talkId, state.activity!.id),
            )
          }
        />
      ) : state.live ? (
        <ElsewhereStrip
          activity={state.live}
          pending={pending}
          error={actionError}
          onClose={(type) =>
            run(
              type === "text" ? "rank" : "close",
              type === "text"
                ? () => rankTextActivityAction(talkId, state.live!.id, locale)
                : () => closeActivityAction(talkId, state.live!.id),
            )
          }
          onRank={() =>
            run("rank", () =>
              rankTextActivityAction(talkId, state.live!.id, locale),
            )
          }
          onPublishUnranked={() =>
            run("unranked", () =>
              publishTextUnrankedAction(talkId, state.live!.id),
            )
          }
        />
      ) : null}

      <footer className="flex items-center justify-between gap-3 px-4 pt-2 pb-4">
        <p className="text-muted text-xs font-semibold">
          {hasSlides ? "" : t("remote.noSlides")}
        </p>
        <BackLink href={`/talks/${talkId}`} label={t("remote.backToTalk")} />
      </footer>
    </main>
  );
}

function ActivityStrip({
  activity,
  pending,
  error,
  onLaunch,
  onClose,
  onRank,
  onPublishUnranked,
}: {
  activity: NonNullable<SlideState["activity"]>;
  pending: Pending;
  error: string | null;
  onLaunch: () => void;
  onClose: () => void;
  onRank: () => void;
  onPublishUnranked: () => void;
}) {
  const t = useT();
  const isText = activity.type === "text";
  const failed = rankingFailed(activity);

  return (
    <section className="border-ink mx-4 mb-1 flex flex-col gap-2 rounded-[12px] border-[3px] bg-white p-3">
      <p className="text-ink flex items-center gap-2 text-sm font-bold">
        <ActivityTypeBadge type={activity.type} />
        <span className="line-clamp-2">{activity.question}</span>
      </p>

      {activity.status === "ready" ? (
        <button
          type="button"
          disabled={pending !== null}
          onClick={onLaunch}
          className="btn btn-green w-full"
        >
          {pending === "launch" ? (
            <>
              {t("remote.launching")} <LoadingDots />
            </>
          ) : (
            t("activity.launch.button", {
              type: t(typeLabel(activity.type)),
            })
          )}
        </button>
      ) : null}

      {activity.status === "active" ? (
        <button
          type="button"
          disabled={pending !== null}
          onClick={isText ? onRank : onClose}
          className="btn btn-ink w-full"
        >
          {pending === "rank" || pending === "close" ? (
            <>
              {isText ? t("remote.ranking") : t("remote.closing")}{" "}
              <LoadingDots />
            </>
          ) : (
            t(closeLabel(activity.type))
          )}
        </button>
      ) : null}

      {activity.status === "locked" && !failed ? (
        <span className="text-muted text-sm font-bold">
          {t("remote.rankingProgress")}
        </span>
      ) : null}

      {failed ? (
        <RankingRecovery
          pending={pending}
          onRank={onRank}
          onPublishUnranked={onPublishUnranked}
        />
      ) : null}

      {error ? (
        <p role="alert" className="text-red text-xs font-bold">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function ElsewhereStrip({
  activity,
  pending,
  error,
  onClose,
  onRank,
  onPublishUnranked,
}: {
  activity: SlideLiveActivity;
  pending: Pending;
  error: string | null;
  onClose: (type: SlideLiveActivity["type"]) => void;
  onRank: () => void;
  onPublishUnranked: () => void;
}) {
  const t = useT();
  const isText = activity.type === "text";
  const failed = rankingFailed(activity);

  return (
    <section className="border-ink mx-4 mb-1 flex flex-col gap-2 rounded-[12px] border-[3px] bg-white p-3">
      <p className="text-ink flex flex-wrap items-center gap-2 text-sm font-bold">
        <span className="chip chip-live">
          <span className="pulse-dot" />
          {t("status.live")}
        </span>
        <ActivityTypeBadge type={activity.type} />
        <span>{t("remote.isLive", { type: t(typeLabel(activity.type)) })}</span>
      </p>
      <p className="text-muted line-clamp-2 text-xs font-semibold">
        {activity.question}
      </p>

      {failed ? (
        <RankingRecovery
          pending={pending}
          onRank={onRank}
          onPublishUnranked={onPublishUnranked}
        />
      ) : activity.status === "locked" ? (
        <p className="text-muted text-sm font-bold">
          {t("remote.rankingInProgress")}
        </p>
      ) : (
        <button
          type="button"
          disabled={pending !== null}
          onClick={() => onClose(activity.type)}
          className="btn btn-ink w-full"
        >
          {pending === "rank" || pending === "close" ? (
            <>
              {isText ? t("remote.ranking") : t("remote.closing")}{" "}
              <LoadingDots />
            </>
          ) : (
            t(closeLabel(activity.type))
          )}
        </button>
      )}

      {error ? (
        <p role="alert" className="text-red text-xs font-bold">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** After a failed ranking the activity stays locked: retry it, or close with every answer. */
function RankingRecovery({
  pending,
  onRank,
  onPublishUnranked,
}: {
  pending: Pending;
  onRank: () => void;
  onPublishUnranked: () => void;
}) {
  const t = useT();

  return (
    <>
      <p className="text-red text-xs font-bold">{t("remote.rankingFailed")}</p>
      <button
        type="button"
        disabled={pending !== null}
        onClick={onRank}
        className="btn btn-green w-full"
      >
        {pending === "rank" ? (
          <>
            {t("remote.ranking")} <LoadingDots />
          </>
        ) : (
          t("remote.retryRanking")
        )}
      </button>
      <button
        type="button"
        disabled={pending !== null}
        onClick={onPublishUnranked}
        className="btn btn-ink w-full"
      >
        {pending === "unranked" ? (
          <>
            {t("remote.closing")} <LoadingDots />
          </>
        ) : (
          t("remote.closeNoRank")
        )}
      </button>
    </>
  );
}

function NextUpHeader() {
  const t = useT();
  return (
    <p className="text-ink flex items-center gap-2 text-xs font-bold tracking-[0.14em] uppercase">
      <span className="border-ink bg-coral block size-2.5 border-2" />
      {t("remote.nextUp")}
      <ArrowRightIcon className="text-coral size-4" />
    </p>
  );
}

/**
 * The step the forward button will land on: the actual page, the activity with
 * its question, or the quiet end of the deck. Information only — it is never a
 * button, and it never disagrees with what a tap does.
 */
function NextUpCard({
  next,
  count,
  pdf,
  pdfError,
}: {
  next: NextStep;
  count: number | null;
  pdf: PDFDocumentProxy | null;
  pdfError: boolean;
}) {
  const t = useT();

  if (next === null) {
    return (
      <section className="border-ink/40 mx-4 mb-1 rounded-[12px] border-[3px] border-dashed bg-white/60 px-4 py-3 text-center">
        <p className="font-display text-ink text-lg">{t("remote.lastSlide")}</p>
        <p className="text-muted text-sm font-semibold">
          {t("remote.nothingAfter")}
        </p>
      </section>
    );
  }

  if (next.kind === "activity") {
    return (
      <section className="border-ink mx-4 mb-1 flex flex-col gap-2 rounded-[12px] border-[3px] bg-white p-3">
        <NextUpHeader />
        <div className="flex items-start gap-2.5">
          <ActivityTypeBadge type={next.type} />
          <div className="min-w-0">
            <p
              aria-live="polite"
              className="text-ink line-clamp-2 text-base leading-snug font-bold"
            >
              {next.question}
            </p>
            {next.optionCount !== null ? (
              <p className="text-muted text-xs font-bold">
                {t("remote.nextUpOptions", { count: next.optionCount })}
              </p>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  const title =
    count === null
      ? t("remote.nextUpSlideUncounted", { slide: next.slide })
      : t("remote.nextUpSlide", { slide: next.slide, count });

  return (
    <section className="border-ink mx-4 mb-1 flex flex-col gap-2 rounded-[12px] border-[3px] bg-white p-3">
      <NextUpHeader />
      <p
        aria-live="polite"
        className="font-display text-ink text-xl leading-tight"
      >
        {title}
      </p>
      {pdf !== null && next.slide <= pdf.numPages ? (
        <div aria-hidden="true">
          <SlideCanvas
            pdf={pdf}
            page={next.slide}
            mode="width"
            className="border-ink rounded-[5px] border-[2.5px]"
          />
        </div>
      ) : pdfError ? null : (
        <div className="border-ink/25 bg-cream2 aspect-video rounded-[5px] border-[2.5px] border-dashed" />
      )}
    </section>
  );
}
