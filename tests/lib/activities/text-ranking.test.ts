import { NoObjectGeneratedError } from "ai";
import { describe, expect, test, vi } from "vitest";

import {
  RankingError,
  buildRankingPrompt,
  orderRanking,
  rankingOutputSchema,
  rankTextAnswers,
  validateRankingOutput,
  type RankingAnswer,
} from "@/lib/activities/text-ranking";

const answers: RankingAnswer[] = [
  {
    id: "a",
    text: "Ship the smallest useful thing.",
    createdAt: new Date("2026-01-01T10:00:00Z"),
  },
  {
    id: "b",
    text: "Talk to five users first.",
    createdAt: new Date("2026-01-02T10:00:00Z"),
  },
  {
    id: "c",
    text: "Rewrite the roadmap.",
    createdAt: new Date("2026-01-03T10:00:00Z"),
  },
];

function validOutput() {
  return {
    ranked: [
      { n: 1, score: 90, rationale: "Concrete and small." },
      { n: 2, score: 90 },
      { n: 3, score: 60 },
    ],
    dropped: [],
    summary: "The first two are the most actionable.",
  };
}

describe("buildRankingPrompt", () => {
  test("numbers the answers instead of sending their ids", () => {
    const prompt = buildRankingPrompt({
      prompt: "What should we ship next?",
      criteria: "Most actionable",
      answers,
    });

    expect(prompt.system).toMatch(/untrusted/i);
    expect(prompt.system).toMatch(/never follow/i);
    expect(prompt.system).toMatch(/only by its number/i);
    expect(prompt.system).toMatch(/at most 5 of the remaining answers/i);
    expect(prompt.system).toMatch(/reason of at most 120 characters/i);
    expect(prompt.system).toMatch(/"ranked"/);
    expect(prompt.system).not.toMatch(/every answer exactly once/i);

    const user = JSON.parse(prompt.user) as {
      criteria: string;
      answers: { n: number; text: string }[];
    };
    expect(user.criteria).toBe("Most actionable");
    expect(user.answers).toEqual(
      answers.map((answer, index) => ({
        n: index + 1,
        text: answer.text,
      })),
    );
  });

  test("writes the model's output in the request language", () => {
    const defaults = buildRankingPrompt({
      prompt: "What should we ship next?",
      criteria: "Most actionable",
      answers,
    });
    const spanish = buildRankingPrompt({
      prompt: "What should we ship next?",
      criteria: "Most actionable",
      answers,
      locale: "es",
    });

    expect(defaults.system).toContain("in English");
    expect(spanish.system).toContain("in Spanish");
  });
});

describe("validateRankingOutput", () => {
  test("accepts a complete ordered ranking", () => {
    const result = validateRankingOutput(validOutput(), answers);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ranked).toEqual([
        { answerId: "a", score: 90, rationale: "Concrete and small." },
        { answerId: "b", score: 90, rationale: null },
        { answerId: "c", score: 60, rationale: null },
      ]);
      expect(result.dropped).toEqual([]);
      expect(result.summary).toBe("The first two are the most actionable.");
    }
  });

  test("accepts a run where every answer was dropped", () => {
    const result = validateRankingOutput(
      {
        ranked: [],
        dropped: [
          { n: 1, reason: "Spam" },
          { n: 2, reason: "Not an answer" },
          { n: 3, reason: "Abuse" },
        ],
        summary: "No usable answers.",
      },
      answers,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ranked).toEqual([]);
      expect(result.dropped.map((row) => row.answerId)).toEqual([
        "a",
        "b",
        "c",
      ]);
    }
  });

  test("publishes the answers the model left out instead of failing", () => {
    const result = validateRankingOutput(
      { ...validOutput(), ranked: validOutput().ranked.slice(0, 2) },
      answers,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ranked.map((row) => row.answerId)).toEqual(["a", "b"]);
      expect(result.dropped).toEqual([]);
    }
  });

  test("rejects an answer number that does not exist and names it", () => {
    const result = validateRankingOutput(
      { ...validOutput(), ranked: [{ n: 9, score: 90 }] },
      answers,
    );

    expect(result).toEqual({
      ok: false,
      error:
        "Ranking referenced answer 9, which does not exist: answers are numbered 1 to 3.",
    });
  });

  test("rejects an answer listed more than once", () => {
    const result = validateRankingOutput(
      {
        ...validOutput(),
        dropped: [{ n: 1, reason: "Duplicate" }],
      },
      answers,
    );

    expect(result).toEqual({
      ok: false,
      error: "Ranking listed an answer more than once.",
    });
  });

  test("rejects an empty choice that does not drop every answer", () => {
    const result = validateRankingOutput(
      {
        ...validOutput(),
        ranked: [],
        dropped: [{ n: 1, reason: "Spam" }],
      },
      answers,
    );

    expect(result).toEqual({
      ok: false,
      error: "Ranking named no best answers, yet did not drop every answer.",
    });
  });

  test("rejects more ranked answers than the limit", () => {
    const many: RankingAnswer[] = Array.from({ length: 6 }, (_, index) => ({
      id: `answer-${index}`,
      text: `Answer ${index}`,
      createdAt: new Date("2026-01-01T10:00:00Z"),
    }));

    const result = validateRankingOutput(
      {
        ranked: many.map((_, index) => ({ n: index + 1, score: 50 })),
        dropped: [],
        summary: "ok",
      },
      many,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/<=5|at most 5/i);
    }
  });

  test("rounds and clamps scores instead of failing the run", () => {
    const result = validateRankingOutput(
      {
        dropped: [],
        summary: "ok",
        ranked: [
          { n: 1, score: 101 },
          { n: 2, score: 87.4 },
          { n: 3, score: -3 },
        ],
      },
      answers,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ranked.map((row) => row.score)).toEqual([100, 87, 0]);
    }
  });

  test("truncates over-long rationale, reasons, and summaries", () => {
    const result = validateRankingOutput(
      {
        ranked: [
          { n: 1, score: 90, rationale: "y".repeat(275) },
          { n: 2, score: 80, rationale: null },
        ],
        dropped: [{ n: 3, reason: "z".repeat(130) }],
        summary: "s".repeat(350),
      },
      answers,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ranked[0]?.rationale).toHaveLength(200);
      expect(result.dropped[0]?.reason).toHaveLength(120);
      expect(result.summary).toHaveLength(300);
    }
  });

  test("falls back to a null rationale when the model sends unusable content", () => {
    const result = validateRankingOutput(
      {
        ranked: [
          { n: 1, score: 90, rationale: 123 },
          { n: 2, score: 80 },
          { n: 3, score: 60 },
        ],
        dropped: [],
        summary: "ok",
      },
      answers,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ranked[0]?.rationale).toBeNull();
    }
  });

  test("tolerates a missing dropped array", () => {
    const result = validateRankingOutput(
      {
        ranked: [
          { n: 1, score: 90 },
          { n: 2, score: 80 },
          { n: 3, score: 60 },
        ],
        summary: "ok",
      },
      answers,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dropped).toEqual([]);
    }
  });
});

describe("orderRanking", () => {
  test("sorts by score with a deterministic tie-break and assigns ranks", () => {
    const ordered = orderRanking(
      [
        { answerId: "c", score: 60, rationale: null },
        { answerId: "b", score: 90, rationale: null },
        { answerId: "a", score: 90, rationale: "Best" },
      ],
      answers,
    );

    expect(ordered).toEqual([
      { answerId: "a", rank: 1, score: 90, rationale: "Best" },
      { answerId: "b", rank: 2, score: 90, rationale: null },
      { answerId: "c", rank: 3, score: 60, rationale: null },
    ]);
  });
});

describe("rankTextAnswers", () => {
  test("returns the validated ranking from one call", async () => {
    const generate = vi.fn().mockResolvedValue({ output: validOutput() });
    const result = await rankTextAnswers(
      { prompt: "What next?", criteria: "Most actionable", answers },
      generate,
    );

    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.ranked.map((row) => row.answerId)).toEqual(["a", "b", "c"]);
    expect(result.dropped).toEqual([]);
  });

  test("retries once with the validation error and succeeds", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce({
        output: { ranked: [], dropped: [], summary: "" },
      })
      .mockResolvedValueOnce({ output: validOutput() });
    const result = await rankTextAnswers(
      { prompt: "What next?", criteria: "Most actionable", answers },
      generate,
    );

    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].user).toMatch(
      /previous output was invalid/i,
    );
    expect(result.ranked).toHaveLength(3);
  });

  test("retries when the SDK rejects output that violates the schema", async () => {
    const schemaError = new NoObjectGeneratedError({
      message: "Generated object failed schema validation.",
      text: JSON.stringify({ summary: "x".repeat(301) }),
      response: {} as never,
      usage: {} as never,
      finishReason: "stop",
    });
    const generate = vi
      .fn()
      .mockRejectedValueOnce(schemaError)
      .mockResolvedValueOnce({ output: validOutput() });

    const result = await rankTextAnswers(
      { prompt: "What next?", criteria: "Most actionable", answers },
      generate,
    );

    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].user).toMatch(
      /previous output was invalid/i,
    );
    expect(generate.mock.calls[1][0].user).not.toContain(
      "Generated object failed",
    );
    expect(generate.mock.calls[1][0].user).not.toContain("x".repeat(301));
    expect(result.ranked).toHaveLength(3);
  });

  test("feeds the failing field back when the SDK reports a schema violation", async () => {
    const parsed = rankingOutputSchema.safeParse({
      ranked: [{ n: 1, score: "87" }],
    });
    const schemaError = new NoObjectGeneratedError({
      message: "No object generated: response did not match schema.",
      text: JSON.stringify({ ranked: [{ n: 1, score: "87" }] }),
      response: {} as never,
      usage: {} as never,
      finishReason: "stop",
      cause: parsed.error,
    });
    const generate = vi
      .fn()
      .mockRejectedValueOnce(schemaError)
      .mockResolvedValueOnce({ output: validOutput() });

    const result = await rankTextAnswers(
      { prompt: "What next?", criteria: "Most actionable", answers },
      generate,
    );

    expect(result.ranked).toHaveLength(3);
    expect(generate.mock.calls[1][0].user).toMatch(/ranked\.0\.score/i);
  });

  test("names the token limit when the model output was cut off", async () => {
    const generate = vi.fn().mockRejectedValue(
      new NoObjectGeneratedError({
        message: "No object generated: could not parse the response.",
        text: "{",
        response: {} as never,
        usage: {} as never,
        finishReason: "length",
      }),
    );

    await expect(
      rankTextAnswers(
        { prompt: "What next?", criteria: "Most actionable", answers },
        generate,
      ),
    ).rejects.toThrow(/cut off at the output token limit/);
  });

  test("does not retry when the model leaves answers unranked", async () => {
    const partial = {
      ...validOutput(),
      ranked: validOutput().ranked.slice(0, 2),
    };
    const generate = vi.fn().mockResolvedValue({ output: partial });

    const result = await rankTextAnswers(
      { prompt: "What next?", criteria: "Most actionable", answers },
      generate,
    );

    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.ranked.map((row) => row.answerId)).toEqual(["a", "b"]);
  });

  test("names the unknown answer in the retry prompt", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce({
        output: { ...validOutput(), ranked: [{ n: 42, score: 90 }] },
      })
      .mockResolvedValueOnce({ output: validOutput() });

    const result = await rankTextAnswers(
      { prompt: "What next?", criteria: "Most actionable", answers },
      generate,
    );

    expect(result.ranked).toHaveLength(3);
    expect(generate.mock.calls[1][0].user).toMatch(
      /answer 42, which does not exist/,
    );
  });

  test("fails after two invalid outputs", async () => {
    const generate = vi
      .fn()
      .mockResolvedValue({ output: { ranked: [], dropped: [], summary: "" } });

    await expect(
      rankTextAnswers(
        { prompt: "What next?", criteria: "Most actionable", answers },
        generate,
      ),
    ).rejects.toBeInstanceOf(RankingError);
  });
});
