"use client";

import Link from "next/link";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";

import { saveDeckPlanAction } from "@/actions/deck";
import { ActivityTypeBadge } from "@/components/ActivityTypeBadge";
import { useT } from "@/components/I18nProvider";
import { LoadingDots } from "@/components/LoadingDots";
import { SlideCanvas } from "@/components/slides/slide-canvas";
import { usePdfDocument } from "@/components/slides/use-pdf-document";
import type { DeckPlan, DeckPlanEntry } from "@/lib/deck/deck-plan";
import {
  insertPlanItem,
  planItemsFromPlacements,
  type PlanItem,
} from "@/lib/deck/plan-order";
import { toErrorState, type ErrorState } from "@/lib/i18n/errors";
import type { Translator } from "@/lib/i18n/translate";

type Item = PlanItem;

/** How an activity reaches a slot: a drop, or a tap after picking one. */
type Placing = "drag" | "tap" | null;

const slotKey = (page: number, index: number) => `${page}:${index}`;

function statusChip(status: DeckPlanEntry["status"], t: Translator) {
  if (status === "ready") {
    return null;
  }
  if (status === "closed") {
    return <span className="chip chip-closed">{t("status.closed")}</span>;
  }
  return (
    <span className="chip chip-live">
      <span className="pulse-dot" />
      {status === "locked" ? t("status.ranking") : t("status.live")}
    </span>
  );
}

/** The plan's effective shape, so two equal plans compare equal. */
function serialize(items: Item[]): string {
  const gaps = new Map<number, string[]>();
  for (const item of items) {
    const gap = gaps.get(item.afterSlide) ?? [];
    gap.push(item.activityId);
    gaps.set(item.afterSlide, gap);
  }
  return [...gaps.entries()]
    .sort(([a], [b]) => a - b)
    .map(([afterSlide, ids]) => `${afterSlide}:${ids.join(",")}`)
    .join("|");
}

/**
 * The deck plan as a filmstrip: the PDF's pages in a row, a drop/tap slot
 * between each pair and between the activities placed in one gap, and the
 * talk's ready activities above it. Placed ready cards can be dragged, tapped
 * to move, or removed in one click. Nothing is persisted until Save.
 */
export function DeckPlanEditor({
  talkId,
  slidesUpdatedAt,
  initial,
}: {
  talkId: string;
  slidesUpdatedAt: string;
  initial: DeckPlan;
}) {
  const t = useT();
  const { pdf, error: pdfError } = usePdfDocument(talkId, slidesUpdatedAt);
  const initialItems = useMemo(
    () => planItemsFromPlacements(initial.placements),
    [initial.placements],
  );
  const [items, setItems] = useState<Item[]>(initialItems);
  const [savedItems, setSavedItems] = useState<Item[]>(initialItems);
  const [baseline, setBaseline] = useState(() => serialize(initialItems));
  const [selected, setSelected] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [hoverSlot, setHoverSlot] = useState<string | null>(null);
  const slotElements = useRef(new Map<string, HTMLDivElement>());
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<ErrorState | null>(null);
  const [pending, startTransition] = useTransition();

  const activities = useMemo(
    () =>
      new Map(initial.activities.map((activity) => [activity.id, activity])),
    [initial.activities],
  );
  const placedIds = useMemo(
    () => new Set(items.map((item) => item.activityId)),
    [items],
  );
  const palette = initial.activities.filter(
    (activity) => activity.status === "ready" && !placedIds.has(activity.id),
  );
  const dirty = serialize(items) !== baseline;
  const selectedActivity = selected ? (activities.get(selected) ?? null) : null;

  useEffect(() => {
    if (!dirty) {
      return;
    }
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /** The slot closest to the pointer, so a drop does not have to land on it. */
  function nearestSlot(clientX: number): string | null {
    let best: string | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const [key, element] of slotElements.current) {
      const box = element.getBoundingClientRect();
      const distance = Math.abs(clientX - (box.left + box.width / 2));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = key;
      }
    }
    return best;
  }

  function dropOnStrip(event: React.DragEvent) {
    event.preventDefault();
    const activityId = event.dataTransfer.getData("text/plain");
    const slot = hoverSlot ?? nearestSlot(event.clientX);
    setHoverSlot(null);
    setDragging(null);
    if (activityId && slot) {
      const [page, index] = slot.split(":").map(Number);
      place(activityId, page, index);
    }
  }

  function place(activityId: string, afterSlide: number, slot: number) {
    if (!activities.has(activityId)) {
      return;
    }
    setSaved(false);
    setError(null);
    setItems((previous) =>
      insertPlanItem(previous, { activityId, afterSlide }, slot),
    );
    setSelected(null);
  }

  function registerSlot(key: string, element: HTMLDivElement | null) {
    if (element) {
      slotElements.current.set(key, element);
    } else {
      slotElements.current.delete(key);
    }
  }

  function remove(activityId: string) {
    setSaved(false);
    setError(null);
    setItems((previous) =>
      previous.filter((item) => item.activityId !== activityId),
    );
    if (selected === activityId) {
      setSelected(null);
    }
  }

  function discard() {
    setItems(savedItems);
    setSelected(null);
    setError(null);
  }

  function dropOutside(event: React.DragEvent) {
    event.preventDefault();
    const activityId = event.dataTransfer.getData("text/plain");
    setDragging(null);
    if (activityId && placedIds.has(activityId)) {
      remove(activityId);
    }
  }

  function save() {
    if (!pdf) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await saveDeckPlanAction(talkId, {
        pageCount: pdf.numPages,
        placements: items.map((item) => ({
          activityId: item.activityId,
          afterSlide: item.afterSlide,
        })),
      });
      if (!result.ok) {
        setError(toErrorState(result, "errors.generic.save"));
        return;
      }
      setSavedItems(items);
      setBaseline(serialize(items));
      setSaved(true);
    });
  }

  if (pdfError && !pdf) {
    return (
      <p role="alert" className="alert alert-warn p-5">
        {t("deck.loadFailed")}
      </p>
    );
  }

  if (!pdf) {
    return (
      <p className="text-muted text-sm font-semibold">{t("deck.loading")}</p>
    );
  }

  const pages = Array.from({ length: pdf.numPages }, (_, index) => index + 1);
  const draggingPlaced = dragging !== null && placedIds.has(dragging);
  const placing: Placing = dragging !== null ? "drag" : selected ? "tap" : null;

  return (
    <div className="flex flex-col gap-5">
      <div
        onDragOver={(event) => {
          if (draggingPlaced) {
            event.preventDefault();
          }
        }}
        onDrop={dropOutside}
        className={`flex flex-wrap items-center gap-2 rounded-lg border-[2.5px] border-dashed p-3 transition ${
          draggingPlaced ? "border-red bg-red/5" : "border-ink/20 bg-white/60"
        }`}
      >
        <span className="section-label mr-1">{t("deck.readyToPlace")}</span>
        {palette.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-muted text-xs font-semibold">
              {t("deck.noReady")}
            </span>
            {items.length === 0 ? (
              <Link
                href={`/talks/${talkId}/activities/new`}
                className="linky text-xs"
              >
                {t("deck.createActivityLink")}
              </Link>
            ) : null}
          </div>
        ) : (
          palette.map((activity) => (
            <button
              key={activity.id}
              type="button"
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", activity.id);
                setDragging(activity.id);
              }}
              onDragEnd={() => setDragging(null)}
              onClick={() =>
                setSelected((current) =>
                  current === activity.id ? null : activity.id,
                )
              }
              aria-pressed={selected === activity.id}
              className={`border-ink flex cursor-grab flex-col items-start gap-1 rounded-md border-[2.5px] px-2.5 py-1.5 text-left shadow-[2px_2px_0_var(--color-ink)] transition hover:scale-[1.02] ${
                selected === activity.id ? "bg-ambersoft" : "bg-white"
              }`}
            >
              <ActivityTypeBadge type={activity.type} />
              <span className="text-ink max-w-44 truncate text-[0.7rem] font-bold">
                {activity.question}
              </span>
            </button>
          ))
        )}
        {draggingPlaced ? (
          <span className="text-red text-xs font-bold">
            {t("deck.dropHere")}
          </span>
        ) : null}
      </div>

      {selectedActivity ? (
        <div
          role="status"
          className="alert alert-warn flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            {t("deck.placingBanner", { question: selectedActivity.question })}
          </span>
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="btn btn-ghost btn-small"
          >
            {t("common.cancel")}
          </button>
        </div>
      ) : null}

      <div className="relative">
        <div
          className="overflow-x-auto py-6"
          onDragOver={(event) => {
            event.preventDefault();
            setHoverSlot(nearestSlot(event.clientX));
          }}
          onDragLeave={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            ) {
              setHoverSlot(null);
            }
          }}
          onDrop={dropOnStrip}
        >
          <div className="mx-auto flex w-max min-w-full items-center justify-center gap-1 px-2">
            {pages.map((page) => (
              <div key={page} className="flex shrink-0 items-center gap-1">
                <figure
                  aria-label={t("deck.slideAria", { number: page })}
                  className="border-ink relative h-36 w-60 shrink-0 overflow-hidden rounded-md border-[3px] bg-white shadow-[3px_3px_0_var(--color-ink)] transition duration-150 hover:z-20 hover:scale-[1.08] hover:shadow-[6px_6px_0_var(--color-ink)]"
                >
                  <SlideCanvas
                    pdf={pdf}
                    page={page}
                    mode="contain"
                    className="absolute inset-0"
                  />
                  <figcaption className="text-muted bg-cream/85 absolute bottom-1 left-1 rounded px-1 font-mono text-[0.65rem] font-bold">
                    {page}
                  </figcaption>
                </figure>

                {page < pdf.numPages ? (
                  <Gap
                    page={page}
                    placed={items.filter((item) => item.afterSlide === page)}
                    activities={activities}
                    placing={placing}
                    hoverSlot={hoverSlot}
                    selected={selected}
                    onSelect={(activityId) =>
                      setSelected((current) =>
                        current === activityId ? null : activityId,
                      )
                    }
                    onPlace={place}
                    onRemove={remove}
                    register={registerSlot}
                    onDragStart={(activityId) => {
                      setDragging(activityId);
                      setSelected(null);
                    }}
                    onDragEnd={() => setDragging(null)}
                  />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="border-ink/20 flex flex-wrap items-center gap-3 border-t-[3px] border-dashed pt-4">
        <button
          type="button"
          onClick={save}
          disabled={!dirty || pending}
          className="btn btn-green"
        >
          {pending ? (
            <>
              {t("deck.saving")} <LoadingDots />
            </>
          ) : (
            t("deck.save")
          )}
        </button>
        {dirty ? (
          <button
            type="button"
            onClick={discard}
            disabled={pending}
            className="btn btn-ghost btn-small"
          >
            {t("deck.discard")}
          </button>
        ) : null}
        <span className="text-muted text-xs font-semibold">
          {items.length === 0
            ? t("deck.nonePlaced")
            : t(items.length === 1 ? "deck.placed.one" : "deck.placed.other", {
                count: items.length,
              })}
        </span>
        {saved && !dirty ? (
          <span className="text-green text-xs font-bold">
            {t("deck.saved")}
          </span>
        ) : null}
        {error ? (
          <p role="alert" className="text-red text-xs font-bold">
            {t(error.key, error.params)}
          </p>
        ) : null}
        <span className="text-muted ml-auto text-[0.7rem] font-semibold">
          {t("deck.dragHint")}
        </span>
      </div>
    </div>
  );
}

/**
 * The space between two pages. Its activities sit in a row, in the order the
 * deck visits them, with a slot before each one and after the last.
 */
function Gap({
  page,
  placed,
  activities,
  placing,
  hoverSlot,
  selected,
  onSelect,
  onPlace,
  onRemove,
  register,
  onDragStart,
  onDragEnd,
}: {
  page: number;
  placed: Item[];
  activities: Map<string, DeckPlanEntry>;
  placing: Placing;
  hoverSlot: string | null;
  selected: string | null;
  onSelect: (activityId: string) => void;
  onPlace: (activityId: string, afterSlide: number, slot: number) => void;
  onRemove: (activityId: string) => void;
  register: (key: string, element: HTMLDivElement | null) => void;
  onDragStart: (activityId: string) => void;
  onDragEnd: () => void;
}) {
  const slot = (index: number) => (
    <Slot
      key={index}
      page={page}
      index={index}
      alone={placed.length === 0}
      placing={placing}
      hoverSlot={hoverSlot}
      selected={selected}
      onPlace={onPlace}
      register={register}
    />
  );

  if (placed.length === 0) {
    return slot(0);
  }

  return (
    <div
      onClick={() => {
        if (selected) {
          onPlace(selected, page, placed.length);
        }
      }}
      className={`border-ink/25 bg-cream2 flex shrink-0 items-center rounded-lg border-[2.5px] border-dashed p-1 ${
        selected ? "cursor-pointer" : ""
      }`}
    >
      {placed.map((item, index) => {
        const activity = activities.get(item.activityId);
        if (!activity) {
          return null;
        }
        return (
          <Fragment key={item.activityId}>
            {slot(index)}
            <PlacedCard
              item={item}
              index={index}
              page={page}
              activity={activity}
              selected={selected}
              onSelect={onSelect}
              onPlace={onPlace}
              onRemove={onRemove}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
            />
          </Fragment>
        );
      })}
      {slot(placed.length)}
    </div>
  );
}

/**
 * One place an activity can go: the whole gap while it is empty, otherwise
 * the space beside a card. Those only open up while an activity is being
 * dragged or placed by tap. A drop lands on the nearest slot, so drag slots
 * stay narrow and only tap slots are wide enough to hit with a finger.
 */
function Slot({
  page,
  index,
  alone,
  placing,
  hoverSlot,
  selected,
  onPlace,
  register,
}: {
  page: number;
  index: number;
  alone: boolean;
  placing: Placing;
  hoverSlot: string | null;
  selected: string | null;
  onPlace: (activityId: string, afterSlide: number, slot: number) => void;
  register: (key: string, element: HTMLDivElement | null) => void;
}) {
  const t = useT();
  const key = slotKey(page, index);
  const target = placing === "drag" ? hoverSlot === key : placing === "tap";
  const highlighted = "border-green bg-greensoft/40";
  const idle = "border-ink/20";
  const box = alone
    ? target
      ? `${highlighted} min-h-24 w-12 cursor-pointer`
      : `${idle} hover:border-ink/50 hover:bg-cream2 min-h-24 w-10 cursor-pointer`
    : placing === "drag"
      ? `mx-0.5 w-5 self-stretch ${target ? highlighted : idle}`
      : placing === "tap"
        ? `${highlighted} mx-0.5 w-10 self-stretch`
        : "w-2 border-transparent";
  const glyph = target
    ? "text-green text-lg font-bold"
    : `text-muted/50 ${alone ? "text-xl" : "text-sm"}`;

  return (
    <div
      ref={(element) => register(key, element)}
      onClick={() => {
        if (selected) {
          onPlace(selected, page, index);
        }
      }}
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg border-[2.5px] border-dashed transition-all duration-150 ${box}`}
    >
      {placing === "tap" ? (
        <button
          type="button"
          aria-label={
            alone
              ? t("deck.placeSlotAria", { slide: page })
              : t("deck.placeStepAria", { slide: page, position: index + 1 })
          }
          onClick={(event) => {
            event.stopPropagation();
            if (selected) {
              onPlace(selected, page, index);
            }
          }}
          className="text-green flex h-full min-h-20 w-full cursor-pointer items-center justify-center text-xl leading-none font-bold"
        >
          +
        </button>
      ) : placing ? (
        <span className={`text-center leading-none ${glyph}`}>+</span>
      ) : null}
    </div>
  );
}

function PlacedCard({
  item,
  index,
  page,
  activity,
  selected,
  onSelect,
  onPlace,
  onRemove,
  onDragStart,
  onDragEnd,
}: {
  item: Item;
  index: number;
  page: number;
  activity: DeckPlanEntry;
  selected: string | null;
  onSelect: (activityId: string) => void;
  onPlace: (activityId: string, afterSlide: number, slot: number) => void;
  onRemove: (activityId: string) => void;
  onDragStart: (activityId: string) => void;
  onDragEnd: () => void;
}) {
  const t = useT();
  const isReady = activity.status === "ready";
  const isSelected = selected === item.activityId;

  return (
    <div
      draggable={isReady}
      onClick={(event) => {
        event.stopPropagation();
        if (selected && selected !== item.activityId) {
          const box = event.currentTarget.getBoundingClientRect();
          const before = event.clientX < box.left + box.width / 2;
          onPlace(selected, page, index + (before ? 0 : 1));
        } else if (isReady) {
          onSelect(item.activityId);
        }
      }}
      onDragStart={(event) => {
        if (!isReady) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.setData("text/plain", item.activityId);
        onDragStart(item.activityId);
      }}
      onDragEnd={onDragEnd}
      title={activity.question}
      className={`border-ink flex h-24 w-40 shrink-0 flex-col gap-1 rounded-md border-[2.5px] p-2 shadow-[2px_2px_0_var(--color-ink)] transition duration-150 hover:z-10 hover:scale-105 ${
        isReady ? "cursor-grab" : ""
      } ${isSelected ? "bg-ambersoft" : "bg-white"}`}
    >
      <div className="flex items-start justify-between gap-1">
        <span className="flex flex-wrap items-center gap-1">
          {statusChip(activity.status, t)}
          <ActivityTypeBadge type={activity.type} />
        </span>
        {isReady ? (
          <button
            type="button"
            aria-label={t("deck.removePlacedAria", {
              question: activity.question,
            })}
            title={t("deck.removePlacedAria", {
              question: activity.question,
            })}
            onClick={(event) => {
              event.stopPropagation();
              onRemove(item.activityId);
            }}
            className="text-muted hover:text-red -mt-0.5 -mr-0.5 cursor-pointer rounded px-1 text-xs leading-none font-bold"
          >
            ×
          </button>
        ) : null}
      </div>
      <p className="text-ink line-clamp-3 text-xs leading-tight font-bold">
        {activity.question}
      </p>
    </div>
  );
}
