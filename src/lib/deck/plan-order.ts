export type PlanItem = { activityId: string; afterSlide: number };

/** Saved placements as the editor's items, in the order the deck runs them. */
export function planItemsFromPlacements(
  placements: { activityId: string; afterSlide: number; position: number }[],
): PlanItem[] {
  return [...placements]
    .sort((a, b) => a.afterSlide - b.afterSlide || a.position - b.position)
    .map(({ activityId, afterSlide }) => ({ activityId, afterSlide }));
}

/**
 * Puts an activity into one of a gap's slots. A slot is counted from the gap's
 * left edge among the cards it shows now, so dropping a card between two others
 * lands it between them.
 */
export function insertPlanItem(
  items: PlanItem[],
  item: PlanItem,
  slot: number,
): PlanItem[] {
  const rest = items.filter(
    (candidate) => candidate.activityId !== item.activityId,
  );
  const shown = items.filter(
    (candidate) => candidate.afterSlide === item.afterSlide,
  );
  const before = shown
    .slice(0, Math.max(0, slot))
    .filter((candidate) => candidate.activityId !== item.activityId);
  const at =
    before.length > 0
      ? rest.indexOf(before[before.length - 1]) + 1
      : rest.findIndex((candidate) => candidate.afterSlide === item.afterSlide);
  const index = at === -1 ? rest.length : at;
  return [...rest.slice(0, index), item, ...rest.slice(index)];
}
