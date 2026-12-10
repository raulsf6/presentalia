import { describe, expect, test } from "vitest";

import { insertPlanItem, planItemsFromPlacements } from "@/lib/deck/plan-order";

const item = (activityId: string, afterSlide: number) => ({
  activityId,
  afterSlide,
});

describe("planItemsFromPlacements", () => {
  test("runs gap by gap, and in position order inside a gap", () => {
    expect(
      planItemsFromPlacements([
        { activityId: "c", afterSlide: 4, position: 1 },
        { activityId: "b", afterSlide: 2, position: 0 },
        { activityId: "a", afterSlide: 4, position: 0 },
      ]),
    ).toEqual([item("b", 2), item("a", 4), item("c", 4)]);
  });

  test("keeps the source placements untouched", () => {
    const placements = [
      { activityId: "b", afterSlide: 2, position: 0 },
      { activityId: "a", afterSlide: 1, position: 0 },
    ];
    planItemsFromPlacements(placements);
    expect(placements.map((placement) => placement.activityId)).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("insertPlanItem", () => {
  test("fills an empty gap", () => {
    expect(insertPlanItem([], item("a", 3), 0)).toEqual([item("a", 3)]);
  });

  test("adds to the end when dropped on the slot after the last card", () => {
    expect(
      insertPlanItem([item("a", 3), item("b", 3)], item("c", 3), 2),
    ).toEqual([item("a", 3), item("b", 3), item("c", 3)]);
  });

  test("inserts between two cards when dropped between them", () => {
    expect(
      insertPlanItem([item("a", 3), item("b", 3)], item("c", 3), 1),
    ).toEqual([item("a", 3), item("c", 3), item("b", 3)]);
  });

  test("inserts first when dropped on the slot before the first card", () => {
    expect(
      insertPlanItem([item("a", 3), item("b", 3)], item("c", 3), 0),
    ).toEqual([item("c", 3), item("a", 3), item("b", 3)]);
  });

  test("moves a card in from another gap", () => {
    expect(
      insertPlanItem(
        [item("a", 2), item("b", 3), item("c", 3)],
        item("a", 3),
        1,
      ),
    ).toEqual([item("b", 3), item("a", 3), item("c", 3)]);
  });

  test("moves a card inside its gap, forwards and backwards", () => {
    const items = [item("a", 3), item("b", 3), item("c", 3)];
    expect(insertPlanItem(items, item("a", 3), 3)).toEqual([
      item("b", 3),
      item("c", 3),
      item("a", 3),
    ]);
    expect(insertPlanItem(items, item("c", 3), 0)).toEqual([
      item("c", 3),
      item("a", 3),
      item("b", 3),
    ]);
  });

  test("drops a card onto its own slot without moving it", () => {
    const items = [item("a", 3), item("b", 3)];
    expect(insertPlanItem(items, item("a", 3), 0)).toEqual(items);
    expect(insertPlanItem(items, item("a", 3), 1)).toEqual(items);
  });

  test("keeps the other gaps in place", () => {
    expect(
      insertPlanItem(
        [item("a", 1), item("b", 2), item("c", 2), item("d", 4)],
        item("x", 2),
        1,
      ),
    ).toEqual([
      item("a", 1),
      item("b", 2),
      item("x", 2),
      item("c", 2),
      item("d", 4),
    ]);
  });
});
